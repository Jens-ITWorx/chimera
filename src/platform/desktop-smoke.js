'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function configureDesktopSmoke(app, session, { argv = process.argv, env = process.env } = {}) {
  const flag = '--chimera-smoke-profile=';
  const argument = argv.find(value => value.startsWith(flag));
  if (!argument || env.NODE_ENV !== 'test') return null;
  const profile = fs.realpathSync(argument.slice(flag.length));
  if (path.relative(fs.realpathSync(os.tmpdir()), path.dirname(profile)) !== '' || !path.basename(profile).startsWith('chimera-desktop-smoke-')) {
    throw new Error('The desktop fixture requires a dedicated temporary profile.');
  }
  app.setPath('userData', profile);
  app.commandLine.appendSwitch('disable-background-networking');
  const deny = () => { throw new Error('Network is disabled in the desktop smoke fixture.'); };
  require('node:net').Socket.prototype.connect = deny;
  require('node:dgram').createSocket = deny;
  app.once('ready', () => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_details, callback) => callback({ cancel: true }));
  });
  return Object.freeze({
    isConnected: () => false, hasCredentials: () => false, connectionIdentity: () => null, connectionRevision: () => 0,
    connect: async () => deny(), disconnect: async () => {}, setFileLogger() {}, setOffline() {},
  });
}

module.exports = { configureDesktopSmoke };
