'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function createShadps4LaunchAdapterService({ settings, allowedRoots, library, now = () => Date.now() } = {}) {
  function roots() {
    const configured = typeof allowedRoots === 'function' ? allowedRoots() : allowedRoots;
    return [...new Set((Array.isArray(configured) ? configured : []).map(value => path.resolve(String(value))))].flatMap(root => {
      try {
        const real = fs.realpathSync(root);
        return fs.statSync(real).isDirectory() ? [{ id: crypto.createHash('sha256').update(real).digest('hex').slice(0, 16), path: real, label: path.basename(real) || real }] : [];
      } catch (_) { return []; }
    });
  }

  function executable() {
    const config = settings?.get?.('shadps4.executable', null);
    if (!config) return null;
    const root = roots().find(item => item.id === config.rootId);
    if (!root) return null;
    const candidate = path.resolve(root.path, String(config.relativePath || ''));
    const relation = path.relative(root.path, candidate);
    if (!relation || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) return null;
    try {
      const stat = fs.lstatSync(candidate);
      if (stat.isSymbolicLink() || !stat.isFile()) return null;
      return { ...config, path: fs.realpathSync(candidate), rootLabel: root.label };
    } catch (_) { return null; }
  }

  function configure(input = {}) {
    const root = roots().find(item => item.id === String(input.rootId || ''));
    if (!root) throw new Error('Select an available semantic executable root');
    const relativePath = String(input.relativePath || '').trim();
    if (!relativePath || path.isAbsolute(relativePath)) throw new Error('A root-relative shadPS4 executable is required');
    const candidate = path.resolve(root.path, relativePath);
    const relation = path.relative(root.path, candidate);
    if (!relation || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) throw new Error('Executable escapes the selected semantic root');
    const stat = fs.lstatSync(candidate);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Configured shadPS4 executable must be a regular file without symlinks');
    if (process.platform === 'win32' && path.extname(candidate).toLowerCase() !== '.exe') throw new Error('Windows shadPS4 launch requires an .exe');
    const config = { rootId: root.id, relativePath: relation, configuredAt: new Date(now()).toISOString() };
    settings?.set?.('shadps4.executable', config);
    return { configured: true, rootLabel: root.label, executableLabel: path.basename(candidate) };
  }

  function probe() {
    const configured = executable();
    return {
      available: Boolean(configured),
      executableLabel: configured ? path.basename(configured.path) : null,
      rootLabel: configured?.rootLabel || null,
      shell: false,
      arbitraryArguments: false,
      consoleMutation: false,
      contractSource: 'https://github.com/shadps4-emu/shadPS4',
    };
  }

  function plan(input = {}) {
    const configured = executable();
    if (!configured) throw new Error('Configure a reviewed shadPS4 executable first');
    const item = library.resolveItem(String(input.itemId || ''));
    if (!item) throw new Error('Selected indexed shadPS4 item is unavailable');
    const token = crypto.randomBytes(24).toString('hex');
    const plan = { token, itemId: item.id, itemLabel: item.name, executableLabel: path.basename(configured.path), expiresAt: now() + 5 * 60 * 1000, confirmation: 'START SHADPS4' };
    settings?.set?.('shadps4.launchPlan', plan);
    return plan;
  }

  function launch(input = {}) {
    const configured = executable();
    const planRecord = settings?.get?.('shadps4.launchPlan', null);
    if (!configured || !planRecord || planRecord.token !== String(input.token || '') || planRecord.expiresAt < now()) throw new Error('Launch plan is missing or expired');
    if (String(input.confirmation || '') !== planRecord.confirmation) throw new Error('Exact launch confirmation does not match');
    const item = library.resolveItem(planRecord.itemId);
    if (!item) throw new Error('Indexed shadPS4 item is no longer available');
    settings?.set?.('shadps4.launchPlan', null);
    return new Promise((resolve, reject) => {
      const child = spawn(configured.path, [item.absolutePath], { cwd: path.dirname(configured.path), detached: true, shell: false, windowsHide: true, stdio: 'ignore' });
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        if (error) return reject(new Error(`shadPS4 could not start: ${String(error.message || error)}`));
        child.unref();
        resolve({ started: true, pid: child.pid, itemId: item.id, launchedAt: new Date(now()).toISOString(), consoleMutation: false, shell: false });
      };
      child.once('error', finish);
      child.once('spawn', () => finish(null));
    });
  }

  return Object.freeze({ roots: () => ({ roots: roots().map(({ id, label }) => ({ id, label })) }), configure, probe, plan, launch });
}

module.exports = { createShadps4LaunchAdapterService };
