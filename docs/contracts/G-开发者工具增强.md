# 契约 G · M15 DevTools Enhancement

> 状态：历史方案保留，原生 P0 已验收（本机 Win11，Win10 候补）· 建立：2026-07-27 · 最近更新：2026-11-16
> 关联：[ADR-022](../decisions/ADR-022-原生DevTools与专属调试增强.md)（DT14-DT18）· [需求文档](../开发者工具需求文档.md) · [开发规划](../开发者工具开发规划.md)
> 模块归属：main（当前原生控制）；renderer（下文历史方案） · 关联模块：M2 / M11 / M12 / M13 / M17
> 实现现状：F12 已接入主进程原生独立窗口并通过 Linux 定向验证；P0-C 已移除旧 CDP/React 面板、8 个 RPC、2 个事件及第三列布局字段；仅保留原生快捷键控制器。本机 Win11 P0 已验收，Win10 延期候补，实际证据见 [Win11 验收报告](../archive/开发者工具P0验收-Win11-报告-2026-11-16.md)；执行台账见[开发规划](../开发者工具开发规划.md)。旧[一期规划](../archive/开发者工具增强一期实施-清单-2026-10-25.md)冻结。
> 阅读边界：§1–9 保留设计期方案与伪码，仅供理解旧代码；其中自研通用面板、Panel API、旧入口和按版本扩展承诺均不再是当前任务。实施时以新需求与开发规划为准。
> 代码示例：文中代码为示意伪码，用于表达设计意图，非可编译实现；文中文件路径为设计期示意，实际代码布局以 [03-技术栈 §3](../03-技术栈.md#3-目录结构现状2026-10-26-同步) 为准。

## 1. 设计目标

让浏览器**内置开发者工具增强**，无需装扩展即可获得：
- AI 辅助 console 解析（错误总结、修复建议）
- 网络请求摘要（API 调用统计、慢请求标记）
- 自定义 Panel——可挂自定义 React 组件展示任意数据
- 与 M13 Side Panel 联动（在 DevTools 里选中元素 → Side Panel 自动收到上下文）

这是「开发者友好」定位的产品形态核心。

## 2. 与 Chromium DevTools 的关系（DT1 决策）

Electron 内置 Chromium DevTools（`webContents.openDevTools()`），Urchin **不重写它**，而是**附加增强层**：

```
┌─────────────────────────────────────────────────────┐
│  Chromium DevTools (内置，原生)                      │
│  Elements / Console / Network / Sources / ...       │
└──────────────────┬──────────────────────────────────┘
                   │ webContents.debugger (CDP 协议)
                   ▼
┌─────────────────────────────────────────────────────┐
│  Urchin DevTools Enhancement Layer (附加)           │
│  ├─ Custom Panel Host (注册自定义 Panel)             │
│  ├─ CDP Event Bridge (订阅 Network/Console 事件)     │
│  ├─ AI Analyzer (调 M11 做摘要/修复建议)             │
│  └─ Side Panel Linkage (与 M13 联动)                │
└─────────────────────────────────────────────────────┘
```

**DT1 决策落地**：v0.1 选 **A. CDP 客户端 + 自研 React 面板**，独立 BrowserView 分屏显示。否决理由：
- B. DevTools Extension：Electron 对 DevTools Extension 支持不完整，打包复杂。
- C. Overlay 注入：影响目标页面渲染，不专业。

## 3. CDP（Chrome DevTools Protocol）接入

```typescript
// apps/desktop/src/renderer/devtools-enhance/cdp-client.ts
import type { WebContents } from 'electron';

export class CdpClient {
  constructor(private wc: WebContents) {}

  async attach(): Promise<void> {
    await this.wc.debugger.attach('1.3');   // DT3 决策：CDP 版本 1.3
  }

  async detach(): Promise<void> {
    await this.wc.debugger.detach();
  }

  async enableNetwork(): Promise<void> {
    await this.wc.debugger.sendCommand('Network.enable');
  }

  async enableConsole(): Promise<void> {
    await this.wc.debugger.sendCommand('Runtime.enable');
    await this.wc.debugger.sendCommand('Log.enable');
  }

  /** 订阅所有 CDP 事件 */
  on(event: string, cb: (params: any) => void): void {
    this.wc.debugger.on('message', (_e, method: string, params: any) => {
      if (method === event) cb(params);
    });
  }
}
```

## 4. 网络请求摘要（v0.1 demo）

```typescript
// apps/desktop/src/renderer/devtools-enhance/network-tracker.ts
interface NetworkEntry {
  requestId: string;
  url: string;
  method: string;
  status?: number;
  mimeType?: string;
  size?: number;
  durationMs?: number;
  startedAt: number;
}

async function trackNetwork(cdp: CdpClient): Promise<void> {
  await cdp.enableNetwork();

  const entries = new Map<string, NetworkEntry>();

  cdp.on('Network.requestWillBeSent', (p) => {
    entries.set(p.requestId, {
      requestId: p.requestId,
      url: p.request.url,
      method: p.request.method,
      startedAt: Date.now(),
    });
  });

  cdp.on('Network.responseReceived', (p) => {
    const e = entries.get(p.requestId);
    if (e) {
      e.status = p.response.status;
      e.mimeType = p.response.mimeType;
    }
  });

  cdp.on('Network.loadingFinished', (p) => {
    const e = entries.get(p.requestId);
    if (e) {
      e.size = p.encodedDataLength;
      e.durationMs = Date.now() - e.startedAt;
      networkStore.upsert(e);   // DT7 决策：节流 batch
    }
  });
}
```

### AI 摘要：选中慢请求 / 错误请求右键「AI 分析」

```typescript
async function analyzeWithAI(entry: NetworkEntry): Promise<void> {
  // DT6 决策：复用 M11 Orchestrator + Provider 流式 Port
  const port = await invoke('ai.chat.start', {
    providerId: getActiveProviderId(),
    conversationId: genId(),
    messages: [{
      role: 'user',
      content: `分析这个网络请求：${entry.method} ${entry.url} → ${entry.status} (${entry.durationMs}ms, ${entry.size} bytes)。可能的原因与建议？`,
    }],
    stream: true,
  });
  // 复用 M13 流式渲染管线
  subscribeToStream(port);
}
```

## 5. AI 辅助 console 解析（v0.1 demo）

> **dev.119 修正**：原伪码只订阅 `Runtime.exceptionThrown` + `Log.entryAdded`，
> **捕获不到 `console.log/warn/error/info/debug`**（这些产生 `Runtime.consoleAPICalled` 事件，
> 而非 `Log.entryAdded`）。该伪码从未被实现验证，错误从 demo 设计期延续至今。
> 实施时已修正：console 采集三来源 = `Runtime.consoleAPICalled`（console API 主源）+
> `Runtime.exceptionThrown`（未捕获异常）+ `Log.entryAdded`（浏览器级消息：网络错误/CSP/存储等）。

```typescript
// apps/desktop/src/renderer/devtools-enhance/console-tracker.ts
async function trackConsole(cdp: CdpClient): Promise<void> {
  await cdp.enableConsole();

  // dev.119 修正：console.log/warn/error/info/debug 的唯一来源
  cdp.on('Runtime.consoleAPICalled', (p) => {
    consoleStore.add({
      type: mapConsoleType(p.type), // log/info/warning/error/debug
      text: formatArgs(p.args),     // value ?? description ?? '<type>'
      source: 'console-api',
    });
  });

  cdp.on('Runtime.exceptionThrown', (p) => {
    const details = p.exceptionDetails;
    consoleStore.add({
      type: 'error',
      text: details.text ?? JSON.stringify(details.exception),
      source: 'exception',
      stackTrace: details.stackTrace?.callFrames,
    });
  });

  cdp.on('Log.entryAdded', (p) => {
    consoleStore.add({
      type: p.entry.level,
      text: p.entry.text,
      source: p.entry.source,
      stackTrace: p.entry.stackTrace?.callFrames,
    });
  });
}

// 批量「AI 总结所有错误」按钮
async function summarizeErrors(): Promise<void> {
  const errors = consoleStore.getErrors();
  if (errors.length === 0) return;

  const port = await invoke('ai.chat.start', {
    providerId: getActiveProviderId(),
    conversationId: genId(),
    messages: [{
      role: 'user',
      content: `页面存在 ${errors.length} 个错误：\n${errors.map(e => `- ${e.text}`).join('\n')}\n\n总结根本原因与建议修复路径。`,
    }],
    stream: true,
  });
  subscribeToStream(port);
}
```

## 6. 自定义 Panel 注册（DT4 决策：v0.1 仅内部）

```typescript
// 自定义 Panel 注册暂未实现（一期 dev.119 仅内置 Network / Console / evaluate 三视图）；
// 此文件为扩展开放接口的占位契约
export interface DevToolsPanelManifest {
  id: string;                        // 'panel-network-summary'
  title: string;                     // 显示在 tab 标题
  icon?: string;                     // SVG/dataurl
  /** 渲染入口——React 组件 */
  component: React.ComponentType<PanelProps>;
  /** 调用的 CDP 能力白名单 */
  cdpCapabilities: string[];          // ['Network', 'Runtime', 'Log']
}

export interface PanelProps {
  webContentsId: number;              // 被检视的 tab
  cdp: CdpClient;                     // 已 attach 的 CDP 客户端
  aiInvoke: (prompt: string) => Promise<StreamPort>;  // 调 AI 的便捷方法
}

// 注册 API（v0.1 仅内部用，v0.2+ 开放给扩展）
export function registerDevToolsPanel(manifest: DevToolsPanelManifest): void {
  devtoolsPanelRegistry.register(manifest);
}
```

**DT4 决策落地**：v0.1 仅内部使用，v0.2+ 开放给扩展。理由：v0.1 开放不会有生态（用户量小），先内部稳定接口再开放。

## 7. 与 M13 Side Panel 联动（DT5 决策）

```typescript
// 在 DevTools 面板「右键 → 发送到 Side Panel」
// DevTools Enhancement 是独立 BrowserView（DT2），与主窗口 Renderer 不同进程，通信走两跳：
// 第一跳：RPC 到 Main（契约 B §3 'sidepanel.inject_context'）
async function sendToSidePanel(content: string): Promise<void> {
  await invoke('sidepanel.inject_context', { content, source: 'devtools' });
}

// 第二跳：Main 转发为单向事件推送到主窗口 Renderer（契约 B §7 'sidepanel.context_injected'）
ipcRenderer.on('sidepanel.context_injected', (_e, { content, source }) => {
  useAIConversation.getState().appendSystemContext({ source, content });
});
```

**DT5 决策落地**：v0.1 demo 实现「右键发到 Side Panel」单向联动；v0.2+ 引入双向（Side Panel 反向选中 DevTools 元素）。

## 8. UI 形态（DT2 决策）

```
┌───────────────────────────────┬────────────────────────────┐
│  目标页面                      │  Urchin DevTools Enhance   │
│  (被检视的 tab)                │  ┌─[Network]─[Console]─┐   │
│                               │  │ Tab 切换              │   │
│                               │  ├──────────────────────┤   │
│                               │  │ 列表 + 详情视图       │   │
│                               │  │ [AI 总结] [AI 修复]   │   │
│                               │  └──────────────────────┘   │
└───────────────────────────────┴────────────────────────────┘
                                │ Side Panel (M13)
                                ▼
                       ┌──────────────────────┐
                       │  AI 对话             │
                       └──────────────────────┘
```

**DT2 决策落地**：主窗口的独立 BrowserView 分屏。否决理由：
- 独立 BrowserWindow 窗口管理复杂。
- 嵌入原生 DevTools 受限于 Chromium DevToolsFrontend。

> **dev.119 一期落地偏离注记**：DT2 原文「主窗口的独立 BrowserView 分屏」，一期实际落地为
> **主窗口渲染层第三列**（React 组件，非独立 BrowserView）。理由（与 DT9 一致）：让 BrowserView
> 承载 React 面板需 preload/沙箱权衡，收益为负；主窗口渲染层第三列天然与 BrowserView 几何联动
> （`computeViewBounds` 扣减 `devtoolsWidth`），实现更简且无安全边界问题。DT2 历史决策文本不修改。

## 9. 性能策略（DT7 决策）

CDP 事件高频（每秒可能几十次），需节流 + 环形缓冲：

- 网络/控制台事件 200ms batch 进 Zustand store（避免高频 re-render）。
- Ring Buffer 保留最近 1000 条，超出 FIFO 淘汰（避免爆内存）。
- 详情视图按需展开，不一次性渲染所有 entries。

```typescript
class RingBuffer<T> {
  constructor(private capacity: number = 1000) {}
  private items: T[] = [];
  private head = 0;

  push(item: T): void {
    if (this.items.length < this.capacity) {
      this.items.push(item);
    } else {
      this.items[this.head] = item;
      this.head = (this.head + 1) % this.capacity;
    }
  }

  toArray(): T[] {
    return [...this.items.slice(this.head), ...this.items.slice(0, this.head)];
  }
}

const networkBuffer = new RingBuffer<NetworkEntry>(1000);
const flushTicker = setInterval(() => {
  if (networkBuffer.size === 0) return;
  networkStore.replaceAll(networkBuffer.toArray());
}, 200);
```

## 10. 当前入口与迁移目标

2026-11-15 代码仍以 F12 打开旧 React 面板，生产态没有已接通的原生 DevTools 快捷键。原文关于 Ctrl+Shift+I 可打开原生工具的描述不符合现状。

入口与目标规则以 [ADR-022 DT15](../decisions/ADR-022-原生DevTools与专属调试增强.md#1-决策) 和[新需求](../开发者工具需求文档.md)为准。侧栏调试图标、绑定当前标签按钮、命令面板入口已取消，不再作为待办。

## 11. 决策记录

下表 DT1-DT13 为历史决策；与 ADR-022 冲突的范围已被取代，具体映射见 ADR-022 §1。保留原文不代表当前实现完整符合，也不代表后续仍需实现。

| ID | 决策 | 选定方案 | 否决方案理由 |
|---|---|---|---|
| DT1 | v0.1 集成形态 | A. CDP 客户端 + 自研 React 面板 | B DevTools Extension Electron 支持不完整；C Overlay 注入不专业 |
| DT2 | DevTools Enhancement 渲染位置 | 主窗口的独立 BrowserView 分屏（一期 dev.119 实际落为主窗口渲染层第三列，见 §8 偏离注记） | 独立 BrowserWindow 窗口管理复杂；嵌入原生 DevTools 受限 |
| DT3 | CDP 版本 | '1.3'（成熟稳定） | '1.2' 或更低，能力受限 |
| DT4 | 自定义 Panel 注册开放时机 | v0.1 仅内部；v0.2+ 开放给扩展 | v0.1 就开放但生态空，意义不大 |
| DT5 | 与 Side Panel 联动 | v0.1 demo：「右键发到 Side Panel」单向 | v0.1 直接做双向复杂度高 |
| DT6 | AI 调用通道 | 复用 M11 Orchestrator + Provider 流式 Port | 独立「devtools-only Provider」破坏 Provider 中立 |
| DT7 | 性能：CDP 事件高频 | 节流 200ms batch + Ring Buffer 1000 条 | 实时 setState 卡；全量保留爆内存 |
| DT8 | 启动方式 | 命令面板（Ctrl+Shift+P）+ 快捷键 F12 | 仅快捷键不够发现性；仅菜单不够便捷 |
| DT9 | 检视面板形态 | 右侧第三列停靠（内容区与右侧栏之间，可拖宽 260-720px） | 底部停靠与悬浮状态栏冲突且几何改动最大；独立子窗口需新增 HTML 入口；内部标签页打开时网页不可见 |
| DT10 | 一期能力集 | Network + Console + Runtime.evaluate，不开放原始 cdp.send | Elements/Sources 需 DOM/CSS/Debugger/Overlay 域，工作量 3-4 倍；raw 透传扩大攻击面 |
| DT11 | attach 时机 | 手动「开始检视」（打开面板不 attach） | 自动 attach 使每个活跃标签常挂 debugger + 与 Playwright E2E CDP 潜在冲突 |
| DT12 | 会话绑定 | 绑定「开始检视」时的 tabId，切标签不漂移；提供「绑定当前标签」 | 随活跃标签漂移产生 attach/detach 抖动 + 用户丢失对目标的预期 |
| DT13 | 原生 DevTools 共存 | 一期不注册原生 DevTools 快捷键；未来引入则监听 devtools-opened 主动 detach | 两套 debugger 抢会话；当前生产态原生 DevTools 本就无入口 |

> **DT8 现状更正（2026-11-15）**：原记录称「F12 + 左侧栏调试图标」，实际只有 F12。用户已取消侧栏入口与重新绑定按钮；不再保留本模块命令面板入口待办。OM10 的全局命令面板决策不因此变更。

| 当前决策 | 定义与否决理由真源 |
| --- | --- |
| DT14-DT18 | [ADR-022 §1](../decisions/ADR-022-原生DevTools与专属调试增强.md#1-决策)，取代本表冲突项 |

## 12. 当前实施顺序

执行[开发规划](../开发者工具开发规划.md)的原生验证、F12 接入、旧链路退出与交付验证阶段；原生稳定后再开展有条件的专属增强试验。旧版按 v0.2/v0.3/v0.5/v1.0 扩建自研面板与 Panel API 的承诺由 ADR-022 取代，不保留隐含发布日期。
