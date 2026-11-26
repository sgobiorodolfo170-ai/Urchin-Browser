import { createHash } from 'node:crypto';
import { z } from 'zod';
import { calendarToolContracts, calendarEventSchema } from '@urchin/ipc-contract';
import { CalendarService, CalendarError, eventRange } from '../calendar/service';
import { CalendarRepository, type CalendarDatabase } from '../calendar/repository';
import type { DatabaseFacade } from '../storage/types';
import type { EryaResourceRef } from '../../shared/erya-contract';
import type { CalendarProposal, CalendarWrite, EryaReceipt } from './runtime';
import { EryaFault } from './runtime';
import { journalOwnerSchema, type JournalOwner, type OperationJournal } from './journal-contract';
const hash = (value: unknown) =>
  createHash('sha256')
    .update(
      JSON.stringify(value, (_key, item: unknown) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
          : item,
      ),
    )
    .digest('hex');
const key = 'erya.calendar.operations';
const recordsSchema = z.record(
  z
    .object({
      digest: z.string(),
      event: calendarEventSchema,
      receipt: z
        .object({
          operationId: z.string().uuid(),
          resourceId: z.string(),
          beforeRevision: z.string(),
          afterRevision: z.string(),
        })
        .strict(),
    })
    .strict(),
);
/** 同一主库事务发布事件和操作回执；工作器日志不代替业务原子性。 */
export function createEryaCalendarDomain(
  db: CalendarDatabase & Pick<DatabaseFacade, 'get' | 'set'>,
  journal: OperationJournal,
  rawOwner: JournalOwner,
) {
  const owner = journalOwnerSchema.parse(rawOwner),
    service = new CalendarService(new CalendarRepository(db));
  const snapshot = () => ({
    calendars: service.calendars().calendars,
    events: service.repository.allEvents(),
    exceptions: service.repository.exceptions(),
  });
  const revision = (id: string, state = snapshot()) => {
    const parents = new Map(state.events.map((e) => [e.eventId, e.calendarId]));
    return hash({
      calendar: state.calendars.find((c) => c.calendarId === id),
      events: state.events.filter((e) => e.calendarId === id),
      exceptions: state.exceptions.filter((e) => parents.get(e.seriesId) === id),
    });
  };
  const current = (ref: EryaResourceRef) => {
    const calendar = service
      .calendars()
      .calendars.find((c) => c.calendarId === ref.resourceId && c.isEnabled);
    if (ref.resourceType !== 'calendar' || ref.scope !== 'profile' || !calendar)
      throw new EryaFault('PERMISSION_DENIED');
    if (revision(ref.resourceId) !== ref.resourceRevision) throw new EryaFault('REVISION_CONFLICT');
    return calendar;
  };
  const validate = (p: CalendarProposal, range?: { startAt: string; endAt: string }) => {
    current(p.arguments.resource);
    const id = p.arguments.resource.resourceId,
      req = p.arguments.request;
    if (range) {
      const start = Date.parse(range.startAt),
        end = Date.parse(range.endAt);
      if ('startAt' in req && (Date.parse(req.startAt) < start || Date.parse(req.endAt) > end))
        throw new EryaFault('PERMISSION_DENIED');
      if ('eventId' in req) {
        const [a, b] = eventRange(service.get(req.eventId));
        if (a >= end || b <= start) throw new EryaFault('PERMISSION_DENIED');
      }
      if ('event' in req) {
        const [a, b] = eventRange(req.event);
        if (a < start || b > end) throw new EryaFault('PERMISSION_DENIED');
      }
    }
    if ('calendarIds' in req && (req.calendarIds.length !== 1 || req.calendarIds[0] !== id))
      throw new EryaFault('PERMISSION_DENIED');
    if ('event' in req && req.event.calendarId !== id) throw new EryaFault('PERMISSION_DENIED');
    if ('eventId' in req && 'expectedVersion' in req) {
      const event = service.get(req.eventId);
      if (event.version !== req.expectedVersion) throw new EryaFault('REVISION_CONFLICT');
      if (event.recurrence && !req.scope) throw new EryaFault('VALIDATION');
    }
    if ('eventId' in req && service.get(req.eventId).calendarId !== id)
      throw new EryaFault('PERMISSION_DENIED');
    if (
      'excludeEventId' in req &&
      req.excludeEventId &&
      service.get(req.excludeEventId).calendarId !== id
    )
      throw new EryaFault('PERMISSION_DENIED');
    if (
      'excludeEventIds' in req &&
      req.excludeEventIds.some((eventId) => service.get(eventId).calendarId !== id)
    )
      throw new EryaFault('PERMISSION_DENIED');
  };
  const mapped = <T>(fn: () => T): T => {
    try {
      return fn();
    } catch (e) {
      if (e instanceof CalendarError)
        throw new EryaFault(
          e.code === 'VERSION_CONFLICT'
            ? 'REVISION_CONFLICT'
            : e.code === 'IDEMPOTENCY_CONFLICT'
              ? 'IDEMPOTENCY_CONFLICT'
              : e.code === 'NOT_FOUND'
                ? 'PERMISSION_DENIED'
                : 'VALIDATION',
        );
      throw e;
    }
  };
  const read = (p: CalendarProposal, range?: { startAt: string; endAt: string }) =>
    mapped(() => {
      validate(p, range);
      switch (p.toolId) {
        case 'calendar_list_calendars':
          return { calendars: [current(p.arguments.resource)] };
        case 'calendar_list_events':
          return service.list(p.arguments.request);
        case 'calendar_get_event':
          return service.get(p.arguments.request.eventId);
        case 'calendar_check_conflicts':
          return {
            events: service
              .conflicts(p.arguments.request)
              .events.filter((e) => e.calendarId === p.arguments.resource.resourceId),
          };
        case 'calendar_find_free_slots':
          return service.freeSlots(p.arguments.request);
        default:
          throw new EryaFault('PERMISSION_DENIED');
      }
    });
  const digest = (p: CalendarWrite) =>
    hash({ profileId: owner.profileId, workspaceId: owner.workspaceId, p });
  const lookup = (op: string, p: CalendarWrite) => {
    const record = recordsSchema.parse(db.get(key) ?? {})[op];
    return record?.digest === digest(p) ? record : null;
  };
  return {
    calendarService: service,
    listCalendarTargets: () => {
      const state = snapshot();
      return state.calendars
        .filter((c) => c.isEnabled)
        .slice(0, 100)
        .map((c) => ({ id: c.calendarId, title: c.name, revision: revision(c.calendarId, state) }));
    },
    resolveCalendar(ref: EryaResourceRef) {
      try {
        if (
          ref.resourceType !== 'calendar' ||
          !service.calendars().calendars.some((c) => c.calendarId === ref.resourceId && c.isEnabled)
        )
          return null;
        return {
          ref: { ...ref, resourceRevision: revision(ref.resourceId) },
          profileId: owner.profileId,
          workspaceId: null,
        };
      } catch {
        return null;
      }
    },
    calendarContext(ref: EryaResourceRef, startAt: string, endAt: string) {
      current(ref);
      const request = calendarToolContracts.calendar_list_events.req.parse({
        calendarIds: [ref.resourceId],
        startAt,
        endAt,
        includeDeleted: false,
      });
      const result = service.list(request);
      const content = JSON.stringify(result);
      if (content.length > 16000) throw new EryaFault('BUDGET_EXCEEDED');
      return {
        resource: ref,
        calendar: current(ref),
        startAt,
        endAt,
        timeZone: current(ref).timeZone,
        events: result.events,
        capabilities: Object.keys(calendarToolContracts),
      };
    },
    previewCalendar(p: CalendarWrite, range?: { startAt: string; endAt: string }) {
      validate(p, range);
      return {
        before: 'eventId' in p.arguments.request ? service.get(p.arguments.request.eventId) : null,
        after: p.arguments.request,
        conflicts:
          'event' in p.arguments.request
            ? calendarToolContracts.calendar_check_conflicts.res.parse(
                read({
                  toolId: 'calendar_check_conflicts',
                  toolVersion: 1,
                  arguments: {
                    resource: p.arguments.resource,
                    request: {
                      event: p.arguments.request.event,
                      ...('eventId' in p.arguments.request
                        ? { excludeEventId: p.arguments.request.eventId }
                        : {}),
                    },
                  },
                }),
              )
            : null,
      };
    },
    readCalendar(
      p: CalendarProposal,
      signal: AbortSignal,
      range: { startAt: string; endAt: string },
    ) {
      if (signal.aborted) throw new EryaFault('CANCELLED');
      const text = JSON.stringify(read(p, range));
      if (text.length > 16000) throw new EryaFault('BUDGET_EXCEEDED');
      current(p.arguments.resource);
      return Promise.resolve({ resource: p.arguments.resource, text });
    },
    async writeCalendar(
      p: CalendarWrite,
      operationId: string,
      signal: AbortSignal,
      authorize: () => void,
      range: { startAt: string; endAt: string },
    ) {
      await journal.request({
        action: 'prepare',
        intent: { operationId, owner, requestHash: digest(p), resource: p.arguments.resource },
      });
      const receipt = mapped(() =>
        db.transaction(() => {
          const cached = lookup(operationId, p);
          if (cached) return cached.receipt;
          if (signal.aborted) throw new EryaFault('CANCELLED');
          authorize();
          validate(p, range);
          const records = recordsSchema.parse(db.get(key) ?? {});
          if (records[operationId] || Object.keys(records).length >= 1000)
            throw new EryaFault('IDEMPOTENCY_CONFLICT');
          const event =
            p.toolId === 'calendar_create_event'
              ? service.create({ ...p.arguments.request, idempotencyKey: operationId }, 'ai')
              : p.toolId === 'calendar_update_event'
                ? service.update(p.arguments.request)
                : service.setDeleted(p.arguments.request, true);
          const receipt = {
            operationId,
            resourceId: event.eventId,
            beforeRevision: p.arguments.resource.resourceRevision,
            afterRevision: hash(event),
          };
          records[operationId] = { digest: digest(p), event, receipt };
          db.set(key, records);
          return receipt;
        }),
      );
      await journal.request({ action: 'commit', owner, operationId, receipt });
      return receipt;
    },
    async findCalendarReceipt(operationId: string, p: CalendarWrite) {
      const [intent] = await journal.request({ action: 'get', owner, operationId });
      if (intent?.requestHash !== digest(p)) return null;
      const found = lookup(operationId, p);
      if (!found) return null;
      await journal.request({ action: 'commit', owner, operationId, receipt: found.receipt });
      return found.receipt;
    },
    verifyCalendar(receipt: EryaReceipt, p: CalendarWrite) {
      try {
        const found = lookup(receipt.operationId, p);
        return Promise.resolve(
          !!found &&
            hash(found.receipt) === hash(receipt) &&
            hash(service.get(receipt.resourceId)) === receipt.afterRevision,
        );
      } catch {
        return Promise.resolve(false);
      }
    },
  };
}
