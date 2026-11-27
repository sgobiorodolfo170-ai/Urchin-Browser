import { EryaPolicyControls } from '../erya/policy-controls';
import { EryaModelPanel } from '../erya/model-panel';
import { EryaTaskApprovals } from '../erya/task-approvals';
import { EryaWorkflowComposer } from '../erya/workflow-composer';
/**
 * 底部悬浮状态栏渲染入口（独立透明子窗口加载 ?view=statusbar）。
 *
 * 不挂载完整 App——状态由主渲染进程经主进程中转同步；用户动作回传主渲染进程。
 * 页面背景透明，仅渲染 3D 卡片，透出底层网页。
 */
import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { StatusBar } from './status-bar';
import type { StatusBarState, StatusBarAction } from '@urchin/ipc-contract';
import { createLogger } from '../lib/logger';
import { preview, previewError } from '../erya/preview-client';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import '../erya/erya.css';

const log = createLogger('status-bar');

/** 建议面板额外高度（与主进程 computeStatusBarBounds 常量对齐） */
const SUGGESTIONS_PANEL_HEIGHT = 332;
/** toast 额外高度 */
const TOAST_PANEL_HEIGHT = 44;

const DEFAULT_STATE: StatusBarState = {
  visible: false,
  url: '',
  loading: false,
  securityState: 'insecure',
  canGoBack: false,
  canGoForward: false,
  reloadDisabled: true,
  bookmarkSaved: false,
  bookmarkable: false,
  screenshotDisabled: true,
  clipDisabled: true,
  translateActive: false,
  translateDisabled: true,
  searchEngine: 'duckduckgo',
  suggestions: [],
  toast: null,
  theme: 'light',
  collapsed: false,
};

export function StatusBarRoot() {
  const [state, setState] = useState<StatusBarState>(DEFAULT_STATE);
  const [focused, setFocused] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findMatches, setFindMatches] = useState<number | null>(null);
  const [controlsExpanded, setControlsExpanded] = useState(false);
  const [eryaMode, setEryaMode] = useState(false),
    [erya, setErya] = useState<EryaPreviewData | null>(null),
    [folder, setFolder] = useState(''),
    [consent, setConsent] = useState(false),
    [noteConsent, setNoteConsent] = useState(false),
    [taskConsent, setTaskConsent] = useState(false),
    [stickyConsent, setStickyConsent] = useState(false),
    [groupIds, setGroupIds] = useState<string[]>([]),
    [groupConsent, setGroupConsent] = useState(false),
    [eryaError, setEryaError] = useState(''),
    [workflowExpanded, setWorkflowExpanded] = useState(false);
  const [modelChoice, setModelChoice] = useState<{ revision: string | null; enabled: boolean }>({
    revision: null,
    enabled: false,
  });
  const modelRevision = erya?.model?.revision ?? null;
  const useModel = modelChoice.revision === modelRevision ? modelChoice.enabled : !!modelRevision;
  const setUseModel = (enabled: boolean) => setModelChoice({ revision: modelRevision, enabled });
  useEffect(() => {
    if (!eryaMode) return;
    let alive = true,
      pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const next = await preview({ action: 'context' });
        if (alive)
          setErya((previous) =>
            JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
          );
      } catch (e) {
        if (alive) setEryaError(previewError(e));
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [eryaMode]);
  useEffect(() => {
    setConsent(false);
    setFolder('');
  }, [erya?.workspaceId]);
  const mailTarget =
    folder.startsWith('mail-account:') ||
    folder.startsWith('mail-message:') ||
    folder.startsWith('mail-draft:');
  const [mailConsent, setMailConsent] = useState(false);
  useEffect(() => {
    setMailConsent(false);
    setConsent(false);
  }, [folder, erya?.workspaceId, erya?.model?.revision]);
  const calendarTarget = folder.startsWith('calendar:');
  const [calendarConsent, setCalendarConsent] = useState(false);
  const [calendarStart, setCalendarStart] = useState(() => new Date().toISOString().slice(0, 10));
  const [calendarEnd, setCalendarEnd] = useState(() =>
    new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
  );
  useEffect(() => {
    setCalendarConsent(false);
    setConsent(false);
  }, [folder, calendarStart, calendarEnd, erya?.workspaceId, erya?.model?.revision]);
  const notebookCreateTarget = folder === 'newbook:notebooks';
  const notebookRenameTarget = folder.startsWith('rename:');
  const noteTarget = folder.startsWith('notebook:');
  const taskTarget = folder.startsWith('tasks:');
  const existingNoteTarget = folder.startsWith('note:');
  const existingTaskTarget = folder.startsWith('task:');
  const canvasTarget = folder.startsWith('canvas:');
  const layoutTarget = folder.startsWith('layout:');
  const groupTarget = folder.startsWith('summary:') || layoutTarget;
  const stickyTarget = folder.startsWith('sticky:');
  const selectedSticky = stickyTarget
    ? erya?.stickies?.find((item) => item.id === folder.slice(7))
    : undefined;
  const selectedTargetId = mailTarget
    ? folder.slice(folder.indexOf(':') + 1)
    : calendarTarget
      ? folder.slice(9)
      : notebookCreateTarget
        ? 'notebooks'
        : notebookRenameTarget
          ? folder.slice(7)
          : layoutTarget
            ? folder.slice(7)
            : groupTarget
              ? folder.slice(8)
              : stickyTarget || canvasTarget
                ? folder.slice(7)
                : existingNoteTarget || existingTaskTarget
                  ? folder.slice(5)
                  : taskTarget
                    ? folder.slice(6)
                    : noteTarget
                      ? folder.slice(9)
                      : folder;
  const selectedNote = existingNoteTarget
    ? erya?.notes?.find((note) => note.id === selectedTargetId)
    : undefined;
  const selectedTaskItem = existingTaskTarget
    ? erya?.taskItems?.find((item) => item.id === selectedTargetId)
    : undefined;
  const groupSources = groupIds
    .map((id) =>
      erya?.stickies?.find(
        (item) => item.id === id && item.notebookId === selectedTargetId && !item.media,
      ),
    )
    .filter((item) => item !== undefined);
  const groupSourceRevision = JSON.stringify(
    groupSources.map((item) => [item.id, item.revision, item.snapshotRevision]),
  );
  const selectedFolderRevision = mailTarget
    ? [
        ...(erya?.mailTargets?.accounts ?? []),
        ...(erya?.mailTargets?.messages ?? []),
        ...(erya?.mailTargets?.drafts ?? []),
      ].find((t) => t.id === selectedTargetId)?.revision
    : calendarTarget
      ? erya?.calendars?.find((c) => c.id === selectedTargetId)?.revision
      : notebookCreateTarget
        ? erya?.notebookCollectionRevision
        : (stickyTarget
            ? erya?.stickies
            : canvasTarget || groupTarget
              ? erya?.notebooks
              : existingTaskTarget
                ? erya?.taskItems
                : existingNoteTarget
                  ? erya?.notes
                  : noteTarget || taskTarget || notebookRenameTarget
                    ? erya?.notebooks
                    : erya?.folders
          )?.find((f) => f.id === selectedTargetId)?.revision;
  const groupReady =
    groupIds.length >= 2 &&
    groupIds.length <= 4 &&
    groupSources.length === groupIds.length &&
    groupSources.every((item) => item.snapshotRevision === selectedFolderRevision);
  useEffect(() => {
    setGroupIds([]);
  }, [folder, erya?.workspaceId]);
  useEffect(() => {
    setConsent(false);
  }, [erya?.model?.revision, erya?.workspaceId]);
  useEffect(() => {
    setConsent(false);
    setNoteConsent(false);
    setTaskConsent(false);
    setStickyConsent(false);
    setGroupConsent(false);
  }, [
    erya?.page?.revision,
    selectedFolderRevision,
    selectedNote?.snapshotRevision,
    selectedTaskItem?.snapshotRevision,
    selectedSticky?.snapshotRevision,
    groupSourceRevision,
    erya?.model?.revision,
    erya?.workspaceId,
    folder,
    eryaMode,
  ]);
  const toggleErya = () => {
    setEryaMode((mode) => !mode);
    setEryaError('');
    setControlsExpanded(false);
    setConsent(false);
    setUseModel(!!erya?.model);
    if (!eryaMode) setFolder('');
  };
  const sendErya = async (goal: string, key: string) => {
    if (!erya) throw Error('STATE');
    const requireSetup = (message: string): never => {
      setControlsExpanded(true);
      setEryaError(message);
      throw Error('PERMISSION_DENIED');
    };
    const policy = erya.policy;
    const scoped = !!policy;
    if (!folder || policy?.config.mode === 'chat' || policy?.config.mode === 'read') {
      if (!erya.model || !useModel)
        requireSetup('普通对话需要启用模型。请在设置 → 二丫中配置模型，或勾选“本次使用二丫模型”。');
      setEryaError('');
      try {
        setErya(
          await preview({
            action: 'chat.send',
            policyRevision: policy?.revision,
            workspaceId: erya.workspaceId,
            modelRevision: erya.model!.revision,
            prompt: goal,
            idempotencyKey: key,
          }),
        );
      } catch (reason) {
        setEryaError(previewError(reason));
        throw reason;
      }
      return;
    }
    if ((!erya.page && !scoped) || !selectedFolderRevision)
      requireSetup('当前协作目标不可用，请重新选择网页和协作目标。');
    if (!scoped && !consent)
      requireSetup('执行协作任务前，请先允许本次读取当前页；普通问答可将协作目标切回“普通对话”。');
    if (
      (mailTarget ||
        calendarTarget ||
        notebookCreateTarget ||
        notebookRenameTarget ||
        noteTarget ||
        existingNoteTarget ||
        taskTarget ||
        existingTaskTarget ||
        canvasTarget ||
        stickyTarget ||
        groupTarget) &&
      !useModel
    )
      requireSetup('此协作目标需要启用模型，请勾选“本次使用二丫模型”。');

    if (existingNoteTarget && ((!scoped && !noteConsent) || !selectedNote))
      requireSetup('请确认本次允许读取所选笔记。');
    if (existingTaskTarget && ((!scoped && !taskConsent) || !selectedTaskItem))
      requireSetup('请确认本次允许读取所选任务。');
    if (stickyTarget && ((!scoped && !stickyConsent) || !selectedSticky))
      requireSetup('请确认本次允许读取所选便签。');
    if (mailTarget && !scoped && !mailConsent) requireSetup('请确认本次允许读取所选邮件。');
    if (calendarTarget && !scoped && !calendarConsent) requireSetup('请确认本次日历读取范围。');
    if (
      calendarTarget &&
      (!calendarStart ||
        !calendarEnd ||
        !(calendarEnd > calendarStart) ||
        Date.parse(calendarEnd) - Date.parse(calendarStart) > 366 * 86400000)
    )
      requireSetup('请设置有效的日历时间范围（最多366天）。');
    if (groupTarget && ((!scoped && !groupConsent) || !groupReady))
      requireSetup('请选择2–4张便签并确认本次读取许可。');
    setEryaError('');
    setConsent(false);
    if (mailTarget) setMailConsent(false);
    if (calendarTarget) setCalendarConsent(false);
    try {
      setErya(
        await preview({
          action: 'send',
          policyRevision: policy?.revision,
          workspaceId: erya.workspaceId,
          goal,
          folderId: selectedTargetId,
          ...(mailTarget
            ? {
                targetKind: folder.split(':')[0] as 'mail-account' | 'mail-message' | 'mail-draft',
                mailConsent: true as const,
              }
            : {}),
          ...(calendarTarget
            ? {
                targetKind: 'calendar' as const,
                calendarConsent: true as const,
                calendarRange: {
                  startAt: new Date(calendarStart + 'T00:00:00').toISOString(),
                  endAt: new Date(calendarEnd + 'T00:00:00').toISOString(),
                },
              }
            : {}),
          ...(notebookCreateTarget ? { targetKind: 'notebook-create' as const } : {}),
          ...(notebookRenameTarget ? { targetKind: 'notebook-rename' as const } : {}),
          ...(noteTarget ? { targetKind: 'notebook' as const } : {}),
          ...(taskTarget ? { targetKind: 'tasks' as const } : {}),
          ...(canvasTarget ? { targetKind: 'canvas' as const } : {}),
          ...(groupTarget
            ? {
                targetKind: layoutTarget ? ('canvas-layout' as const) : ('canvas-summary' as const),
                stickyConsent: true as const,
                stickySelection: groupSources.map((item) => ({
                  resourceType: 'sticky' as const,
                  scope: 'profile' as const,
                  resourceId: item.id,
                  resourceRevision: item.revision,
                })),
              }
            : {}),
          ...(stickyTarget
            ? {
                targetKind: 'sticky' as const,
                notebookId: selectedSticky!.notebookId,
                noteSnapshotRevision: selectedSticky!.snapshotRevision,
                stickyConsent: true as const,
              }
            : {}),
          ...(existingTaskTarget
            ? {
                targetKind: 'task-item' as const,
                notebookId: selectedTaskItem!.notebookId,
                noteSnapshotRevision: selectedTaskItem!.snapshotRevision,
                taskConsent: true as const,
              }
            : {}),
          ...(existingNoteTarget
            ? {
                targetKind: 'note' as const,
                notebookId: selectedNote!.notebookId,
                noteSnapshotRevision: selectedNote!.snapshotRevision,
                noteConsent: true as const,
              }
            : {}),
          pageRevision: erya.page?.revision ?? 'none',
          folderRevision: selectedFolderRevision!,
          idempotencyKey: key,
          consent: true,
          ...(useModel && erya.model ? { modelRevision: erya.model.revision } : {}),
        }),
      );
      if (existingNoteTarget) setNoteConsent(false);
      if (existingTaskTarget) setTaskConsent(false);
      if (stickyTarget) setStickyConsent(false);
      if (groupTarget) setGroupConsent(false);
    } catch (e) {
      setEryaError(previewError(e));
      throw e;
    }
  };

  // 取缓存状态 + 订阅后续更新
  useEffect(() => {
    let cancelled = false;
    void window.urchin
      .invoke('ui.statusbar.getState', {})
      .then((res) => {
        if (!cancelled && res) {
          setState(res as StatusBarState);
        }
      })
      .catch((e) => {
        log.error('statusbar getState failed:', e);
      });
    const off = window.urchin.on('ui.statusbar.state', (payload) => {
      if (cancelled) return;
      setState(payload as StatusBarState);
    });
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  useEffect(() => {
    const off = window.urchin.on('ui.find.state', (payload) => {
      const open = (payload as { open?: boolean }).open === true;
      setFindOpen(open);
      if (open) {
        setFindQuery('');
        setFindMatches(null);
      }
    });
    return off;
  }, []);

  // 主题：直接设置 <html data-theme>，使 globals/tokens 变量生效
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', state.theme);
  }, [state.theme]);

  // 窗口标题（便于 E2E / a11y 识别悬浮层）
  useEffect(() => {
    document.title = 'Urchin Status Bar';
    document.documentElement.dataset.window = 'statusbar';
  }, []);

  const runFind = async (forward: boolean, query = findQuery): Promise<void> => {
    const result = (await window.urchin.invoke('ui.find.query', { query, forward })) as {
      matches: number;
    };
    setFindMatches(result.matches);
  };

  const closeFind = (): void => {
    setFindOpen(false);
    setFindQuery('');
    setFindMatches(null);
    void window.urchin.invoke('ui.find.close', {}).catch((e) => {
      log.error('find close failed:', e);
    });
  };

  const displayState = findOpen || eryaMode ? { ...state, suggestions: [], toast: null } : state;
  const suggestionsOpen = focused && displayState.suggestions.length > 0;
  const toast = suggestionsOpen ? null : displayState.toast;
  const hasPermissions =
    !!erya?.sourceView ||
    !!erya?.outbound ||
    !!erya?.tasks.some((task) => task.state === 'awaiting_approval' && task.approval);
  // 输入区打开时一次性预留工具提示空间，悬停不再改变原生窗口高度。
  const panelHeight = eryaMode
    ? 480
    : findOpen
      ? 44
      : state.collapsed
        ? 0
        : suggestionsOpen
          ? SUGGESTIONS_PANEL_HEIGHT
          : toast
            ? TOAST_PANEL_HEIGHT
            : 0;

  // 上报额外面板高度，主进程据此调整窗口高度（向上展开）
  useEffect(() => {
    void window.urchin
      // 会话开关只切换可见内容；原生承载区域在进入二丫模式时一次性就位。
      .invoke('ui.statusbar.setExpanded', { panelHeight, pagePanel: eryaMode })
      .catch((e) => {
        log.error('statusbar setExpanded failed:', e);
      });
  }, [panelHeight, eryaMode]);

  const handleAction = (action: StatusBarAction): void => {
    void window.urchin.invoke('ui.statusbar.action', action).catch((e) => {
      log.error('statusbar action failed:', e);
    });
  };

  const eryaControls = (
    <section className="erya-controls" aria-label="二丫本地预览授权">
      <p>未选协作目标时为普通对话。操作书签、笔记等内容时，才需要选择目标并确认读取权限。</p>
      <label>
        <input
          aria-label="本次使用二丫模型"
          type="checkbox"
          disabled={!erya?.model}
          checked={useModel}
          onChange={(e) => {
            setUseModel(e.target.checked);
            setConsent(false);
          }}
        />
        本次使用模型{erya?.model ? `：${erya.model.settings.model}` : '（在设置 → 二丫中配置）'}
      </label>
      <label>
        写入目标
        <select
          aria-label="二丫写入目标"
          value={folder}
          onChange={(e) => {
            setFolder(e.target.value);
            setConsent(false);
          }}
        >
          <option value="">普通对话（不操作业务数据）</option>
          {erya?.mailTargets?.accounts.map((a) => (
            <option key={'mail-account:' + a.id} value={'mail-account:' + a.id}>
              邮件草稿：{a.title}
            </option>
          ))}
          {erya?.mailTargets?.messages.map((a) => (
            <option key={'mail-message:' + a.id} value={'mail-message:' + a.id}>
              所选邮件[{a.id.slice(0, 8)}]：{a.title}（缓存元数据，读取时核验）
            </option>
          ))}
          {erya?.mailTargets?.drafts.map((a) => (
            <option key={'mail-draft:' + a.id} value={'mail-draft:' + a.id}>
              已存邮件草稿[{a.id.slice(0, 8)}]：{a.title}
            </option>
          ))}
          {erya?.calendars?.map((c) => (
            <option key={'calendar:' + c.id} value={'calendar:' + c.id}>
              日历[{c.id.slice(0, 8)}]：{c.title}
            </option>
          ))}
          {erya?.notebookCollectionRevision && (
            <option value="newbook:notebooks">创建笔记本</option>
          )}
          {erya?.notebooks?.map((n) => (
            <option key={'rename:' + n.id} value={'rename:' + n.id}>
              改名笔记本[{n.id.slice(0, 8)}]：{n.title}
            </option>
          ))}
          {erya?.notebooks?.map((n) => (
            <option key={'layout:' + n.id} value={'layout:' + n.id}>
              画布布局[{n.id.slice(0, 8)}]：{n.title}
            </option>
          ))}
          {erya?.notebooks?.map((n) => (
            <option key={'summary:' + n.id} value={'summary:' + n.id}>
              画布归纳[{n.id.slice(0, 8)}]：{n.title}
            </option>
          ))}
          {erya?.notebooks?.map((n) => (
            <option key={'canvas:' + n.id} value={'canvas:' + n.id}>
              画布[{n.id.slice(0, 8)}]：{n.title}
            </option>
          ))}
          {erya?.stickies
            ?.filter((item) => !item.media)
            .map((item) => (
              <option key={'sticky:' + item.id} value={'sticky:' + item.id}>
                便签[{item.id.slice(0, 8)}]：{item.notebookTitle} / {item.label}
              </option>
            ))}
          {erya?.taskItems?.map((item) => (
            <option key={'task:' + item.id} value={'task:' + item.id}>
              任务[{item.id.slice(0, 8)}]：{item.notebookTitle} / {item.done ? '已完成' : '未完成'}{' '}
              / {item.label}
            </option>
          ))}
          {erya?.notebooks?.map((n) => (
            <option key={'tasks:' + n.id} value={'tasks:' + n.id}>
              任务清单[{n.id.slice(0, 8)}]：{n.title}
            </option>
          ))}
          {erya?.notebooks?.map((n) => (
            <option key={'notebook:' + n.id} value={'notebook:' + n.id}>
              笔记本：{n.title}
            </option>
          ))}
          {erya?.notes?.map((note) => (
            <option key={'note:' + note.id} value={'note:' + note.id}>
              笔记[{note.id.slice(0, 8)}]：{note.notebookTitle ?? note.notebookId} / {note.title}
            </option>
          ))}
          {erya?.folders.map((f) => (
            <option key={f.id} value={f.id}>
              {f.title}
            </option>
          ))}
        </select>
      </label>
      {erya && (
        <EryaWorkflowComposer
          key={erya.workspaceId + ':' + (erya.model?.revision ?? 'none')}
          data={erya}
          onExpanded={setWorkflowExpanded}
          expanded={workflowExpanded}
          enabled={
            useModel &&
            (erya.policy ? ['autonomous', 'full'].includes(erya.policy.config.mode) : consent)
          }
          onResult={(next) => {
            setErya(next);
            setConsent(false);
          }}
        />
      )}
      {!erya?.policy && mailTarget && (
        <label>
          <input
            type="checkbox"
            aria-label="允许本次读取所选邮件目标"
            checked={mailConsent}
            onChange={(e) => setMailConsent(e.target.checked)}
          />
          允许本次读取所选邮件/草稿及发件身份；外发、保存和发送分别确认
        </label>
      )}
      {calendarTarget && (
        <fieldset>
          <legend>日历读取范围（结束时间不含当天）</legend>
          <label>
            起始日期
            <input
              aria-label="日历起始日期"
              type="date"
              value={calendarStart}
              onChange={(e) => setCalendarStart(e.target.value)}
            />
          </label>
          <label>
            结束日期
            <input
              aria-label="日历结束日期"
              type="date"
              value={calendarEnd}
              onChange={(e) => setCalendarEnd(e.target.value)}
            />
          </label>
          {!erya?.policy && (
            <label>
              <input
                type="checkbox"
                aria-label="允许本次读取所选日历"
                checked={calendarConsent}
                onChange={(e) => setCalendarConsent(e.target.checked)}
              />
              允许本次读取所选日历及范围内日程；写入另行审批
            </label>
          )}
        </fieldset>
      )}
      {!erya?.policy && (
        <label>
          <input
            aria-label="允许本次读取当前页"
            type="checkbox"
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
          />
          允许本次读取当前页并准备
          {groupTarget
            ? layoutTarget
              ? '文字便签批量布局（需使用模型）'
              : '新总结便签（需使用模型）'
            : stickyTarget
              ? '文字便签修改（需使用模型）'
              : canvasTarget
                ? '新文字便签（需使用模型）'
                : existingTaskTarget
                  ? '任务修改（需使用模型）'
                  : existingNoteTarget
                    ? '笔记修改（需使用模型）'
                    : taskTarget
                      ? '单条任务（需使用模型）'
                      : noteTarget
                        ? '笔记（需使用模型）'
                        : '书签'}
          ；写入另行确认
        </label>
      )}
      {!erya?.policy && existingNoteTarget && (
        <label>
          <input
            type="checkbox"
            aria-label="允许本次读取所选笔记"
            checked={noteConsent}
            onChange={(e) => setNoteConsent(e.target.checked)}
          />
          允许本次读取所选笔记全文（最多16000字符）；模型外发另行确认
        </label>
      )}
      {!erya?.policy && existingTaskTarget && (
        <label>
          <input
            type="checkbox"
            aria-label="允许本次读取所选任务"
            checked={taskConsent}
            onChange={(e) => setTaskConsent(e.target.checked)}
          />
          允许本次读取所选任务文本和完成状态；发送给模型仍另行确认
        </label>
      )}
      {!erya?.policy && stickyTarget && (
        <label>
          <input
            type="checkbox"
            aria-label="允许本次读取所选便签"
            checked={stickyConsent}
            onChange={(e) => setStickyConsent(e.target.checked)}
          />
          允许本次读取所选文字便签和布局；发送给模型仍另行确认
        </label>
      )}
      {groupTarget && (
        <fieldset style={{ margin: 0, padding: 4 }}>
          <legend>选择2–4张文字便签，总正文最多16000字符</legend>
          <div style={{ maxHeight: 112, overflow: 'auto' }}>
            {erya?.stickies
              ?.filter((item) => item.notebookId === selectedTargetId && !item.media)
              .map((item) => (
                <label key={item.id} style={{ display: 'block' }}>
                  <input
                    type="checkbox"
                    aria-label={'选择来源便签[' + item.id + ']'}
                    checked={groupIds.includes(item.id)}
                    disabled={!groupIds.includes(item.id) && groupIds.length >= 4}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setGroupConsent(false);
                      setCalendarConsent(false);
                      setConsent(false);
                      setGroupIds((ids) =>
                        checked ? [...ids, item.id] : ids.filter((id) => id !== item.id),
                      );
                    }}
                  />
                  [{item.id.slice(0, 8)}] {item.label}
                </label>
              ))}
          </div>
          {!erya?.policy && (
            <label>
              <input
                type="checkbox"
                aria-label="允许本次读取所选便签组"
                checked={groupConsent}
                disabled={!groupReady}
                onChange={(e) => setGroupConsent(e.target.checked)}
              />
              允许本次读取这{groupIds.length}张便签的正文与布局；外发和
              {layoutTarget ? '批量移动' : '创建总结'}仍另行确认
            </label>
          )}
        </fieldset>
      )}
      <div className="erya-actions">
        <button
          disabled={!erya}
          onClick={() =>
            erya &&
            void preview({ action: 'show', workspaceId: erya.workspaceId }).catch((e) =>
              setEryaError(previewError(e)),
            )
          }
        >
          显示回复气泡 / 恢复任务
        </button>
        <button onClick={toggleErya}>返回地址输入</button>
      </div>
    </section>
  );

  return (
    <>
      {findOpen && (
        <div className="mb-1 flex items-center gap-1 rounded-md border border-border bg-surface p-1 shadow-md">
          <Search className="ml-1 h-4 w-4 shrink-0 text-text-secondary" />
          <input
            autoFocus
            aria-label="页内查找"
            value={findQuery}
            onChange={(event) => {
              const query = event.target.value;
              setFindQuery(query);
              void runFind(true, query).catch((error: unknown) => {
                log.error('find query failed:', error);
              });
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void runFind(!event.shiftKey).catch((error: unknown) => {
                  log.error('find query failed:', error);
                });
              } else if (event.key === 'Escape') {
                event.preventDefault();
                closeFind();
              }
            }}
            className="min-w-0 flex-1 bg-transparent px-1 text-sm text-text outline-none"
            placeholder="页内查找"
          />
          <span className="shrink-0 text-xs text-text-secondary">
            {findMatches !== null && findMatches > 0 ? `${findMatches} 项` : ''}
          </span>
          <button
            type="button"
            aria-label="上一个匹配"
            onClick={() => void runFind(false).catch(() => undefined)}
            className="rounded p-1 text-text-secondary hover:bg-surface-secondary hover:text-text"
          >
            <ChevronUp className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="下一个匹配"
            onClick={() => void runFind(true).catch(() => undefined)}
            className="rounded p-1 text-text-secondary hover:bg-surface-secondary hover:text-text"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="关闭页内查找"
            onClick={closeFind}
            className="rounded p-1 text-text-secondary hover:bg-surface-secondary hover:text-text"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      <StatusBar
        erya={{
          policyControls: erya ? (
            <EryaPolicyControls key={'policy:' + erya.workspaceId} data={erya} onChange={setErya} />
          ) : undefined,
          permissions:
            hasPermissions && erya ? (
              <>
                <EryaModelPanel key={erya.workspaceId} data={erya} onChange={setErya} />
                <EryaTaskApprovals
                  key={erya.workspaceId + ':tasks'}
                  data={erya}
                  onChange={setErya}
                />
              </>
            ) : undefined,
          data: erya,
          onDataChange: setErya,
          controls: eryaControls,
          controlsExpanded,
          onControlsExpanded: setControlsExpanded,
          modelLabel: useModel ? erya?.model?.settings.model : '本地模式',
          error: eryaError,
          active: eryaMode,
          scope: erya?.workspaceId ?? 'pending',
          canSend: !!erya && !erya.chatBusy,
          onToggle: toggleErya,
          onSend: sendErya,
        }}
        state={displayState}
        focused={focused}
        onAction={handleAction}
        onFocusChange={setFocused}
      />
    </>
  );
}
