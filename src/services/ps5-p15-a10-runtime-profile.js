'use strict';

const path = require('node:path');
const { IDENTITY, SCHEMA, BASE_REVISION } = require('./ps5-shellui-transition-observation');

const root = path.resolve(__dirname, '..', '..');
const P15_A10_RUNTIME_PROFILE = Object.freeze({
  schema: 'chimera.p15-a10-runtime-profile.v1',
  identity: IDENTITY,
  observationSchema: SCHEMA,
  baseRevision: BASE_REVISION,
  sourceSha256: '60af3fd407afb2a92dd8c70246703af979a49c1f2cd20db718e5c5fc23586ffc',
  diffSha256: 'f1c2123fb83cb1a2b80c5bbfab5a4332d1e626c322a9689bfdbda5e6af73ba6d',
  engine: Object.freeze({
    path: path.join(root, 'assets', 'ps5-diagnostics', 'a10', 'ps5upload-engine'),
    size: 18_007_072,
    sha256: '9d71b5088e06ba93f818e7f6d61a2e3cc510300d37145da736c7f7ce3348a0b4',
  }),
  payload: Object.freeze({
    path: path.join(root, 'assets', 'ps5-diagnostics', 'a10', 'ps5upload.elf'),
    size: 1_385_080,
    sha256: '99e17c7e1bc947e2a5f0d22f9c855305e5a8c9a48031a561981c42922bc7074e',
  }),
  normalizedPayloadSha256: 'c959ce201ef597df8373a3431720664731cbbc6c9ac44c5c850b2b1851594b9d',
  planDigest: 'a32827d4145e7ab19859033c54f5627ad50f328e9596188422fcbae170039807',
});

module.exports = { P15_A10_RUNTIME_PROFILE };
