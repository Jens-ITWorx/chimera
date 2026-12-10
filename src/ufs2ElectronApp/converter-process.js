'use strict';

const { spawn } = require('node:child_process');

function runConverter(command, args, { signal, onData, onCancel, ...options } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Cancelled'));
    const child = spawn(command, args, { ...options, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '', failure;
    const receive = data => {
      const text = data.toString();
      tail = (tail + text).slice(-600);
      onData?.(text);
    };
    const cancel = () => {
      try {
        if (onCancel) onCancel();
        else child.kill();
      } catch (error) {
        failure = error;
      }
    };
    signal?.addEventListener('abort', cancel, { once: true });
    child.stdout.on('data', receive);
    child.stderr.on('data', receive);
    child.once('error', error => { failure = error; });
    // Close follows process exit and the end of both output streams. Until then the job
    // owns its workspace and the queue must not advance.
    child.once('close', (code, exitSignal) => {
      signal?.removeEventListener('abort', cancel);
      if (failure) return reject(failure);
      if (signal?.aborted) return reject(new Error('Cancelled'));
      if (code !== 0) return reject(new Error(`${command} exited ${exitSignal || code}: ${tail}`));
      resolve();
    });
  });
}

module.exports = { runConverter };
