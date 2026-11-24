// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { existsSync, copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPiUpgradeFixture } from '../helpers/pi-upgrade-fixture';

const { DatabaseSync } = createRequire(import.meta.url)(
  'node:sqlite',
) as typeof import('node:sqlite');

describe('CUT-A upgrade samples (not migration acceptance)', () => {
  it.each(['legacy-only', 'conflict', 'unknown', 'malformed-value'] as const)(
    '%s preserves synthetic legacy identity, schema and pending WAL',
    (scenario) => {
      const sample = createPiUpgradeFixture(scenario);
      try {
        expect(sample.legacy.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
        expect(
          sample.legacy.prepare('SELECT content FROM conversation_messages').get()?.content,
        ).toBe('synthetic migration canary');
        expect(sample.legacy.prepare('SELECT version FROM schema_migrations').all()).toHaveLength(
          1,
        );
        expect(
          sample.legacy.prepare('SELECT value FROM settings WHERE key=?').get('settings:pi.model')
            ?.value,
        ).toBe(JSON.stringify('fixture-existing-model'));
        expect(
          sample.main.prepare('SELECT value FROM settings WHERE key=?').get('settings:ai.model')
            ?.value,
        ).toBe(JSON.stringify('fixture-legacy-model'));
        expect(existsSync(sample.legacyPath + '-wal')).toBe(true);
        expect(existsSync(sample.targetPath)).toBe(scenario === 'conflict');
        if (scenario === 'conflict') {
          const target = new DatabaseSync(sample.targetPath);
          try {
            expect(
              target.prepare('SELECT value FROM settings WHERE key=?').get('settings:pi.model')
                ?.value,
            ).toBe(JSON.stringify('fixture-target-model'));
          } finally {
            target.close();
          }
        }
        if (scenario === 'unknown') {
          expect(
            sample.main.prepare('SELECT value FROM settings WHERE key=?').get('settings:ai.unowned')
              ?.value,
          ).toBe(JSON.stringify({ canary: 'preserve' }));
        }
        if (scenario === 'malformed-value') {
          expect(
            sample.main.prepare('SELECT value FROM settings WHERE key=?').get('settings:ai.corrupt')
              ?.value,
          ).toBe('{invalid-json');
        }
      } finally {
        sample.cleanup();
      }
      expect(existsSync(sample.root)).toBe(false);
    },
  );

  it('demonstrates why copying only the main SQLite file loses an uncheckpointed canary', () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      const copyPath = join(sample.root, 'unsafe-main-only.db');
      copyFileSync(sample.legacyPath, copyPath);
      const copy = new DatabaseSync(copyPath);
      try {
        expect(() => copy.prepare('SELECT content FROM conversation_messages').get()).toThrow();
      } finally {
        copy.close();
      }
    } finally {
      sample.cleanup();
    }
  });

  it('provides a corrupt-file sample separate from malformed settings JSON', () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      const corruptPath = join(sample.root, 'corrupt.db');
      writeFileSync(corruptPath, 'synthetic non-sqlite bytes');
      const corrupt = new DatabaseSync(corruptPath);
      try {
        expect(() => corrupt.exec('PRAGMA integrity_check')).toThrow();
      } finally {
        corrupt.close();
      }
    } finally {
      sample.cleanup();
    }
  });
});
