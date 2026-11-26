import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { mailDraftInputSchema, type EryaResourceRef } from '../../shared/erya-contract';
import type { CalendarDatabase } from '../calendar/repository';
import type { DatabaseFacade } from '../storage/types';
import type { MailSendGuard } from './send-guard';
import type { MailManager } from './mail-manager';
import type { ImapMessageSummary } from './imap-client';
export const mailHash = (v: unknown) =>
  createHash('sha256')
    .update(
      JSON.stringify(v, (_k, item: unknown) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
          : item,
      ),
    )
    .digest('hex');
const sourceSchema = z
  .object({
    id: z.string(),
    accountId: z.string(),
    folder: z.string(),
    uid: z.number().int().positive(),
    uidValidity: z.string().regex(/^\d+$/),
    messageId: z
      .string()
      .max(998)
      .regex(/^<[^\r\n<>]+>$/),
    subject: z.string().max(512),
    from: z.string().max(512),
    to: z.array(z.string().max(320)).max(100),
    date: z.string().max(100),
    cachedAt: z.number(),
  })
  .strict();
export const localDraftSchema = mailDraftInputSchema
  .extend({
    id: z.string(),
    accountId: z.string(),
    sourceId: z.string().nullable(),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .strict();
type Draft = z.infer<typeof localDraftSchema>;
export type MailCollaborationDb = CalendarDatabase & Pick<DatabaseFacade, 'get' | 'set'>;
/** 仅稳定服务端身份可成为持久来源；旧缓存无UIDVALIDITY/Message-ID时不推测归属。 */
export class MailCollaboration {
  constructor(
    readonly db: MailCollaborationDb,
    readonly manager: MailManager,
    readonly sendGuard?: MailSendGuard,
  ) {
    manager.setReferenceSink((accountId, folder, messages) => {
      try {
        this.recordMessages(accountId, folder, messages);
      } catch {
        /* 元数据登记失败不能阻断原生邮箱；二丫读路径仍须在线身份核验。 */
      }
    });
  }
  recordMessages(accountId: string, folder: string, messages: ImapMessageSummary[]) {
    const valid = messages.filter(
      (m) =>
        m.uidValidity &&
        /^\d+$/.test(m.uidValidity) &&
        m.messageId &&
        /^<[^\r\n<>]+>$/.test(m.messageId),
    );
    this.db.transaction(() => {
      for (const m of valid) {
        this.db.run(
          'DELETE FROM mail_resource_refs WHERE account_id=? AND folder=? AND (uid_validity<>? OR (uid=? AND message_id<>?))',
          accountId,
          folder,
          m.uidValidity!,
          m.uid,
          m.messageId!,
        );
        const tuple = {
          accountId,
          folder,
          uid: m.uid,
          uidValidity: m.uidValidity!,
          messageId: m.messageId!,
        };
        const source = sourceSchema.parse({
          ...tuple,
          id: mailHash(tuple),
          subject: m.envelope.subject,
          from: m.envelope.from,
          to: m.envelope.to,
          date: m.envelope.date,
          cachedAt: Date.now(),
        });
        this.db.run(
          'INSERT INTO mail_resource_refs(id,account_id,folder,uid,uid_validity,message_id,payload,cached_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,cached_at=excluded.cached_at',
          source.id,
          accountId,
          folder,
          m.uid,
          m.uidValidity!,
          m.messageId!,
          JSON.stringify(source),
          source.cachedAt,
        );
      }
    });
  }
  source(id: string) {
    const row = this.db.query<{ payload: string }>(
      'SELECT payload FROM mail_resource_refs WHERE id=?',
      id,
    )[0];
    if (!row) throw Error('PERMISSION_DENIED');
    const source = sourceSchema.parse(JSON.parse(row.payload));
    if (!this.manager.listAccounts().some((a) => a.id === source.accountId))
      throw Error('PERMISSION_DENIED');
    return source;
  }
  draft(id: string) {
    const row = this.db.query<{ payload: string }>(
      'SELECT payload FROM mail_local_drafts WHERE id=?',
      id,
    )[0];
    if (!row) throw Error('PERMISSION_DENIED');
    return localDraftSchema.parse(JSON.parse(row.payload));
  }
  account(id: string) {
    const account = this.manager.listAccounts().find((a) => a.id === id);
    if (!account) throw Error('PERMISSION_DENIED');
    return account;
  }
  revision(type: EryaResourceRef['resourceType'], id: string) {
    if (type === 'mail-account') return mailHash(this.account(id));
    if (type === 'mail-message') {
      const identity = sourceSchema.omit({ cachedAt: true }).strip().parse(this.source(id));
      return mailHash({ identity, account: this.account(identity.accountId) });
    }
    if (type === 'mail-draft') {
      const draft = this.draft(id);
      return mailHash({ draft, account: this.account(draft.accountId) });
    }
    throw Error('PERMISSION_DENIED');
  }
  check(ref: EryaResourceRef) {
    if (
      ref.scope !== 'profile' ||
      this.revision(ref.resourceType, ref.resourceId) !== ref.resourceRevision
    )
      throw Error('REVISION_CONFLICT');
  }
  targets() {
    const accounts = this.manager.listAccounts().slice(0, 100),
      byId = new Map(accounts.map((a) => [a.id, a]));
    return {
      accounts: accounts.map((a) => ({
        id: a.id,
        title: `${a.name} <${a.email}>`,
        revision: mailHash(a),
      })),
      messages: this.db
        .query<{ payload: string }>(
          'SELECT payload FROM mail_resource_refs ORDER BY cached_at DESC LIMIT 100',
        )
        .flatMap((row) => {
          try {
            const source = sourceSchema.parse(JSON.parse(row.payload)),
              account = byId.get(source.accountId);
            if (!account) return [];
            const identity = sourceSchema.omit({ cachedAt: true }).strip().parse(source);
            return [
              {
                id: source.id,
                title: source.subject,
                revision: mailHash({ identity, account }),
                cachedAt: source.cachedAt,
              },
            ];
          } catch {
            return [];
          }
        }),
      drafts: this.db
        .query<{ payload: string }>(
          'SELECT payload FROM mail_local_drafts ORDER BY rowid DESC LIMIT 100',
        )
        .flatMap((row) => {
          try {
            const draft = localDraftSchema.parse(JSON.parse(row.payload)),
              account = byId.get(draft.accountId);
            return account
              ? [{ id: draft.id, title: draft.subject, revision: mailHash({ draft, account }) }]
              : [];
          } catch {
            return [];
          }
        }),
    };
  }
  async readSource(ref: EryaResourceRef, signal: AbortSignal) {
    this.check(ref);
    if (signal.aborted) throw Error('CANCELLED');
    const source = this.source(ref.resourceId);
    const body = await this.manager.readForCollaboration(
      source.accountId,
      source.folder,
      source.uid,
      { uidValidity: source.uidValidity, messageId: source.messageId },
    );
    this.check(ref);
    if (signal.aborted) throw Error('CANCELLED');
    if (
      body.uid !== source.uid ||
      body.uidValidity !== source.uidValidity ||
      body.messageId !== source.messageId
    )
      throw Error('REVISION_CONFLICT');
    const text =
      body.text ??
      (body.html ?? '')
        .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&#(x[0-9a-f]+|\d+);/gi, (_match: string, n: string) => {
          const c = n[0]?.toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n);
          return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : '';
        })
        .replace(
          /&(?:nbsp|amp|lt|gt|quot|apos);/g,
          (v) =>
            ({
              '&nbsp;': ' ',
              '&amp;': '&',
              '&lt;': '<',
              '&gt;': '>',
              '&quot;': '"',
              '&apos;': "'",
            })[v] ?? v,
        )
        .trim();
    const references = (body.references?.match(/<[^<>\r\n]+>/g) ?? []).join(' ');
    if (references.length > 8192) throw Error('BUDGET_EXCEEDED');
    if (text.length > 16000) throw Error('BUDGET_EXCEEDED');
    return {
      resource: ref,
      account: { id: source.accountId, email: this.account(source.accountId).email },
      subject: source.subject,
      from: source.from,
      to: source.to,
      date: source.date,
      text,
      sourceFormat: body.text !== undefined ? 'plain' : 'html-extracted',
      cachedAt: source.cachedAt,
      verifiedAt: Date.now(),
      messageId: source.messageId,
      references,
      attachments: body.attachments.map((a) => ({
        filename: a.filename,
        contentType: a.contentType,
        size: a.size,
      })),
    };
  }
  createOrUpdate(
    ref: EryaResourceRef,
    input: z.infer<typeof mailDraftInputSchema>,
    update: boolean,
  ) {
    this.check(ref);
    const prior = update ? this.draft(ref.resourceId) : null;
    if (
      prior &&
      (this.db.query('SELECT operation_id FROM mail_send_attempts WHERE draft_id=?', prior.id)
        .length ||
        (this.sendGuard && !this.sendGuard.canSubmit(prior.id)))
    )
      throw Error('STATE');
    const source = ref.resourceType === 'mail-message' ? this.source(ref.resourceId) : null;
    const draft = localDraftSchema.parse({
      ...input,
      id: prior?.id ?? randomUUID(),
      accountId: prior?.accountId ?? source?.accountId ?? ref.resourceId,
      sourceId: prior?.sourceId ?? source?.id ?? null,
      createdAt: prior?.createdAt ?? Date.now(),
      updatedAt: Math.max(Date.now(), (prior?.updatedAt ?? 0) + 1),
    });
    this.account(draft.accountId);
    const revision = mailHash(draft);
    this.db.run(
      'INSERT INTO mail_local_drafts VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload',
      draft.id,
      draft.accountId,
      revision,
      JSON.stringify(draft),
    );
    return draft;
  }
  draftContext(ref: EryaResourceRef) {
    this.check(ref);
    const draft = this.draft(ref.resourceId);
    return {
      resource: ref,
      draft,
      sender: this.account(draft.accountId).email,
      externalSendBlocked: !this.sendGuard?.canSubmit(draft.id),
      attempts: this.db
        .query<{ phase: string; payload: string }>(
          'SELECT phase,payload FROM mail_send_attempts WHERE draft_id=?',
          draft.id,
        )
        .map((r) => ({ phase: r.phase, detail: JSON.parse(r.payload) as unknown })),
    };
  }
  senderFor(draft: Draft) {
    return this.account(draft.accountId).email;
  }
}
