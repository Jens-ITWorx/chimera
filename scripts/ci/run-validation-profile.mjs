import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const profiles = new Map(Object.entries({
  full: [['run', 'verify']],
  test: [['run', 'test:server']],
  build: [['run', 'check:syntax'], ['run', 'build:shim', '--', '--check'], ['run', 'build:modal', '--', '--check'], ['run', 'build:css', '--', '--check']],
  security: [['audit', '--omit=dev', '--audit-level=high']],
  lint: [['run', 'lint']],
  typecheck: [['run', 'typecheck']],
}));

export function runValidation({ profile, cwd, version, sourceSha, npm, log = console.log }) {
  const steps = profiles.get(profile);
  if (!steps) throw new Error(`Unknown validation profile: ${profile}`);
  if (version.split('.')[0] !== '24') throw new Error(`Validation requires Node 24. Found ${version}.`);
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(sourceSha)) throw new Error('The exact source Git SHA is required.');
  const config = JSON.parse(readFileSync(resolve(cwd, 'package.json'), 'utf8'));
  for (const [command, script] of steps) {
    if (command === 'run' && typeof config.scripts?.[script] !== 'string') {
      throw new Error(`Profile ${profile} requires the npm script ${script}. It is not configured.`);
    }
  }
  if (profile === 'security' && !existsSync(resolve(cwd, 'package-lock.json'))) throw new Error('Security validation requires package-lock.json.');
  const detected = npm(['--version'], { capture: true });
  const npmVersion = detected.stdout?.trim();
  if (detected.status !== 0 || npmVersion?.split('.')[0] !== '11') throw new Error(`Validation requires npm 11. Found ${npmVersion || 'unavailable'}.`);
  log(`Validation profile=${profile} source=${sourceSha} node=${version} npm=${npmVersion}`);
  for (const args of steps) {
    log(`> npm ${args.join(' ')}`);
    const result = npm(args);
    if (result.error) throw result.error;
    if (result.status !== 0) return result.status || 1;
  }
  return 0;
}

function main() {
  const cwd = process.cwd();
  const npmCli = process.env.npm_execpath;
  if (!npmCli) throw new Error('Use npm run validate:profile -- <profile>.');
  const git = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd, encoding: 'utf8' });
  const head = git.status === 0 ? git.stdout.trim() : '';
  const expected = process.env.CHIMERA_SOURCE_SHA;
  if (head && expected && head !== expected) throw new Error('Checked-out Git SHA differs from CHIMERA_SOURCE_SHA.');
  return runValidation({
    profile: process.argv[2], cwd, version: process.versions.node, sourceSha: head || expected || '',
    npm: (args, { capture = false } = {}) => spawnSync(process.execPath, [npmCli, ...args], { cwd, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit' }),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
