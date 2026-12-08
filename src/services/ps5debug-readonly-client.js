'use strict';

const net = require('net');

const PACKET_MAGIC = 0xFFAABBCC;
const CMD_SUCCESS = 0x40000000;
const COMMANDS = Object.freeze({
  VERSION: 0xBD000001,
  FW_VERSION: 0xBD000500,
  BRANDING: 0xBD000501,
  PLATFORM_ID: 0xBD000502,
  FOREGROUND_APP: 0xBDDD0006,
});

function bitPairSwap32(value) {
  const unsigned = value >>> 0;
  return ((((unsigned << 1) >>> 0) & 0xAAAAAAAA) | ((unsigned >>> 1) & 0x55555555)) >>> 0;
}

function cString(buffer) {
  const end = buffer.indexOf(0);
  return buffer.subarray(0, end < 0 ? buffer.length : end).toString('utf8').replace(/[\0\r\n]/g, '').trim();
}

function firmwareString(value) {
  const firmware = Number(value);
  if (!Number.isInteger(firmware) || firmware < 0) return 'Unknown';
  return `${Math.floor(firmware / 100)}.${String(firmware % 100).padStart(2, '0')}`;
}

class ReadonlyConnection {
  constructor(host, port, timeoutMs) {
    this.host = host; this.port = port; this.timeoutMs = timeoutMs;
    this.socket = null; this.buffer = Buffer.alloc(0); this.waiters = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      this.socket = socket;
      const timer = setTimeout(() => { socket.destroy(); reject(new Error('ps5debug-NG verbindingstime-out.')); }, this.timeoutMs);
      socket.once('connect', () => { clearTimeout(timer); socket.setNoDelay(true); socket.setKeepAlive(true); resolve(); });
      socket.once('error', error => { clearTimeout(timer); reject(error); });
      socket.on('data', chunk => { this.buffer = Buffer.concat([this.buffer, chunk]); this.flush(); });
      socket.on('close', () => {
        while (this.waiters.length) this.waiters.shift().reject(new Error('ps5debug-NG sloot de verbinding onverwacht.'));
      });
    });
  }

  flush() {
    while (this.waiters.length && this.buffer.length >= this.waiters[0].length) {
      const waiter = this.waiters.shift();
      const value = this.buffer.subarray(0, waiter.length);
      this.buffer = this.buffer.subarray(waiter.length);
      clearTimeout(waiter.timer); waiter.resolve(value);
    }
  }

  read(length) {
    if (this.buffer.length >= length) {
      const value = this.buffer.subarray(0, length); this.buffer = this.buffer.subarray(length); return Promise.resolve(value);
    }
    return new Promise((resolve, reject) => {
      const waiter = { length, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter); if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error('ps5debug-NG antwoord-time-out.'));
      }, this.timeoutMs);
      this.waiters.push(waiter);
    });
  }

  async command(command, payloadReader, { expectStatus = true } = {}) {
    const header = Buffer.alloc(12);
    header.writeUInt32LE(PACKET_MAGIC >>> 0, 0); header.writeUInt32LE(command >>> 0, 4); header.writeUInt32LE(0, 8);
    await new Promise((resolve, reject) => this.socket.write(header, error => error ? reject(error) : resolve()));
    if (expectStatus) {
      const wireStatus = (await this.read(4)).readUInt32LE(0);
      const status = bitPairSwap32(wireStatus);
      if (status !== CMD_SUCCESS) throw new Error(`ps5debug-NG weigerde read-only command 0x${command.toString(16)} (status 0x${status.toString(16)}).`);
    }
    return payloadReader ? payloadReader(this) : null;
  }

  close() { this.socket?.destroy(); }
}

function createPs5DebugReadonlyClient({ settings, db = null, port = 744, timeoutMs = 2_500 } = {}) {
  const host = () => {
    const value = String(settings.get('ftp.host', '') || '').trim();
    if (!value || value.length > 253 || /[\s\0/:]/.test(value)) throw new Error('Configureer eerst een geldig PS5-hostadres.');
    return value;
  };

  async function query() {
    const address = host();
    const connection = new ReadonlyConnection(address, port, timeoutMs);
    const packet = {
      checkedAt: Date.now(), host: address, port, online: false, protocol: null, branding: null, firmware: null, platform: null,
      foreground: null,
      policy: { mode: 'strict-read-only', allowedCommands: Object.keys(COMMANDS), processList: false, memoryRead: false, memoryWrite: false, attach: false, kernelAccess: false, notify: false, reboot: false },
    };
    try {
      await connection.connect();
      packet.online = true;
      const readString = async socket => {
        const length = (await socket.read(4)).readUInt32LE(0);
        if (!length || length > 4_096) throw new Error('ps5debug-NG stuurde een ongeldige stringlengte.');
        return cString(await socket.read(length));
      };
      // ps5debug-NG v1.3 meta commands return their payload directly. Only
      // foreground-app follows the normal status + payload command contract.
      packet.protocol = await connection.command(COMMANDS.VERSION, readString, { expectStatus: false });
      packet.branding = await connection.command(COMMANDS.BRANDING, readString, { expectStatus: false });
      packet.firmware = await connection.command(COMMANDS.FW_VERSION, async socket => firmwareString((await socket.read(2)).readUInt16LE(0)), { expectStatus: false });
      packet.platform = await connection.command(COMMANDS.PLATFORM_ID, async socket => (await socket.read(2)).readUInt16LE(0), { expectStatus: false });
      packet.foreground = await connection.command(COMMANDS.FOREGROUND_APP, async socket => {
        const value = await socket.read(140);
        const app = {
          pid: value.readUInt32LE(0), titleId: cString(value.subarray(4, 20)), contentId: cString(value.subarray(20, 84)),
          processName: cString(value.subarray(84, 124)), version: cString(value.subarray(124, 140)),
        };
        if (app.pid && db?.getGame && app.titleId) {
          const game = db.getGame(app.titleId);
          if (game) app.game = { title: game.prospero_name || game.title || app.titleId, artwork: game.prospero_icon_url || '', installedVersion: game.version || '' };
        }
        return app.pid ? app : null;
      });
      return packet;
    } catch (error) {
      packet.error = error.message;
      return packet;
    } finally { connection.close(); }
  }

  return { query };
}

module.exports = { createPs5DebugReadonlyClient, bitPairSwap32, firmwareString, COMMANDS, PACKET_MAGIC, CMD_SUCCESS };
