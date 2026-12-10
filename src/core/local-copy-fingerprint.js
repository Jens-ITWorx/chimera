'use strict';
const { createHash } = require('node:crypto');
const { lstat, readdir } = require('node:fs/promises');
const path = require('node:path');

// Use inventory and filesystem metadata as a change detector without reading file contents.
// Filesystems with coarse timestamps or unusual stat semantics still need full hash verification.
async function observeLocalCopy(fullPath) {
  const digest = createHash('sha256');
  let sizeBytes = 0;
  let fileCount = 0;
  let changedAt = 0;
  let rootIdentity = null;
  const pending = [''];
  try {
    for (let index = 0; index < pending.length;) {
      const batch = pending.slice(index, index + 16);
      index += batch.length;
      const states = await Promise.all(batch.map(async (relative) => {
        const file = path.join(fullPath, relative);
        const stat = await lstat(file);
        const children = stat.isDirectory() ? (await readdir(file)).sort() : [];
        return { relative, stat, children };
      }));
      for (const { relative, stat, children } of states) {
        const isFile = stat.isFile();
        const isRootDirectory = !relative && stat.isDirectory();
        if (!relative) rootIdentity = { device: stat.dev, inode: stat.ino };
        // Moving a verified folder into place changes its root directory timestamps.
        // The same directory identity and its full set of child paths still bind the proof.
        digest.update(JSON.stringify([relative.split(path.sep).join('/'), stat.mode, stat.ino, stat.dev,
          isFile ? stat.size : 0, ...(isRootDirectory ? [] : [stat.mtimeMs, stat.ctimeMs])]));
        if (isFile) {
          sizeBytes += stat.size;
          fileCount += 1;
        }
        changedAt = Math.max(changedAt, stat.mtimeMs, stat.ctimeMs);
        for (const child of children) pending.push(path.join(relative, child));
      }
    }
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EIO', 'ESTALE'].includes(error.code)) return null;
    throw error;
  }
  return { contentFingerprint: digest.digest('hex'), sizeBytes, fileCount, changedAt, rootIdentity };
}

module.exports = { observeLocalCopy };
