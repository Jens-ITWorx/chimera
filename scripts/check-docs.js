'use strict';

const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const canonical = [
  'README.md', 'CHANGELOG.md', 'UPSTREAM.md',
  'docs/TROPHY_SCOPE.md', 'docs/OPERATOR_GUIDE.md',
  'docs/UNRAID.md', 'docs/DEPLOYMENT.md', 'docs/DOCKER.md',
  'docs/OPERATIONS.md',
];
const failures = [];
const documents = new Map();
for (const relative of canonical) {
  const absolute = path.join(root, relative);
  if (!fs.existsSync(absolute)) failures.push('missing document: ' + relative);
  else documents.set(relative, fs.readFileSync(absolute, 'utf8'));
}
const links = /!?\[[^\]]*\]\(([^)]+)\)/g;
for (const [relative, contents] of documents) {
  for (const match of contents.matchAll(links)) {
    let target = match[1].trim().replace(/^<|>$/g, '');
    if (!target || target.startsWith('#') || /^(?:https?:|mailto:)/i.test(target) || target === '../../releases') continue;
    target = target.split('#', 1)[0];
    try { target = decodeURIComponent(target); }
    catch { failures.push(relative + ': invalid encoded link ' + match[1]); continue; }
    const resolved = path.resolve(path.dirname(path.join(root, relative)), target);
    if ((!resolved.startsWith(root + path.sep) && resolved !== root) || !fs.existsSync(resolved)) failures.push(relative + ': broken local link ' + target);
  }
}
// Read the explicit registry without opening a database or executing migrations.
const databaseSource = fs.readFileSync(path.join(root,'src/database.js'),'utf8');
const registryBlock = databaseSource.match(/const migrationFiles = \[([\s\S]*?)\];/);
const registeredVersions = [...String(registryBlock?.[1] || '').matchAll(/['"](\d{4})-[^'"]+\.js['"]/g)].map(match => Number(match[1]));
if (!registeredVersions.length) throw new Error('Documentation check cannot determine the registered schema version.');
const latestSchemaVersion = Math.max(...registeredVersions);
const required = [
  ['README.md','docs/OPERATOR_GUIDE.md'], ['README.md','CHANGELOG.md'],
  ['docs/OPERATOR_GUIDE.md','Engels is de standaard UI-taal'],
  ['docs/OPERATOR_GUIDE.md','npm run check:i18n'],
  ['docs/OPERATOR_GUIDE.md','schema '+latestSchemaVersion],
  ['docs/DEPLOYMENT.md','schema '+latestSchemaVersion],
  ['docs/OPERATOR_GUIDE.md','geen PSN-write-'],
  ['docs/OPERATOR_GUIDE.md','blocked_external'],
  ['docs/UNRAID.md','/games/ps4'], ['docs/UNRAID.md','/games/ps5'],
  ['docs/UNRAID.md','npm run rehearse:migrations'],
  ['docs/DEPLOYMENT.md','chimera:rollback'],
  ['UPSTREAM.md','EXT-P9-001'], ['UPSTREAM.md','EXT-P9-002'], ['UPSTREAM.md','EXT-P9-003'],
];
for (const [file, text] of required) if (!(documents.get(file) || '').includes(text)) failures.push(file + ': missing topic ' + text);
if ((documents.get('docs/DEPLOYMENT.md') || '').includes('/mnt/user/appdata/porkfolio/source')) failures.push('docs/DEPLOYMENT.md: legacy Porkfolio deployment path is forbidden');
if (!(documents.get('docs/DEPLOYMENT.md') || '').includes('/mnt/user/appdata/chimera/source')) failures.push('docs/DEPLOYMENT.md: canonical Chimera source path missing');
if (failures.length) throw new Error('Documentation check failed:\n- ' + failures.join('\n- '));
process.stdout.write('documentation coverage passed: ' + documents.size + ' canonical documents and safety topics verified.\n');
