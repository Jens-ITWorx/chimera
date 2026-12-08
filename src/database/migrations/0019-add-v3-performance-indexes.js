'use strict';

module.exports = {
  version: 19,
  description: 'Add bounded v3 listing and trophy history indexes',
  id: '0019-add-v3-performance-indexes',
  up(db) {
    db.run("CREATE INDEX IF NOT EXISTS idx_titles_listing_sort ON titles(COALESCE(NULLIF(sort_name,''),NULLIF(name,''),title_id) COLLATE NOCASE, id)");
    db.run("CREATE INDEX IF NOT EXISTS idx_titles_platform_sort ON titles(platform, COALESCE(NULLIF(sort_name,''),NULLIF(name,''),title_id) COLLATE NOCASE, id)");
    db.run('CREATE INDEX IF NOT EXISTS idx_local_copies_title_state_id ON local_copies(title_id, availability_state, id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_console_installs_title_state_id ON console_installs(title_id, install_state, id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_trophy_psn_fetched_id ON trophy_psn_snapshots(fetched_at DESC, id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_trophy_local_observed_id ON trophy_local_snapshots(observed_at DESC, id)');
  },
};