import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import type { EryaPolicyCatalog } from '../../shared/erya-policy';
import type { EryaResourceRef } from '../../shared/erya-contract';
export function policyCatalog(data: EryaPreviewData, tabId?: string): EryaPolicyCatalog {
  const list: EryaPolicyCatalog = [];
  const add = (
    category: string,
    type: EryaResourceRef['resourceType'],
    id: string,
    revision: string,
    label: string,
    scope: 'workspace' | 'profile' = 'profile',
  ) =>
    list.push({
      category,
      label: label.slice(0, 600),
      resource: { resourceType: type, resourceId: id, resourceRevision: revision, scope },
    });
  if (data.page && tabId) {
    add('tab', 'tab', tabId, data.page.revision, '当前网页：' + data.page.title, 'workspace');
    add(
      'web-debug',
      'web-debug',
      tabId,
      data.page.revision,
      '调试当前网页：' + data.page.title,
      'workspace',
    );
  }
  for (const f of data.folders)
    add('bookmark-folder', 'bookmark-folder', f.id, f.revision, f.title);
  if (data.notebookCollectionRevision)
    add(
      'notebook',
      'notebook-collection',
      'notebooks',
      data.notebookCollectionRevision,
      '创建笔记本（档案级）',
    );
  for (const n of data.notebooks ?? []) {
    add('notebook', 'notebook', n.id, n.revision, n.title);
    add('notebook', 'notebook-name', n.id, n.revision, '改名：' + n.title);
    add('task-list', 'task-list', n.id, n.revision, n.title);
    add('canvas', 'canvas', n.id, n.revision, n.title);
  }
  for (const n of data.notes ?? [])
    add('note', 'note', n.id, n.revision, (n.notebookTitle ?? '') + ' / ' + n.title);
  for (const n of data.taskItems ?? []) add('task-list', 'task-item', n.id, n.revision, n.label);
  for (const n of data.stickies ?? [])
    if (!n.media) add('canvas', 'sticky', n.id, n.revision, n.notebookTitle + ' / ' + n.label);
  for (const c of data.calendars ?? []) add('calendar', 'calendar', c.id, c.revision, c.title);
  for (const c of data.mailTargets?.accounts ?? [])
    add('mail-account', 'mail-account', c.id, c.revision, c.title);
  for (const c of data.mailTargets?.messages ?? [])
    add('mail-message', 'mail-message', c.id, c.revision, c.title);
  for (const c of data.mailTargets?.drafts ?? [])
    add('mail-draft', 'mail-draft', c.id, c.revision, c.title);
  return list.slice(0, 600);
}
