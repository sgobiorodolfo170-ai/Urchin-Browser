/**
 * 左侧栏模块入口 handlers（App 域 hook，
 * refactor-plan-p2 §2.3 步骤 7，代码自 App.tsx 原样迁出）
 *
 * 打开各模块标签页的统一入口集合（设置/GenOffice 主页/pi/邮箱/笔记/DeepSeek
 * Harness），只被左侧栏按钮消费。各入口的 toggle/复用语义见各 handler 注释。
 * hook 仅做代码组织：标签列表（tabs/activeTabId）与全局 toast / 服务状态
 * （actionToast / piServiceState / dshStarting）的真源仍在 App，经 options 注入。
 *
 * 唯一性（2026-12-05 用户指令）：左侧栏功能页在每个窗口内只保留一个实例。
 * 若实例存在于其它工作区，点击按钮时把它移动到当前工作区（保持 webContents
 * 与页面运行状态）再激活——用户留在当前工作区，而不是被切到实例原工作区。
 */
import { useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { TabSnapshot } from '../tabs/types';
import { getCurrentWindowId } from './current-window';
import { sameServiceOrigin } from '../../shared/dsh-url';
import type { PaneId } from '../panes/use-split-panes';
import { DEFAULT_WORKSPACE_ID, INCOGNITO_WORKSPACE_ID } from '../workspaces/types';

/** pi 托管服务状态（ADR-014：常驻服务，侧栏 π 按钮状态灯依据） */
export type PiServiceState = 'stopped' | 'starting' | 'running' | 'error';

export interface UseModuleOpenersOptions {
  readonly tabs: readonly TabSnapshot[];
  readonly activeTabId: number | null;
  /** 通用操作 toast（截图/翻译/DeepSeek Harness 等反馈，3 秒自动消失） */
  readonly setActionToast: Dispatch<SetStateAction<string | null>>;
  readonly setPiServiceState: Dispatch<SetStateAction<PiServiceState>>;
  /** DeepSeek Harness 启动中标记（启动完成（成功/失败）后再消失） */
  readonly setDshStarting: Dispatch<SetStateAction<boolean>>;
  /** 左栏（主界面）当前工作区：功能页实例应落位到这里。 */
  readonly currentWorkspaceId: string;
  /** 双栏开启时的右栏工作区（dsh/pi 入口按焦点栏落位）。 */
  readonly rightWorkspaceId: string;
  /** 双栏是否开启。 */
  readonly splitEnabled: boolean;
}

export function useModuleOpeners({
  tabs,
  activeTabId,
  setActionToast,
  setPiServiceState,
  setDshStarting,
  currentWorkspaceId,
  rightWorkspaceId,
  splitEnabled,
}: UseModuleOpenersOptions) {
  /** 按栏解析功能页应落位的工作区（双栏右栏 → 右栏工作区；否则左栏当前工作区）。 */
  const workspaceForPane = useCallback(
    (paneId: PaneId = 'left'): string =>
      splitEnabled && paneId === 'right' ? rightWorkspaceId : currentWorkspaceId,
    [splitEnabled, rightWorkspaceId, currentWorkspaceId],
  );

  /**
   * 功能页唯一实例的选择：
   * 优先目标工作区内的实例；其次任一无痕边界之外的实例（稍后移动过来）。
   * 无痕工作区与非无痕工作区之间不移动（session 隔离），返回 undefined，
   * 由调用方在目标工作区新建。
   */
  const findReusableTab = useCallback(
    (matches: readonly TabSnapshot[], targetWorkspaceId: string): TabSnapshot | undefined => {
      const inTarget = matches.find(
        (t) => (t.workspaceId ?? DEFAULT_WORKSPACE_ID) === targetWorkspaceId,
      );
      if (inTarget) return inTarget;
      return matches.find((t) => {
        const sourceWorkspaceId = t.workspaceId ?? DEFAULT_WORKSPACE_ID;
        return (
          sourceWorkspaceId !== targetWorkspaceId &&
          sourceWorkspaceId !== INCOGNITO_WORKSPACE_ID &&
          targetWorkspaceId !== INCOGNITO_WORKSPACE_ID
        );
      });
    },
    [],
  );

  /**
   * 激活已存在的功能页；若实例在其它工作区，先移动到目标工作区再激活。
   * 这就是「穿越」语义：功能页连同运行状态（登录态、页面内存、dsh/pi 服务
   * 连接）整体搬过来，用户不会被切到它原来的工作区。
   */
  const activateExistingTab = useCallback(
    async (existing: TabSnapshot, targetWorkspaceId: string): Promise<void> => {
      const sourceWorkspaceId = existing.workspaceId ?? DEFAULT_WORKSPACE_ID;
      if (sourceWorkspaceId !== targetWorkspaceId) {
        try {
          const moved = (await window.urchin.invoke('tab.moveToWorkspace', {
            tabId: existing.id,
            workspaceId: targetWorkspaceId,
          })) as { moved?: boolean };
          if (moved?.moved !== true) {
            setActionToast('无法将功能页移动到当前工作区');
            return;
          }
        } catch (e) {
          console.error('Failed to move feature tab to workspace:', e);
          setActionToast('移动功能页失败');
          return;
        }
      }
      try {
        await window.urchin.invoke('tab.setActive', { tabId: existing.id });
      } catch (e) {
        console.error('Failed to activate feature tab:', e);
      }
    },
    [setActionToast],
  );

  // 打开设置标签页：如果已有设置标签页则移动/激活它，不重复创建。
  // toggle 行为：当前已激活设置页则关闭它；否则激活或创建。
  // 注意：URL 规范化会加末尾斜杠（urchin://settings/），用 startsWith 兼容两种形式
  const handleOpenSettings = useCallback(async () => {
    const existing = findReusableTab(
      tabs.filter((t) => t.url?.startsWith('urchin://settings')),
      currentWorkspaceId,
    );
    if (existing) {
      const existingWorkspaceId = existing.workspaceId ?? DEFAULT_WORKSPACE_ID;
      if (existing.id === activeTabId && existingWorkspaceId === currentWorkspaceId) {
        // 当前设置页已激活（且就在本工作区）：关闭它
        try {
          await window.urchin.invoke('tab.close', { tabId: existing.id });
        } catch (e) {
          console.error('Failed to close settings tab:', e);
        }
      } else {
        // 设置页存在（可能在其他工作区）：移动/激活
        await activateExistingTab(existing, currentWorkspaceId);
      }
      return;
    }
    // 没有设置标签页，创建新的（显式归属当前工作区，避免活动标签竞态）
    try {
      await window.urchin.invoke('tab.create', {
        windowId: await getCurrentWindowId(),
        url: 'urchin://settings',
        active: true,
        workspaceId: currentWorkspaceId,
      });
    } catch (e) {
      console.error('Failed to open settings tab:', e);
    }
  }, [tabs, activeTabId, currentWorkspaceId, findReusableTab, activateExistingTab]);

  // 打开 GenOffice 文档主页（阶段 4.5）：已有主页标签则移动/激活，否则新建
  const handleOpenGenOfficeHome = useCallback(async () => {
    const existing = findReusableTab(
      tabs.filter((t) => t.url?.startsWith('urchin://genoffice-home')),
      currentWorkspaceId,
    );
    if (existing) {
      await activateExistingTab(existing, currentWorkspaceId);
      return;
    }
    try {
      await window.urchin.invoke('tab.create', {
        windowId: await getCurrentWindowId(),
        url: 'urchin://genoffice-home',
        active: true,
        workspaceId: currentWorkspaceId,
      });
    } catch (e) {
      console.error('Failed to open GenOffice home tab:', e);
    }
  }, [tabs, currentWorkspaceId, findReusableTab, activateExistingTab]);

  // 打开 pi 模块（ADR-014）：确保服务运行 → 直接打开/聚焦 pi 聊天页（http 标签）。
  // 服务常驻——关 pi 标签不停服务；无启动器中间页；无 toggle 关闭语义。
  // origin 匹配复用标签（兼容页面导航后 token 丢失、URL 变化）。
  const handleOpenPi = useCallback(
    async (paneId: PaneId = 'left') => {
      const targetWorkspaceId = workspaceForPane(paneId);
      let piUrl: string | null = null;
      let piState: string | undefined;
      try {
        const s = (await window.urchin.invoke('pihost.status', {})) as {
          state?: string;
          url?: string;
        };
        piState = s.state;
        if (s.state === 'running' && typeof s.url === 'string') piUrl = s.url;
      } catch {
        // IPC 未就绪：提示错误
        setActionToast('pi 服务状态查询失败');
        setPiServiceState('error');
        return;
      }

      // starting：服务正在启动，提示等待
      if (piState === 'starting') {
        setActionToast('正在启动 pi…');
        return;
      }

      // stopped / error：启动服务（launch 幂等，error 态会重启）
      if (!piUrl) {
        setPiServiceState('starting');
        setActionToast('正在启动 pi…');
        try {
          const res = (await window.urchin.invoke('pihost.launch', {})) as {
            url?: string;
          };
          if (typeof res.url === 'string') {
            piUrl = res.url;
          } else {
            throw new Error('launch returned no url');
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          setActionToast(`pi 启动失败：${msg}`);
          setPiServiceState('error');
          return;
        }
      }

      // 服务就绪：按 origin 复用/新建 pi 标签（跨工作区时移动实例）
      const targetOrigin = (() => {
        try {
          return piUrl ? new URL(piUrl).origin : null;
        } catch {
          return null;
        }
      })();
      const matches = targetOrigin
        ? tabs.filter((t) => {
            try {
              return t.url && new URL(t.url).origin === targetOrigin;
            } catch {
              return false;
            }
          })
        : [];
      const existing = targetOrigin ? findReusableTab(matches, targetWorkspaceId) : undefined;
      if (existing) {
        await activateExistingTab(existing, targetWorkspaceId);
        return;
      }
      try {
        await window.urchin.invoke('tab.create', {
          windowId: await getCurrentWindowId(),
          url: piUrl,
          active: true,
          workspaceId: targetWorkspaceId,
          ...(paneId === 'right' ? { paneId } : {}),
        });
      } catch (e) {
        console.error('Failed to open pi tab:', e);
      }
    },
    [
      tabs,
      setActionToast,
      setPiServiceState,
      workspaceForPane,
      findReusableTab,
      activateExistingTab,
    ],
  );

  /**
   * 打开邮箱标签页（M25）：toggle 模式——已存在则移动/激活，否则创建。
   * 与 handleOpenAi 同模式：urchin://mail 内部页由 React MailView 渲染。
   */
  const handleOpenMail = useCallback(async () => {
    const existing = findReusableTab(
      tabs.filter((t) => t.url?.startsWith('urchin://mail')),
      currentWorkspaceId,
    );
    if (existing) {
      if (existing.id !== activeTabId) {
        await activateExistingTab(existing, currentWorkspaceId);
      }
      return;
    }
    try {
      await window.urchin.invoke('tab.create', {
        windowId: await getCurrentWindowId(),
        url: 'urchin://mail',
        active: true,
        workspaceId: currentWorkspaceId,
      });
    } catch (e) {
      console.error('Failed to open mail tab:', e);
    }
  }, [tabs, activeTabId, currentWorkspaceId, findReusableTab, activateExistingTab]);

  /**
   * 打开笔记 / 便利贴页（M27）：toggle 模式——已存在则移动/激活，否则创建。
   * 与邮箱一致：urchin://notebook 内部页由 React NotebookView 渲染。
   */
  const handleOpenNotebook = useCallback(async () => {
    const existing = findReusableTab(
      tabs.filter((t) => t.url?.startsWith('urchin://notebook')),
      currentWorkspaceId,
    );
    if (existing) {
      if (existing.id !== activeTabId) {
        await activateExistingTab(existing, currentWorkspaceId);
      }
      return;
    }
    try {
      await window.urchin.invoke('tab.create', {
        windowId: await getCurrentWindowId(),
        url: 'urchin://notebook',
        active: true,
        workspaceId: currentWorkspaceId,
      });
    } catch (e) {
      console.error('Failed to open notebook tab:', e);
    }
  }, [tabs, activeTabId, currentWorkspaceId, findReusableTab, activateExistingTab]);

  /**
   * 打开手机互传页（2026-12-10 用户指令；2026-12-11 改为标签页）。
   * 与笔记 / 邮箱一致：urchin://phone-link 由 React PhoneLinkPage 渲染，
   * 已有实例则移动/激活，不重复创建。
   */
  const handleOpenPhoneLink = useCallback(async () => {
    const existing = findReusableTab(
      tabs.filter((t) => t.url?.startsWith('urchin://phone-link')),
      currentWorkspaceId,
    );
    if (existing) {
      if (existing.id !== activeTabId) {
        await activateExistingTab(existing, currentWorkspaceId);
      }
      return;
    }
    try {
      await window.urchin.invoke('tab.create', {
        windowId: await getCurrentWindowId(),
        url: 'urchin://phone-link',
        active: true,
        workspaceId: currentWorkspaceId,
      });
    } catch (e) {
      console.error('Failed to open phone link tab:', e);
    }
  }, [tabs, activeTabId, currentWorkspaceId, findReusableTab, activateExistingTab]);

  /**
   * 打开 DeepSeek Harness 标签页：启动 dsh web 子进程 → 在浏览器标签页打开前端。
   * 与 piWeb 不同：关闭该标签页后自动停止后端（主进程 tab-lifecycle 绑定）。
   * toggle 语义：已激活则关闭标签（触发后端停止）；未激活则移动/激活；未运行则启动。
   */
  const handleOpenDeepSeekHarness = useCallback(
    async (paneId: PaneId = 'left') => {
      const targetWorkspaceId = workspaceForPane(paneId);
      // 查 dsh 服务状态：running 则复用/激活标签
      let dshUrl: string | null = null;
      try {
        const s = (await window.urchin.invoke('dsh.status', {})) as {
          state?: string;
          url?: string;
        };
        if (s.state === 'running' && typeof s.url === 'string') dshUrl = s.url;
      } catch {
        // 状态查询失败：回落到启动流程
      }
      if (dshUrl) {
        // §7.1 修复（2026-11-06）：认证 URL 在 303 重定向后 tab.url 是干净 URL，
        // 旧 startsWith(dshUrl) 必然落空 → 已开标签找不到 → 重复开。改为 origin
        // 匹配（与主进程 tab-lifecycle、pinner 同型），toggle 语义恢复正常。
        const dshTab = findReusableTab(
          tabs.filter((t) => typeof t.url === 'string' && sameServiceOrigin(t.url, dshUrl)),
          targetWorkspaceId,
        );
        if (dshTab) {
          const dshWorkspaceId = dshTab.workspaceId ?? DEFAULT_WORKSPACE_ID;
          if (dshTab.id === activeTabId && dshWorkspaceId === targetWorkspaceId) {
            // 已激活（且就在目标工作区）→ 关闭标签（触发后端停止）
            try {
              await window.urchin.invoke('tab.close', { tabId: dshTab.id });
            } catch (e) {
              console.error('Failed to close dsh tab:', e);
            }
          } else {
            await activateExistingTab(dshTab, targetWorkspaceId);
          }
          return;
        }
        // 服务运行但标签已关闭 → 新开标签
        try {
          await window.urchin.invoke('tab.create', {
            windowId: await getCurrentWindowId(),
            url: dshUrl,
            active: true,
            workspaceId: targetWorkspaceId,
            ...(paneId === 'right' ? { paneId } : {}),
          });
        } catch (e) {
          console.error('Failed to open dsh tab:', e);
        }
        return;
      }
      // 未运行 → launch → 打开标签
      setDshStarting(true);
      try {
        const res = (await window.urchin.invoke('dsh.launch', {})) as {
          url: string;
          port: number;
        };
        await window.urchin.invoke('tab.create', {
          windowId: await getCurrentWindowId(),
          url: res.url,
          active: true,
          workspaceId: targetWorkspaceId,
          ...(paneId === 'right' ? { paneId } : {}),
        });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        setActionToast(`DeepSeek Harness 启动失败：${message}`);
        console.error('Failed to launch dsh:', e);
      } finally {
        setDshStarting(false);
      }
    },
    [
      tabs,
      activeTabId,
      setActionToast,
      setDshStarting,
      workspaceForPane,
      findReusableTab,
      activateExistingTab,
    ],
  );

  return {
    handleOpenSettings,
    handleOpenGenOfficeHome,
    handleOpenPi,
    handleOpenMail,
    handleOpenNotebook,
    handleOpenPhoneLink,
    handleOpenDeepSeekHarness,
  } as const;
}
