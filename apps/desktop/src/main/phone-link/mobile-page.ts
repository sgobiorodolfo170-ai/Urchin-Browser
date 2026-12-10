/**
 * 手机互传 · 手机端页面（2026-12-10 用户指令）。
 *
 * 由主进程 HTTP 服务原样返回的静态页面，不经任何模板插值：
 * - 配对令牌从地址栏 `?t=` 读取，页面本身不含秘密；
 * - 通过同源 WebSocket `/ws?t=<token>` 与电脑端互传；
 * - 文本帧 = JSON 控制消息，二进制帧 = 文件分片（上传方向、下载方向由控制消息区分）。
 *
 * 为什么内嵌字符串而不是独立前端工程：这是最小闭环，页面只在局域网内
 * 打开几分钟，不需要构建链、依赖与路由；保持零外链，离线可用。
 * 后续能力（二丫会话同步、手机浏览器同步）另立前端工程，见待办文档。
 */
export const PHONE_LINK_MOBILE_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="color-scheme" content="light dark" />
<title>手机互传 · 顽童浏览器</title>
<style>
  :root { color-scheme: light dark; --bg:#f7f7f8; --card:#fff; --text:#1d1d1f; --muted:#6b7280; --line:#e5e7eb; --accent:#2563eb; --ok:#16a34a; --bad:#dc2626; }
  @media (prefers-color-scheme: dark) { :root { --bg:#101114; --card:#191b20; --text:#e8e8ea; --muted:#9aa0aa; --line:#2a2d34; --accent:#60a5fa; --ok:#4ade80; --bad:#f87171; } }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif; background:var(--bg); color:var(--text); padding:0 16px 40px; }
  header { padding:22px 0 8px; }
  h1 { font-size:20px; margin:0 0 4px; }
  .status { margin:0; font-size:13px; color:var(--muted); }
  .status.ok { color:var(--ok); } .status.bad { color:var(--bad); }
  section { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:14px; margin-top:14px; }
  h2 { font-size:15px; margin:0 0 10px; }
  .pick { display:inline-flex; align-items:center; justify-content:center; width:100%; padding:12px; border-radius:10px; background:var(--accent); color:#fff; font-weight:600; }
  ul { list-style:none; margin:0; padding:0; }
  li.row { display:flex; align-items:center; gap:8px; padding:8px 0; border-top:1px solid var(--line); font-size:13px; }
  li.row:first-child { border-top:0; }
  .name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .meta { color:var(--muted); font-size:12px; white-space:nowrap; }
  progress { width:100%; height:4px; }
  .empty { color:var(--muted); font-size:13px; }
  button.link { border:1px solid var(--line); background:transparent; color:var(--accent); border-radius:8px; padding:5px 10px; font-size:12px; }
  button.link:disabled { opacity:.5; }
  .hint { color:var(--muted); font-size:12px; margin-top:18px; }
  .error { color:var(--bad); font-size:13px; margin-top:10px; min-height:0; }
</style>
</head>
<body>
<header>
  <h1>手机互传</h1>
  <p id="status" class="status">正在连接…</p>
</header>
<main>
  <section>
    <h2>发送到电脑</h2>
    <label class="pick">选择文件<input id="file" type="file" multiple hidden /></label>
    <ul id="uploads"></ul>
  </section>
  <section>
    <h2>电脑上的文件</h2>
    <ul id="offers"><li class="empty">等待电脑端选择文件…</li></ul>
  </section>
  <p id="notice" class="error"></p>
  <p class="hint">手机与电脑需在同一局域网；传输仅在本次打开互传弹窗期间可用。</p>
</main>
<script>
(function () {
  'use strict';
  var CHUNK = 256 * 1024;
  var token = new URLSearchParams(location.search).get('t') || '';
  var statusEl = document.getElementById('status');
  var offersEl = document.getElementById('offers');
  var uploadsEl = document.getElementById('uploads');
  var noticeEl = document.getElementById('notice');
  var fileInput = document.getElementById('file');
  var ws = null;
  var retry = 0;
  var busy = false;
  var download = null;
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
    };
    ws.onclose = function () {
      ws = null;
      busy = false;
      download = null;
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
      resetDownloadButtons();
    }
  }

  function resetDownloadButtons() {
    document.querySelectorAll('button.link').forEach(function (button) {
      button.disabled = false;
      button.textContent = '下载';
    });
  }

  function renderFiles(files) {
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
    busy = false;
    resetDownloadButtons();
  }

  function requestDownload(id, button) {
    if (busy || !connected()) { setNotice('当前有传输正在进行'); return; }
    busy = true;
    setNotice('');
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
    meta.textContent = '0%';
    var bar = document.createElement('progress');
    bar.max = size || 1;
    bar.value = 0;
    row.appendChild(label);
    row.appendChild(meta);
    row.appendChild(bar);
    uploadsEl.prepend(row);
    return {
      progress: function (sent) { bar.value = sent; meta.textContent = Math.round((sent / (size || 1)) * 100) + '%'; },
      done: function () { meta.textContent = '已送达'; },
      fail: function (reason) { meta.textContent = '失败：' + reason; },
    };
  }

  async function upload(file) {
    if (busy || !connected()) { setNotice('当前有传输正在进行'); return; }
    busy = true;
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
    }
  }

  fileInput.addEventListener('change', async function () {
    var files = Array.from(fileInput.files || []);
    fileInput.value = '';
    for (var i = 0; i < files.length; i++) await upload(files[i]);
  });

  connect();
})();
</script>
</body>
</html>
`;
