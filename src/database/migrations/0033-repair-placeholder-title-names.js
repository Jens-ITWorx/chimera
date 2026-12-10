'use strict';
// 2026-12-10 live: South Park (CUSA04696) and Call of Duty MW2 Remastered (CUSA07904) were named
// "Patch Installer" — what the PS5 shows for a patch installed before its base game — and were therefore
// hidden as a utility app. Give titles named "Patch Installer" the real name from their package, when
// there is one. Titles without a real name keep the placeholder.
module.exports = {
  version: 33,
  description: 'Replace "Patch Installer" placeholder names with the package title',
  up(db) {
    const realTitle = `TRIM(COALESCE(g.title,'')) <> '' AND UPPER(TRIM(g.title)) <> UPPER(g.game_id) AND LOWER(TRIM(g.title)) <> 'patch installer'`;
    db.run(`UPDATE games SET prospero_name=title
      WHERE LOWER(TRIM(COALESCE(prospero_name,''))) = 'patch installer'
        AND game_id IN (SELECT g.game_id FROM games g WHERE ${realTitle})`);
    db.run(`UPDATE titles SET
        name=(SELECT g.title FROM games g WHERE UPPER(g.game_id)=UPPER(titles.title_id) AND ${realTitle}),
        sort_name=(SELECT g.title FROM games g WHERE UPPER(g.game_id)=UPPER(titles.title_id) AND ${realTitle}),
        updated_at=datetime('now')
      WHERE LOWER(TRIM(COALESCE(name,''))) = 'patch installer'
        AND EXISTS (SELECT 1 FROM games g WHERE UPPER(g.game_id)=UPPER(titles.title_id) AND ${realTitle})`);
  },
};
