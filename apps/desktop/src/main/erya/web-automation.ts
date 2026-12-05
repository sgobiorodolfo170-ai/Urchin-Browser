/**
 * WEB-01 网页只读观察合同（F003 第 2 步）。
 *
 * 本步只定义目标身份、观察租约与 ElementRef 记录的形状；目标解析、
 * 固定窄脚本与租约执行在 F003 第 3 步起加入。模型只能经 tab 资源引用
 * 目标，不接受外部传入的 webContents 或脚本。
 */
import type { WebContents } from 'electron';
import type { z } from 'zod';
import type { webRoleSchema } from '../../shared/erya-contract';

export const WEB_FRAME_REF = 'main' as const;

/** 观察与等待上限必须与 shared/erya-contract 的 schema 保持一致。 */
export const WEB_MAX_NODES = 500;
export const WEB_DEFAULT_MAX_NODES = 200;
export const WEB_MAX_BYTES = 65536;
export const WEB_DEFAULT_MAX_BYTES = 24576;
export const WEB_NAME_MAX_LENGTH = 160;
export const WEB_WAIT_MAX_MS = 10000;
export const WEB_WAIT_POLL_MS = 100;
export const WEB_WAIT_MAX_PROBES = 100;

/** 观察租约：绑定任务与文档版本，导航、帧替换或跨任务一律失效。 */
export const WEB_CAPTURE_TTL_MS = 60000;
export const WEB_CAPTURE_MAX_LIFETIME_MS = 300000;
export const WEB_MAX_CAPTURES_PER_DOCUMENT = 8;
export const WEB_MAX_REFS_PER_CAPTURE = 500;

export type WebObservedRole = z.infer<typeof webRoleSchema>;

/** 宿主解析出的真实页面目标；webContents 只在租约内部持有。 */
export interface WebPageTarget {
  readonly profileId: string;
  readonly workspaceId: string;
  readonly windowId: string;
  readonly tabId: string;
  readonly origin: string;
  readonly frameRef: typeof WEB_FRAME_REF;
  readonly documentRevision: string;
}

/** 不透明元素引用的宿主侧记录；path 与 fingerprint 永不返回模型。 */
export interface WebElementRecord {
  readonly ref: string;
  readonly role: WebObservedRole;
  readonly name: string;
  readonly tag: string;
  readonly interactive: boolean;
  readonly fingerprint: string;
  readonly path: string;
}

export interface WebCaptureLease {
  readonly captureId: string;
  readonly taskId: string;
  readonly target: WebPageTarget;
  readonly webContents: WebContents;
  readonly elements: Map<string, WebElementRecord>;
  readonly createdAt: number;
  lastUsedAt: number;
}
