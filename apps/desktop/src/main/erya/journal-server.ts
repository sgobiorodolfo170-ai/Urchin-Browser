import type { MessagePort } from 'node:worker_threads';
import {
  journalRequestSchema,
  journalResponseSchema,
  type JournalAction,
  type JournalResponse,
} from './journal-contract';
import type { EryaJournalStore } from './journal-store';
import type { WebJournalAction } from './web-journal-contract';
/** 每条消息独立校验；只返回固定错误，不转发SQL、路径或原始异常。 */
export function serveEryaJournal(port: MessagePort, store: EryaJournalStore) {
  port.on('message', (raw: unknown) => {
    const parsed = journalRequestSchema.safeParse(raw);
    if (!parsed.success) {
      store.close();
      port.close();
      return;
    }
    const request = parsed.data;
    let response: JournalResponse;
    try {
      const isWeb = request.payload.action.startsWith('web.');
      response = isWeb
        ? (() => {
            const result = store.web(request.payload as WebJournalAction);
            if (result === null)
              return { version: 1, id: request.id, ok: true, records: [], webRecord: null };
            return 'deleted' in result
              ? {
                  version: 1,
                  id: request.id,
                  ok: true,
                  records: [],
                  webDeleted: result.deleted,
                }
              : {
                  version: 1,
                  id: request.id,
                  ok: true,
                  records: [],
                  webRecord: result,
                };
          })()
        : request.payload.action === 'recovery.list' || request.payload.action === 'recovery.claim'
          ? {
              version: 1,
              id: request.id,
              ok: true,
              records: [],
              recovery: store.recovery(request.payload),
            }
          : request.payload.action === 'session.save' || request.payload.action === 'session.load'
            ? {
                version: 1,
                id: request.id,
                ok: true,
                records: [],
                session: store.session(request.payload),
              }
            : request.payload.action === 'conversation.list'
              ? {
                  version: 1,
                  id: request.id,
                  ok: true,
                  records: [],
                  conversations: store.conversation(
                    request.payload,
                  ) as import('./conversation-contract').ConversationSummary[],
                }
              : request.payload.action === 'conversation.create' ||
                  request.payload.action === 'conversation.ensure' ||
                  request.payload.action === 'conversation.load' ||
                  request.payload.action === 'conversation.save'
                ? {
                    version: 1,
                    id: request.id,
                    ok: true,
                    records: [],
                    conversation: store.conversation(request.payload) as
                      import('./conversation-contract').ConversationRecord | null,
                  }
                : {
                    version: 1,
                    id: request.id,
                    ok: true,
                    records: store.handle(request.payload as JournalAction),
                  };
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      const allowed = [
        'PERMISSION_DENIED',
        'IDEMPOTENCY_CONFLICT',
        'BUDGET_EXCEEDED',
        'VALIDATION',
        'REVISION_CONFLICT',
        'STATE',
      ] as const;
      response = {
        version: 1,
        id: request.id,
        ok: false,
        code: allowed.find((c) => c === code) ?? 'TOOL_FAILED',
      };
    }
    port.postMessage(journalResponseSchema.parse(response));
    if (request.payload.action === 'close') {
      store.close();
      port.close();
    }
  });
}
