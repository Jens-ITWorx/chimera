'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { collectBrowserManifest } = require('./browser-module-manifest');

const root = path.resolve(__dirname, '..');
const limits = Object.freeze({
  html: 212 * 1024,
  // 2026-11-15: +4 KiB after merging the UX round with the settings polish (PR 228): folds, hover-only
  // row actions and phone fixes. Gzip stays under its own 52 KiB limit.
  // 2026-11-27: +4 KiB for visual PS5 Drives & Storage cards and usage bars (owner requested).
  css: 296 * 1024,
  cssGzip: 54 * 1024,
  // CH-1204/1205 add the controller-first Link UI and guarded shim workflow. Keep a strict
  // binary MiB ceiling; new growth must still displace or lazy-load existing code.
  totalRendererJavaScript: 1024 * 1024,
  initialClassicScripts: 204 * 1024,
  // 2026-11-20: +1 KiB for the platform polish (reconnect heartbeat handling, coalesced dashboard
  // loads, install-dialog retries) that lives in connection.js, part of the first paint.
  shellGzip: 59 * 1024,
  completeBrowserJavaScript: 1220 * 1024,
  // 2026-11-14: +2 KiB for the PS5 app state in the top bar (ps5-app-indicator.js, loaded after the
  // first paint and outside the shell budget). Awaiting the owner's decision in the pull request.
  // 2026-11-15: +2 KiB after merging the UX round with PR 225-229.
  // 2026-11-15: +4 KiB for Claude control (owner decisions B1–B6): the Settings card loads lazily, the
  // top-bar indicator after the first paint; both stay out of the shell budget.
  // 2026-11-19: +2 KiB for the ROM library (rom-library.js, minified and loaded only when its section
  // opens), and +1 KiB once it was merged with the UX rounds and the PS5 boot checks; the owner approved
  // merging all of it on 2026-11-19.
  // 2026-11-20: +1 KiB for the same platform polish (owner: "alles van en rondom chimera mergen").
  // 2026-11-20: +3 KiB for PatchDL (the lazy, minified Game updates card and nine shim calls); the owner asked
  // to integrate PatchDL and to build it ("Ja, bouwen").
  // 2026-11-27: +4 KiB for the Recompilations subcategory and visual PS5 Drives overview + move workflow
  // requested by the owner ("doe alles maar autonoom").
  mainGzip: 339 * 1024,
});

function filesIn(directory, extension) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? filesIn(target, extension) : entry.name.endsWith(extension) ? [target] : [];
  });
}

function normalizedText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
}

function bytes(file) {
  return Buffer.byteLength(normalizedText(file), 'utf8');
}

function failIfOver(label, actual, limit) {
  if (actual > limit) {
    throw new Error(`${label} is ${actual} bytes; budget is ${limit} bytes.`);
  }
}

const htmlFile = path.join(root, 'renderer', 'index.html');
const html = fs.readFileSync(htmlFile, 'utf8');
const manifest = collectBrowserManifest(root);
const shellFiles = manifest.shell;
const initialClassicScripts = [...shellFiles].reduce((sum, file) => sum + bytes(file), 0);
const cssFiles = [...html.matchAll(/<link[^>]+rel=["']stylesheet["'][^>]+href=["']([^"']+\.css)["']/gi)]
  .map(match => path.resolve(path.dirname(htmlFile), match[1]))
  .filter(fs.existsSync);
if (!cssFiles.length) throw new Error('Could not discover the renderer/index.html stylesheet list.');
const cssBytes = cssFiles.reduce((sum, file) => sum + bytes(file), 0);
// Git stores renderer sources with LF. Normalize checkout-specific line endings so
// Windows and the Linux production builder enforce the same source-size budget.
const cssGzipBytes = zlib.gzipSync(
  Buffer.concat(cssFiles.map(file => Buffer.from(normalizedText(file), 'utf8'))),
  { level: 9 },
).length;
const jsBytes = filesIn(path.join(root, 'renderer'), '.js').reduce((sum, file) => sum + bytes(file), 0);

failIfOver('renderer/index.html', bytes(htmlFile), limits.html);
failIfOver('renderer CSS', cssBytes, limits.css);
failIfOver('renderer CSS (gzip)', cssGzipBytes, limits.cssGzip);
failIfOver('renderer JavaScript', jsBytes, limits.totalRendererJavaScript);
failIfOver('initial classic scripts', initialClassicScripts, limits.initialClassicScripts);
const raw = files => [...files].reduce((sum, file) => sum + bytes(file), 0);
const gzip = files => [...files].reduce((sum, file) => sum + zlib.gzipSync(normalizedText(file), { level: 9 }).length, 0);
failIfOver('complete browser JavaScript', raw(manifest.complete), limits.completeBrowserJavaScript);
failIfOver('initial shell gzip', gzip(manifest.shell), limits.shellGzip);
failIfOver('main browser manifest gzip', gzip(manifest.main), limits.mainGzip);
for (const [route, rawLimit, gzipLimit] of [['games', 240, 63 /* 2026-11-20: +1 KiB for the platform polish (install dialog retries and i18n, library refresh without wiping) */], ['ecosystem', 235 /* 2026-11-20: +2 KiB raw for Remote Play backoff and keeping unsaved fields; +5 KiB raw for the lazy PatchDL card (owner: integrate PatchDL, "Ja, bouwen"); 2026-12-08: +1 KiB raw when the December integration (PS5 drives tab) and last sprint (Remote Play read ordering) landed together */, 60 /* 2026-11-14: +1 KiB for the cheats list grouped per game; awaiting the owner's decision. 2026-11-19: +2 KiB for the one-answer PS5 Status with firmware, running app and probe facts (CH-1909), after trimming duplicate fallback texts and the capability metrics row. 2026-11-19: +1 KiB once merged with the native PS5 apps on the Apps page and the ROMs section; owner approved the merge. 2026-11-20: +3 KiB for the lazy PatchDL card, which loads with this page */], ['trophies', 136, 33]]) {
  failIfOver(`${route} incremental JavaScript`, raw(manifest.routes[route]), rawLimit * 1024);
  failIfOver(`${route} incremental gzip`, gzip(manifest.routes[route]), gzipLimit * 1024);
}

process.stdout.write(`Performance budgets passed: HTML ${bytes(htmlFile)} B, CSS ${cssBytes} B (${cssGzipBytes} B gzip), renderer JS ${jsBytes} B, initial shell JS ${initialClassicScripts} B, complete browser JS ${raw(manifest.complete)} B.\n`);
