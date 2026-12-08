'use strict';

const path = require('node:path');
const { createImportedTrophyDefinitionService } = require('../services/imported-trophy-definition-service');
const {
  createSqliteTrophyProgressionPlanRepository,
  createTrophyProgressionPlanner,
} = require('../services/trophy-progression-planner-service');

module.exports = function registerTrophyProgression(ipcMain, { app, db }) {
  const catalogs = createImportedTrophyDefinitionService({ root: path.join(app.getPath('userData'), 'trophy-definitions') });
  const service = createTrophyProgressionPlanner({
    repository: createSqliteTrophyProgressionPlanRepository({ db }),
    catalogProvider: catalogs,
  });
  ipcMain.handle('trophy:imported-catalog:list', () => catalogs.list());
  ipcMain.handle('trophy:imported-catalog:import', (_event, input) => catalogs.importPackage(input?.package));
  ipcMain.handle('trophy:progression:status', () => service.status());
  ipcMain.handle('trophy:progression:catalogs', () => catalogs.list());
  ipcMain.handle('trophy:progression:create', (_event, input) => service.create(input || {}));
  ipcMain.handle('trophy:progression:plans', (_event, input) => service.list(input || {}));
  ipcMain.handle('trophy:progression:plan', (_event, input) => service.get(input || {}));
  return { service, catalogs };
};
