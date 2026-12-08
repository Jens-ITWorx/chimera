'use strict';

const CURATED_PAYLOAD_SOURCES = Object.freeze([
  {
    name: 'etaHEN', github_url: 'https://github.com/etaHEN/etaHEN',
    category: 'homebrew', trust: 'official', built_in: 1,
    description: 'Official etaHEN releases, including the main payload for supported PS5 systems.',
  },
  {
    name: 'PS5 Payload Manager', github_url: 'https://github.com/itsPLK/ps5-payload-manager',
    category: 'manager', trust: 'official', built_in: 1,
    description: 'Official itsPLK Payload Manager, also available through Chimera on the console.',
  },
  {
    name: 'itsPLK Kernel Exploit', github_url: 'https://github.com/itsPLK/ps5-kexp',
    category: 'kernel', trust: 'official', built_in: 1,
    description: 'Official itsPLK kernel-exploit build for its explicitly supported exploit chains.',
  },
  {
    name: 'ELF Loader', github_url: 'https://github.com/ps5-payload-dev/elfldr',
    category: 'loader', trust: 'official', built_in: 1,
    description: 'Official PS5 Payload Dev ELF loader for receiving and starting payloads.',
  },
  {
    name: 'FTP Server', github_url: 'https://github.com/ps5-payload-dev/ftpsrv',
    category: 'network', trust: 'official', built_in: 1,
    description: 'Official FTP server payload for PS4 and PS5.',
  },
  {
    name: 'GDB Server', github_url: 'https://github.com/ps5-payload-dev/gdbsrv',
    category: 'debug', trust: 'official', built_in: 1,
    description: 'Official GDB server payload for console debugging.',
  },
  {
    name: 'Kernel Log Server', github_url: 'https://github.com/ps5-payload-dev/klogsrv',
    category: 'debug', trust: 'official', built_in: 1,
    description: 'Official PS5 Payload Dev kernel log server payload.',
  },
  {
    name: 'Shell Server', github_url: 'https://github.com/ps5-payload-dev/shsrv',
    category: 'network', trust: 'official', built_in: 1,
    description: 'Official PS5 Payload Dev remote shell server payload.',
  },
  {
    name: 'Web Server', github_url: 'https://github.com/ps5-payload-dev/websrv',
    category: 'network', trust: 'official', built_in: 1,
    description: 'Official PS5 web server payload for files and homebrew services.',
  },
  {
    name: 'ShadowMountPlus', github_url: 'https://github.com/drakmor/ShadowMountPlus',
    category: 'games', trust: 'official', built_in: 1,
    description: 'Official ShadowMountPlus releases for mounted game formats and library scans.',
  },
  {
    name: 'Garlic Save Manager', github_url: 'https://github.com/earthonion/garlic-savemgr',
    category: 'saves', trust: 'official', built_in: 1,
    description: 'Official local PS5 Save Manager used by Chimera Save Vault.',
  },
  {
    name: 'System State Manager', github_url: 'https://github.com/StonedModder/PS5-SystemStateManager',
    category: 'system', trust: 'official', built_in: 1,
    description: 'Upstream System State Manager for status, reboot, rest mode and disc eject with explicit confirmations.',
  },
  {
    name: 'PS5 Linux Loader', github_url: 'https://github.com/ps5-linux/ps5-linux-loader',
    category: 'linux', trust: 'official', built_in: 1,
    description: 'Official Linux loader payloads from the ps5-linux project.',
  },
]);

function seedPayloadSources(db) {
  if (typeof db.upsertPayloadSource !== 'function') return 0;
  for (const source of CURATED_PAYLOAD_SOURCES) {
    db.upsertPayloadSource({ ...source, homepage: source.github_url, auto_update: 0 });
  }
  const activeUrls = new Set(CURATED_PAYLOAD_SOURCES.map(source => source.github_url.toLowerCase()));
  if (typeof db.listPayloadSources === 'function' && typeof db.removePayloadSource === 'function') {
    for (const source of db.listPayloadSources()) {
      if (source.built_in && !activeUrls.has(String(source.github_url).toLowerCase())) db.removePayloadSource(source.id);
    }
  }
  return CURATED_PAYLOAD_SOURCES.length;
}

module.exports = { CURATED_PAYLOAD_SOURCES, seedPayloadSources };
