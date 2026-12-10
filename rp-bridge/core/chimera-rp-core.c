/*
 * chimera-rp-core - headless Remote Play for the Chimera PS5 control bridge.
 * Copyright (C) 2026 Chimera contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Links against libchiaki from chiaki-ng (AGPL-3.0), commit
 * 43728af2e639fecb8a7af1cd68c29820a40de973. It has no window: it keeps the newest decoded frame
 * and sets the controller state. bridge.js drives it over stdin/stdout, one JSON object per line.
 *
 *   chimera-rp-core stream    first stdin line: {"host":"..","regist_key":"<32 hex>","morning":"<32 hex>","resolution":"720p|1080p"}
 *                             then:  {"op":"snap","id":"..","path":"/run/rp/x.ppm"}
 *                                    {"op":"press","id":"..","buttons":<mask>,"l2":0..255,"r2":0..255,"hold_ms":n,
 *                                     "lx":..,"ly":..,"rx":..,"ry":.. (-32768..32767),"tx":..,"ty":.. (touch, -1 = none)}
 *                                    {"op":"text","id":"..","text_hex":"<UTF-8 as hex>","accept":0|1}
 *                                    {"op":"stop"}
 *   chimera-rp-core regist    one stdin line: {"host":"..","account_id":"<base64 of 8 bytes>","pin":"12345678"}
 *   chimera-rp-core wake      one stdin line: {"host":"..","regist_key":"<32 hex>"}  (wakes a PS5 from rest mode)
 *
 * Output events: {"event":"state","session":"connecting|streaming|quit","reason":".."},
 * {"event":"done","id":"..","ok":true|false,"error":".."}, {"event":"registered",...}.
 * Secrets arrive on stdin, never on the command line, so they do not show in a process list.
 *
 * Status: streaming, pressing and registering ran against the owner's PS5 on 2026-11-17. Sticks,
 * touch, text and wake were added the same day (chiaki-ng API at the commit above).
 */

#include <chiaki/base64.h>
#include <chiaki/controller.h>
#include <chiaki/discovery.h>
#include <chiaki/ffmpegdecoder.h>
#include <chiaki/log.h>
#include <chiaki/regist.h>
#include <chiaki/session.h>

#include <libavutil/frame.h>
#include <libavutil/imgutils.h>
#include <libswscale/swscale.h>

#include <poll.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#define LINE_MAX_BYTES 4096
#define SNAP_MAX_WIDTH 1920
#define TEXT_MAX_BYTES 1024

static pthread_mutex_t out_mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_mutex_t frame_mutex = PTHREAD_MUTEX_INITIALIZER;
static AVFrame *latest_frame = NULL;
static volatile bool quit_requested = false;
/* Set when the session itself ended (refused, lost, passcode); then there is no separate "stopped". */
static volatile bool session_failed = false;
/* True while the PS5 shows its on-screen keyboard and accepts text from Remote Play. */
static volatile bool keyboard_open = false;

static void emit(const char *fmt, ...)
{
	va_list args;
	pthread_mutex_lock(&out_mutex);
	va_start(args, fmt);
	vfprintf(stdout, fmt, args);
	va_end(args);
	fputc('\n', stdout);
	fflush(stdout);
	pthread_mutex_unlock(&out_mutex);
}

/* Copies a string for JSON output: drops quotes, backslashes and control characters. */
static void json_safe(const char *in, char *out, size_t size)
{
	size_t j = 0;
	for(size_t i = 0; in && in[i] && j + 1 < size; i++)
	{
		unsigned char c = (unsigned char)in[i];
		if(c < 0x20 || c == '"' || c == '\\')
			continue;
		out[j++] = (char)c;
	}
	out[j] = '\0';
}

/* Minimal reader for the flat JSON objects bridge.js writes: "key":"value" or "key":number. */
static bool json_string(const char *line, const char *key, char *out, size_t size)
{
	char pattern[64];
	snprintf(pattern, sizeof(pattern), "\"%s\":\"", key);
	const char *start = strstr(line, pattern);
	if(!start)
		return false;
	start += strlen(pattern);
	const char *end = strchr(start, '"');
	if(!end || (size_t)(end - start) >= size)
		return false;
	memcpy(out, start, (size_t)(end - start));
	out[end - start] = '\0';
	return true;
}

static long json_number(const char *line, const char *key, long fallback)
{
	char pattern[64];
	snprintf(pattern, sizeof(pattern), "\"%s\":", key);
	const char *start = strstr(line, pattern);
	if(!start)
		return fallback;
	start += strlen(pattern);
	char *end = NULL;
	long value = strtol(start, &end, 10);
	return end == start ? fallback : value;
}

static bool hex_to_bytes(const char *hex, uint8_t *out, size_t size)
{
	if(strlen(hex) != size * 2)
		return false;
	for(size_t i = 0; i < size; i++)
	{
		unsigned int byte;
		if(sscanf(hex + i * 2, "%2x", &byte) != 1)
			return false;
		out[i] = (uint8_t)byte;
	}
	return true;
}

static void bytes_to_hex(const uint8_t *in, size_t size, char *out)
{
	for(size_t i = 0; i < size; i++)
		sprintf(out + i * 2, "%02x", in[i]);
	out[size * 2] = '\0';
}

static void log_cb(ChiakiLogLevel level, const char *msg, void *user)
{
	(void)user;
	fprintf(stderr, "[chiaki %d] %s\n", (int)level, msg);
}

static void sleep_ms(long ms)
{
	struct timespec ts = { ms / 1000, (ms % 1000) * 1000000L };
	nanosleep(&ts, NULL);
}

/* ---------- stream ---------- */

static void frame_cb(ChiakiFfmpegDecoder *decoder, void *user)
{
	(void)user;
	int32_t lost = 0;
	ChiakiFfmpegFrame frame = chiaki_ffmpeg_decoder_pull_frame(decoder, &lost);
	if(!frame.frame)
		return;
	pthread_mutex_lock(&frame_mutex);
	if(!latest_frame)
		latest_frame = av_frame_alloc();
	else
		av_frame_unref(latest_frame);
	av_frame_move_ref(latest_frame, frame.frame);
	pthread_mutex_unlock(&frame_mutex);
	av_frame_free(&frame.frame);
}

static void event_cb(ChiakiEvent *event, void *user)
{
	(void)user;
	char reason[256];
	switch(event->type)
	{
		case CHIAKI_EVENT_CONNECTED:
			emit("{\"event\":\"state\",\"session\":\"streaming\"}");
			break;
		case CHIAKI_EVENT_LOGIN_PIN_REQUEST:
			/* A console login passcode is the owner's; the bridge never guesses or stores one. */
			emit("{\"event\":\"state\",\"session\":\"quit\",\"reason\":\"login-passcode-required\"}");
			session_failed = true;
			quit_requested = true;
			break;
		case CHIAKI_EVENT_KEYBOARD_OPEN:
			keyboard_open = true;
			emit("{\"event\":\"keyboard\",\"open\":true}");
			break;
		case CHIAKI_EVENT_KEYBOARD_REMOTE_CLOSE:
			keyboard_open = false;
			emit("{\"event\":\"keyboard\",\"open\":false}");
			break;
		case CHIAKI_EVENT_QUIT:
			json_safe(event->quit.reason_str ? event->quit.reason_str : chiaki_quit_reason_string(event->quit.reason), reason, sizeof(reason));
			emit("{\"event\":\"state\",\"session\":\"quit\",\"reason\":\"%s\"}", reason);
			session_failed = event->quit.reason != CHIAKI_QUIT_REASON_STOPPED;
			quit_requested = true;
			break;
		default:
			break;
	}
}

/* Writes the newest frame as a binary PPM, scaled down to at most SNAP_MAX_WIDTH wide. */
static bool write_snapshot(const char *path, char *error, size_t error_size)
{
	bool ok = false;
	pthread_mutex_lock(&frame_mutex);
	if(!latest_frame || !latest_frame->width || !latest_frame->height)
	{
		snprintf(error, error_size, "no-frame");
		pthread_mutex_unlock(&frame_mutex);
		return false;
	}
	int width = latest_frame->width, height = latest_frame->height;
	int out_w = width > SNAP_MAX_WIDTH ? SNAP_MAX_WIDTH : width;
	int out_h = (int)((long)height * out_w / width);
	struct SwsContext *sws = sws_getContext(width, height, (enum AVPixelFormat)latest_frame->format, out_w, out_h, AV_PIX_FMT_RGB24, SWS_BILINEAR, NULL, NULL, NULL);
	uint8_t *rgb = malloc((size_t)out_w * out_h * 3);
	if(sws && rgb)
	{
		uint8_t *dst[4] = { rgb, NULL, NULL, NULL };
		int dst_stride[4] = { out_w * 3, 0, 0, 0 };
		sws_scale(sws, (const uint8_t *const *)latest_frame->data, latest_frame->linesize, 0, height, dst, dst_stride);
		ok = true;
	}
	pthread_mutex_unlock(&frame_mutex);
	if(sws)
		sws_freeContext(sws);
	if(!ok)
	{
		snprintf(error, error_size, "scale-failed");
		free(rgb);
		return false;
	}
	char temporary[512];
	snprintf(temporary, sizeof(temporary), "%s.tmp", path);
	FILE *file = fopen(temporary, "wb");
	if(!file)
	{
		snprintf(error, error_size, "write-failed");
		free(rgb);
		return false;
	}
	fprintf(file, "P6\n%d %d\n255\n", out_w, out_h);
	ok = fwrite(rgb, 1, (size_t)out_w * out_h * 3, file) == (size_t)out_w * out_h * 3;
	ok = fclose(file) == 0 && ok;
	free(rgb);
	if(!ok || rename(temporary, path) != 0)
	{
		unlink(temporary);
		snprintf(error, error_size, "write-failed");
		return false;
	}
	return true;
}

static int run_stream(void)
{
	char line[LINE_MAX_BYTES], host[256], regist_hex[64], morning_hex[64], resolution[16] = "720p";
	/* Unbuffered, so poll() below never misses a line that stdio already read ahead. */
	setvbuf(stdin, NULL, _IONBF, 0);
	if(!fgets(line, sizeof(line), stdin) || !json_string(line, "host", host, sizeof(host))
		|| !json_string(line, "regist_key", regist_hex, sizeof(regist_hex)) || !json_string(line, "morning", morning_hex, sizeof(morning_hex)))
	{
		emit("{\"event\":\"state\",\"session\":\"quit\",\"reason\":\"bad-start-line\"}");
		return 2;
	}
	json_string(line, "resolution", resolution, sizeof(resolution));
	memset(line, 0, sizeof(line));

	ChiakiLog log;
	chiaki_log_init(&log, CHIAKI_LOG_ERROR | CHIAKI_LOG_WARNING | CHIAKI_LOG_INFO, log_cb, NULL);

	ChiakiConnectInfo info;
	memset(&info, 0, sizeof(info));
	info.ps5 = true;
	info.host = host;
	if(!hex_to_bytes(regist_hex, (uint8_t *)info.regist_key, sizeof(info.regist_key)) || !hex_to_bytes(morning_hex, info.morning, sizeof(info.morning)))
	{
		emit("{\"event\":\"state\",\"session\":\"quit\",\"reason\":\"bad-keys\"}");
		return 2;
	}
	memset(regist_hex, 0, sizeof(regist_hex));
	memset(morning_hex, 0, sizeof(morning_hex));
	/* 30 fps and no audio keep the server's share small. 1080p makes small text readable; the PS5 lowers it
	 * itself (auto downgrade) when it cannot keep up. */
	bool full_hd = strcmp(resolution, "1080p") == 0;
	chiaki_connect_video_profile_preset(&info.video_profile, full_hd ? CHIAKI_VIDEO_RESOLUTION_PRESET_1080p : CHIAKI_VIDEO_RESOLUTION_PRESET_720p, CHIAKI_VIDEO_FPS_PRESET_30);
	info.video_profile.codec = CHIAKI_CODEC_H264;
	info.video_profile_auto_downgrade = true;
	info.audio_video_disabled = CHIAKI_AUDIO_DISABLED;
	/* Lets the bridge put text into the PS5's on-screen keyboard when the PS5 opens it. */
	info.enable_keyboard = true;
	info.enable_dualsense = false;
	info.auto_regist = false;
	info.holepunch_session = NULL;
	info.rudp_sock = NULL;
	info.packet_loss_max = 0.05;
	info.enable_idr_on_fec_failure = true;

	ChiakiFfmpegDecoder decoder;
	if(chiaki_ffmpeg_decoder_init(&decoder, &log, CHIAKI_CODEC_H264, 30, NULL, NULL, frame_cb, NULL) != CHIAKI_ERR_SUCCESS)
	{
		emit("{\"event\":\"state\",\"session\":\"quit\",\"reason\":\"decoder-init-failed\"}");
		return 1;
	}
	ChiakiSession session;
	if(chiaki_session_init(&session, &info, &log) != CHIAKI_ERR_SUCCESS)
	{
		chiaki_ffmpeg_decoder_fini(&decoder);
		emit("{\"event\":\"state\",\"session\":\"quit\",\"reason\":\"session-init-failed\"}");
		return 1;
	}
	chiaki_session_set_video_sample_cb(&session, chiaki_ffmpeg_decoder_video_sample_cb, &decoder);
	chiaki_session_set_event_cb(&session, event_cb, NULL);
	emit("{\"event\":\"state\",\"session\":\"connecting\"}");
	if(chiaki_session_start(&session) != CHIAKI_ERR_SUCCESS)
	{
		chiaki_session_fini(&session);
		chiaki_ffmpeg_decoder_fini(&decoder);
		emit("{\"event\":\"state\",\"session\":\"quit\",\"reason\":\"session-start-failed\"}");
		return 1;
	}

	ChiakiControllerState idle;
	chiaki_controller_state_set_idle(&idle);
	struct pollfd input = { .fd = STDIN_FILENO, .events = POLLIN };
	while(!quit_requested)
	{
		/* Wake up a few times a second, so a session that ends by itself ends the process too. */
		int ready = poll(&input, 1, 200);
		if(ready < 0)
			break;
		if(ready == 0)
			continue;
		if(!fgets(line, sizeof(line), stdin))
			break;
		char op[16] = "", id[64] = "", path[400] = "", safe_id[64];
		json_string(line, "op", op, sizeof(op));
		json_string(line, "id", id, sizeof(id));
		json_safe(id, safe_id, sizeof(safe_id));
		if(strcmp(op, "stop") == 0)
			break;
		if(strcmp(op, "snap") == 0)
		{
			char error[64] = "";
			if(!json_string(line, "path", path, sizeof(path)) || strstr(path, "..") || strncmp(path, "/run/rp/", 8) != 0)
				emit("{\"event\":\"done\",\"id\":\"%s\",\"ok\":false,\"error\":\"bad-path\"}", safe_id);
			else if(write_snapshot(path, error, sizeof(error)))
				emit("{\"event\":\"done\",\"id\":\"%s\",\"ok\":true}", safe_id);
			else
				emit("{\"event\":\"done\",\"id\":\"%s\",\"ok\":false,\"error\":\"%s\"}", safe_id, error);
		}
		else if(strcmp(op, "press") == 0)
		{
			long mask = json_number(line, "buttons", 0);
			long l2 = json_number(line, "l2", 0), r2 = json_number(line, "r2", 0);
			long hold = json_number(line, "hold_ms", 100);
			long lx = json_number(line, "lx", 0), ly = json_number(line, "ly", 0), rx = json_number(line, "rx", 0), ry = json_number(line, "ry", 0);
			long tx = json_number(line, "tx", -1), ty = json_number(line, "ty", -1);
			bool sticks_ok = lx >= -32768 && lx <= 32767 && ly >= -32768 && ly <= 32767 && rx >= -32768 && rx <= 32767 && ry >= -32768 && ry <= 32767;
			bool touch_ok = (tx == -1 && ty == -1) || (tx >= 0 && tx <= 1919 && ty >= 0 && ty <= 1079);
			if(mask < 0 || mask > 0xffff || l2 < 0 || l2 > 255 || r2 < 0 || r2 > 255 || hold < 40 || hold > 10000 || !sticks_ok || !touch_ok)
			{
				emit("{\"event\":\"done\",\"id\":\"%s\",\"ok\":false,\"error\":\"bad-press\"}", safe_id);
				continue;
			}
			ChiakiControllerState state = idle;
			state.buttons = (uint32_t)mask;
			state.l2_state = (uint8_t)l2;
			state.r2_state = (uint8_t)r2;
			state.left_x = (int16_t)lx; state.left_y = (int16_t)ly;
			state.right_x = (int16_t)rx; state.right_y = (int16_t)ry;
			if(tx >= 0)
				chiaki_controller_state_start_touch(&state, (uint16_t)tx, (uint16_t)ty);
			chiaki_session_set_controller_state(&session, &state);
			sleep_ms(hold);
			chiaki_session_set_controller_state(&session, &idle);
			emit("{\"event\":\"done\",\"id\":\"%s\",\"ok\":true}", safe_id);
		}
		else if(strcmp(op, "text") == 0)
		{
			char hex[TEXT_MAX_BYTES * 2 + 1];
			char text[TEXT_MAX_BYTES + 1];
			size_t length = 0;
			bool ok = json_string(line, "text_hex", hex, sizeof(hex)) && strlen(hex) % 2 == 0;
			for(size_t i = 0; ok && hex[i * 2]; i++)
			{
				unsigned int byte;
				if(sscanf(hex + i * 2, "%2x", &byte) != 1 || byte == 0)
					ok = false;
				else
					text[length++] = (char)byte;
			}
			text[length] = 0;
			if(!ok)
				emit("{\"event\":\"done\",\"id\":\"%s\",\"ok\":false,\"error\":\"bad-text\"}", safe_id);
			else if(!keyboard_open)
				emit("{\"event\":\"done\",\"id\":\"%s\",\"ok\":false,\"error\":\"keyboard-not-open\"}", safe_id);
			else if(chiaki_session_keyboard_set_text(&session, text) != CHIAKI_ERR_SUCCESS)
				emit("{\"event\":\"done\",\"id\":\"%s\",\"ok\":false,\"error\":\"text-failed\"}", safe_id);
			else
			{
				if(json_number(line, "accept", 0) == 1)
				{
					chiaki_session_keyboard_accept(&session);
					keyboard_open = false;
					emit("{\"event\":\"keyboard\",\"open\":false}");
				}
				emit("{\"event\":\"done\",\"id\":\"%s\",\"ok\":true}", safe_id);
			}
		}
		else
			emit("{\"event\":\"done\",\"id\":\"%s\",\"ok\":false,\"error\":\"unknown-op\"}", safe_id);
	}

	chiaki_session_set_controller_state(&session, &idle);
	chiaki_session_stop(&session);
	chiaki_session_join(&session);
	chiaki_session_fini(&session);
	chiaki_ffmpeg_decoder_fini(&decoder);
	pthread_mutex_lock(&frame_mutex);
	if(latest_frame)
		av_frame_free(&latest_frame);
	pthread_mutex_unlock(&frame_mutex);
	if(session_failed)
		return 1;
	emit("{\"event\":\"state\",\"session\":\"quit\",\"reason\":\"stopped\"}");
	return 0;
}

/* ---------- regist ---------- */

static pthread_mutex_t regist_mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t regist_cond = PTHREAD_COND_INITIALIZER;
static bool regist_done = false;
static bool regist_ok = false;
static ChiakiRegisteredHost regist_host;

static void regist_cb(ChiakiRegistEvent *event, void *user)
{
	(void)user;
	pthread_mutex_lock(&regist_mutex);
	regist_ok = event->type == CHIAKI_REGIST_EVENT_TYPE_FINISHED_SUCCESS && event->registered_host;
	if(regist_ok)
		regist_host = *event->registered_host;
	regist_done = true;
	pthread_cond_signal(&regist_cond);
	pthread_mutex_unlock(&regist_mutex);
}

static int run_regist(void)
{
	char line[LINE_MAX_BYTES], host[256], account_b64[64], pin_text[16];
	if(!fgets(line, sizeof(line), stdin) || !json_string(line, "host", host, sizeof(host))
		|| !json_string(line, "account_id", account_b64, sizeof(account_b64)) || !json_string(line, "pin", pin_text, sizeof(pin_text)))
	{
		emit("{\"event\":\"error\",\"error\":\"bad-regist-line\"}");
		return 2;
	}
	memset(line, 0, sizeof(line));
	ChiakiLog log;
	chiaki_log_init(&log, CHIAKI_LOG_ERROR | CHIAKI_LOG_WARNING | CHIAKI_LOG_INFO, log_cb, NULL);

	ChiakiRegistInfo info;
	memset(&info, 0, sizeof(info));
	info.target = CHIAKI_TARGET_PS5_1;
	info.host = host;
	info.broadcast = false;
	info.psn_online_id = NULL;
	size_t account_size = sizeof(info.psn_account_id);
	if(chiaki_base64_decode(account_b64, strlen(account_b64), info.psn_account_id, &account_size) != CHIAKI_ERR_SUCCESS || account_size != sizeof(info.psn_account_id))
	{
		emit("{\"event\":\"error\",\"error\":\"bad-account-id\"}");
		return 2;
	}
	if(strlen(pin_text) != 8 || strspn(pin_text, "0123456789") != 8)
	{
		emit("{\"event\":\"error\",\"error\":\"bad-pin\"}");
		return 2;
	}
	info.pin = (uint32_t)strtoul(pin_text, NULL, 10);
	info.console_pin = 0;
	info.holepunch_info = NULL;
	info.rudp = NULL;
	memset(pin_text, 0, sizeof(pin_text));

	ChiakiRegist regist;
	if(chiaki_regist_start(&regist, &log, &info, regist_cb, NULL) != CHIAKI_ERR_SUCCESS)
	{
		emit("{\"event\":\"error\",\"error\":\"regist-start-failed\"}");
		return 1;
	}
	struct timespec deadline;
	clock_gettime(CLOCK_REALTIME, &deadline);
	deadline.tv_sec += 60;
	pthread_mutex_lock(&regist_mutex);
	while(!regist_done)
		if(pthread_cond_timedwait(&regist_cond, &regist_mutex, &deadline) != 0)
			break;
	bool ok = regist_done && regist_ok;
	pthread_mutex_unlock(&regist_mutex);
	if(!regist_done)
		chiaki_regist_stop(&regist);
	chiaki_regist_fini(&regist);
	if(!ok)
	{
		emit("{\"event\":\"error\",\"error\":\"%s\"}", regist_done ? "regist-failed" : "regist-timeout");
		return 1;
	}
	char regist_hex[33], morning_hex[33], nickname[sizeof(regist_host.server_nickname) + 1];
	bytes_to_hex((const uint8_t *)regist_host.rp_regist_key, sizeof(regist_host.rp_regist_key), regist_hex);
	bytes_to_hex(regist_host.rp_key, sizeof(regist_host.rp_key), morning_hex);
	char raw_nickname[sizeof(regist_host.server_nickname) + 1];
	memcpy(raw_nickname, regist_host.server_nickname, sizeof(regist_host.server_nickname));
	raw_nickname[sizeof(regist_host.server_nickname)] = '\0';
	json_safe(raw_nickname, nickname, sizeof(nickname));
	emit("{\"event\":\"registered\",\"regist_key\":\"%s\",\"morning\":\"%s\",\"nickname\":\"%s\"}", regist_hex, morning_hex, nickname);
	memset(&regist_host, 0, sizeof(regist_host));
	return 0;
}

/* ---------- wake ---------- */

/* Wakes the PS5 from rest mode with the registered key, as chiaki-ng's DiscoveryManager::SendWakeup
 * does: the key is an ASCII hex string of at most 8 characters, padded with zero bytes. */
static int run_wake(void)
{
	char line[LINE_MAX_BYTES], host[256], regist_hex[64];
	if(!fgets(line, sizeof(line), stdin) || !json_string(line, "host", host, sizeof(host)) || !json_string(line, "regist_key", regist_hex, sizeof(regist_hex)))
	{
		emit("{\"event\":\"error\",\"error\":\"bad-wake-line\"}");
		return 2;
	}
	memset(line, 0, sizeof(line));
	uint8_t key[16];
	if(!hex_to_bytes(regist_hex, key, sizeof(key)))
	{
		emit("{\"event\":\"error\",\"error\":\"bad-keys\"}");
		return 2;
	}
	memset(regist_hex, 0, sizeof(regist_hex));
	char ascii[17];
	size_t length = 0;
	while(length < sizeof(key) && key[length])
	{
		ascii[length] = (char)key[length];
		length++;
	}
	ascii[length] = 0;
	char *end = NULL;
	unsigned long long credential = strtoull(ascii, &end, 16);
	if(length == 0 || length > 8 || !end || *end)
	{
		emit("{\"event\":\"error\",\"error\":\"bad-keys\"}");
		return 2;
	}
	ChiakiLog log;
	chiaki_log_init(&log, CHIAKI_LOG_ERROR | CHIAKI_LOG_WARNING | CHIAKI_LOG_INFO, log_cb, NULL);
	if(chiaki_discovery_wakeup(&log, NULL, host, (uint64_t)credential, true) != CHIAKI_ERR_SUCCESS)
	{
		emit("{\"event\":\"error\",\"error\":\"wake-failed\"}");
		return 1;
	}
	emit("{\"event\":\"woken\"}");
	return 0;
}

int main(int argc, char *argv[])
{
	if(argc != 2 || (strcmp(argv[1], "stream") != 0 && strcmp(argv[1], "regist") != 0 && strcmp(argv[1], "wake") != 0))
	{
		fprintf(stderr, "usage: chimera-rp-core stream|regist|wake  (input on stdin)\n");
		return 2;
	}
	if(getenv("NODE_ENV") && strcmp(getenv("NODE_ENV"), "test") == 0)
	{
		fprintf(stderr, "chimera-rp-core refuses to run under NODE_ENV=test: tests never reach a PS5.\n");
		return 3;
	}
	if(chiaki_lib_init() != CHIAKI_ERR_SUCCESS)
	{
		fprintf(stderr, "chiaki_lib_init failed\n");
		return 1;
	}
	if(strcmp(argv[1], "wake") == 0)
		return run_wake();
	return strcmp(argv[1], "stream") == 0 ? run_stream() : run_regist();
}
