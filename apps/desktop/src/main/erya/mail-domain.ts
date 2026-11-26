import type { EryaProposal, EryaResourceRef } from '../../shared/erya-contract';
import { MailCollaboration, mailHash } from '../mail/collaboration';
import { journalOwnerSchema, type JournalOwner, type OperationJournal } from './journal-contract';
import type { EryaReceipt } from './runtime';
export type MailProposal = Extract<
  EryaProposal,
  {
    toolId:
      'mail.read' | 'mail.draft.get' | 'mail.draft.create' | 'mail.draft.update' | 'mail.send';
  }
>;
export type MailWrite = Extract<
  MailProposal,
  { toolId: 'mail.draft.create' | 'mail.draft.update' | 'mail.send' }
>;
/** 草稿与发送分阶段审批；发送前持久占位，未知/部分接受均不自动重发。 */
export function createEryaMailDomain(
  mail: MailCollaboration,
  journal: OperationJournal,
  rawOwner: JournalOwner,
) {
  const owner = journalOwnerSchema.parse(rawOwner),
    db = mail.db;
  const digest = (p: MailWrite) =>
    mailHash({ profileId: owner.profileId, workspaceId: owner.workspaceId, p });
  const lookup = (operationId: string, p: MailWrite) => {
    const row = db.query<{ request_hash: string; receipt: string }>(
      'SELECT request_hash,receipt FROM mail_collaboration_operations WHERE operation_id=?',
      operationId,
    )[0];
    return row?.request_hash === digest(p) ? (JSON.parse(row.receipt) as EryaReceipt) : null;
  };
  const save = (p: MailWrite, receipt: EryaReceipt) =>
    db.run(
      'INSERT INTO mail_collaboration_operations VALUES(?,?,?)',
      receipt.operationId,
      digest(p),
      JSON.stringify(receipt),
    );
  return {
    resolveMail(ref: EryaResourceRef) {
      try {
        return {
          ref: { ...ref, resourceRevision: mail.revision(ref.resourceType, ref.resourceId) },
          profileId: owner.profileId,
          workspaceId: null,
        };
      } catch {
        return null;
      }
    },
    async readMail(p: MailProposal, signal: AbortSignal) {
      const context =
        p.toolId === 'mail.read'
          ? await mail.readSource(p.arguments.resource, signal)
          : mail.draftContext(p.arguments.resource);
      const text = JSON.stringify(context);
      if (text.length > 16000) throw Error('BUDGET_EXCEEDED');
      return { resource: p.arguments.resource, text };
    },
    async writeMail(p: MailWrite, operationId: string, signal: AbortSignal, authorize: () => void) {
      await journal.request({
        action: 'prepare',
        intent: { operationId, owner, requestHash: digest(p), resource: p.arguments.resource },
      });
      const allowed = () => {
        if (signal.aborted) throw Error('CANCELLED');
        authorize();
        mail.check(p.arguments.resource);
      };
      let receipt = lookup(operationId, p);
      if (!receipt && p.toolId !== 'mail.send')
        receipt = db.transaction(() => {
          allowed();
          const existing = lookup(operationId, p);
          if (existing) return existing;
          const draft = mail.createOrUpdate(
            p.arguments.resource,
            p.arguments.draft,
            p.toolId === 'mail.draft.update',
          );
          const r = {
            operationId,
            resourceId: draft.id,
            beforeRevision: p.arguments.resource.resourceRevision,
            afterRevision: mailHash(draft),
          };
          save(p, r);
          return r;
        });
      if (!receipt && p.toolId === 'mail.send') {
        const draft = db.transaction(() => {
          allowed();
          const draft = mail.draft(p.arguments.resource.resourceId);
          if (
            db.query('SELECT operation_id FROM mail_send_attempts WHERE draft_id=?', draft.id)
              .length
          )
            throw Error('OUTCOME_UNKNOWN');
          if (!mail.sendGuard) throw Error('OUTCOME_UNKNOWN');
          mail.sendGuard.reserve({ operationId, draftId: draft.id, requestHash: digest(p) });
          db.run(
            'INSERT INTO mail_send_attempts VALUES(?,?,?,?,?)',
            operationId,
            draft.id,
            digest(p),
            'reserved',
            JSON.stringify({ submittedAt: Date.now(), messageId: `<${operationId}@urchin.local>` }),
          );
          return draft;
        });
        let submitted = false;
        try {
          const source = draft.sourceId ? mail.source(draft.sourceId) : null;
          const checkedSource = source
            ? await mail.readSource(
                {
                  resourceType: 'mail-message',
                  scope: 'profile',
                  resourceId: source.id,
                  resourceRevision: mail.revision('mail-message', source.id),
                },
                signal,
              )
            : null;
          allowed();
          const result = await mail.manager.sendMessage({
            accountId: draft.accountId,
            to: draft.to,
            cc: draft.cc,
            bcc: draft.bcc,
            subject: draft.subject,
            text: draft.text,
            inReplyToMessageId: source?.messageId,
            references: source
              ? [checkedSource?.references, source.messageId].filter(Boolean).join(' ')
              : undefined,
            messageId: `<${operationId}@urchin.local>`,
            beforeSend: () => {
              allowed();
              submitted = true;
            },
          });
          const expected = [...draft.to, ...draft.cc, ...draft.bcc];
          const accepted = result.accepted ?? [],
            rejected = result.rejected ?? [];
          const phase =
            accepted.length > 0 &&
            rejected.length === 0 &&
            expected.every((to) => accepted.some((a) => a.toLowerCase() === to.toLowerCase()))
              ? 'accepted'
              : accepted.length > 0
                ? 'partial'
                : 'unknown';
          const detail = {
            messageId: result.messageId ?? `<${operationId}@urchin.local>`,
            acceptedCount: accepted.length,
            rejectedCount: rejected.length,
            submittedAt: Date.now(),
          };
          receipt = db.transaction(() => {
            db.run(
              'UPDATE mail_send_attempts SET phase=?,payload=? WHERE operation_id=?',
              phase,
              JSON.stringify(detail),
              operationId,
            );
            if (phase !== 'accepted') return null;
            const r = {
              operationId,
              resourceId: draft.id,
              beforeRevision: p.arguments.resource.resourceRevision,
              afterRevision: mailHash({ draftId: draft.id, phase, detail }),
            };
            save(p, r);
            return r;
          });
          if (!receipt) throw Error('OUTCOME_UNKNOWN');
        } catch {
          db.run(
            "UPDATE mail_send_attempts SET phase=? WHERE operation_id=? AND phase='reserved'",
            submitted ? 'unknown' : 'failed',
            operationId,
          );
          throw Error('OUTCOME_UNKNOWN');
        }
      }
      if (!receipt) throw Error('OUTCOME_UNKNOWN');
      await journal.request({ action: 'commit', owner, operationId, receipt });
      return receipt;
    },
    async findMailReceipt(operationId: string, p: MailWrite) {
      const [intent] = await journal.request({ action: 'get', owner, operationId });
      if (intent?.requestHash !== digest(p)) return null;
      const receipt = lookup(operationId, p);
      if (receipt) await journal.request({ action: 'commit', owner, operationId, receipt });
      return receipt;
    },
    verifyMail(receipt: EryaReceipt, p: MailWrite) {
      try {
        const found = lookup(receipt.operationId, p);
        if (!found || mailHash(found) !== mailHash(receipt)) return Promise.resolve(false);
        if (p.toolId === 'mail.send') {
          const attempt = db.query<{ phase: string; payload: string }>(
            'SELECT phase,payload FROM mail_send_attempts WHERE operation_id=?',
            receipt.operationId,
          )[0];
          return Promise.resolve(
            attempt?.phase === 'accepted' &&
              mailHash({
                draftId: receipt.resourceId,
                phase: attempt.phase,
                detail: JSON.parse(attempt.payload) as unknown,
              }) === receipt.afterRevision,
          );
        }
        return Promise.resolve(mailHash(mail.draft(receipt.resourceId)) === receipt.afterRevision);
      } catch {
        return Promise.resolve(false);
      }
    },
  };
}
