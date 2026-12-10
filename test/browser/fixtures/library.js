'use strict';

const titleId = 'PPSA22002';
const libraryTitle = 'Atlas of Echoes';

function seedLibrary(db) {
  db.runMutatingSqlWithParams(`INSERT INTO titles (platform, title_id, name, sort_name, metadata_source)
    VALUES ('ps5', @titleId, @name, @name, 'fixture')`, { titleId, name: libraryTitle });
}

module.exports = { libraryTitle, seedLibrary };
