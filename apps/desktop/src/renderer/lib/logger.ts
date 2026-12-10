/**
 * 渲染层 Logger（P1-11 修复；2026-12-10 补 IPC 转发）。
 *
 * 替换渲染层裸 console.error，提供结构化日志：
 * - dev 模式：pretty console（✗/⚠ + module + message + error）
 * - prod 模式：JSON console.error（保留给 DevTools / Electron 原生日志）
 * - 两种模式均经 `logs.forward` 转发到主进程结构化日志，设置页「运行日志」可见。
 *
 * 不 import @urchin/logger（Node 端用 process.pid/process.env，渲染层 bundling
 * 需额外 polyfill）；转发只 sends error/warn 两级 + 归一化错误文本，主进程负责脱敏落盘。
 *
 * 转发失败静默：日志系统不能反过来制造业务错误或递归 console.error。
 */

/** 渲染层 Logger 接口（@urchin/logger 的子集）。 */
export interface RendererLogger {
  error(msg: string, error?: unknown): void;
  warn(msg: string, error?: unknown): void;
}

/*
 * Vite 构建期常量 import.meta.env.DEV 的最小类型声明。
 * tsconfig types 只有 "node"（无 vite/client），主/渲染/测试共用同一 tsconfig；
 * 渲染层代码由 Vite 构建，DEV 在 dev 构建静态替换为 true、prod 为 false。
 */
declare global {
  interface ImportMetaEnv {
    readonly DEV?: boolean;
  }
  interface ImportMeta {
    readonly env?: ImportMetaEnv;
  }
}

/** Vite 注入的 dev/prod 标志（构建期替换，非运行期判断）。 */
const isDev = Boolean(import.meta.env?.DEV);
const MAX_FIELD = 2000;

/** 错误对象归一为字符串：Error→message；string 原样；对象 JSON 序列化（避免 '[object Object]'）。 */
function toErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error) ?? 'unknown';
  } catch {
    // 循环引用等不可序列化对象：JSON.stringify 抛错时兜底
    return '[unserializable]';
  }
}

function clip(value: string): string {
  return value.length > MAX_FIELD ? `${value.slice(0, MAX_FIELD)}…` : value;
}

/** 经 preload 的 typedInvoke 转发到主进程 logs.forward；无 preload 环境静默跳过。 */
function forward(level: 'ERROR' | 'WARN', module: string, message: string, error?: unknown): void {
  try {
    if (typeof window === 'undefined') return;
    const invoke = window.urchin?.invoke;
    if (!invoke) return;
    const safeModule = module.replace(/[^a-zA-Z0-9._/-]/g, '-').slice(0, 64) || 'renderer';
    const errorStr = error === undefined ? undefined : clip(toErrorMessage(error));
    void invoke('logs.forward', {
      level,
      module: safeModule,
      message: clip(message) || '(empty)',
      ...(errorStr ? { error: errorStr } : {}),
    }).catch(() => undefined);
  } catch {
    /* 上报通道不可用：忽略，绝不递归打日志 */
  }
}

/**
 * 创建渲染层 Logger 实例。
 *
 * @param module 模块名（如 'app' / 'status-bar' / 'omnibox'），用于日志定位
 */
export function createLogger(module: string): RendererLogger {
  function emit(level: 'ERROR' | 'WARN', msg: string, error?: unknown): void {
    const errorStr = error === undefined ? undefined : toErrorMessage(error);

    if (isDev) {
      // dev：人类可读，带图标和颜色
      const tag = level === 'ERROR' ? '✗' : '⚠';
      const errPart = errorStr ? ` → ${errorStr}` : '';
      const line = `${tag} [${module}] ${msg}${errPart}`;
      if (level === 'ERROR') {
        console.error(line);
      } else {
        console.warn(line);
      }
    } else {
      // prod：JSON 结构化，保留给 DevTools / Electron 原生日志
      const entry = JSON.stringify({
        timestamp: new Date().toISOString(),
        level,
        module,
        message: msg,
        error: errorStr,
      });
      if (level === 'ERROR') {
        console.error(entry);
      } else {
        console.warn(entry);
      }
    }
    forward(level, module, msg, error);
  }

  return {
    error: (msg, error) => emit('ERROR', msg, error),
    warn: (msg, error) => emit('WARN', msg, error),
  };
}
