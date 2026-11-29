/**
 * M23 Download Manager · 核心类
 *
 * 依据：契约 B §3.1 download.* 通道 / 04-模块全景 M23
 * 职责：
 * 1. 管理下载项集合（Map<id, DownloadItem>）
 * 2. create / update / get / list / cancel / pause / resume / clear / getCount 方法
 * 3. 事件分发（created / updated / completed / cancelled / removed）
 *
 * 设计理由（AGENTS.md §七.2 + §六 项目特化审查点「Single Source of Truth」）：
 * - 主进程是下载状态的唯一权威源，渲染层 store 只是镜像
 * - 状态由主进程内存管理，历史与断点经现有主库 KV 节流持久化
 * - id / startTime 为 readonly，创建后不可变；其余字段可变
 */
import { downloadItemSchema } from '@urchin/ipc-contract';
import type { DatabaseFacade } from '../storage';
import type { DownloadRecovery } from './types';
import { randomUUID } from 'node:crypto';
import type {
  DownloadCreateOptions,
  DownloadEvent,
  DownloadItem,
  DownloadState,
  DownloadEventListener,
} from './types';

/** 可被 update 修改的字段集合（排除 readonly 的 id / startTime）。 */
export type DownloadPatch = Partial<
  Pick<
    DownloadItem,
    | 'filename'
    | 'url'
    | 'state'
    | 'receivedBytes'
    | 'totalBytes'
    | 'savePath'
    | 'endTime'
    | 'mimeType'
    | 'engine'
    | 'resumable'
    | 'error'
  >
>;

/** 已结束（可清理）的下载状态。 */
const TERMINAL_STATES: ReadonlySet<DownloadState> = new Set([
  'completed',
  'cancelled',
  'interrupted',
]);

export class DownloadManager {
  private store?: DatabaseFacade;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private restoring?: (id: string) => void;
  private readonly recovery = new Map<string, DownloadRecovery>();
  private disposed = false;

  configurePersistence(store: DatabaseFacade, restore: (id: string) => void): void {
    this.store = store;
    this.restoring = restore;
    const records = store.get<unknown>('downloads.history.v1');
    if (!Array.isArray(records)) return;
    for (const raw of records.slice(0, 2000)) {
      const record = raw as { item?: unknown; recovery?: DownloadRecovery };
      const parsed = downloadItemSchema.safeParse(record?.item);
      if (!parsed.success) continue;
      const item: DownloadItem = parsed.data;
      if (['progressing', 'paused', 'queued'].includes(item.state)) item.state = 'interrupted';
      const r = record.recovery;
      if (
        r &&
        typeof r.partition === 'string' &&
        Array.isArray(r.urlChain) &&
        r.urlChain.every((url) => typeof url === 'string' && /^https?:\/\//i.test(url)) &&
        Number.isSafeInteger(r.offset) &&
        r.offset > 0 &&
        Number.isSafeInteger(r.length) &&
        r.length > r.offset
      ) {
        this.recovery.set(item.id, r);
      }
      item.resumable =
        item.engine !== 'media' &&
        item.engine !== 'blob' &&
        this.recovery.has(item.id) &&
        item.state !== 'completed' &&
        item.state !== 'cancelled';
      this.entries.set(item.id, item);
    }
  }
  getRecovery(id: string): DownloadRecovery | undefined {
    return this.recovery.get(id);
  }
  setRecovery(id: string, recovery: DownloadRecovery): void {
    if (this.ephemeralIds.has(id)) return;
    this.recovery.set(id, recovery);
    this.scheduleSave();
  }
  flush(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.store || this.disposed) return;
    this.store.set(
      'downloads.history.v1',
      this.list()
        .slice(0, 2000)
        .map((item) => ({ item, recovery: this.recovery.get(item.id) })),
    );
  }
  shutdown(): void {
    for (const [id, control] of this.controls) {
      try {
        control.pause();
      } catch {
        /* Job may already have finished. */
      }
      const item = this.entries.get(id);
      if (item && !TERMINAL_STATES.has(item.state))
        this.entries.set(id, { ...item, state: 'interrupted' });
    }
    this.flush();
    this.disposed = true;
    clearTimeout(this.saveTimer);
  }
  private scheduleSave(): void {
    if (!this.store || this.disposed || this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 1000);
    this.saveTimer.unref();
  }

  private readonly controls = new Map<string, { pause(): void; resume(): void; cancel(): void }>();

  bindControl(id: string, control: { pause(): void; resume(): void; cancel(): void }): void {
    this.controls.set(id, control);
  }

  unbindControl(id: string): void {
    this.controls.delete(id);
  }

  /** 下载项集合：id → DownloadItem */
  private readonly entries = new Map<string, DownloadItem>();
  /** 无痕下载 id：可参与本次运行的控制，但不进入列表与持久化。 */
  private readonly ephemeralIds = new Set<string>();

  /** 事件监听器：event → listeners[] */
  private readonly listeners = new Map<DownloadEvent, DownloadEventListener[]>();

  /**
   * 创建新的下载项。
   *
   * - state 默认 'progressing'
   * - receivedBytes 默认 0
   * - startTime 为当前时间戳
   * - 触发 'created' 事件
   *
   * @param opts 创建选项
   * @returns 新建的 DownloadItem
   */
  create(opts: DownloadCreateOptions, ephemeral = false): DownloadItem {
    const download: DownloadItem = {
      id: randomUUID(),
      filename: opts.filename,
      url: opts.url,
      state: 'progressing',
      receivedBytes: 0,
      totalBytes: opts.totalBytes,
      savePath: opts.savePath,
      startTime: Date.now(),
      mimeType: opts.mimeType,
    };

    this.entries.set(download.id, download);
    if (ephemeral) this.ephemeralIds.add(download.id);
    this.emit('created', download);
    return download;
  }

  /**
   * 部分更新下载项（仅可变字段）。
   *
   * - 触发 'updated' 事件
   * - 若 state 变更为 'completed'，自动填充 endTime（未提供时取当前时间），并触发 'completed' 事件
   * - 若 state 变更为 'cancelled'，触发 'cancelled' 事件
   *
   * @param id 下载项 ID
   * @param patch 待更新的字段
   * @returns 更新后的 DownloadItem
   * @throws 若下载项不存在
   */
  update(id: string, patch: DownloadPatch): DownloadItem {
    const existing = this.entries.get(id);
    if (!existing) {
      throw new Error(`Download not found: ${id}`);
    }

    const prevState = existing.state;
    const updated: DownloadItem = {
      ...existing,
      ...patch,
      id: existing.id,
      startTime: existing.startTime,
    };

    // 状态变为 completed 时填充 endTime
    if (patch.state === 'completed' && prevState !== 'completed' && updated.endTime === undefined) {
      updated.endTime = Date.now();
    }

    this.entries.set(id, updated);
    this.emit('updated', updated);

    if (patch.state === 'completed' && prevState !== 'completed') {
      this.emit('completed', updated);
    } else if (patch.state === 'cancelled' && prevState !== 'cancelled') {
      this.emit('cancelled', updated);
    }

    return updated;
  }

  /**
   * 按 id 获取下载项。
   *
   * @param id 下载项 ID
   * @returns 下载项；不存在时返回 undefined
   */
  get(id: string): DownloadItem | undefined {
    return this.entries.get(id);
  }

  /**
   * 列出全部下载项，按 startTime 降序排序（最新在前）。
   *
   * @returns 排序后的 DownloadItem 数组
   */
  list(): DownloadItem[] {
    const all = Array.from(this.entries.values()).filter((item) => !this.ephemeralIds.has(item.id));
    all.sort((a, b) => b.startTime - a.startTime);
    return all;
  }

  /**
   * 取消下载项。
   *
   * - 设置 state='cancelled'、endTime=当前时间
   * - 触发 'cancelled' 事件
   *
   * @param id 下载项 ID
   * @returns 更新后的 DownloadItem
   * @throws 若下载项不存在
   */
  cancel(id: string): DownloadItem {
    const existing = this.entries.get(id);
    if (!existing) {
      throw new Error(`Download not found: ${id}`);
    }

    if (existing.state === 'completed' || existing.state === 'cancelled') return existing;
    this.controls.get(id)?.cancel();

    const updated: DownloadItem = {
      ...existing,
      state: 'cancelled',
      resumable: false,
      endTime: Date.now(),
    };

    this.entries.set(id, updated);
    this.emit('cancelled', updated);
    return updated;
  }

  /**
   * 暂停下载项。
   *
   * - 设置 state='paused'
   * - 触发 'updated' 事件
   *
   * @param id 下载项 ID
   * @returns 更新后的 DownloadItem
   * @throws 若下载项不存在
   */
  pause(id: string): DownloadItem {
    const existing = this.entries.get(id);
    if (!existing) {
      throw new Error(`Download not found: ${id}`);
    }

    if (existing.state === 'completed' || existing.state === 'cancelled') return existing;
    this.controls.get(id)?.pause();

    const updated: DownloadItem = {
      ...existing,
      state: 'paused',
    };

    this.entries.set(id, updated);
    this.emit('updated', updated);
    return updated;
  }

  /**
   * 恢复下载项。
   *
   * - 设置 state='progressing'
   * - 触发 'updated' 事件
   *
   * @param id 下载项 ID
   * @returns 更新后的 DownloadItem
   * @throws 若下载项不存在
   */
  resume(id: string): DownloadItem {
    const existing = this.entries.get(id);
    if (!existing) {
      throw new Error(`Download not found: ${id}`);
    }

    if (existing.state === 'completed' || existing.state === 'cancelled') return existing;
    const control = this.controls.get(id);
    if (!control && this.restoring) {
      if (!existing.resumable) throw new Error('此任务不能续传，请重新探索资源后下载');
      this.restoring(id);
    } else control?.resume();

    const updated: DownloadItem = {
      ...(this.entries.get(id) ?? existing),
      state: 'progressing',
      error: undefined,
    };

    this.entries.set(id, updated);
    this.emit('updated', updated);
    return updated;
  }

  /**
   * 清理下载项。
   *
   * - 提供 id：删除指定下载项（无论状态）
   * - 不提供 id：删除所有已结束（completed / cancelled / interrupted）的下载项
   *
   * 每个被删除的下载项各触发一次 'removed' 事件。
   *
   * @param id 下载项 ID（可选）
   * @returns 被删除的下载项数量
   */
  clear(id?: string): number {
    if (id !== undefined) {
      const existing = this.entries.get(id);
      if (!existing) {
        return 0;
      }
      this.controls.get(id)?.cancel();
      this.controls.delete(id);
      this.recovery.delete(id);
      this.ephemeralIds.delete(id);
      this.entries.delete(id);
      this.emit('removed', existing);
      return 1;
    }

    let count = 0;
    for (const [currentId, download] of this.entries) {
      if (TERMINAL_STATES.has(download.state) && !download.resumable) {
        this.controls.get(currentId)?.cancel();
        this.controls.delete(currentId);
        this.recovery.delete(currentId);
        this.ephemeralIds.delete(currentId);
        this.entries.delete(currentId);
        this.emit('removed', download);
        count++;
      }
    }
    return count;
  }

  /** 获取下载项总数。 */
  getCount(): number {
    return this.list().length;
  }

  /** 注册事件监听。 */
  on(event: DownloadEvent, listener: DownloadEventListener): void {
    const arr = this.listeners.get(event) ?? [];
    arr.push(listener);
    this.listeners.set(event, arr);
  }

  /** 移除事件监听。 */
  off(event: DownloadEvent, listener: DownloadEventListener): void {
    const arr = this.listeners.get(event);
    if (!arr) return;
    const idx = arr.indexOf(listener);
    if (idx >= 0) {
      arr.splice(idx, 1);
    }
  }

  /** 分发事件。 */
  private emit(event: DownloadEvent, download: DownloadItem): void {
    const ephemeral = this.ephemeralIds.has(download.id);
    if (!ephemeral) this.scheduleSave();
    if (!ephemeral && (event === 'completed' || event === 'cancelled' || event === 'removed'))
      this.flush();
    const arr = this.listeners.get(event);
    if (!arr) return;
    for (const listener of arr) {
      listener(download);
    }
  }
}
