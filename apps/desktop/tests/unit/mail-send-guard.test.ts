// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { FileMailSendGuard } from '../../src/main/mail/send-guard';
describe('mail send guard outside database snapshots', () => {
  it('quarantines send initialization failure without breaking other application startup', () => {
    const root = mkdtempSync(join(tmpdir(), 'mail-send-guard-'));
    try {
      writeFileSync(join(root, 'mail-collaboration'), 'blocked');
      const guard = new FileMailSendGuard(root, () => true);
      const draftId = randomUUID();
      expect(guard.canSubmit(draftId)).toBe(false);
      expect(() =>
        guard.reserve({ draftId, operationId: randomUUID(), requestHash: 'a'.repeat(64) }),
      ).toThrow('OUTCOME_UNKNOWN');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('survives reopening and rejects a different operation for the same restored draft', () => {
    const root = mkdtempSync(join(tmpdir(), 'mail-send-guard-'));
    try {
      const record = {
        draftId: randomUUID(),
        operationId: randomUUID(),
        requestHash: 'a'.repeat(64),
      };
      new FileMailSendGuard(root, () => true).reserve(record);
      const reopened = new FileMailSendGuard(root, () => false);
      expect(() => reopened.reserve({ ...record, operationId: randomUUID() })).toThrow(
        'OUTCOME_UNKNOWN',
      );
      expect(() => reopened.reserve(record)).toThrow('OUTCOME_UNKNOWN');
      expect(
        readFileSync(join(root, 'mail-collaboration', 'send-ledger.jsonl'), 'utf8'),
      ).not.toContain('@');
      reopened.reserve({ ...record, draftId: randomUUID(), operationId: randomUUID() });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it.each(['missing', 'truncated', 'corrupt', 'stale-lock'] as const)(
    'blocks sending when proof is %s and never repairs it silently',
    (mode) => {
      const root = mkdtempSync(join(tmpdir(), 'mail-send-guard-'));
      try {
        new FileMailSendGuard(root, () => true);
        const file = join(root, 'mail-collaboration', 'send-ledger.jsonl');
        if (mode === 'missing') unlinkSync(file);
        if (mode === 'truncated') writeFileSync(file, '{"version":1}');
        if (mode === 'corrupt') writeFileSync(file, '{}\n');
        if (mode === 'stale-lock')
          writeFileSync(join(root, 'mail-collaboration', 'send-ledger.lock'), 'locked');
        const guard = new FileMailSendGuard(root, () => false);
        expect(() =>
          guard.reserve({
            draftId: randomUUID(),
            operationId: randomUUID(),
            requestHash: 'a'.repeat(64),
          }),
        ).toThrow();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});
