/**
 * 手机互传 · 手机端页面（2026-12-10 用户指令；2026-12-11 用户指令优化手机端操控体验）。
 *
 * 由主进程 HTTP 服务原样返回的静态页面，不经任何模板插值：
 * - 配对令牌从地址栏 `?t=` 读取，页面本身不含秘密；
 * - 通过同源 WebSocket `/ws?t=<token>` 与电脑端互传；
 * - 文本帧 = JSON 控制消息，二进制帧 = 文件分片（上传方向、下载方向由控制消息区分）。
 *
 * 为什么内嵌字符串而不是独立前端工程：这是最小闭环，页面只在局域网内
 * 打开几分钟，不需要构建链、依赖与路由；保持零外链，离线可用。
 *
 * 手机端尺寸策略（2026-12-11）：
 * - 触控目标 ≥44px（iOS HIG / Material），按钮整行可点，避免误触；
 * - 用 clamp() + vw 做字号/间距流体缩放，窄屏不挤、大屏不散；
 * - 四边 padding 叠加 env(safe-area-inset-*)，避开刘海与底部手势条；
 * - 文件名单行省略、进度条独占一行，长文件名不撑破卡片；
 * - 禁用双击缩放（touch-action: manipulation）、去掉点按高亮。
 * 后续能力（二丫会话同步、手机浏览器同步）另立前端工程，见待办文档。
 */
export const PHONE_LINK_MOBILE_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="color-scheme" content="light dark" />
<meta name="theme-color" content="#f5f5f7" media="(prefers-color-scheme: light)" />
<meta name="theme-color" content="#101114" media="(prefers-color-scheme: dark)" />
<title>手机互传 · 顽童浏览器</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f5f5f7;
    --card: #ffffff;
    --text: #1d1d1f;
    --muted: #6e6e73;
    --line: rgba(0, 0, 0, 0.09);
    --accent: #2563eb;
    --accent-strong: #1d4ed8;
    --accent-soft: rgba(37, 99, 235, 0.1);
    --ok: #16a34a;
    --bad: #dc2626;
    --radius: 16px;
    --tap: 44px;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #101114;
      --card: #191b20;
      --text: #e8e8ea;
      --muted: #9aa0aa;
      --line: rgba(255, 255, 255, 0.1);
      --accent: #60a5fa;
      --accent-strong: #3b82f6;
      --accent-soft: rgba(96, 165, 250, 0.14);
      --ok: #4ade80;
      --bad: #f87171;
    }
  }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
  body {
    margin: 0;
    min-height: 100dvh;
    font: 15px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
    background: var(--bg);
    color: var(--text);
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
    padding:
      max(16px, env(safe-area-inset-top))
      max(16px, env(safe-area-inset-right))
      calc(28px + env(safe-area-inset-bottom))
      max(16px, env(safe-area-inset-left));
  }
  .wrap { width: 100%; max-width: 640px; margin: 0 auto; }
  header.top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 12px;
    padding: 6px 2px 4px;
  }
  .brand { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1 1 auto; }
  .logo {
    display: flex; align-items: center; justify-content: center;
    width: 40px; height: 40px; flex: none;
    border-radius: 12px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .logo svg { width: 22px; height: 22px; }
  h1 { margin: 0; font-size: clamp(19px, 5.4vw, 23px); line-height: 1.25; letter-spacing: 0.01em; }
  .sub { margin: 2px 0 0; font-size: 12px; color: var(--muted); }
  .status {
    display: inline-flex; align-items: center; gap: 6px;
    flex: none;
    min-height: 30px;
    padding: 4px 12px;
    border-radius: 999px;
    background: var(--card);
    border: 1px solid var(--line);
    color: var(--muted);
    font-size: 12px;
    max-width: 100%;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .status::before {
    content: ""; width: 8px; height: 8px; border-radius: 50%;
    background: var(--muted); flex: none;
  }
  .status.ok { color: var(--ok); }
  .status.ok::before { background: var(--ok); }
  .status.bad { color: var(--bad); }
  .status.bad::before { background: var(--bad); }
  main { display: flex; flex-direction: column; gap: clamp(12px, 3.4vw, 16px); margin-top: clamp(14px, 4vw, 20px); }
  .card {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: clamp(14px, 4vw, 18px);
  }
  .card-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
  h2 { margin: 0; font-size: 15px; font-weight: 600; }
  .count { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .pick {
    display: flex; align-items: center; justify-content: center; gap: 8px;
    width: 100%;
    min-height: 46px;
    border-radius: 12px;
    background: var(--accent);
    color: #fff;
    font-size: 15px;
    font-weight: 600;
    cursor: pointer;
    user-select: none;
    transition: transform 0.12s ease, opacity 0.12s ease;
  }
  .pick:active { transform: scale(0.98); }
  .pick.disabled { opacity: 0.45; pointer-events: none; }
  .pick svg { width: 18px; height: 18px; }
  ul { list-style: none; margin: 0; padding: 0; }
  li.row {
    display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px;
    padding: 11px 0;
    border-top: 1px solid var(--line);
    font-size: 13px;
  }
  li.row:first-child { border-top: 0; }
  li.row:last-child { padding-bottom: 2px; }
  .name { flex: 1 1 140px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .meta { flex: none; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  progress {
    flex-basis: 100%;
    width: 100%; height: 5px;
    appearance: none; border: 0; border-radius: 999px; overflow: hidden;
    background: var(--accent-soft);
  }
  progress::-webkit-progress-bar { background: var(--accent-soft); border-radius: 999px; }
  progress::-webkit-progress-value { background: var(--accent); border-radius: 999px; }
  button.link {
    flex: none;
    min-width: 64px;
    min-height: var(--tap);
    padding: 0 14px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: transparent;
    color: var(--accent);
    font: inherit; font-size: 13px; font-weight: 600;
    cursor: pointer;
    transition: opacity 0.12s ease, transform 0.12s ease;
  }
  button.link:active:not(:disabled) { transform: scale(0.97); }
  button.link:disabled { opacity: 0.45; }
  .empty { color: var(--muted); font-size: 13px; padding: 4px 0; }
  .notice { margin: 0; min-height: 0; color: var(--bad); font-size: 13px; }
  .notice:empty { display: none; }
  .hint { margin: 0; color: var(--muted); font-size: 12px; text-align: center; line-height: 1.6; }
  @media (max-width: 360px) {
    .status { font-size: 11px; padding: 3px 10px; }
    button.link { min-width: 56px; padding: 0 10px; }
  }
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <div class="brand">
      <span class="logo" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><path d="M12 18h.01"/></svg>
      </span>
      <div>
        <h1>手机互传</h1>
        <p class="sub">顽童浏览器 · 局域网直连</p>
      </div>
    </div>
    <span id="status" class="status">正在连接…</span>
  </header>
  <main>
    <section class="card">
      <div class="card-head">
        <h2>发送到电脑</h2>
        <span id="upload-count" class="count"></span>
      </div>
      <label id="pick" class="pick">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
        选择文件
        <input id="file" type="file" multiple hidden />
      </label>
      <ul id="uploads"></ul>
    </section>
    <section class="card">
      <div class="card-head">
        <h2>电脑上的文件</h2>
        <span id="offer-count" class="count"></span>
      </div>
      <ul id="offers"><li class="empty">等待电脑端选择文件…</li></ul>
    </section>
    <p id="notice" class="notice" role="status"></p>
    <p class="hint">手机与电脑需在同一局域网；传输只在电脑端「手机互传」页打开期间可用。</p>
  </main>
</div>
<script>
(function () {
  'use strict';
  var CHUNK = 256 * 1024;
  var token = new URLSearchParams(location.search).get('t') || '';
  var statusEl = document.getElementById('status');
  var offersEl = document.getElementById('offers');
  var uploadsEl = document.getElementById('uploads');
  var uploadCountEl = document.getElementById('upload-count');
  var offerCountEl = document.getElementById('offer-count');
  var noticeEl = document.getElementById('notice');
  var pickEl = document.getElementById('pick');
  var fileInput = document.getElementById('file');
  var ws = null;
  var retry = 0;
  var busy = false;
  var queued = 0;
  var download = null;
  var downloadButton = null;
  var pending = null;
  var deviceName = '';

  function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = 'status' + (cls ? ' ' + cls : '');
  }
  function setNotice(text) {
    noticeEl.textContent = text || '';
  }
  function fmt(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }
  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }
  function connected() {
    return ws !== null && ws.readyState === WebSocket.OPEN;
  }
  function setPickEnabled(enabled) {
    pickEl.classList.toggle('disabled', !enabled);
    fileInput.disabled = !enabled;
  }
  function waitFor(type) {
    return new Promise(function (resolve, reject) {
      pending = { type: type, resolve: resolve, reject: reject };
    });
  }
  function settle(msg) {
    if (!pending) return false;
    if (msg.type === pending.type) {
      pending.resolve(msg);
      pending = null;
      return true;
    }
    if (msg.type === 'error') {
      pending.reject(new Error(msg.message || '操作失败'));
      pending = null;
    }
    return false;
  }

  function connect() {
    if (!token) { setStatus('缺少配对令牌，请重新扫描二维码', 'bad'); return; }
    var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    ws = new WebSocket(proto + location.host + '/ws?t=' + encodeURIComponent(token));
    ws.binaryType = 'arraybuffer';
    ws.onopen = function () {
      retry = 0;
      setStatus('已连接' + (deviceName ? ' · ' + deviceName : ''), 'ok');
      setPickEnabled(true);
    };
    ws.onclose = function () {
      ws = null;
      busy = false;
      download = null;
      downloadButton = null;
      setPickEnabled(false);
      resetDownloadButtons();
      setStatus('连接已断开，正在重试…', 'bad');
      setTimeout(connect, Math.min(5000, 500 * Math.pow(2, retry++)));
    };
    ws.onerror = function () {};
    ws.onmessage = onMessage;
  }

  function onMessage(event) {
    if (typeof event.data === 'string') {
      var msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      handle(msg);
      return;
    }
    if (download) {
      download.chunks.push(event.data);
      download.got += event.data.byteLength;
      if (downloadButton && download.size > 0) {
        var percent = Math.min(99, Math.round((download.got / download.size) * 100));
        downloadButton.textContent = '接收中 ' + percent + '%';
      }
    }
  }

  function handle(msg) {
    if (settle(msg)) return;
    if (msg.type === 'ready') {
      deviceName = msg.deviceName || '';
      if (connected()) setStatus('已连接' + (deviceName ? ' · ' + deviceName : ''), 'ok');
      renderFiles(msg.files || []);
    } else if (msg.type === 'files') {
      renderFiles(msg.files || []);
    } else if (msg.type === 'download-start') {
      download = { id: msg.id, name: msg.name, size: msg.size, chunks: [], got: 0 };
    } else if (msg.type === 'download-end') {
      finishDownload();
    } else if (msg.type === 'error') {
      setNotice(msg.message || '操作失败');
      busy = false;
      download = null;
      downloadButton = null;
      resetDownloadButtons();
    }
  }

  function renderFiles(files) {
    offerCountEl.textContent = files.length ? files.length + ' 个' : '';
    offersEl.textContent = '';
    if (!files.length) {
      var empty = document.createElement('li');
      empty.className = 'empty';
      empty.textContent = '等待电脑端选择文件…';
      offersEl.appendChild(empty);
      return;
    }
    files.forEach(function (file) {
      var row = document.createElement('li');
      row.className = 'row';
      var name = document.createElement('span');
      name.className = 'name';
      name.textContent = file.name;
      name.title = file.name;
      var size = document.createElement('span');
      size.className = 'meta';
      size.textContent = fmt(file.size);
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'link';
      button.textContent = '下载';
      button.onclick = function () { requestDownload(file.id, button); };
      row.appendChild(name);
      row.appendChild(size);
      row.appendChild(button);
      offersEl.appendChild(row);
    });
  }

  function finishDownload() {
    if (!download) return;
    var blob = new Blob(download.chunks);
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = download.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
    download = null;
    downloadButton = null;
    busy = false;
    resetDownloadButtons();
  }

  function resetDownloadButtons() {
    document.querySelectorAll('button.link').forEach(function (button) {
      button.disabled = false;
      button.textContent = '下载';
    });
  }

  function requestDownload(id, button) {
    if (busy || !connected()) { setNotice('当前有传输正在进行'); return; }
    busy = true;
    setNotice('');
    downloadButton = button;
    document.querySelectorAll('button.link').forEach(function (b) { b.disabled = true; });
    button.textContent = '接收中…';
    ws.send(JSON.stringify({ type: 'download-request', id: id }));
  }

  function addUploadRow(name, size) {
    var row = document.createElement('li');
    row.className = 'row';
    var label = document.createElement('span');
    label.className = 'name';
    label.textContent = name;
    label.title = name;
    var meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = size ? '0%' : '发送中…';
    var bar = document.createElement('progress');
    bar.max = size || 1;
    bar.value = 0;
    row.appendChild(label);
    row.appendChild(meta);
    row.appendChild(bar);
    uploadsEl.prepend(row);
    return {
      progress: function (sent) {
        bar.value = sent;
        meta.textContent = Math.round((sent / (size || 1)) * 100) + '%';
      },
      done: function () { meta.textContent = '已送达'; },
      fail: function (reason) { meta.textContent = '失败：' + reason; }
    };
  }

  async function upload(file) {
    if (busy || !connected()) { setNotice('当前有传输正在进行'); return; }
    busy = true;
    setPickEnabled(false);
    setNotice('');
    var row = addUploadRow(file.name, file.size);
    try {
      ws.send(JSON.stringify({ type: 'upload-start', name: file.name, size: file.size }));
      await waitFor('upload-accepted');
      var offset = 0;
      while (offset < file.size) {
        while (ws.bufferedAmount > 4 * 1024 * 1024) await sleep(30);
        var buffer = await file.slice(offset, offset + CHUNK).arrayBuffer();
        ws.send(buffer);
        offset += buffer.byteLength;
        row.progress(offset);
      }
      ws.send(JSON.stringify({ type: 'upload-end' }));
      await waitFor('upload-saved');
      row.done();
    } catch (error) {
      row.fail(String((error && error.message) || error));
    } finally {
      busy = false;
      if (connected()) setPickEnabled(true);
    }
  }

  fileInput.addEventListener('change', async function () {
    var files = Array.from(fileInput.files || []);
    fileInput.value = '';
    queued += files.length;
    uploadCountEl.textContent = queued ? queued + ' 个待传' : '';
    for (var i = 0; i < files.length; i++) {
      await upload(files[i]);
      queued -= 1;
      uploadCountEl.textContent = queued ? queued + ' 个待传' : '';
    }
  });

  setPickEnabled(false);
  connect();
})();
</script>
</body>
</html>
`;
