'use strict';

const fs = require('node:fs');
const path = require('node:path');
const files = fs.promises;

// Stage on the destination volume. Publishing a hard link is atomic and refuses an
// existing target. Refuse volumes that cannot publish the staged file atomically.
async function withOutputFile(destination, produce) {
  const parent = await files.realpath(path.dirname(destination));
  const target = path.join(parent, path.basename(destination));
  const directory = await files.mkdtemp(path.join(parent, '.chimera-output-'));
  const staged = path.join(directory, path.basename(target));
  const probe = path.join(directory, 'publication-check');
  const probeLink = path.join(probe, 'link');
  const probeSource = path.join(probe, 'source');
  let published = false;
  let retained = false;
  try {
    await files.mkdir(probe);
    await files.writeFile(probeSource, '', { flag: 'wx' });
    try {
      await files.link(probeSource, probeLink);
    } catch (error) {
      if (!['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV'].includes(error.code)) throw error;
      throw Object.assign(new Error('Choose an output volume that supports safe publication with hard links.', { cause: error }), { code: 'OUTPUT_ATOMIC_UNSUPPORTED' });
    }
    await files.rm(probe, { recursive: true });
    await produce(staged);
    const stat = await files.lstat(staged);
    if (!stat.isFile() || !stat.size) throw new Error('Output must be a regular, non-empty file.');
    await files.link(staged, target);
    published = true;
  } catch (error) {
    retained = error?.retainStaging === true;
    throw error;
  } finally {
    try {
      if (!retained) await files.rm(directory, { recursive: true });
    } catch (error) {
      console.warn('Chimera output staging cleanup failed', { code: error.code, published });
    }
  }
}

function copyOutputFile(source, target) {
  return withOutputFile(target, staged => files.copyFile(source, staged, fs.constants.COPYFILE_EXCL));
}

module.exports = { copyOutputFile, withOutputFile };
