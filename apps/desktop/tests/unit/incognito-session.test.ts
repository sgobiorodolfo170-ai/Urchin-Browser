/**
 * 无痕工作区会话清理单测（2026-12-04）。
 *
 * 验证：
 * 1. 关闭无痕工作区最后一个标签 → 清空内存分区（Cookie/存储/缓存/认证）
 * 2. 仍有其它无痕标签存活（含另一窗口）→ 不清，避免登出在用页面
 * 3. 关闭非无痕标签 → 不清
 * 4. 卸载后不再响应
 *
 * 背景：无痕分区不落盘，但会随进程存活；关标签只销毁 webContents、不碰 session，
 * 因此重开仍是登录态——清理必须由本监听负责。
 */
import { describe, expect, it, vi } from 'vitest';
import { INCOGNITO_WORKSPACE_ID } from '@urchin/ipc-contract';
import {
  installIncognitoSessionCleaner,
  type IncognitoTabManagerLike,
  type IncognitoTabSnapshotLike,
} from '../../src/main/workspaces/incognito-session';

/** 极简 TabManager 替身：模拟「先摘集合再 emit removed」的既有顺序。 */
function createTabs(initial: IncognitoTabSnapshotLike[]) {
  const live = [...initial];
  const listeners = new Set<(snapshot: IncognitoTabSnapshotLike) => void>();
  const tabs: IncognitoTabManagerLike & { close(index: number): void } = {
    on: (_event, listener) => {
      listeners.add(listener);
    },
    off: (_event, listener) => {
      listeners.delete(listener);
    },
    query: () => [...live],
    close: (index: number) => {
      const [removed] = live.splice(index, 1);
      if (!removed) return;
      for (const listener of listeners) listener(removed);
    },
  };
  return tabs;
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('installIncognitoSessionCleaner', () => {
  it('clears the incognito session when the last incognito tab closes', async () => {
    const tabs = createTabs([{ workspaceId: INCOGNITO_WORKSPACE_ID }]);
    const clearSessionData = vi.fn(() => Promise.resolve());
    installIncognitoSessionCleaner({ tabs, clearSessionData });

    tabs.close(0);
    await flush();

    expect(clearSessionData).toHaveBeenCalledTimes(1);
  });

  it('keeps the session while another incognito tab is still open', async () => {
    const tabs = createTabs([
      { workspaceId: INCOGNITO_WORKSPACE_ID },
      { workspaceId: INCOGNITO_WORKSPACE_ID },
    ]);
    const clearSessionData = vi.fn(() => Promise.resolve());
    installIncognitoSessionCleaner({ tabs, clearSessionData });

    tabs.close(0);
    await flush();
    expect(clearSessionData).not.toHaveBeenCalled();

    tabs.close(0);
    await flush();
    expect(clearSessionData).toHaveBeenCalledTimes(1);
  });

  it('ignores tabs of other workspaces', async () => {
    const tabs = createTabs([{ workspaceId: 'default' }, { workspaceId: 'w1' }]);
    const clearSessionData = vi.fn(() => Promise.resolve());
    installIncognitoSessionCleaner({ tabs, clearSessionData });

    tabs.close(0);
    tabs.close(0);
    await flush();

    expect(clearSessionData).not.toHaveBeenCalled();
  });

  it('stops reacting after dispose', async () => {
    const tabs = createTabs([{ workspaceId: INCOGNITO_WORKSPACE_ID }]);
    const clearSessionData = vi.fn(() => Promise.resolve());
    const dispose = installIncognitoSessionCleaner({ tabs, clearSessionData });
    dispose();

    tabs.close(0);
    await flush();

    expect(clearSessionData).not.toHaveBeenCalled();
  });
});
