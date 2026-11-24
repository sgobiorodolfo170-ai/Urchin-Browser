// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import {
  runPiOfflineMaintenance,
  runPiUpgradeWorker,
} from '../../src/main/storage/pi-upgrade-maintenance';
import {
  reviewPiSecretUpgrade,
  type PiUpgradeCrypto,
} from '../../src/main/storage/pi-upgrade-secret-execute';

function fixture(script: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'urchin-maintenance-worker-')));
  const roots = { userData: join(root, 'userData'), data: join(root, 'data') };
  mkdirSync(join(roots.userData, 'pi'), { recursive: true });
  mkdirSync(roots.data);
  const entry = join(root, 'worker.mjs');
  writeFileSync(entry, script);
  const request = { action: 'execute' as const, roots, ownershipEvidence: [] };
  return {
    root,
    roots,
    entry,
    request,
    cleanup: () => {
      const actual = realpathSync(root);
      const rel = relative(realpathSync(tmpdir()), actual);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw Error('invalid cleanup');
      rmSync(actual, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
const good =
  "import {parentPort} from 'node:worker_threads';parentPort.postMessage({status:'no-op',code:'nothing-to-upgrade'});parentPort.close();";
const absentCrypto: PiUpgradeCrypto = {
  isEncryptionAvailable: () => Promise.resolve(false),
  isOsProtectionAvailable: () => Promise.resolve(false),
  encryptString: () => Promise.reject(Error('unexpected encryption')),
  decryptString: () => Promise.reject(Error('unexpected decryption')),
};
describe('real maintenance worker boundary and lifecycle', () => {
  it('accepts a result only after a successful exit', async () => {
    const s = fixture(good);
    try {
      expect(await runPiUpgradeWorker(s.entry, s.request)).toEqual({
        status: 'no-op',
        code: 'nothing-to-upgrade',
      });
    } finally {
      s.cleanup();
    }
  });
  it.each([
    [good.replace('parentPort.close();', 'process.exit(7);'), 'worker-exit-unconfirmed'],
    ["throw Error('private failure detail');", 'worker-failed'],
    [good.replace("status:'no-op'", "status:'private-invalid'"), 'invalid-worker-result'],
    [
      good.replace(
        'parentPort.close();',
        "parentPort.postMessage({status:'no-op',code:'duplicate'});setInterval(()=>{},1000);",
      ),
      'invalid-worker-result',
    ],
  ])('rejects failed or malformed worker output', async (script, code) => {
    const s = fixture(script);
    try {
      expect(await runPiUpgradeWorker(s.entry, s.request)).toEqual({ status: 'blocked', code });
    } finally {
      s.cleanup();
    }
  });
  it('terminates and observes exit on deadline', async () => {
    const s = fixture('setInterval(()=>{},1000);');
    try {
      expect(await runPiUpgradeWorker(s.entry, s.request, { timeoutMs: 50 })).toEqual({
        status: 'blocked',
        code: 'worker-timeout',
      });
    } finally {
      s.cleanup();
    }
  });
  it('terminates an aborted worker and does not expose internal errors', async () => {
    const s = fixture('setInterval(()=>{},1000);');
    try {
      const controller = new AbortController();
      const result = runPiUpgradeWorker(s.entry, s.request, { signal: controller.signal });
      controller.abort();
      expect(await result).toEqual({ status: 'blocked', code: 'worker-cancelled' });
    } finally {
      s.cleanup();
    }
  });
  it('rejects arbitrary fields and invalid timeout before starting a worker', async () => {
    const s = fixture(good);
    try {
      expect(
        (await runPiUpgradeWorker(s.entry, { ...s.request, plaintext: 'forbidden' })).code,
      ).toBe('invalid-worker-request');
      expect((await runPiUpgradeWorker(s.entry, s.request, { timeoutMs: 0 })).code).toBe(
        'invalid-worker-request',
      );
    } finally {
      s.cleanup();
    }
  });
  it('pauses writes before preflight and finishes the lease after both operations', async () => {
    const s = fixture(good);
    try {
      const events: string[] = [];
      const review = await reviewPiSecretUpgrade(s.roots, absentCrypto, undefined);
      if (!review.ok) throw Error('review failed');
      const result = await runPiOfflineMaintenance({
        workerFile: s.entry,
        request: s.request,
        credentials: {
          crypto: absentCrypto,
          attestation: undefined,
          expectedReviewHash: review.reviewHash,
        },
        lifecycle: {
          pauseWrites: () => {
            events.push('paused');
            return Promise.resolve({
              finish: (outcome) => {
                events.push(outcome.code);
                return Promise.resolve();
              },
            });
          },
        },
      });
      expect(result.code).toBe('offline-database-and-credentials-ready');
      expect(events).toEqual(['paused', 'offline-database-and-credentials-ready']);
    } finally {
      s.cleanup();
    }
  });
  it('does not start the database worker when credential preflight changed', async () => {
    const s = fixture(
      "import {writeFileSync} from 'node:fs';import {workerData} from 'node:worker_threads';writeFileSync(workerData.roots.data+'/unexpected','bad');",
    );
    try {
      const finished: string[] = [];
      const result = await runPiOfflineMaintenance({
        workerFile: s.entry,
        request: s.request,
        credentials: {
          crypto: absentCrypto,
          attestation: undefined,
          expectedReviewHash: '0'.repeat(64),
        },
        lifecycle: {
          pauseWrites: () =>
            Promise.resolve({
              finish: (r) => {
                finished.push(r.code);
                return Promise.resolve();
              },
            }),
        },
      });
      expect(result.code).toBe('credential-preflight-blocked');
      expect(existsSync(join(s.roots.data, 'unexpected'))).toBe(false);
      expect(finished).toEqual(['credential-preflight-blocked']);
    } finally {
      s.cleanup();
    }
  });
});
