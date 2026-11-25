// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  copyFileSync,
} from 'node:fs';
import { createPiUpgradeFixture } from '../helpers/pi-upgrade-fixture';
import { upgradeTestFactory } from '../helpers/pi-upgrade-native';
import { inspectPiStartup, activatePiUpgrade } from '../../src/main/storage/pi-upgrade-startup';
import { inspectPiUpgrade, upgradeInspectionHash } from '../../src/main/storage/pi-upgrade-inspect';
import { preparePiUpgradeReview } from '../../src/main/storage/pi-upgrade-review';
import { executePiUpgrade } from '../../src/main/storage/pi-upgrade-execute';
import {
  reviewPiInPlaceRollback,
  restorePiInPlaceUpgrade,
} from '../../src/main/storage/pi-upgrade-in-place';
import { upgradeScope } from '../../src/main/storage/pi-upgrade-files';
import { PI_HISTORY_PROOFS } from '../../src/main/storage/pi-upgrade-provenance';
import { parsePiMaintenanceCommand } from '../../src/main/storage/pi-upgrade-command';

function fixture(inPlace = false) {
  const s = createPiUpgradeFixture('legacy-only');
  s.close();
  if (inPlace) renameSync(s.legacyPath, s.targetPath);
  const roots = { userData: join(s.root, 'userData'), data: join(s.root, 'data') };
  const inspected = inspectPiUpgrade(roots, upgradeTestFactory);
  if (!inspected.ok) throw Error('inspection failed');
  const state = inspected.snapshots[inPlace ? 'piTarget' : 'piLegacy'].state;
  if (state.state !== 'readable') throw Error('source invalid');
  const base = {
    version: 1,
    verification: 'reviewed-export',
    reviewId: 'synthetic-startup-review',
    writer: 'pi-dialog',
    buildCommit: PI_HISTORY_PROOFS[1].commit,
    scopeDigest: upgradeScope(inspected.paths),
  };
  const attestations = [
    { ...base, location: 'main-settings', archiveDigest: inspected.mainFingerprint },
    { ...base, location: 'pi-database-settings', archiveDigest: state.fingerprint },
  ];
  const prepared = preparePiUpgradeReview(roots, upgradeTestFactory, attestations);
  if (!prepared.ok) throw Error(prepared.code);
  return { ...s, roots, prepared, attestations };
}
describe('startup selection and explicit activation', () => {
  it('does not require an activation receipt when a fresh profile has nothing to migrate', () => {
    const s = fixture();
    try {
      renameSync(s.legacyPath, join(s.root, 'retained-empty-candidate'));
      const main = upgradeTestFactory(join(s.roots.data, 'urchin.db'), false);
      try {
        main.prepare('DELETE FROM settings WHERE key LIKE ?').run('settings:ai.%');
      } finally {
        main.close();
      }
      const reviewed = preparePiUpgradeReview(s.roots, upgradeTestFactory, []);
      if (!reviewed.ok) throw Error(reviewed.code);
      expect(reviewed.decision).toBe('no-op');
      expect(reviewed.activationRequired).toBe(false);
    } finally {
      s.cleanup();
    }
  });
  it.each(['legacy', 'activated'] as const)(
    'allows a large valid %s database without migration content limits',
    async (mode) => {
      const s = fixture();
      try {
        if (mode === 'activated') {
          await executePiUpgrade(s.roots, upgradeTestFactory, {
            maintenance: 'offline',
            ownershipEvidence: s.prepared.ownershipEvidence,
          });
          activatePiUpgrade(s.roots, upgradeTestFactory);
        }
        const db = upgradeTestFactory(mode === 'legacy' ? s.legacyPath : s.targetPath, false);
        try {
          db.prepare('UPDATE conversation_messages SET content=?').run(
            'x'.repeat(4 * 1024 * 1024 + 1),
          );
        } finally {
          db.close();
        }
        expect(inspectPiStartup(s.roots, upgradeTestFactory).code).toBe(
          mode === 'legacy' ? 'startup-legacy-preserved' : 'startup-activated',
        );
      } finally {
        s.cleanup();
      }
    },
  );
  it('preserves a legacy database without creating a target, journal or activation', () => {
    const s = fixture();
    try {
      const before = readFileSync(s.legacyPath);
      expect(inspectPiStartup(s.roots, upgradeTestFactory)).toEqual({
        status: 'ready',
        code: 'startup-legacy-preserved',
        slot: 'piLegacy',
      });
      expect(readFileSync(s.legacyPath)).toEqual(before);
      expect(existsSync(s.targetPath)).toBe(false);
      expect(existsSync(join(s.roots.userData, 'pi', '.cut01'))).toBe(false);
    } finally {
      s.cleanup();
    }
  });
  it('selects a fresh canonical path without writing a database', () => {
    const s = fixture();
    try {
      renameSync(s.legacyPath, join(s.root, 'retained-archive'));
      expect(inspectPiStartup(s.roots, upgradeTestFactory)).toEqual({
        status: 'ready',
        code: 'startup-fresh',
        slot: 'piTarget',
      });
      expect(existsSync(s.targetPath)).toBe(false);
    } finally {
      s.cleanup();
    }
  });
  it('accepts an existing canonical database with no legacy source or upgrade metadata', () => {
    const s = fixture(true);
    try {
      expect(inspectPiStartup(s.roots, upgradeTestFactory).code).toBe('startup-canonical');
    } finally {
      s.cleanup();
    }
  });
  it('requires activation after database completion and continues to allow normal target edits', async () => {
    const s = fixture();
    try {
      expect(
        (
          await executePiUpgrade(s.roots, upgradeTestFactory, {
            maintenance: 'offline',
            ownershipEvidence: s.prepared.ownershipEvidence,
          })
        ).status,
      ).toBe('completed');
      expect(inspectPiStartup(s.roots, upgradeTestFactory).code).toBe(
        'startup-activation-required',
      );
      expect(activatePiUpgrade(s.roots, upgradeTestFactory).status).toBe('completed');
      expect(activatePiUpgrade(s.roots, upgradeTestFactory).status).toBe('no-op');
      expect(inspectPiStartup(s.roots, upgradeTestFactory).code).toBe('startup-activated');
      const db = upgradeTestFactory(s.targetPath, false);
      try {
        db.prepare('UPDATE settings SET value=? WHERE key=?').run(
          '"new-user-model"',
          'settings:pi.model',
        );
      } finally {
        db.close();
      }
      expect(inspectPiStartup(s.roots, upgradeTestFactory).code).toBe('startup-activated');
    } finally {
      s.cleanup();
    }
  });
  it.each(['source-change', 'target-change', 'receipt-change'] as const)(
    'blocks %s without overwriting the archive',
    async (change) => {
      const s = fixture();
      try {
        await executePiUpgrade(s.roots, upgradeTestFactory, {
          maintenance: 'offline',
          ownershipEvidence: s.prepared.ownershipEvidence,
        });
        if (change === 'target-change') {
          const db = upgradeTestFactory(s.targetPath, false);
          try {
            db.prepare('UPDATE settings SET value=? WHERE key=?').run(
              '"changed"',
              'settings:pi.model',
            );
          } finally {
            db.close();
          }
          expect(activatePiUpgrade(s.roots, upgradeTestFactory).status).toBe('blocked');
        } else {
          activatePiUpgrade(s.roots, upgradeTestFactory);
          if (change === 'source-change') {
            const db = upgradeTestFactory(s.legacyPath, false);
            try {
              db.prepare('UPDATE settings SET value=? WHERE key=?').run(
                '"changed"',
                'settings:pi.model',
              );
            } finally {
              db.close();
            }
          } else
            writeFileSync(join(s.roots.userData, 'pi', '.cut01', 'activation.json'), '{invalid');
        }
        expect(inspectPiStartup(s.roots, upgradeTestFactory).status).toBe('blocked');
      } finally {
        s.cleanup();
      }
    },
  );
  it('blocks an incomplete upgrade and permits a verified original after explicit in-place rollback', async () => {
    const s = fixture(true);
    try {
      await executePiUpgrade(s.roots, upgradeTestFactory, {
        maintenance: 'offline',
        ownershipEvidence: s.prepared.ownershipEvidence,
        afterPhase: (phase) => {
          if (phase === 'prepared') throw Error('synthetic interruption');
        },
      });
      expect(inspectPiStartup(s.roots, upgradeTestFactory).code).toBe(
        'startup-maintenance-incomplete',
      );
      await executePiUpgrade(s.roots, upgradeTestFactory, {
        maintenance: 'offline',
        ownershipEvidence: s.prepared.ownershipEvidence,
      });
      activatePiUpgrade(s.roots, upgradeTestFactory);
      const review = reviewPiInPlaceRollback(s.roots, upgradeTestFactory);
      if (!review.ok) throw Error('rollback unavailable');
      await restorePiInPlaceUpgrade(s.roots, upgradeTestFactory, {
        maintenance: 'offline',
        expectedReviewHash: review.reviewHash,
      });
      expect(inspectPiStartup(s.roots, upgradeTestFactory).code).toBe('startup-rolled-back');
    } finally {
      s.cleanup();
    }
  });
  it('rejects an unreviewed target alongside a legacy database', () => {
    const s = fixture();
    try {
      copyFileSync(s.legacyPath, s.targetPath);
      expect(inspectPiStartup(s.roots, upgradeTestFactory).status).toBe('blocked');
    } finally {
      s.cleanup();
    }
  });
  it('blocks a residual coordination gate instead of stealing it', () => {
    const s = fixture();
    try {
      const dir = join(s.roots.userData, 'pi', '.cut01');
      mkdirSync(dir);
      writeFileSync(join(dir, 'gate.json'), 'retained');
      expect(inspectPiStartup(s.roots, upgradeTestFactory).code).toBe(
        'startup-maintenance-lock-present',
      );
      expect(readFileSync(join(dir, 'gate.json'), 'utf8')).toBe('retained');
    } finally {
      s.cleanup();
    }
  });
  it('compares the reviewed snapshot inside the shared execution lock', async () => {
    const s = fixture();
    try {
      const db = upgradeTestFactory(s.legacyPath, false);
      try {
        db.prepare('UPDATE conversations SET updated_at=?').run(4);
      } finally {
        db.close();
      }
      expect(
        (
          await executePiUpgrade(s.roots, upgradeTestFactory, {
            maintenance: 'offline',
            ownershipEvidence: s.prepared.ownershipEvidence,
            expectedInspectionHash: s.prepared.inspectionHash,
          })
        ).code,
      ).toBe('reviewed-inspection-changed');
      expect(existsSync(s.targetPath)).toBe(false);
    } finally {
      s.cleanup();
    }
  });
  it('requires independent database provenance and retains unsupported ancillary artifacts', () => {
    const s = fixture();
    try {
      expect(preparePiUpgradeReview(s.roots, upgradeTestFactory, [s.attestations[0]!]).ok).toBe(
        false,
      );
      const old = join(s.roots.userData, 'data');
      mkdirSync(old);
      renameSync(s.legacyPath, join(old, 'ai.db'));
      mkdirSync(join(old, 'providers'));
      writeFileSync(join(old, 'providers', 'unadapted.db'), 'retained');
      expect(preparePiUpgradeReview(s.roots, upgradeTestFactory, s.attestations)).toEqual({
        ok: false,
        code: 'legacy-provider-artifacts-require-adapter',
      });
      expect(readFileSync(join(old, 'providers', 'unadapted.db'), 'utf8')).toBe('retained');
    } finally {
      s.cleanup();
    }
  });
  it('reconstructs a resumable review from the original snapshot after an interrupted commit', async () => {
    const s = fixture(true);
    try {
      await executePiUpgrade(s.roots, upgradeTestFactory, {
        maintenance: 'offline',
        ownershipEvidence: s.prepared.ownershipEvidence,
        afterPhase: (phase) => {
          if (phase === 'committed') throw Error('synthetic interruption');
        },
      });
      const fresh = preparePiUpgradeReview(s.roots, upgradeTestFactory, s.attestations);
      if (!fresh.ok) throw Error(fresh.code);
      expect(fresh.decision).toBe('migrate');
      expect(
        (
          await executePiUpgrade(s.roots, upgradeTestFactory, {
            maintenance: 'offline',
            ownershipEvidence: fresh.ownershipEvidence,
            expectedInspectionHash: fresh.inspectionHash,
          })
        ).status,
      ).toBe('completed');
      const final = inspectPiUpgrade(s.roots, upgradeTestFactory);
      if (!final.ok) throw Error('inspection failed');
      expect(upgradeInspectionHash(final)).not.toBe(fresh.inspectionHash);
    } finally {
      s.cleanup();
    }
  });
});
describe('explicit maintenance command parsing', () => {
  it('does not treat ordinary startup as maintenance', () =>
    expect(parsePiMaintenanceCommand(['.'])).toBeUndefined());
  it.each([
    ['--pi-maintenance'],
    ['--pi-maintenance=unknown'],
    ['--pi-maintenance=review', '--pi-maintenance=apply'],
  ])('rejects ambiguous or incomplete arguments %j', (...args: string[]) =>
    expect(parsePiMaintenanceCommand(args)?.mode).toBe('invalid'),
  );
});
