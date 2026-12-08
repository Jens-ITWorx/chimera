'use strict';

module.exports = {
  version: 10,
  description: 'Create immutable versioned install recipes and structured steps',
  up(db) {
    db.run(`
      CREATE TABLE IF NOT EXISTS install_recipes (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        package_set_id     INTEGER NOT NULL,
        recipe_key         TEXT    NOT NULL,
        version            INTEGER NOT NULL CHECK (version > 0),
        schema_version     INTEGER NOT NULL DEFAULT 1 CHECK (schema_version = 1),
        label              TEXT    NOT NULL DEFAULT '',
        notes              TEXT    NOT NULL DEFAULT '',
        state              TEXT    NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'frozen', 'retired')),
        recipe_sha256      TEXT    NOT NULL CHECK (length(recipe_sha256) = 64),
        recipe_json        TEXT    NOT NULL,
        validation_json    TEXT    NOT NULL DEFAULT '{}',
        created_at         INTEGER NOT NULL,
        FOREIGN KEY (package_set_id) REFERENCES package_sets(id) ON DELETE CASCADE,
        UNIQUE (package_set_id, recipe_key, version)
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_install_recipes_set_key_version ON install_recipes(package_set_id, recipe_key, version DESC)');
    db.run(`
      CREATE TABLE IF NOT EXISTS install_recipe_steps (
        id                        INTEGER PRIMARY KEY AUTOINCREMENT,
        recipe_id                 INTEGER NOT NULL,
        step_key                  TEXT    NOT NULL,
        component_key             TEXT    NOT NULL,
        action                    TEXT    NOT NULL,
        required                  INTEGER NOT NULL CHECK (required IN (0, 1)),
        order_index               INTEGER NOT NULL CHECK (order_index > 0),
        depends_on_json           TEXT    NOT NULL DEFAULT '[]',
        destination_caps_json     TEXT    NOT NULL DEFAULT '[]',
        FOREIGN KEY (recipe_id) REFERENCES install_recipes(id) ON DELETE CASCADE,
        UNIQUE (recipe_id, step_key),
        UNIQUE (recipe_id, component_key),
        UNIQUE (recipe_id, order_index)
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_install_recipe_steps_recipe_order ON install_recipe_steps(recipe_id, order_index)');
  },
};
