/**
 * Vite 多入口配置（SC1 决策：单 vite.config.ts 多入口）
 *
 * 三个构建目标（通过 --mode 传入）：
 * 1. main：主进程，CommonJS + Node 环境
 * 2. preload：preload 脚本，CommonJS + Node 环境（沙箱限制）
 * 3. renderer：渲染进程，ESM + 浏览器环境（React）
 *
 * 开发模式（vite 不带 build）启动 renderer dev server。
 *
 * 注意：根 package.json 含 "type": "module"，但 main/preload 构建为 CJS，
 * 因此通过 cjsMarker 插件在输出目录写入 {"type":"commonjs"} 的 package.json，
 * 确保 Node.js 以 CJS 模式加载主进程与 preload。
 */
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';

/** Node.js 内置模块列表（用于 external 化，避免 Vite 当作浏览器模块处理） */
const nodeBuiltins = [
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
  'electron',
  'better-sqlite3',
  // ws 的可选原生加速模块：不打包。二者未安装时 ws 自动回退纯 JS；
  // 若被打包，ws 会拿到一个没有 mask/unmask 的空模块，WebSocket 收到
  // ≥32 字节消息时抛「i.unmask is not a function」并中断传输（2026-12-11 实测）。
  // 与 build-pi-web.mjs 的 nativeExternals 同一口径。
  'bufferutil',
  'utf-8-validate',
].filter((m) => m !== 'sqlite' && m !== 'node:sqlite'); // node:sqlite 由桩模块替代（见 stubAliases）

/**
 * 运行时桩模块别名（覆盖 nodeBuiltins 中的 external 项）。
 *
 * 历史背景：`node:sqlite` 是 Node.js 22.5+ 才加入的内置模块，早期 Urchin 的
 * Electron 32.3.3（Node.js 20.x）没有该模块。undici 的 SqliteCacheStore 在模块
 * 顶层执行 `require("node:sqlite")`，若不处理会导致主进程启动即崩溃
 * （ERR_UNKNOWN_BUILTIN_MODULE）。当时代用桩模块顶替：顶层 require 成功，
 * DatabaseSync 仅在实例化时抛错（Urchin 不使用 SqliteCacheStore，永不触发）。
 *
 * 现状（Electron 43 / Node 24 已内置 node:sqlite）：本别名作为早期兼容保留，
 * 继续指向桩模块以维持既有构建行为；如需启用原生 SqliteCacheStore 再移除本别名。
 *
 * 必须放在 resolve.alias 中且优先级高于 rollupOptions.external，才能让 rollup
 * 真正打包桩模块而不是保留 `require("node:sqlite")`。
 */
const stubAliases: Record<string, string> = {
  'node:sqlite': resolve(__dirname, 'src', 'main', 'stubs', 'node-sqlite-stub.ts'),
};

/**
 * pi 仓库包别名（git subtree 引入，直接指向 src 源码，跳过 dist build）
 *
 * 方案 A：安装 pi-tui 作为依赖，但不在运行时调用其终端渲染函数。
 * pi-tui 的原生扩展是懒加载的，顶层 import 不会触发 .node 文件加载。
 *
 * 别名让 vite/rollup 直接打包 pi 的 TS 源码，无需预先 build。
 *
 * 注意：别名指向 `src` 目录而非 `index.ts`，以便 subpath imports（如
 * `@earendil-works/pi-ai/compat`）能正确解析为 `src/compat.ts`。
 * Vite 的 index resolution 会自动处理 bare import → `src/index.ts`。
 */
const piRoot = resolve(__dirname, '..', '..', 'vendor', 'pi', 'packages');
const piAliases: Record<string, string> = {
  '@earendil-works/pi-ai': resolve(piRoot, 'ai', 'src'),
  '@earendil-works/pi-agent-core': resolve(piRoot, 'agent', 'src'),
  '@earendil-works/pi-coding-agent': resolve(piRoot, 'coding-agent', 'src'),
  '@earendil-works/pi-tui': resolve(piRoot, 'tui', 'src'),
};

/** 合并所有别名（stub + pi），用于 resolve.alias */
const allAliases: Record<string, string> = { ...stubAliases, ...piAliases };

/**
 * 主进程专用别名（2026-12-11 手机互传实测修复）：
 * qrcode 的 package.json 有 `browser` 字段（./lib/index.js → ./lib/browser.js），
 * Vite 默认优先 browser 字段，即使目标是主进程 CJS，也会把浏览器实现打进
 * dist/main，运行时抛「You need to specify a canvas element」。
 * 指向服务端实现（lib/server.js，即 lib/index.js 的 node 版本）绕过该映射；
 * 只影响主进程构建，渲染层保持默认解析。
 */
const mainOnlyAliases: Record<string, string> = {
  qrcode: resolve(__dirname, 'node_modules', 'qrcode', 'lib', 'server.js'),
};

/** 在输出目录写入 {"type":"commonjs"} 标记文件，使 CJS 产物可被 Node.js 正确加载 */
function cjsMarker(outDir: string): Plugin {
  return {
    name: 'cjs-marker',
    closeBundle() {
      try {
        writeFileSync(resolve(__dirname, outDir, 'package.json'), '{"type":"commonjs"}\n');
      } catch {
        // 忽略写入错误（目录可能尚未创建）
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  // 开发模式：启动 renderer dev server
  if (mode === 'development') {
    return {
      root: 'src/renderer',
      plugins: [react()],
      server: {
        port: 5173,
        strictPort: true,
      },
      build: {
        outDir: '../../dist/renderer',
        emptyOutDir: true,
      },
    };
  }

  // 主进程构建
  if (mode === 'main') {
    return {
      plugins: [cjsMarker('dist/main')],
      // dev.105：pi 1.0.0 源码 tsconfig target=ES2024，esbuild 0.21 不识别 →
      // 显式降级到 ES2022（Node 22+/Electron 32+ 均支持，无功能影响）
      esbuild: { target: 'es2022' },
      build: {
        outDir: 'dist/main',
        emptyOutDir: true,
        lib: {
          entry: {
            index: resolve(__dirname, 'src/main/index.ts'),
            'pi-upgrade-worker': resolve(__dirname, 'src/main/storage/pi-upgrade-worker.ts'),
            'erya-journal-worker': resolve(__dirname, 'src/main/erya/journal-worker.ts'),
          },
          formats: ['cjs'],
          fileName: (_format, name) => `${name}.js`,
        },
        rollupOptions: {
          external: nodeBuiltins,
        },
      },
      resolve: {
        conditions: ['node'],
        alias: { ...allAliases, ...mainOnlyAliases },
      },
    };
  }

  // preload 构建
  if (mode === 'preload') {
    return {
      plugins: [cjsMarker('dist/preload')],
      build: {
        outDir: 'dist/preload',
        emptyOutDir: true,
        lib: {
          entry: resolve(__dirname, 'src/preload/index.ts'),
          formats: ['cjs'],
          fileName: () => 'index.js',
        },
        rollupOptions: {
          external: nodeBuiltins,
        },
      },
    };
  }

  // renderer 生产构建（mode === 'renderer' 或 'production'）
  return {
    root: 'src/renderer',
    plugins: [react()],
    base: './',
    build: {
      outDir: '../../dist/renderer',
      emptyOutDir: true,
      // P2 Session 4：收藏夹面板独立入口（dist/renderer/panel.html）。
      // BookmarkPanel 子窗口 prod 时 loadFile 该文件、dev 时加载 dev server
      // /panel.html；与主入口分开打包，面板子窗口不加载 App/pi/AI 等重依赖。
      rollupOptions: {
        input: {
          main: resolve(__dirname, 'src/renderer/index.html'),
          panel: resolve(__dirname, 'src/renderer/panel.html'),
        },
      },
    },
  };
});
