'use strict';

const { compareVersions } = require('./upstream-binding-registry-service');

function createRemotePlayIntelligenceService({ remotePlay, targetVersion = 'v1.10.0', now = () => Date.now() } = {}) {
  return {
    async snapshot() {
      const status = await Promise.resolve(remotePlay.status());
      const workers = (Array.isArray(status.workers) ? status.workers : []).map((worker) => {
        const version = worker.client?.version || worker.version || null;
        const health = worker.streamHealth || {};
        const recommendations = [];
        if (worker.client && worker.client.installed === false) recommendations.push('install-client');
        if (version && compareVersions(targetVersion, version) > 0) recommendations.push('update-client');
        if (Number(health.rttMs || 0) > 30) recommendations.push('reduce-network-latency');
        if (Number(health.packetErrors || 0) > 0) recommendations.push('inspect-packet-loss');
        if (Number(health.decoderDrops || 0) > 0) recommendations.push('inspect-decoder');
        if (health.status && !['healthy', 'ok', 'ready'].includes(String(health.status).toLowerCase())) recommendations.push('review-stream-health');
        return {
          id: worker.id,
          name: worker.name || worker.id,
          selected: worker.id === status.selectedWorkerId,
          online: worker.online !== false,
          version,
          targetVersion,
          updateState: !version ? 'unknown' : compareVersions(targetVersion, version) > 0 ? 'update-available' : 'current',
          streamHealth: health,
          recommendations: [...new Set(recommendations)],
        };
      });
      const recommendations = workers.length ? [] : ['pair-worker'];
      return {
        generatedAt: new Date(now()).toISOString(),
        configuredHost: status.configuredHost || null,
        selectedWorkerId: status.selectedWorkerId || null,
        workers,
        counts: {
          total: workers.length,
          online: workers.filter((worker) => worker.online).length,
          updates: workers.filter((worker) => worker.updateState === 'update-available').length,
          degraded: workers.filter((worker) => worker.recommendations.length > 0).length,
        },
        recommendations,
        readOnly: true,
      };
    },
  };
}

module.exports = { createRemotePlayIntelligenceService };
