'use strict';
/**
 * 一起看 · 线上影院
 * - 静态页面
 * - /api/resolve  解析 B 站视频，登记取流地址
 * - /api/search   搜 B 站视频（要 buvid3，库内部自动补）
 * - /api/login    登录态：GET 查状态 / POST 收 Cookie / DELETE 退出
 * - /img?u=       封面图反代（B 站图片也有防盗链）
 * - /stream/:id   字节范围反代（补 Referer，B 站防盗链必须）
 * - /ws           房间状态同步 / 弹幕聊天 / WebRTC 信令
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const qrcode = require('qrcode-generator');
const bili = require('./lib/bili');
const source = require('./lib/source');
const netease = require('./lib/netease');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC = path.join(__dirname, 'public');

/* ============================ 取流地址登记 ============================ */
const STREAM_TTL = 100 * 60 * 1000;
const streams = new Map(); // id -> { urls:[], file, kind, at }

function registerStream(urls, kind) {
  const id = crypto.randomBytes(9).toString('hex');
  streams.set(id, { urls: urls.filter(Boolean), kind, at: Date.now() });
  return id;
}
// 本地文件也能登记成一条流：音频只有几 MB，整份拉到磁盘再播，比追着 CDN 要数据稳得多
function registerFileStream(file, kind) {
  const id = crypto.randomBytes(9).toString('hex');
  streams.set(id, { file, kind, at: Date.now() });
  return id;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of streams) if (now - v.at > STREAM_TTL) streams.delete(k);
}, 60 * 1000).unref();

/* ============================ 静态文件 ============================ */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

function sendJSON(res, code, obj) {
  const s = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(s);
}

function serveStatic(req, res) {
  let rel = decodeURIComponent((req.url || '/').split('?')[0]);
  // 站点结构：/ = 小屋（主页），/theater.html = 放映厅。
  // 不做 302：/hut.html 与 /index.html 仍可直接访问，旧书签不会破。
  if (rel === '/' || rel === '') rel = '/hut.html';
  else if (rel === '/theater.html') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end('forbidden'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      // 浏览器地址栏直接打开的错误路径，给一个能看懂原因的 404 页；静态资源还是返回纯文本
      const wantsHtml = /text\/html/.test(req.headers.accept || '') && !path.extname(rel);
      if (!wantsHtml) { res.writeHead(404); return res.end('404'); }
      return sendNotFoundPage(req, res);
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': ['.html', '.js', '.css'].includes(ext) ? 'no-cache' : 'public, max-age=3600',
    });
    fs.createReadStream(file).pipe(res);
  });
}

/* 邀请链接的候选地址：本机 / 各块网卡。给前端那个"复制链接"弹窗用 */
function candidateLinks() {
  const out = [{ label: '本机（只有你能开）', url: `http://127.0.0.1:${PORT}/` }];
  for (const [name, addr] of Object.entries(os_ips())) {
    const virtual = /radmin|tailscale|zerotier|wireguard|wintun|tap|vpn|hamachi/i.test(name);
    out.push({
      label: virtual
        ? `${name}（虚拟局域网：对方也装了同类工具才能开）`
        : `${name}（局域网：同一 WiFi 或同一网段的人能开）`,
      url: `http://${addr}:${PORT}/`,
    });
  }
  return out;
}

/* 打错地址时的 404 页面：把最常见的原因和正确地址直接摆出来 */
function sendNotFoundPage(req, res) {
  const links = candidateLinks()
    .map((l) => `<li><a href="${escapeHtml(l.url)}">${escapeHtml(l.url)}</a><span>${escapeHtml(l.label)}</span></li>`)
    .join('');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>404 · 这个地址没有东西</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0e14;color:#e6e9ef;font:15px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
.box{max-width:640px;padding:32px 34px;background:#11151d;border:1px solid #232a36;border-radius:16px}
h1{margin:0 0 6px;font-size:20px}code{background:#0b0e14;padding:1px 6px;border-radius:5px;color:#ffd166}
ul{list-style:none;padding:0;margin:12px 0 0}li{padding:9px 0;border-top:1px solid #1c2330;display:flex;flex-direction:column;gap:2px}
a{color:#7dd3fc;text-decoration:none;word-break:break-all}a:hover{text-decoration:underline}
span{color:#8b95a7;font-size:13px}.muted{color:#8b95a7;font-size:13px}</style></head><body><div class="box">
<h1>这个地址上什么都没有（404）</h1>
<p class="muted">你连到的是这台机器上的放映厅服务，但不是它能认出的页面。最常见的两种原因：</p>
<ul>
<li><b>用了 <code>127.0.0.1</code> 开头的链接</b><span>这个地址永远指"你自己的电脑"，所以对方打开等于在访问他自己机器上的 8080，通常什么都没有。</span></li>
<li><b>地址里的路径被聊天软件改坏了</b><span>链接应该长这样：<code>http://某IP:${PORT}/?r=房间号</code>，中间不要多出空格、换行或感叹号。</span></li>
</ul>
<p class="muted">这台机器现在能用的地址（发给对方时挑一条，把房间号接在后面）：</p>
<ul>${links}</ul>
<p class="muted">还是打不开的话，让对方在他自己的浏览器里打开 <code>http://对方IP:${PORT}/api/health</code>，能返回 <code>{"ok":true}</code> 就说明网络通了，问题只在链接本身。</p>
</div></body></html>`;
  res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ============================ 媒体反代 ============================ */
function proxyStream(req, res, id) {
  const rec = streams.get(id);
  if (!rec) return sendJSON(res, 404, { error: '取流地址已过期，请重新载入视频' });
  if (rec.file) return serveLocalMedia(req, res, rec.file);

  const range = req.headers.range;
  let attempt = 0;
  let finished = false;

  const cleanup = [];
  const abortAll = () => { for (const f of cleanup) { try { f(); } catch {} } };
  res.on('close', abortAll);
  res.on('error', abortAll);

  const next = () => {
    if (finished) return;
    if (attempt >= rec.urls.length) {
      finished = true;
      if (!res.headersSent) sendJSON(res, 502, { error: '上游取流失败（B 站可能限制了这条地址）' });
      else res.end();
      return;
    }
    const target = rec.urls[attempt++];
    let up;
    try {
      const u = new URL(target);
      const mod = u.protocol === 'http:' ? http : https;
      up = mod.request(
        {
          protocol: u.protocol, hostname: u.hostname, port: u.port || undefined,
          path: u.pathname + u.search,
          method: req.method === 'HEAD' ? 'HEAD' : 'GET',
          headers: {
            'User-Agent': bili.UA,
            Referer: 'https://www.bilibili.com/',
            Origin: 'https://www.bilibili.com',
            Accept: '*/*',
            ...(range ? { Range: range } : {}),
          },
        },
        (upRes) => {
          // 416 = 你要的字节超出文件末尾。这是**正常语义**，必须原样转给浏览器，
          // 不能当成"上游失败"去换地址（换完还是 416），更不能回 502 —— 播放器收到 502 会直接停住。
          if (upRes.statusCode === 416) {
            upRes.resume();
            if (finished) return;
            finished = true;
            if (res.headersSent) return res.end();
            const h = { 'Accept-Ranges': 'bytes' };
            if (upRes.headers['content-range']) h['Content-Range'] = upRes.headers['content-range'];
            res.writeHead(416, h);
            return res.end();
          }
          if (upRes.statusCode >= 400) { upRes.resume(); return next(); }
          if (res.headersSent) { upRes.resume(); return; }
          const h = {
            'Content-Type': upRes.headers['content-type'] || 'application/octet-stream',
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'public, max-age=600',
            'Access-Control-Allow-Origin': '*',
          };
          if (upRes.headers['content-length']) h['Content-Length'] = upRes.headers['content-length'];
          if (upRes.headers['content-range']) h['Content-Range'] = upRes.headers['content-range'];
          res.writeHead(upRes.statusCode, h);
          upRes.pipe(res);
          upRes.on('end', () => { finished = true; });
          upRes.on('error', () => {});
        }
      );
      up.setTimeout(25000, () => up.destroy(new Error('upstream timeout')));
      up.on('error', () => { try { up.destroy(); } catch {} next(); });
      cleanup.push(() => up.destroy());
      up.end();
    } catch (e) { next(); }
  };
  next();
}

/* ---------------- 本地文件流（音频缓存走这里） ---------------- */
function serveLocalMedia(req, res, file) {
  fs.stat(file, (err, st) => {
    if (err) return sendJSON(res, 404, { error: '缓存的音频不在了，重新载入一次' });
    const total = st.size;
    const base = {
      'Content-Type': 'audio/mp4',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=86400',
      'Access-Control-Allow-Origin': '*',
    };
    const range = req.headers.range;
    if (!range) {
      res.writeHead(200, Object.assign({ 'Content-Length': total }, base));
      return fs.createReadStream(file).pipe(res);
    }
    const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
    let start = m[1] ? Number(m[1]) : 0;
    let end = m[2] ? Number(m[2]) : total - 1;
    if (!Number.isFinite(start) || start < 0) start = 0;
    if (!Number.isFinite(end) || end > total - 1) end = total - 1;
    if (start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + total, 'Accept-Ranges': 'bytes' });
      return res.end();
    }
    res.writeHead(206, Object.assign({
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${total}`,
    }, base));
    fs.createReadStream(file, { start, end }).pipe(res);
  });
}

/* ---------------- 音频缓存 ----------------
   一首歌的音频轨只有 3–4MB（实测 3,166,248 字节 / 231 秒 / 110kbps）。
   整份拉到本地之后：拖动、预读、两个人重复听，全都不再碰 CDN；
   CDN 偶尔断流/末尾截断也就影响不到播放了。 */
const CACHE_DIR = path.join(__dirname, 'cache', 'audio');
const CACHE_MAX = 300 * 1024 * 1024;

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

function downloadToBuffer(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.request({
      protocol: u.protocol, hostname: u.hostname, port: u.port || undefined,
      path: u.pathname + u.search, method: 'GET',
      headers: { 'User-Agent': bili.UA, Referer: 'https://www.bilibili.com/', Origin: 'https://www.bilibili.com', Accept: '*/*' },
    }, (res) => {
      if (res.statusCode >= 400) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function cacheAudioFile(bvid, urls) {
  await fs.promises.mkdir(CACHE_DIR, { recursive: true });
  const dest = path.join(CACHE_DIR, String(bvid).replace(/[^A-Za-z0-9]/g, '') + '.m4s');
  try {
    const st = await fs.promises.stat(dest);
    if (st.size > 1024) { const now = new Date(); await fs.promises.utimes(dest, now, now); return dest; }
  } catch {}
  const tmp = dest + '.part';
  for (const u of urls || []) {
    try {
      const buf = await downloadToBuffer(u, 45000);
      if (!buf || buf.length < 1024) continue;
      await fs.promises.writeFile(tmp, buf);
      await fs.promises.rename(tmp, dest);
      pruneAudioCache().catch(() => {});
      console.log('[cache] 音频已存本地', path.basename(dest), buf.length, '字节');
      return dest;
    } catch (e) {
      console.error('[cache] 下载失败', bvid, e.message);
    }
  }
  try { await fs.promises.unlink(tmp); } catch {}
  return null;
}

async function pruneAudioCache() {
  const names = await fs.promises.readdir(CACHE_DIR).catch(() => []);
  const list = [];
  let total = 0;
  for (const n of names) {
    const p = path.join(CACHE_DIR, n);
    try {
      const st = await fs.promises.stat(p);
      if (!st.isFile()) continue;
      list.push({ p, size: st.size, at: st.atimeMs });
      total += st.size;
    } catch {}
  }
  if (total <= CACHE_MAX) return;
  list.sort((a, b) => a.at - b.at);
  for (const f of list) {
    if (total <= CACHE_MAX) break;
    try { await fs.promises.unlink(f.p); total -= f.size; } catch {}
  }
}

/* ============================ 房间 ============================ */
const rooms = new Map(); // code -> room
const COLORS = ['#ff6b9d', '#4dabf7', '#ffd43b', '#69db7c', '#b197fc', '#ffa94d'];

function newRoom(code) {
  return {
    code,
    state: { playing: false, pos: 0, at: Date.now(), by: null },
    members: new Map(), // clientId -> { id, name, color, ws, mic }
    chat: [],
    video: null,
    pet: null,   // 小屋桌宠：{hunger, mood, x, at, lastAct, lastBy}
    // 一起听：歌单从磁盘读回来（房间是内存态，但"我们俩的歌单"要跨重启留着）
    music: { track: null, queue: readSavedQueue(), idx: -1, playing: false, pos: 0, at: Date.now(), by: null },
    seq: 0,
  };
}

function getRoom(code) {
  let r = rooms.get(code);
  if (!r) { r = newRoom(code); rooms.set(code, r); }
  return r;
}

function roomSnapshot(room) {
  return {
    code: room.code,
    state: room.state,
    video: room.video,
    // side 连接是小屋里的内嵌放映厅（iframe），同一个人开了两条 WS，不能算两个人
    members: [...room.members.values()].filter((m) => !m.side).map((m) => ({ id: m.id, name: m.name, color: m.color, mic: !!m.mic })),
    chat: room.chat.slice(-60),
    pet: room.pet || null,
    music: room.music || null,
    serverNow: Date.now(),
  };
}

function broadcast(room, msg, exceptId) {
  const s = JSON.stringify(msg);
  for (const m of room.members.values()) {
    if (exceptId && m.id === exceptId) continue;
    if (m.ws.readyState === 1) { try { m.ws.send(s); } catch {} }
  }
}

/* ============================ 一起听（M2） ============================ */
// 歌单存盘：房间是内存态，但"我们俩的歌单"要留着，所以队列单独落一份 JSON
const DATA_DIR = path.join(__dirname, 'data');
const QUEUE_FILE = path.join(DATA_DIR, 'queue.json');
let saveQueueTimer = null;

function readSavedQueue() {
  try {
    const arr = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
    if (!Array.isArray(arr)) return [];
    return arr.map(normTrack).filter(Boolean).slice(0, 100);
  } catch {
    return [];
  }
}

function scheduleSaveQueue(queue) {
  clearTimeout(saveQueueTimer);
  saveQueueTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const rows = (queue || []).map((t) => ({ bvid: t.bvid, title: t.title, author: t.author, dur: t.dur, cover: t.cover }));
      fs.writeFileSync(QUEUE_FILE + '.tmp', JSON.stringify(rows, null, 1), 'utf8');
      fs.renameSync(QUEUE_FILE + '.tmp', QUEUE_FILE);   // 原子替换，写一半断电也不会坏
    } catch (e) {
      console.error('[queue] 歌单存盘失败：', e.message);
    }
  }, 400);
  if (saveQueueTimer.unref) saveQueueTimer.unref();
}

// B 站封面是 //i0.hdslb.com/... 这种协议相对地址，而且有防盗链，统一走 /img 反代
function coverProxy(u) {
  if (!u) return '';
  if (/^\/img\?u=/.test(u)) return u;
  const abs = u.startsWith('//') ? 'https:' + u : u;
  return '/img?u=' + encodeURIComponent(abs);
}

function normTrack(t) {
  if (!t || !t.bvid) return null;
  return {
    bvid: String(t.bvid),
    title: String(t.title || '').slice(0, 120),
    author: String(t.author || t.owner || '').slice(0, 60),
    cover: coverProxy(t.cover),
    dur: Number(t.dur || t.duration) || 0,
    audioUrl: t.audioUrl || '',   // 有就直接用，没有的话服务端补
  };
}

// 客户端只发 bvid，直链由服务端补：音频也要过 /stream 反代（B 站要 Referer）
async function resolveTrackAudio(track) {
  if (!track || track.audioUrl) return track;
  const info = await bili.getView({ bvid: track.bvid });
  if (!track.title) track.title = info.title;
  if (!track.author) track.author = info.owner;
  if (!track.cover) track.cover = coverProxy(info.cover);
  const a = await bili.getAudioStream(info);
  // 先把整份音频拉到本地再播：CDN 偶尔会断流（尤其是歌的末尾），本地文件不会。
  // 最多等 6 秒，超了就先用 CDN 直连，后台继续下载，下次就是本地的了。
  const cached = await withTimeout(cacheAudioFile(track.bvid, a.urls), 6000).catch(() => null);
  track.audioUrl = cached
    ? '/stream/' + registerFileStream(cached, 'audio')
    : '/stream/' + registerStream(a.urls, 'audio');
  track.dur = track.dur || Math.round(a.duration || 0);
  track.qn = a.id;
  track.kbps = Math.round((a.bandwidth || 0) / 1000);
  return track;
}

async function musicCommand(room, client, msg, send) {
  const now = Date.now();
  const act = String(msg.act || '').slice(0, 12);
  let m = room.music;
  if (!m) m = room.music = { track: null, queue: [], idx: -1, playing: false, pos: 0, at: now, by: null };

  if (act === 'load') {
    const raw = Array.isArray(msg.queue) && msg.queue.length ? msg.queue : (msg.track ? [msg.track] : []);
    const queue = raw.map(normTrack).filter(Boolean).slice(0, 100);
    if (!queue.length) throw new Error('没有要放的歌');
    m.queue = queue;
    m.idx = Math.max(0, Math.min(queue.length - 1, Number(msg.idx) || 0));
    m.track = m.queue[m.idx];
    m.playing = true;
    m.pos = 0;
    m.at = now;
  } else if (act === 'queue-add') {
    // 「添加到下一首」：插在当前歌后面，不打断正在放的这首
    const t = normTrack(msg.track);
    if (!t) throw new Error('这首歌加不进队列');
    const at = Math.max(0, Math.min(m.queue.length, m.idx + 1));
    m.queue.splice(at, 0, t);
    m.queue = m.queue.slice(0, 100);
    if (m.idx < 0) { m.idx = 0; m.track = m.queue[0]; m.pos = 0; m.at = now; m.playing = true; }
  } else if (act === 'queue-move') {
    // 拖动排序：把 from 挪到 to（都是当前队列下标）
    const from = Number(msg.from);
    const to = Number(msg.to);
    if (!Number.isInteger(from) || !Number.isInteger(to)) return;
    if (from < 0 || from >= m.queue.length || to < 0 || to >= m.queue.length || from === to) return;
    // 先把"此刻播到哪"结算掉，否则广播出去的 pos 还停在旧时间点，两边都会往回跳
    const posNow = m.pos + (m.playing ? (now - m.at) / 1000 : 0);
    const [item] = m.queue.splice(from, 1);
    m.queue.splice(to, 0, item);
    if (from === m.idx) m.idx = to;
    else if (from < m.idx && to >= m.idx) m.idx -= 1;
    else if (from > m.idx && to <= m.idx) m.idx += 1;
    // 排序不换歌：m.track 一个字都不动，只把下标对准
    m.track = m.track || m.queue[m.idx] || null;
    m.pos = posNow;
    m.at = now;
  } else if (act === 'queue-del') {
    const i = Number(msg.idx);
    if (!Number.isInteger(i) || i < 0 || i >= m.queue.length || m.queue.length <= 1) return;
    const posNow = m.pos + (m.playing ? (now - m.at) / 1000 : 0);
    m.queue.splice(i, 1);
    if (i < m.idx) {
      m.idx -= 1;
      m.pos = posNow; m.at = now;      // 删的是前面的歌，当前这首不受影响
    } else if (i === m.idx) {
      m.idx = Math.min(i, m.queue.length - 1);
      m.track = m.queue[m.idx];
      m.pos = 0;
      m.at = now;
    } else {
      m.pos = posNow; m.at = now;
    }
  } else if (act === 'play') {
    m.playing = true; m.pos = Math.max(0, Number(msg.pos) || 0); m.at = now;
  } else if (act === 'pause') {
    m.playing = false; m.pos = Math.max(0, Number(msg.pos) || 0); m.at = now;
  } else if (act === 'seek') {
    m.pos = Math.max(0, Number(msg.pos) || 0); m.at = now;
  } else if (act === 'next' || act === 'prev' || act === 'end') {
    if (!m.queue.length) return;
    const d = act === 'prev' ? -1 : 1;
    m.idx = (m.idx + d + m.queue.length) % m.queue.length;
    m.track = m.queue[m.idx];
    m.playing = true;
    m.pos = 0;
    m.at = now;
  } else {
    return;
  }

  await resolveTrackAudio(m.track);
  // 队列被增删改了就落盘（拖动排序也算），下次开房间自动读回来
  if (act === 'load' || act === 'queue-add' || act === 'queue-move' || act === 'queue-del') {
    scheduleSaveQueue(m.queue);
  }
  m.by = client.id;
  m.byName = client.name;
  // 注意：这里**不要**再改 m.at —— resolveTrackAudio 可能要下载几秒，
  // 若在它之后再盖一次时间戳，pos 会停在旧位置、at 却是新时间，两边都会往回跳。
  broadcast(room, { t: 'music', music: m, act, by: client.id, name: client.name });
}

/* ============================ 封面图反代 ============================ */
// B 站图片也有防盗链，且 http 页面里混 https 会告警；统一从这里出，顺便缓存
const imgCache = new Map(); // url -> { type, buf, at }
const IMG_TTL = 6 * 60 * 60 * 1000;

function handleImage(req, res, query) {
  const raw = query.get('u') || '';
  let u;
  try { u = new URL(raw); } catch { return sendJSON(res, 400, { error: '图片地址不对' }); }
  if (!/^https?:$/.test(u.protocol) || !/(^|\.)(hdslb\.com|biliimg\.com|bilibili\.com)$/.test(u.hostname)) {
    return sendJSON(res, 400, { error: '只允许 B 站的图片域名' });
  }
  const hit = imgCache.get(raw);
  if (hit && Date.now() - hit.at < IMG_TTL) {
    res.writeHead(200, { 'Content-Type': hit.type, 'Content-Length': hit.buf.length, 'Cache-Control': 'public, max-age=86400' });
    return res.end(hit.buf);
  }
  bili.request(raw, { timeout: 12000 })
    .then((r) => {
      if (r.status !== 200) { res.writeHead(404); return res.end('cover not found'); }
      const type = r.headers['content-type'] || 'image/jpeg';
      if (imgCache.size > 300) imgCache.clear();
      imgCache.set(raw, { type, buf: r.body, at: Date.now() });
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': r.body.length, 'Cache-Control': 'public, max-age=86400' });
      res.end(r.body);
    })
    .catch(() => { res.writeHead(502); res.end('cover failed'); });
}

/* ============================ 搜索 / 登录 ============================ */
async function handleSearch(req, res, query) {
  try {
    const q = (query.get('q') || '').trim();
    const page = Number(query.get('page') || 1) || 1;
    const r = await bili.searchVideos(q, page);
    // 封面走本地反代，避免防盗链和跨域
    r.items = r.items.map((x) => ({ ...x, cover: x.cover ? '/img?u=' + encodeURIComponent(x.cover) : '' }));
    sendJSON(res, 200, r);
  } catch (e) {
    const isInput = /请输入|风控/.test(e.message || '');
    sendJSON(res, isInput ? 400 : 502, { error: e.message || '搜索失败' });
  }
}

async function handleQrNew(req, res) {
  try {
    const { key, url } = await bili.qrNew();
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    // 生成 SVG 给前端直接塞进 DOM（不依赖任何外部图床）
    const svg = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    sendJSON(res, 200, { key, svg, expires: 180 });
  } catch (e) {
    sendJSON(res, 502, { error: e.message || '取二维码失败' });
  }
}

/* 把任意 http(s) 地址画成二维码图片 —— 手机扫一下就进房间，不用手打 IP */
function handleQrSvg(req, res, query) {
  const raw = query.get('u') || '';
  const size = Math.min(600, Math.max(80, parseInt(query.get('size') || '160', 10) || 160));
  let u;
  try { u = new URL(raw); } catch { return sendJSON(res, 400, { error: '地址格式不对' }); }
  if (!/^https?:$/.test(u.protocol) || raw.length > 600) {
    return sendJSON(res, 400, { error: '只支持 http/https 地址' });
  }
  try {
    const qr = qrcode(0, 'M');
    qr.addData(raw);
    qr.make();
    const svg = qr.createSvgTag({ cellSize: Math.max(2, Math.round(size / 33)), margin: 2, scalable: true });
    res.writeHead(200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(svg);
  } catch (e) {
    sendJSON(res, 500, { error: e.message || '生成二维码失败' });
  }
}

async function handleQrPoll(req, res, query) {
  const key = query.get('key') || '';
  try {
    const r = await bili.qrPoll(key);
    // 只记状态变化，避免每 2 秒刷一行日志
    if (r.status !== 'waiting') console.log(`[qr] ${r.status}${r.note ? ' · ' + r.note : ''}`);
    if (r.status !== 'ok') return sendJSON(res, 200, { status: r.status, note: r.note || '' });
    // 扫到了：Cookie 由服务器直接落盘，浏览器一个字都不用粘
    console.log('[qr] 收到登录 Cookie，长度', (r.cookie || '').length, '，开始校验…');
    let info;
    try {
      info = await bili.setCookie(r.cookie);
    } catch (e1) {
      // 刚拿到的 Cookie 有时校验会抽风（B 站 nav 接口抖动），再试一次再判死
      info = await bili.setCookie(r.cookie).catch(() => { throw e1; });
    }
    console.log(`[login] 扫码登录成功：${info.name}（Lv${info.level}）`);
    sendJSON(res, 200, { status: 'ok', user: info });
  } catch (e) {
    console.error('[qr] 失败：', e.message);
    const bad = /二维码无效|刷新/.test(e.message || '');
    sendJSON(res, bad ? 400 : 502, { error: e.message || '查询失败' });
  }
}

async function handleLogin(req, res) {
  if (req.method === 'GET') {
    return sendJSON(res, 200, await bili.whoami());
  }
  if (req.method === 'DELETE') {
    bili.clearCookie();
    return sendJSON(res, 200, { ok: true, loggedIn: false });
  }
  // POST：body 就是 Cookie 文本（不限 JSON，方便在 B 站控制台一行 fetch 过来）
  let body = '';
  req.on('data', (c) => {
    body += c;
    if (body.length > 20 * 1024) req.destroy();
  });
  req.on('end', async () => {
    try {
      let raw = body.trim();
      if (raw.startsWith('{')) {
        try { raw = JSON.parse(raw).cookie || JSON.parse(raw).sessdata || raw; } catch { /* 原样用 */ }
      }
      const info = await bili.setCookie(raw);
      console.log(`[login] 已登录：${info.name}（Lv${info.level}${info.vip ? ' · ' + info.vip : ''}）`);
      sendJSON(res, 200, info);
    } catch (e) {
      console.error('[login]', e.message);
      sendJSON(res, 400, { error: e.message || '登录失败' });
    }
  });
}

/* ============================ 业务接口 ============================ */
async function handleResolve(req, res, query) {
  try {
    const input = (query.get('q') || '').trim();
    if (!input) return sendJSON(res, 400, { error: '缺少视频链接或 BV 号' });
    let parsed = bili.parseInput(input);
    let info;
    if (/b23\.tv|bili2233\.cn/.test(input)) {
      const real = await bili.resolveShort(input.startsWith('http') ? input : 'https://' + input);
      parsed = bili.parseInput(real);
    }
    // 也认显式的 &p=2（客户端拼链接时两种写法都可能出现）
    const pParam = Number(query.get('p') || 0) || 0;
    if (pParam) parsed.page = pParam;
    if (parsed.ep) info = await bili.getBangumi(parsed.ep);
    else info = await bili.getView(parsed);

    const qn = Number(query.get('qn') || 0) || 0;
    const stream = await bili.getStream(info, qn);

    const out = {
      bvid: info.bvid,
      title: info.title,
      cover: info.cover,
      owner: info.owner,
      duration: info.duration,
      page: info.page,
      pages: info.pages.map((p) => ({ page: p.page, part: p.part, duration: p.duration })),
      qn: stream.qn,
      qualities: stream.qualities,
      loggedIn: bili.hasLogin(),
      mode: stream.mode,
      src: '/stream/' + registerStream(stream.urls, 'video'),
    };
    if (stream.mode === 'dash') {
      out.videoSrc = out.src;
      out.audioSrc = '/stream/' + registerStream(stream.audio ? stream.audio.urls : [], 'audio');
      out.codecs = stream.video.codecs;
    }
    sendJSON(res, 200, out);
  } catch (e) {
    console.error('[resolve]', e.message);
    // 用户输入问题（链接不对、视频不存在）用 400，上游问题用 502
    const isInput = /找不到|不支持|不是|无法识别|请输入|没有可播/.test(e.message || '');
    sendJSON(res, isInput ? 400 : 502, { error: e.message || '解析失败' });
  }
}

const visits = []; // 最近来访记录（只看页面/接口，不含 /stream/ 的字节流）

/* 只取音频（一起听用；也可用来单独验证某个 BV 的音频轨） */
async function handleAudio(req, res, query) {
  try {
    const bvid = (query.get('bvid') || '').trim();
    if (!/^BV[0-9A-Za-z]{10}$/.test(bvid)) return sendJSON(res, 400, { error: '需要 bvid' });
    const info = await bili.getView({ bvid });
    const a = await bili.getAudioStream(info);
    // 和 resolveTrackAudio 走同一条缓存路径，别让 /api/audio 绕过去
    const cached = await withTimeout(cacheAudioFile(bvid, a.urls), 6000).catch(() => null);
    sendJSON(res, 200, {
      bvid,
      title: info.title,
      author: info.owner,
      cover: coverProxy(info.cover),
      dur: Math.round(a.duration || info.duration),
      qn: a.id,
      kbps: Math.round((a.bandwidth || 0) / 1000),
      tiers: a.tiers,
      cached: !!cached,
      audioUrl: cached
        ? '/stream/' + registerFileStream(cached, 'audio')
        : '/stream/' + registerStream(a.urls, 'audio'),
    });
  } catch (e) {
    console.error('[audio]', e.message);
    sendJSON(res, 502, { error: e.message || '取音频失败' });
  }
}

/* ============================ 曲库：收藏夹 + 粘贴歌单 ============================ */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 256 * 1024) { reject(new Error('内容太长了')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/* B 站收藏夹：列夹子 */
async function handleFavFolders(req, res) {
  try {
    const me = await bili.whoami();
    if (!me.loggedIn) throw new Error('先登录 B 站，才能读你自己的收藏夹');
    const folders = await bili.getFavFolders(me.mid);
    sendJSON(res, 200, { user: { name: me.name, mid: me.mid }, folders });
  } catch (e) {
    console.error('[fav]', e.message);
    sendJSON(res, /登录/.test(e.message) ? 400 : 502, { error: e.message || '读收藏夹失败' });
  }
}

/* B 站收藏夹：列内容 */
async function handleFav(req, res, query) {
  try {
    const mediaId = query.get('media_id');
    const pn = Number(query.get('pn') || 1) || 1;
    const r = await bili.getFavList(mediaId, pn);
    sendJSON(res, 200, { ...r, items: r.items.map((x) => ({ ...x, cover: coverProxy(x.cover) })) });
  } catch (e) {
    console.error('[fav-list]', e.message);
    sendJSON(res, /登录|ID/.test(e.message) ? 400 : 502, { error: e.message || '读收藏夹内容失败' });
  }
}

/**
 * 粘贴歌单（网易云/QQ 音乐导出的"歌名 - 歌手"文本）：
 * 一行一首，逐行去 B 站搜，取第一条能用的。并发 3，最多 40 行。
 */
/**
 * 读一个网易云歌单，只返回"歌名 - 歌手"清单，真正的匹配还是走 /api/music/import。
 * 这样抓取和匹配各管一段：网易云挂了不影响匹配逻辑，B 站匹配失败也不影响抓取。
 */
async function handleNetease(req, res, query) {
  try {
    const q = (query.get('q') || query.get('id') || '').trim();
    if (!q) return sendJSON(res, 400, { error: '缺歌单链接或 id' });
    const r = await netease.getPlaylistSongs(q, 40);
    console.log('[netease] 读到歌单《%s》%d 首', r.name, r.lines.length);
    sendJSON(res, 200, { name: r.name, count: r.lines.length, text: r.lines.join('\n') });
  } catch (e) {
    console.error('[netease]', e.message);
    sendJSON(res, 400, { error: e.message || '读取网易云歌单失败' });
  }
}

async function handleImport(req, res) {
  if (req.method !== 'POST') return sendJSON(res, 405, { error: '用 POST' });
  try {
    const raw = await readBody(req);
    let text = raw;
    try { const j = JSON.parse(raw); if (j && typeof j.text === 'string') text = j.text; } catch {}
    const lines = String(text || '')
      .split(/[\r\n]+/)
      .map((s) => s.replace(/^\s*\d+[.、)]\s*/, '').trim())   // 去掉网易云那种"1. "序号
      .filter((s) => s.length >= 2)
      .slice(0, 40);
    if (!lines.length) return sendJSON(res, 400, { error: '没读到歌名，一行一首贴进来就行' });

    const tracks = [];
    const missed = [];
    let cursor = 0;
    const worker = async () => {
      while (cursor < lines.length) {
        const i = cursor++;
        const line = lines[i];
        try {
          const r = await bili.searchVideos(line, 1);
          const hit = (r.items || [])[0];
          if (!hit) { missed.push(line); continue; }
          tracks[i] = { bvid: hit.bvid, title: hit.title, author: hit.author, dur: hit.dur || 0, cover: coverProxy(hit.cover) };
        } catch (e) {
          missed.push(line);
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    sendJSON(res, 200, { total: lines.length, tracks: tracks.filter(Boolean), missed });
  } catch (e) {
    console.error('[import]', e.message);
    sendJSON(res, 502, { error: e.message || '匹配失败' });
  }
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const remote = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const isPage = !u.pathname.startsWith('/stream/') && !u.pathname.startsWith('/img');
  if (isPage) {
    const rec = { at: Date.now(), ip: remote, method: req.method, path: u.pathname + u.search, host: req.headers.host || '' };
    visits.push(rec);
    if (visits.length > 50) visits.shift();
    console.log(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${remote} ${req.method} ${u.pathname}${u.search ? '?' + u.search.slice(1, 40) : ''}`);
  }
  // 取流层总开关：关掉之后这个实例就只放"已有的地址"，不再碰内容平台
  if (!source.biliEnabled()) {
    const gated = ['/api/resolve', '/api/search', '/api/audio', '/api/fav/folders', '/api/fav', '/api/music/import', '/api/qr', '/api/qr/poll'];
    if (gated.includes(u.pathname)) return sendJSON(res, 403, source.DISABLED);
  }
  if (u.pathname === '/api/config') {
    return sendJSON(res, 200, { biliFetch: source.biliEnabled(), loggedIn: bili.hasLogin() });
  }
  if (u.pathname === '/api/resolve') return void handleResolve(req, res, u.searchParams);
  if (u.pathname === '/api/search') return void handleSearch(req, res, u.searchParams);
  if (u.pathname === '/api/audio') return void handleAudio(req, res, u.searchParams);
  if (u.pathname === '/api/fav/folders') return void handleFavFolders(req, res);
  if (u.pathname === '/api/fav') return void handleFav(req, res, u.searchParams);
  if (u.pathname === '/api/music/import') return void handleImport(req, res);
  if (u.pathname === '/api/music/netease') return void handleNetease(req, res, u.searchParams);
  if (u.pathname === '/api/login') return void handleLogin(req, res);
  if (u.pathname === '/api/qr') return void handleQrNew(req, res);
  if (u.pathname === '/api/qr/poll') return void handleQrPoll(req, res, u.searchParams);
  if (u.pathname === '/api/qr.svg') return void handleQrSvg(req, res, u.searchParams);
  if (u.pathname === '/img') return void handleImage(req, res, u.searchParams);
  if (u.pathname === '/api/links') {
    return sendJSON(res, 200, { port: PORT, links: candidateLinks(), local: /^(127\.|::1$|localhost)/.test(remote) });
  }
  if (u.pathname === '/api/visits') return sendJSON(res, 200, { visits: visits.slice(-20).reverse() });
  if (u.pathname === '/api/health') return sendJSON(res, 200, { ok: true, rooms: rooms.size, time: Date.now() });
  if (u.pathname.startsWith('/stream/')) return proxyStream(req, res, u.pathname.slice(8));
  return serveStatic(req, res);
});

/* ============================ WebSocket ============================ */
const wss = new WebSocketServer({ server, path: '/ws' });

/* 心跳清扫：bfcache 里的页面、断网的手机不会发 close，靠 lastSeen 兜底踢掉，不然成员列表会堆僵尸 */
setInterval(() => {
  const t = Date.now();
  for (const room of rooms.values()) {
    for (const m of room.members.values()) {
      if (t - (m.lastSeen || 0) > 45000) {
        try { m.ws.terminate(); } catch { /* ignore */ }
      }
    }
  }
}, 20000).unref();

wss.on('connection', (ws) => {
  const client = { id: crypto.randomBytes(4).toString('hex'), name: '观众', color: '#888', ws, mic: false, lastSeen: Date.now() };
  let room = null;

  const send = (msg) => { if (ws.readyState === 1) { try { ws.send(JSON.stringify(msg)); } catch {} } };

  ws.on('message', (buf) => {
    client.lastSeen = Date.now();
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch { return; }
    const t = msg.t;

    if (t === 'hello') {
      const code = String(msg.room || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || '公共放映厅';
      room = getRoom(code);
      client.name = String(msg.name || '').trim().slice(0, 12) || '观众' + client.id.slice(0, 2);
      client.side = !!msg.side;   // 小屋里的内嵌放映厅：进房间、收广播，但不进名册、不刷系统消息
      const visible = [...room.members.values()].filter((m) => !m.side).length;
      client.color = COLORS[visible % COLORS.length];
      room.members.set(client.id, client);
      send({ t: 'welcome', you: { id: client.id, name: client.name, color: client.color }, room: roomSnapshot(room) });
      if (client.side) return;
      broadcast(room, { t: 'members', members: roomSnapshot(room).members }, client.id);
      broadcast(room, { t: 'system', text: `${client.name} 走进了放映厅`, color: client.color });
      return;
    }

    if (!room) return;
    if (t === 'nick') {
      client.name = String(msg.name || '').trim().slice(0, 12) || client.name;
      broadcast(room, { t: 'members', members: roomSnapshot(room).members });
      return;
    }
    if (t === 'mic') {
      client.mic = !!msg.on;
      broadcast(room, { t: 'members', members: roomSnapshot(room).members });
      return;
    }

    if (t === 'load') {
      // 只广播给其他人：由发起者自己已经拿到解析结果
      room.video = msg.video;
      room.state = { playing: false, pos: 0, at: Date.now(), by: client.id };
      broadcast(room, { t: 'video', video: msg.video, state: room.state, by: client.id });
      return;
    }

    // 关机（⏻）：把电视关掉，两端一起黑屏，不是"我这台不看了"
    if (t === 'close') {
      room.video = null;
      room.state = { playing: false, pos: 0, at: Date.now(), by: client.id };
      broadcast(room, { t: 'video', video: null, state: room.state, by: client.id, name: client.name });
      return;
    }

    if (t === 'play' || t === 'pause' || t === 'seek') {
      room.state = {
        playing: t !== 'pause',
        pos: Number(msg.pos) || 0,
        at: Date.now(),
        by: client.id,
      };
      broadcast(room, { t: 'sync', state: room.state, action: t, by: client.id, name: client.name });
      return;
    }

    if (t === 'chat') {
      const text = String(msg.text || '').slice(0, 300).trim();
      if (!text) return;
      const m = { id: ++room.seq, from: client.id, name: client.name, color: client.color, text, at: Date.now() };
      room.chat.push(m);
      if (room.chat.length > 200) room.chat.shift();
      broadcast(room, { t: 'chat', msg: m });
      return;
    }

    if (t === 'emote') {
      // 互动聊天的"信号层"：客户端在本地把一句话压成 kind，只把 kind 发过来。
      // 服务器不认识原文、也不存原文——这是刻意的（私密对话不出本机）。
      // 这里只做白名单校验与转发，怎么呈现交给各端的渲染器，以后换 UI 不用动这里。
      const KINDS = ['happy', 'cozy', 'sad', 'angry', 'surprise', 'gesture'];
      const kind = String(msg.kind || '').slice(0, 12);
      if (!KINDS.includes(kind)) return;
      const hard = !!msg.hard;
      const g = kind === 'gesture' ? String(msg.gesture || '').slice(0, 4) : '';
      broadcast(room, { t: 'emote', kind, hard, gesture: g, by: client.id, name: client.name, at: Date.now() });
      return;
    }

    if (t === 'pet') {
      // 小屋桌宠：状态存在房间里，动作广播出去——后来的人也能看到同一只猫、同一个心情
      const act = String(msg.act || '').slice(0, 12);
      if (!act) return;
      const p = room.pet || (room.pet = { hunger: 70, mood: 60, x: 50, at: Date.now(), lastAct: '', lastBy: '' });
      if (typeof msg.x === 'number') p.x = Math.max(4, Math.min(96, Math.round(msg.x)));
      if (act === 'feed') p.hunger = Math.min(100, p.hunger + 22);
      if (act === 'pat') p.mood = Math.min(100, p.mood + 14);
      p.lastAct = act;
      p.lastBy = client.name;
      p.at = Date.now();
      broadcast(room, { t: 'pet', pet: p, act, by: client.name });
      return;
    }

    if (t === 'music') {
      musicCommand(room, client, msg, send).catch((e) => {
        console.error('[music]', e.message);
        try { send({ t: 'music-error', error: e.message }); } catch {}
      });
      return;
    }

    if (t === 'buffering') {      broadcast(room, { t: 'peer-buffering', on: !!msg.on, from: client.id, name: client.name }, client.id);
      return;
    }

    if (t === 'ping') { send({ t: 'pong', t0: msg.t0, serverNow: Date.now() }); return; }

    // 主动告辞：在小屋和放映厅之间来回跳时，浏览器有时来不及发 close，
    // 客户端在 pagehide 里先吼一声，成员列表就不会留一条"僵尸"等 45 秒
    if (t === 'bye') { try { ws.close(); } catch {} return; }

    if (t === 'rtc') {
      const peer = room.members.get(msg.to);
      if (peer && peer.ws.readyState === 1) peer.ws.send(JSON.stringify({ t: 'rtc', from: client.id, data: msg.data }));
      return;
    }
  });

  ws.on('close', () => {
    if (!room) return;
    room.members.delete(client.id);
    broadcast(room, { t: 'peer-left', id: client.id });
    if (client.side) return;   // 内嵌放映厅断开，另一个人还站在屋里，不报"离开"
    broadcast(room, { t: 'members', members: roomSnapshot(room).members });
    broadcast(room, { t: 'system', text: `${client.name} 离开了放映厅` });
    if (room.members.size === 0) setTimeout(() => {
      const r = rooms.get(room.code);
      if (r && r.members.size === 0) rooms.delete(room.code);
    }, 10 * 60 * 1000).unref();
  });
});

server.listen(PORT, HOST, () => {
  console.log(`\n  🎬  一起看放映厅已启动`);
  console.log(`     本机： http://127.0.0.1:${PORT}`);
  for (const [name, addr] of Object.entries(os_ips())) console.log(`     ${name}： http://${addr}:${PORT}`);
  console.log(`     登录态： ${bili.hasLogin() ? '有 SESSDATA，可看 1080P / 4K' : '未登录（多数视频 720P，部分 1080P）'}`);
  console.log(`     取流层： ${source.biliEnabled() ? '开启（会去 B 站取流）' : '已关闭（ENABLE_BILI_FETCH=0，只能放已有地址）'}`);
  if (source.biliEnabled()) {
    console.log('     ⚠️  仅供个人/家庭自用：内容版权属于上传者与平台，别拿它做公开的内容聚合服务。\n');
  } else {
    console.log('');
  }
});

function os_ips() {
  const nets = require('os').networkInterfaces();
  const out = {};
  let i = 0;
  for (const [name, list] of Object.entries(nets)) {
    for (const n of list || []) {
      if (n.family === 'IPv4' && !n.internal) out[name + (i ? i : '')] = n.address, i++;
    }
  }
  return out;
}
