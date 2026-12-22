/**
 * Ordered settings migrations. Each entry upgrades a settings object from
 * `from` to `to`. Version 0 means "unversioned" (pre-schema files).
 * Append new migrations; never edit released ones.
 * @type {ReadonlyArray<{ from: number, to: number, migrate: (input: Record<string, any>) => Record<string, any> }>}
 */
export const SETTINGS_MIGRATIONS = Object.freeze([
  {
    from: 0,
    to: 1,
    migrate: (input) => ({
      schemaVersion: 1,
      lastRootDir: typeof input.lastRootDir === 'string' ? input.lastRootDir : null,
      blenderPathOverride: typeof input.blenderPathOverride === 'string' ? input.blenderPathOverride : null,
      ui: { treePaneWidth: input.ui?.treePaneWidth ?? input.treePaneWidth },
      window: input.window ?? null
    })
  }
]);

export const CURRENT_SETTINGS_VERSION = 1;

/**
 * Runs migrations until `CURRENT_SETTINGS_VERSION` is reached.
 * @param {Record<string, any>} input
 * @param {typeof SETTINGS_MIGRATIONS} [migrations]
 * @param {number} [targetVersion]
 * @returns {{ settings: Record<string, any>, migrated: boolean }}
 */
export function migrateSettings(input, migrations = SETTINGS_MIGRATIONS, targetVersion = CURRENT_SETTINGS_VERSION) {
  let settings = input;
  let version = Number.isInteger(settings.schemaVersion) ? settings.schemaVersion : 0;
  if (version > targetVersion) throw new Error(`Settings schema ${version} is newer than supported ${targetVersion}`);
  let migrated = false;
  while (version < targetVersion) {
    const step = migrations.find((entry) => entry.from === version);
    if (!step) throw new Error(`No settings migration from version ${version}`);
    settings = step.migrate(settings);
    version = step.to;
    migrated = true;
  }
  return { settings, migrated };
}
