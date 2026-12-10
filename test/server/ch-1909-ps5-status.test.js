'use strict';
// CH-1909: PS5 Status gives one answer with at most three next steps; score, services and history sit
// under Details, with firmware, running app and the service check shown with source and time. Runs the
// real render function against fixture data; nothing reaches a PS5.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const source = fs.readFileSync(path.join(root, 'renderer/modules/ecosystem.js'), 'utf8');
const en = JSON.parse(fs.readFileSync(path.join(root, 'build/lang/en.json'), 'utf8')).strings;
const nl = JSON.parse(fs.readFileSync(path.join(root, 'build/lang/nl.json'), 'utf8')).strings;

function element(id) {
  return { id, innerHTML: '', textContent: '', className: '', children: [], contains(other) { return this.children.includes(other); }, after(other) { other.parent?.children.splice(other.parent.children.indexOf(other), 1); other.parent = null; }, append(other) { this.children.push(other); other.parent = this; } };
}

function render(data, health = {}, remote = null) {
  const start = source.indexOf('// The PS5 version as the console reports it');
  const end = source.indexOf('async function loadEcosystemOverview');
  assert.ok(start > 0 && end > start, 'render function found');
  const elements = Object.fromEntries(['ecosystem-overview', 'ecosystem-health', 'ecosystem-status-details', 'etahen-link-root'].map(id => [id, element(id)]));
  const context = vm.createContext({
    $: id => elements[id], escHtml: value => String(value ?? '').replace(/</g, '&lt;'), et: key => `[${key}]`,
    ecosystemStatus: (kind, label) => `<status ${kind}>${label}</status>`, localizedReadinessStep: step => step, ecosystemDate: at => `@${at}`,
    localizedEcosystemAlert: (alert, field) => alert[field], localizedEcosystemError: message => message, localizedEcosystemActivity: value => value, renderCapabilityGraph: () => '',
    window: { t: (_key, fallback) => fallback, chimeraHealthAction: (_alert, label) => `<button data-route="console/status">${label}</button>` },
    _cardPlain: '<div class="card"><div class="card-header">', _cardWide: '<div class="card"><div class="card-header"><div><h3>', Date,
  });
  vm.runInContext(`${source.slice(start, end)}; this.run = renderEcosystemOverview;`, context);
  context.run(data, health, [], [], null, remote);
  return { html: elements['ecosystem-overview'].innerHTML, badge: elements['ecosystem-health'].textContent, link: elements['etahen-link-root'] };
}

const first = html => html.slice(0, html.indexOf('<details id="ecosystem-status-details"'));
const steps = [
  { id: 'profile', label: 'Console profile', detail: 'set', required: true, state: 'ready', route: 'settings/general' },
  { id: 'transport', label: 'File connection', detail: 'no FTP', required: true, state: 'attention', route: 'console/status' },
  { id: 'payload-manager', label: 'Payload Manager', detail: 'optional', required: false, state: 'optional', route: 'payloads/installed' },
];

test('a connected PS5 shows one answer and nothing competing on the first screen', () => {
  const { html, badge } = render({ services: { checkedAt: 5, services: [{ label: 'etaHEN FTP', port: 1337, reachable: true, identified: false }] }, readiness: { state: 'ready', steps: steps.map(step => ({ ...step, state: 'ready' })) } }, { report: { score: 31, generatedAt: Date.now(), alerts: [] } });
  assert.match(first(html), /\[o\.v\.ready\]/);
  assert.doesNotMatch(first(html), /31\/100|o\.v\.attention|o\.v\.offline/, 'no score or second verdict before Details');
  assert.equal(badge, '[o.v.readyShort]');
  assert.match(html, /<summary>\[o\.details\] · \[o\.health\] 31\/100<\/summary>/, 'the score only under Details');
});

test('a partly ready PS5 names at most three next steps', () => {
  const alerts = ['a', 'b', 'c'].map(id => ({ id, severity: 'warning', title: `Alert ${id}`, detail: '', action: { tab: 'overview' } }));
  const { html, badge } = render({ services: { services: [{ label: 'ELF Loader', port: 9021, reachable: true }] }, readiness: { state: 'attention', steps } }, { report: { score: null, alerts } });
  assert.match(first(html), /\[o\.v\.attention\]/);
  assert.equal((first(html).match(/<button/g) || []).length, 3, 'one readiness step and two alerts, not more');
  assert.match(first(html), /data-route="console\/status">File connection/);
  assert.equal(badge, '[o.v.attentionShort]');
});

test('an offline PS5 says so with one way forward', () => {
  for (const services of [{ error: 'ECONNREFUSED', services: [] }, { services: [{ label: 'FTP payload', port: 2121, reachable: false }] }]) {
    const { html, badge } = render({ services, readiness: { state: 'attention', steps } }, { report: { alerts: ['a', 'b', 'c'].map(id => ({ id, severity: 'critical', title: id, action: { tab: 'overview' } })) } });
    assert.match(first(html), /\[o\.v\.offline\]/);
    assert.match(first(html), /data-route="settings\/general">\[o\.connect\]/);
    assert.equal((first(html).match(/<button/g) || []).length, 1, 'an unreachable PS5 explains the other steps: Connect only');
    assert.equal(badge, '[o.v.offlineShort]');
  }
});

test('under Details: firmware, running app and the service check with source and time; an answer is "something answers"', () => {
  const remote = { lastDiscovery: { checkedAt: 77, console: { systemVersion: '09600004', runningAppName: 'Example Adventure' } } };
  const { html, link } = render({ services: { checkedAt: 88, services: [{ label: 'etaHEN FTP', port: 1337, reachable: true, identified: false }] }, readiness: { state: 'ready', steps: [] } }, {}, remote);
  const details = html.slice(html.indexOf('<details id="ecosystem-status-details"'));
  assert.match(details, /\[o\.f\.firmware\]<\/strong><span>9\.60 · \[o\.f\.discovery\] · @77/);
  assert.match(details, /\[o\.f\.running\]<\/strong><span>Example Adventure · \[o\.f\.discovery\] · @77/);
  assert.match(details, /\[o\.f\.runtime\]<\/strong><span>etaHEN FTP · \[o\.f\.probe\] · @88/);
  assert.match(details, /<status online>\[o\.answers\]<\/status>/, 'a port answer is not presented as the named tool');
  assert.equal(link.parent?.id, 'ecosystem-status-details', 'Chimera Link sits under Details');
});

test('the old Live and Power routes open PS5 Status, and the texts exist in English and Dutch', () => {
  const routes = fs.readFileSync(path.join(root, 'src/renderer/navigation-routes.js'), 'utf8');
  assert.match(routes, /id: 'console\/power', view: 'console\/status'/);
  assert.match(routes, /id: 'console\/live', view: 'console\/status'/);
  for (const key of ['ready', 'attention', 'offline', 'unknown'].flatMap(state => [`o.v.${state}`, `o.v.${state}Text`, `o.v.${state}Short`]).concat(['o.connect', 'o.details', 'o.answers', 'o.noIssues', 'o.f.firmware', 'o.f.running', 'o.f.runtime', 'o.f.unknown', 'o.f.nothing', 'o.f.discovery', 'o.f.probe'])) {
    assert.ok(en[`ecosystem.${key}`], `en ${key}`);
    assert.ok(nl[`ecosystem.${key}`], `nl ${key}`);
  }
});

test('the service probe says it did not identify the tool', async () => {
  const service = fs.readFileSync(path.join(root, 'src/services/ecosystem-service.js'), 'utf8');
  assert.match(service, /host, checkedAt: Date\.now\(\),\s*services: probes\.map\(\(probe, index\) => \(\{ \.\.\.SERVICE_DEFINITIONS\[index\], \.\.\.probe, identified: false \}\)\)/);
});
