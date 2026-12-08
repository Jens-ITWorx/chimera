'use strict';

const { parentPort, workerData } = require('worker_threads');
const { buildPfs } = require('../pfs/native-pfs');

try {
  const result = buildPfs({
    sourceDir: workerData.sourceDir,
    outputPath: workerData.outputPath,
    compress: true,
    isCancelled: () => false,
    onLog: message => parentPort.postMessage({ type: 'log', message }),
    onProgress: progress => parentPort.postMessage({ type: 'progress', progress }),
  });
  parentPort.postMessage({ type: 'done', result });
} catch (error) {
  parentPort.postMessage({ type: 'error', message: error.message, stack: error.stack });
}
