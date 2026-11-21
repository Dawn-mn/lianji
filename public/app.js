/* 一起看 · 客户端 */
(() => {
'use strict';

const $ = (s) => document.querySelector(s);
const el = {
  vid: $('#vid'), aud: $('#aud'), stage: $('#stage'), nowTitle: $('#nowTitle'),
  placeholder: $('#placeholder'), bigPlay: $('#bigPlay'), buffering: $('#buffering'),
  peerWait: $('#peerWait'), toast: $('#toast'), controls: $('#controls'),
  progress: $('#progress'), buf: $('#buf'), played: $('#played'), knob: $('#knob'),
  btnPlay: $('#btnPlay'), cur: $('#cur'), dur: $('#dur'), btnMute: $('#btnMute'),
  vol: $('#vol'), qn: $('#qn'), btnFs: $('#btnFs'), pages: $('#pages'),
  roomCode: $('#roomCode'), who: $('#who'), members: $('#members'),
  chatList: $('#chatList'), chatInput: $('#chatInput'), btnSend: $('#btnSend'),
  chatLayer: $('#chatLayer'), cbubbles: $('#cbubbles'), danmaku: $('#danmaku'),
  composer: $('#composer'), qInput: $('#qInput'),
  btnMic: $('#btnMic'), voiceDot: $('#voiceDot'), voiceText: $('#voiceText'),
  meterSelf: $('#meterSelf'), syncPill: $('#syncPill'), btnShare: $('#btnShare'),
  voiceVol: $('#voiceVol'), voiceVolVal: $('#voiceVolVal'),
  inputVideo: $('#inputVideo'), btnLoad: $('#btnLoad'), phTip: $('#phTip'),
  autoWait: $('#autoWait'),
  searchInput: $('#searchInput'), searchPanel: $('#searchPanel'), btnSearchClear: $('#btnSearchClear'),
  btnLogin: $('#btnLogin'), loginModal: $('#loginModal'), loginStatus: $('#loginStatus'),
  cookieInput: $('#cookieInput'), btnCookie: $('#btnCookie'), btnCloseLogin: $('#btnCloseLogin'),
  btnLogout: $('#btnLogout'),
  qrBox: $('#qrBox'), qrState: $('#qrState'), qrTime: $('#qrTime'), btnQrRefresh: $('#btnQrRefresh'),
  linkModal: $('#linkModal'), linkList: $('#linkList'), linkHint: $('#linkHint'), btnCloseLink: $('#btnCloseLink'),
  btnHut: $('#btnHut'),
  embedTools: $('#embedTools'), btnPower: $('#btnPower'), btnChatToggle: $('#btnChatToggle'),
  btnShrink: $('#btnShrink'), btnLoginEmbed: $('#btnLoginEmbed'),
};

const S = {
  me: null,
  room: null,          // 房间号
  state: { playing: false, pos: 0, at: Date.now(), by: null },
  video: null,
  members: [],
  offset: 0,           // serverNow - localNow
  rtt: 0,
  ws: null,
  wsReady: false,
  ready: false,        // 当前端是否已载入视频
  programmatic: false,
  quality: 0,
  lastActionAt: 0,
  dash: false,
  peerBuffering: false,
  gotVideo: false,
};

const now = () => Date.now() + S.offset;
const fmt = (t) => {
  if (!isFinite(t) || t < 0) t = 0;
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60);
  const p = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
};

/* ================= 房间号 ================= */
const url = new URL(location.href);
let roomCode = (url.searchParams.get('r') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
if (!roomCode) {
  roomCode = Math.random().toString(36).slice(2, 8).toUpperCase();
  url.searchParams.set('r', roomCode);
  history.replaceState(null, '', url);
}
el.roomCode.textContent = roomCode;
// 小屋跟放映厅共享同一个房间号，这样两个人换到小屋还是同一对
if (el.btnHut) el.btnHut.href = '/?r=' + encodeURIComponent(roomCode);

/* ================= 内嵌模式（小屋里的电视） ================= */
// 小屋用 iframe 把这一页塞进电视框里：embed=1 时藏起自己的顶栏/底栏，
// 侧栏改成右侧抽屉，并和外层页面用 postMessage 通信（外层负责放大/缩小/关电视）。
const IS_EMBED = url.searchParams.get('embed') === '1';
if (IS_EMBED) document.body.classList.add('embed');
function notifyTv() {
  if (!IS_EMBED || window.parent === window) return;
  try {
    window.parent.postMessage({
      __lx: 'tv',
      video: !!S.video,
      title: (S.video && (S.video.title || S.video.bvid)) || '',
      playing: !!(el.vid && !el.vid.paused),
    }, '*');
  } catch {}
}

/* ================= 昵称 ================= */
let myName = sessionStorage.getItem('lx_name') || '';
if (!myName) {
  myName = '观众' + Math.random().toString(36).slice(2, 4).toUpperCase();
  sessionStorage.setItem('lx_name', myName);
}
el.who.textContent = myName;
el.who.title = '点击改名';
el.who.style.cursor = 'pointer';
el.who.onclick = () => {
  const n = prompt('你的昵称', myName);
  if (n && n.trim()) {
    myName = n.trim().slice(0, 12);
    sessionStorage.setItem('lx_name', myName);
    el.who.textContent = myName;
    send({ t: 'nick', name: myName });
  }
};

/* ================= 提示 ================= */
let toastTimer = 0;
function toast(text, ms = 1800) {
  el.toast.textContent = text;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.toast.hidden = true), ms);
}

/* ================= WebSocket ================= */
function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  S.ws = ws;

  ws.onopen = () => {
    S.wsReady = true;
    send({ t: 'hello', room: roomCode, name: myName, side: IS_EMBED });
    startPing();
  };
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    handleMessage(m);
  };
  ws.onclose = () => {
    S.wsReady = false;
    el.syncPill.textContent = '连接断开，重连中…';
    el.syncPill.className = 'pill bad';
    setTimeout(connect, 1200);
  };
  ws.onerror = () => {};
}

function send(obj) {
  if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(obj));
}

/* 时钟对齐：取多次 ping 里 RTT 最小的一次 */
let pingTimer = 0;
const pings = [];
function startPing() {
  clearInterval(pingTimer);
  const once = () => send({ t: 'ping', t0: Date.now() });
  once();
  pingTimer = setInterval(once, 3000);
}

function handleMessage(m) {
  // 先给扩展（小屋的桌宠等）一次机会，它只处理自己关心的类型
  for (let i = 0; i < extFns.length; i++) { try { extFns[i](m); } catch { /* 扩展炸了不能影响放映厅 */ } }
  if (window.__lxLog) {
    window.__lxLog.push({ at: Date.now(), t: m.t, action: m.action, playing: m.state && m.state.playing, pos: m.state && m.state.pos });
    if (window.__lxLog.length > 200) window.__lxLog.shift();
  }
  switch (m.t) {
    case 'welcome': {
      S.me = m.you;
      el.who.textContent = myName;
      applySnapshot(m.room);
      break;
    }
    case 'pong': {
      const t1 = Date.now();
      const rtt = t1 - m.t0;
      const off = m.serverNow - (m.t0 + rtt / 2);
      pings.push({ rtt, off });
      while (pings.length > 6) pings.shift();
      let best = pings[0];
      for (const p of pings) if (p.rtt < best.rtt) best = p;
      S.offset = best.off;
      S.rtt = best.rtt;
      break;
    }
    case 'members':
      S.members = m.members;
      renderMembers();
      maybeConnectRtc();
      break;
    case 'video': {
      if (m.by === (S.me && S.me.id)) return; // 自己发的，本地已经载入
      if (!m.video) {
        // 对方按了电视上的 ⏻：一起关掉
        closeVideo();
        toast(`${m.name || '对方'} 关掉了电视`, 1400);
        break;
      }
      loadVideo(m.video, { fromPeer: true });
      break;
    }
    case 'sync': {
      const fromMe = m.by === (S.me && S.me.id);
      if (fromMe && Date.now() - S.lastActionAt < 400) return; // 忽略自己的回声
      S.state = m.state;
      if (m.action === 'seek' || !fromMe) {
        if (!fromMe && m.action !== 'seek') toast(`${m.name || '对方'} ${m.action === 'play' ? '点了播放' : '点了暂停'}`, 1200);
      }
      reconcile(true);
      break;
    }
    case 'chat': renderChat(m.msg); break;
    case 'system': renderSystem(m.text); break;
    case 'peer-buffering':
      S.peerBuffering = !!m.on;
      if (m.on) {
        el.peerWait.hidden = false;
        el.peerWait.textContent = `${m.name || '对方'} 正在缓冲…`;
        if (el.autoWait.checked) doPause(false);
      } else {
        el.peerWait.hidden = true;
        if (el.autoWait.checked && S.state.playing) reconcile(true);
      }
      break;
    case 'peer-left':
      closeRtc();
      break;
    case 'rtc': onRtc(m.from, m.data); break;
  }
}

function applySnapshot(room) {
  S.members = room.members || [];
  renderMembers();
  el.chatList.innerHTML = '';
  (room.chat || []).forEach((m) => renderChat(m, true));
  const st = room.state || S.state;
  if (room.video) loadVideo(room.video, { fromPeer: true, state: st });
  else {
    S.state = st;
    if (url.searchParams.get('v')) loadFromInput(url.searchParams.get('v'));
  }
  reconcile(true);
  maybeConnectRtc();
  updateSyncPill();
}

/* ================= 加载视频 ================= */
async function resolveVideo(query, qn) {
  const r = await fetch(`/api/resolve?q=${encodeURIComponent(query)}&qn=${qn || 0}`);
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || '解析失败');
  return d;
}

async function loadFromInput(query, qn) {
  if (!query) return;
  el.btnLoad.disabled = true;
  el.btnLoad.textContent = '解析中';
  try {
    const d = await resolveVideo(query, qn || 0);
    loadVideo(d, { fromPeer: false, query });
    send({ t: 'load', video: d });
    toast(`已载入：${d.title}`, 2200);
    el.searchInput.value = '';
    el.btnSearchClear.hidden = true;
  } catch (e) {
    toast('载入失败：' + e.message, 3500);
  } finally {
    el.btnLoad.disabled = false;
    el.btnLoad.textContent = '载入';
  }
}

/* 登录/退出后画质列表会变（1080P 只有登录后才有）。只重新解析并刷新下拉，不动正在放的画面 */
async function refreshQuality() {
  if (!S.video) return;
  try {
    const q = S.video.bvid + (S.video.page > 1 ? '?p=' + S.video.page : '');
    const d = await resolveVideo(q, S.quality || 0);
    const qs = (d && d.qualities) || [];
    if (!qs.length) return;
    const cur = qs.some((x) => x.qn === S.quality) ? S.quality : qs[0].qn;
    el.qn.innerHTML = qs
      .map((x) => `<option value="${x.qn}" ${x.qn === cur ? 'selected' : ''}>${x.name}</option>`)
      .join('');
  } catch { /* 静默失败：画质没刷新不影响继续看 */ }
}

/* ================= 搜索 ================= */
// 认得出是"视频"的输入（BV / av / ep / ss / B 站链接 / b23 短链），其余一律当关键词去搜
function looksLikeVideo(s) {
  const t = (s || '').trim();
  if (!t) return false;
  if (/^(BV[0-9A-Za-z]{10}|av\d+|ep\d+|ss\d+|md\d+)$/i.test(t)) return true;
  return /bilibili\.com|b23\.tv|acg\.tv/i.test(t);
}

let searchSeq = 0;
async function doSearch(kw) {
  kw = (kw || '').trim();
  if (!kw) return;
  el.searchInput.value = kw;
  el.btnSearchClear.hidden = false;
  const seq = ++searchSeq;
  el.searchPanel.hidden = false;
  // 内嵌在全屏里时，搜索结果面板在右侧抽屉里；不把抽屉打开，用户会以为"搜索没反应"
  if (IS_EMBED) setChatDrawer(true);
  el.searchPanel.innerHTML = '<div class="res-empty">搜索中…</div>';
  try {
    const r = await fetch(`/api/search?q=${encodeURIComponent(kw)}`);
    const d = await r.json();
    if (seq !== searchSeq) return;                   // 改词太快时丢掉旧响应
    if (!r.ok) throw new Error(d.error || '搜索失败');
    if (!d.items.length) {
      el.searchPanel.innerHTML = `<div class="res-empty">没搜到「${escapeHtml(kw)}」<br>换个词试试</div>`;
      return;
    }
    el.searchPanel.innerHTML = d.items.map((x) => `
      <div class="res-item" data-bvid="${escapeHtml(x.bvid)}" title="点击载入">
        ${x.cover ? `<img class="cover" loading="lazy" src="${escapeHtml(x.cover)}" alt="" />` : '<div class="cover"></div>'}
        <div class="meta">
          <div class="title">${escapeHtml(x.title)}</div>
          <div class="sub"><span>${escapeHtml(x.author || '')}</span><span>${escapeHtml(x.duration || '')}</span><span>${fmtPlay(x.play)}播放</span></div>
        </div>
      </div>`).join('');
  } catch (e) {
    if (seq === searchSeq) el.searchPanel.innerHTML = `<div class="res-empty">${escapeHtml(e.message)}</div>`;
  }
}

function fmtPlay(n) {
  n = Number(n) || 0;
  if (n >= 1e8) return (n / 1e8).toFixed(1) + '亿';
  if (n >= 1e4) return (n / 1e4).toFixed(1) + '万';
  return String(n);
}

function closeSearch() {
  el.searchPanel.hidden = true;
  el.btnSearchClear.hidden = !el.searchInput.value;
}

/* 统一入口：是视频就载入，不是就搜 */
function submitInput(raw, qn) {
  const t = (raw || '').trim();
  if (!t) return;
  if (looksLikeVideo(t)) {
    closeSearch();
    return void loadFromInput(t, qn);
  }
  doSearch(t);
}

/* ================= 登录 ================= */
let loginInfo = null;
let loginPoll = 0;

function renderLogin() {
  const on = !!(loginInfo && loginInfo.loggedIn);
  el.btnLogin.textContent = on ? `👤 ${loginInfo.name || '已登录'}` : '👤 登录';
  el.btnLogin.title = on ? '已登录 B 站，可以看 1080P' : '登录 B 站：1080P / 4K、搜索更稳';
  el.btnLogout.hidden = !on;
  el.loginStatus.className = 'login-status' + (on ? ' ok' : '');
  if (on) {
    el.loginStatus.textContent = `已登录：${loginInfo.name}（Lv${loginInfo.level || 0}${loginInfo.vip ? ' · ' + loginInfo.vip : ''}）· 去右下角画质里选 1080P`;
  } else {
    el.loginStatus.textContent = '未登录（多数视频 720P，有些直接 1080P）' + (loginInfo && loginInfo.message ? ' · ' + loginInfo.message : '');
  }
}

async function refreshLogin() {
  try { loginInfo = await (await fetch('/api/login')).json(); } catch { /* 网络抖动就保持旧状态 */ }
  renderLogin();
}

function openLogin() {
  el.loginModal.hidden = false;
  startQr();
  refreshLogin();
  clearInterval(loginPoll);
  // 手动粘贴那条路：状态变了这边自动跟上
  loginPoll = setInterval(refreshLogin, 3000);
}

/* --------- 扫码登录：二维码由服务器生成，Cookie 也是服务器自己去拿 --------- */
let qrKey = '';
let qrTimer = 0;
let qrWaits = 0;
let qrDeadline = 0;
let qrTick = 0;

function stopQr() {
  clearTimeout(qrTimer);
  clearInterval(qrTick);
  qrTimer = 0;
  qrTick = 0;
}

function fetchJson(url, ms = 8000) {
  // 没有超时的 fetch 在网络半死不活时会一直挂着，轮询就"没反应"了
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  return fetch(url, { signal: ctl.signal }).finally(() => clearTimeout(timer));
}

async function startQr() {
  stopQr();
  qrKey = '';
  qrWaits = 0;
  qrDeadline = 0;
  if (!el.qrBox) return;
  el.qrBox.classList.remove('dead');
  el.qrBox.innerHTML = '<div class="muted">正在取二维码…</div>';
  el.qrState.textContent = '';
  try {
    const r = await fetchJson('/api/qr');
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || '取二维码失败');
    if (!el.loginModal.hidden) {
      el.qrBox.innerHTML = d.svg;   // 服务端直接给 SVG，不依赖任何图床
      qrKey = d.key;
      qrDeadline = Date.now() + (Number(d.expires) || 180) * 1000;
      el.qrState.textContent = '等待扫码…';
      tickQrTime();
      clearInterval(qrTick);
      qrTick = setInterval(tickQrTime, 1000);
      pollQr();
    }
  } catch (e) {
    el.qrBox.innerHTML = '<div class="muted">二维码没取到<br>点下面"换一张"重试</div>';
    el.qrState.textContent = e.message || '';
  }
}

// 剩余时间倒计时：让人知道"还没过期"，而不是干等以为卡了
function tickQrTime() {
  if (!el.qrTime) return;
  if (!qrDeadline) { el.qrTime.textContent = ''; return; }
  const left = Math.max(0, Math.round((qrDeadline - Date.now()) / 1000));
  el.qrTime.textContent = left > 0
    ? `二维码还剩 ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} 有效`
    : '二维码已过期';
}

function pollQr() {
  if (!qrKey || el.loginModal.hidden) return;
  qrTimer = setTimeout(async () => {
    if (!qrKey || el.loginModal.hidden) return;
    try {
      const r = await fetchJson('/api/qr/poll?key=' + encodeURIComponent(qrKey));
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || '查询失败');
      if (d.status === 'ok') {
        qrKey = '';
        el.qrState.textContent = '登录成功';
        el.qrBox.innerHTML = '<div class="muted" style="color:#0a0">✓ 已登录</div>';
        loginInfo = d.user || null;
        renderLogin();
        refreshQuality();
        toast(`登录成功：${(d.user && d.user.name) || '已登录'} · 画质里已经出现 1080P 了`, 4000);
        return;
      }
      if (d.status === 'scanned') {
        el.qrState.textContent = '已扫码 ✓ 在手机上点「确认登录」';
      } else if (d.status === 'expired') {
        el.qrState.textContent = '二维码过期了，点「换一张」';
        if (el.qrTime) el.qrTime.textContent = '二维码已过期';
        el.qrBox.classList.add('dead');
        clearInterval(qrTick);
        return;
      } else {
        qrWaits += 1;
        el.qrState.textContent = qrWaits > 20
          ? '还在等…手机确认后这里会自动变；一直不变就点「换一张」重扫'
          : '等待扫码…';
      }
      pollQr();
    } catch (e) {
      const msg = e.message || '查询失败';
      el.qrState.textContent = msg;
      // 这类错误重试也没用（B 站没给 Cookie），停下来说清楚，让用户换条路登录
      if (/SESSDATA/.test(msg)) { el.qrBox.classList.add('dead'); return; }
      pollQr();  // 网络抖一下就继续，别急着放弃
    }
  }, 2000);
}

function closeLogin() {
  el.loginModal.hidden = true;
  stopQr();
  clearInterval(loginPoll);
  loginPoll = 0;
}

function setSource(video) {
  const v = el.vid, a = el.aud;
  S.dash = video.mode === 'dash';
  const t = 0;
  if (S.dash) {
    v.src = video.videoSrc;
    a.src = video.audioSrc;
    v.muted = true;               // 声音走 audio 轨
    a.volume = el.vol.value / 100;
    a.muted = el.btnMute.dataset.muted === '1';
  } else {
    v.src = video.src;
    a.removeAttribute('src');
    v.muted = false;
    v.volume = el.vol.value / 100;
  }
  v.load();
  if (S.dash) a.load();
  v.currentTime = t;
}

/* 关电视（⏻）：把所有播放状态清干净，回到"没放东西"的样子 */
function closeVideo() {
  S.video = null;
  S.gotVideo = false;
  S.ready = false;
  S.state = { playing: false, pos: 0, at: now(), by: null };
  try {
    el.vid.pause();
    el.vid.removeAttribute('src');
    el.vid.load();
    if (el.aud) { el.aud.pause(); el.aud.removeAttribute('src'); el.aud.load(); }
  } catch { /* 有些浏览器 load() 会抛，不影响 */ }
  el.placeholder.hidden = false;
  el.stage.classList.add('idle');
  el.nowTitle.textContent = '电视关着';
  el.pages.innerHTML = '';
  el.qn.innerHTML = '<option value="0">自动</option>';
  el.bigPlay.hidden = true;
  el.btnPlay.textContent = '▶';
  updateSyncPill();
  notifyTv();
}

function loadVideo(video, opt = {}) {
  if (!video) return;
  S.video = video;
  S.gotVideo = true;
  S.ready = true;
  S.quality = video.qn || 0;
  el.placeholder.hidden = true;
  el.stage.classList.remove('idle');
  el.nowTitle.textContent = video.title + (video.owner ? ` · ${video.owner}` : '');

  // 画质菜单
  const qs = video.qualities || [];
  el.qn.innerHTML = qs
    .map((q) => `<option value="${q.qn}" ${q.qn === S.quality ? 'selected' : ''}>${q.name}</option>`)
    .join('') || '<option value="0">自动</option>';

  // 分P
  el.pages.innerHTML = (video.pages || []).length > 1
    ? video.pages.map((p, i) => `<span class="chip ${p.page === video.page ? 'on' : ''}" data-p="${p.page}">P${p.page} ${escapeHtml(p.part || '')}</span>`).join('')
    : '';

  setSource(video);

  // 换片一律回到 0 秒暂停，两边一致（画质切换后由调用方再恢复进度）。
  // 例外：刚进房间的人要接上大家正在看的位置，这时调用方会把房间状态传进来。
  S.state = opt.state ? { playing: !!opt.state.playing, pos: opt.state.pos || 0, at: opt.state.at || now(), by: opt.state.by || null } : { playing: false, pos: 0, at: now(), by: null };
  el.vid.pause();
  el.bigPlay.hidden = !!S.state.playing;
  el.btnPlay.textContent = S.state.playing ? '❚❚' : '▶';
  updateSyncPill();

  if (opt.state) {
    const kick = () => { try { reconcile(true); } catch {} };
    if (el.vid.readyState >= 1) kick();
    else el.vid.addEventListener('loadedmetadata', kick, { once: true });
  }
  notifyTv();
}

/* ================= 播放控制 ================= */
function applyPlayPause(playing, fromUser) {
  const v = el.vid;
  if (playing) {
    const p = v.play();
    if (p && p.catch) {
      p.catch((err) => {
        // 浏览器自动播放策略：这个页面还没有过用户手势，带声音的播放会被拦
        if (err && err.name === 'NotAllowedError') {
          if (!S.blocked) toast('浏览器拦下了自动播放，点一下画面就同步播放', 4000);
          S.blocked = true;
          el.bigPlay.hidden = false;
        }
      });
    }
    if (S.dash) { const a = el.aud; a.play().catch(() => {}); }
  } else {
    v.pause();
    if (S.dash) el.aud.pause();
  }
  el.btnPlay.textContent = playing ? '❚❚' : '▶';
  el.bigPlay.hidden = playing;
}

/* 本地先落一份权威状态：否则 1 秒后的 reconcile 会用旧状态把刚播起来的画面按回去 */
function commit(playing, pos) {
  S.state = { playing, pos, at: now(), by: S.me && S.me.id };
}

function doPlay(fromUser = true) {
  if (!S.ready) return;
  applyPlayPause(true);
  if (fromUser) {
    commit(true, el.vid.currentTime);
    if (S.wsReady) { S.lastActionAt = Date.now(); send({ t: 'play', pos: el.vid.currentTime }); }
  }
  updateSyncPill();
}

function doPause(fromUser = true) {
  applyPlayPause(false);
  if (fromUser) {
    commit(false, el.vid.currentTime);
    if (S.wsReady) { S.lastActionAt = Date.now(); send({ t: 'pause', pos: el.vid.currentTime }); }
  }
  updateSyncPill();
}

function doSeek(t, fromUser = true, broadcast = true) {
  if (!S.ready) return;
  const v = el.vid;
  const d = v.duration || S.video.duration || 0;
  t = Math.max(0, Math.min(d - 0.05, t));
  try { v.currentTime = t; } catch {}
  if (S.dash) { try { el.aud.currentTime = t; } catch {} }
  if (fromUser && broadcast && S.wsReady) {
    S.lastActionAt = Date.now();
    send({ t: 'seek', pos: t });
  }
  if (fromUser) commit(S.state.playing, t);
  updateProgress();
  updateSyncPill();
}

el.btnPlay.onclick = () => {
  if (el.vid.paused) doPlay(true); else doPause(true);
};
el.bigPlay.onclick = () => doPlay(true);
el.vid.addEventListener('click', () => {
  if (el.vid.paused) doPlay(true); else doPause(true);
});
el.vid.addEventListener('dblclick', () => toggleFull());

/* ================= 同步引擎 ================= */
function expectedPos() {
  const st = S.state;
  if (!st.playing) return st.pos || 0;
  return (st.pos || 0) + (now() - st.at) / 1000;
}

let lastDrift = 0;
function reconcile(force) {
  if (!S.ready) return;
  const v = el.vid;
  const st = S.state;
  const exp = expectedPos();
  const d = v.duration || S.video.duration || 0;

  if (st.playing) {
    if (v.paused) {
      // 可能是浏览器自动暂停（如切后台），拉起来
      applyPlayPause(true);
    }
    if (Math.abs(v.currentTime - exp) > 0.45 || force) {
      if (d && exp >= d - 0.3) { /* 已到结尾 */ }
      else doSeek(exp, false, false);
      setRate(1);
    } else {
      const drift = v.currentTime - exp;
      lastDrift = drift;
      if (Math.abs(drift) > 0.1) {
        // 落后就稍微加速、超前就稍微减速，比起每次硬 seek 更不打扰观感
        const rate = Math.max(0.9, Math.min(1.1, 1 - drift * 1.2));
        setRate(rate);
      } else setRate(1);
    }
  } else {
    if (!v.paused) applyPlayPause(false);
    if (Math.abs(v.currentTime - (st.pos || 0)) > 0.3 || force) doSeek(st.pos || 0, false, false);
    setRate(1);
  }
  updateSyncPill();
}

function setRate(r) {
  if (Math.abs(el.vid.playbackRate - r) < 0.005) return;
  el.vid.playbackRate = r;
  if (S.dash) el.aud.playbackRate = r;
}

/* 音视频双轨时保持两轨对齐 */
setInterval(() => {
  if (!S.dash || !S.ready) return;
  const a = el.aud, v = el.vid;
  if (a.readyState < 2) return;
  if (Math.abs(a.currentTime - v.currentTime) > 0.15) {
    try { a.currentTime = v.currentTime; } catch {}
  }
}, 400);

/* 定期校准 */
setInterval(() => {
  if (!S.ready || !S.wsReady) return;
  reconcile(false);
  updateSyncPill();
}, 1000);

function updateSyncPill() {
  if (!S.wsReady) { el.syncPill.className = 'pill bad'; el.syncPill.textContent = '未连接'; return; }
  if (!S.ready) { el.syncPill.className = 'pill'; el.syncPill.textContent = `已进厅 · RTT ${S.rtt}ms`; return; }
  const dr = Math.abs(lastDrift);
  const ms = Math.round(dr * 1000);
  if (dr < 0.12) { el.syncPill.className = 'pill ok'; el.syncPill.textContent = `同步 ±${ms}ms`; }
  else if (dr < 0.45) { el.syncPill.className = 'pill warn'; el.syncPill.textContent = `校准中 ${ms}ms`; }
  else { el.syncPill.className = 'pill bad'; el.syncPill.textContent = `偏移 ${ms}ms`; }
}

/* ================= 进度条 ================= */
function updateProgress() {
  const v = el.vid;
  const d = v.duration || 0;
  const p = d ? v.currentTime / d : 0;
  el.played.style.width = (p * 100).toFixed(2) + '%';
  el.knob.style.left = (p * 100).toFixed(2) + '%';
  el.cur.textContent = fmt(v.currentTime);
  el.dur.textContent = fmt(d || S.video?.duration || 0);
  let b = 0;
  try {
    for (let i = 0; i < v.buffered.length; i++) {
      if (v.buffered.start(i) <= v.currentTime + 0.2 && v.buffered.end(i) >= v.currentTime) { b = v.buffered.end(i); break; }
    }
    if (!b && v.buffered.length) b = v.buffered.end(v.buffered.length - 1);
  } catch {}
  el.buf.style.width = (d ? Math.min(100, (b / d) * 100) : 0).toFixed(2) + '%';
}

el.vid.addEventListener('timeupdate', updateProgress);
el.vid.addEventListener('durationchange', updateProgress);
el.vid.addEventListener('progress', updateProgress);

let dragging = false;
function ratioAt(ev) {
  const r = el.progress.getBoundingClientRect();
  return Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
}
el.progress.addEventListener('pointerdown', (ev) => {
  if (!S.ready) return;
  dragging = true;
  el.progress.setPointerCapture(ev.pointerId);
  const d = el.vid.duration || 0;
  el.knob.style.left = (ratioAt(ev) * 100) + '%';
  el.played.style.width = (ratioAt(ev) * 100) + '%';
  el.cur.textContent = fmt(ratioAt(ev) * d);
});
el.progress.addEventListener('pointermove', (ev) => {
  if (!dragging) return;
  const d = el.vid.duration || 0;
  el.knob.style.left = (ratioAt(ev) * 100) + '%';
  el.played.style.width = (ratioAt(ev) * 100) + '%';
  el.cur.textContent = fmt(ratioAt(ev) * d);
});
el.progress.addEventListener('pointerup', (ev) => {
  if (!dragging) return;
  dragging = false;
  const d = el.vid.duration || 0;
  doSeek(ratioAt(ev) * d, true, true);
});

/* ================= 事件 ================= */
el.vid.addEventListener('waiting', () => {
  el.buffering.hidden = false;
  if (S.wsReady) send({ t: 'buffering', on: true });
});
el.vid.addEventListener('playing', () => {
  el.buffering.hidden = true;
  if (S.wsReady) send({ t: 'buffering', on: false });
});
el.vid.addEventListener('canplay', () => { el.buffering.hidden = true; });
el.vid.addEventListener('pause', () => { el.bigPlay.hidden = false; el.btnPlay.textContent = '▶'; });
el.vid.addEventListener('play', () => { el.bigPlay.hidden = true; el.btnPlay.textContent = '❚❚'; S.blocked = false; });
el.vid.addEventListener('ended', () => {
  if (S.wsReady) { S.lastActionAt = Date.now(); send({ t: 'pause', pos: el.vid.duration }); }
  commit(false, el.vid.duration);
  el.bigPlay.hidden = false;
});
el.vid.addEventListener('error', () => {
  if (!S.ready) return;
  const e = el.vid.error;
  if (e && e.code === 1) return; // 换源/切画质造成的 abort，正常现象
  // 换源瞬间也会短暂报错：等 1.5 秒再看它是不是真的没救（有画面、还在下都算活着）
  setTimeout(() => {
    const v = el.vid;
    if (!v.error) return;
    if (v.readyState >= 2) return;
    if (v.networkState === 1 || v.networkState === 2) return;
    toast('视频加载失败，可能是取流地址过期，点画质重新载入', 4000);
  }, 1500);
});

el.vol.oninput = () => {
  const v = el.vol.value / 100;
  if (S.dash) el.aud.volume = v; else el.vid.volume = v;
  if (v > 0) { el.btnMute.dataset.muted = '0'; el.btnMute.textContent = '🔊'; if (S.dash) el.aud.muted = false; }
};
el.btnMute.onclick = () => {
  const muted = el.btnMute.dataset.muted === '1';
  el.btnMute.dataset.muted = muted ? '0' : '1';
  el.btnMute.textContent = muted ? '🔊' : '🔇';
  if (S.dash) el.aud.muted = !muted; else el.vid.muted = !muted;
};
el.btnFs.onclick = () => toggleFull();

/* ---------- 内嵌模式：关电视 / 聊天抽屉 ---------- */
function setChatDrawer(open) {
  document.body.classList.toggle('side-open', !!open);
  if (el.btnChatToggle) el.btnChatToggle.textContent = open ? '✕' : '💬';
}
if (el.btnPower) {
  el.btnPower.onclick = () => {
    // ⏻ 是"关电视"：房间级事件，两个人那边一起黑屏
    send({ t: 'close' });
    closeVideo();
  };
}
if (el.btnChatToggle) el.btnChatToggle.onclick = () => setChatDrawer(!document.body.classList.contains('side-open'));
// 内嵌时顶栏被藏了（body.embed .topbar{display:none}），登录入口会跟着消失，所以单独给一个圆钮
if (el.btnLoginEmbed) el.btnLoginEmbed.onclick = openLogin;
if (el.btnShrink) {
  // ⤡ = "退出界面但别关机"：让外层把小屋里的电视放大态收回去，画面和声音继续
  el.btnShrink.onclick = () => {
    if (IS_EMBED) { try { parent.postMessage({ __lx: 'shrink' }, '*'); } catch {} }
    else toggleFull(); // 独立开放映厅时没得缩，当全屏键用
  };
}
if (IS_EMBED) {
  // 外层（小屋）说"放大/缩小"时，只切抽屉；放大本身由外层改 iframe 的尺寸来做
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.__lx !== 'screen') return;
    setChatDrawer(!!d.open);
  });
  // 缩回电视框时只留画面，别把控制条挤成一团（mini 由外层在缩放时切换）
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.__lx !== 'mini') return;
    document.body.classList.toggle('mini', !!d.on);
  });
  // Esc：先收聊天抽屉，再让外层把我缩回电视框
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (document.body.classList.contains('side-open')) { setChatDrawer(false); return; }
    if (window.parent !== window) { try { window.parent.postMessage({ __lx: 'escape' }, '*'); } catch {} }
  });
  el.vid.addEventListener('play', notifyTv);
  el.vid.addEventListener('pause', notifyTv);
  el.vid.addEventListener('loadedmetadata', notifyTv);
}
function toggleFull() {
  if (!document.fullscreenElement) el.stage.requestFullscreen?.();
  else document.exitFullscreen?.();
}
document.addEventListener('fullscreenchange', () => {
  el.btnFs.textContent = document.fullscreenElement ? '⛶' : '⛶';
});

el.qn.onchange = () => {
  const qn = Number(el.qn.value);
  if (!S.video) return;
  const t = el.vid.currentTime;
  const q = S.video.bvid;
  loadFromInput(q, qn).then(() => {
    setTimeout(() => { doSeek(t, true, true); doPlay(true); }, 600);
  });
};

el.pages.onclick = (ev) => {
  const chip = ev.target.closest('.chip');
  if (!chip || !S.video) return;
  const p = Number(chip.dataset.p);
  loadFromInput(S.video.bvid + '?p=' + p, S.quality);
};

/* 邀请：不要只复制 location.origin —— 你从 127.0.0.1 打开时那个地址对别人是废的 */
async function openLinkPicker() {
  el.linkModal.hidden = false;
  el.linkList.innerHTML = '<div class="muted">正在取本机地址…</div>';
  el.linkHint.textContent = '';
  let data = null;
  try {
    const r = await fetch('/api/links');
    data = await r.json();
  } catch { /* 拿不到就退回只用当前地址 */ }

  const links = (data && data.links) ? data.links : [{ label: '当前地址', url: location.origin + '/' }];
  const meLocal = /^(127\.|localhost$|::1)/.test(location.hostname);
  el.linkList.innerHTML = links.map((l) => {
    const url = l.url.replace(/\/$/, '') + '/?r=' + encodeURIComponent(roomCode);
    const bad = /^http:\/\/127\./.test(url) && !meLocal;
    return `<div class="link-item">
      <span class="url" data-url="${escapeAttr(url)}">${escapeHtml(url)}
        <span class="where">${escapeHtml(l.label)}${bad ? ' · 别人打不开这一条' : ''}</span>
      </span>
      <button class="ghost" data-copy="${escapeAttr(url)}">复制</button>
    </div>`;
  }).join('');

  // 提示：你自己从哪个地址进来、该发哪条
  const good = links.filter((l) => !/^http:\/\/127\./.test(l.url));
  el.linkHint.textContent = meLocal
    ? '你现在是用 127.0.0.1 打开的 —— 那条只能你自己开。发给对方请用带局域网 / 虚拟局域网 IP 的那几条。'
    : (good.length ? '' : '这台机器现在只有本机地址，对方只能通过虚拟局域网或公网穿透进来。');

  // 手机扫码：优先用真正同一 WiFi 的那条（VPN 的虚拟 IP 手机不装工具连不上）
  const best = good.filter((l) => !/虚拟局域网|VPN/i.test(l.label || ''))[0] || good[0];
  if (best) {
    const isVpn = /虚拟局域网|VPN/i.test(best.label || '');
    const qrUrl = best.url.replace(/\/$/, '') + '/?r=' + encodeURIComponent(roomCode);
    el.linkList.insertAdjacentHTML('beforeend', `<div class="link-qr">
      <img alt="手机扫码打开" src="/api/qr.svg?size=200&u=${encodeURIComponent(qrUrl)}">
      <div class="qr-say">
        <b>手机扫码直接进</b>
        <span class="muted">${isVpn
          ? '手机也得挂着同一个虚拟局域网工具才连得上。'
          : '手机连同一个 WiFi（或同网段）就行。扫不动就手打上面那条地址。'}</span>
      </div>
    </div>`);
  }
}

function escapeAttr(s) { return escapeHtml(s); }

el.btnShare.onclick = openLinkPicker;
if (el.btnCloseLink) el.btnCloseLink.onclick = () => { el.linkModal.hidden = true; };
if (el.linkModal) {
  el.linkModal.addEventListener('click', (e) => {
    if (e.target === el.linkModal) el.linkModal.hidden = true;
  });
  el.linkList.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-copy]');
    if (!btn) return;
    const url = btn.dataset.copy;
    try {
      await navigator.clipboard.writeText(url);
      btn.textContent = '已复制';
      btn.classList.add('copied');
      setTimeout(() => { btn.textContent = '复制'; btn.classList.remove('copied'); }, 1600);
    } catch {
      prompt('复制这条发给 TA：', url);
    }
  });
}

el.btnLoad.onclick = () => submitInput(el.inputVideo.value.trim());
el.inputVideo.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.btnLoad.click(); });

/* ---------- 侧栏搜索 ---------- */
el.searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); submitInput(el.searchInput.value); }
  if (e.key === 'Escape') closeSearch();
});
el.searchInput.addEventListener('input', () => { el.btnSearchClear.hidden = !el.searchInput.value; });
el.btnSearchClear.onclick = () => {
  el.searchInput.value = '';
  el.btnSearchClear.hidden = true;
  closeSearch();
  el.searchInput.focus();
};
el.searchPanel.addEventListener('click', (e) => {
  const item = e.target.closest('.res-item');
  if (!item) return;
  const bvid = item.dataset.bvid;
  closeSearch();
  if (bvid) submitInput(bvid);
});
el.searchPanel.addEventListener('mousemove', (e) => {
  const item = e.target.closest('.res-item');
  el.searchPanel.querySelectorAll('.res-item.sel').forEach((n) => { if (n !== item) n.classList.remove('sel'); });
  if (item) item.classList.add('sel');
});

/* ---------- 登录 ---------- */
el.btnLogin.onclick = openLogin;
el.btnCloseLogin.onclick = closeLogin;
if (el.btnQrRefresh) el.btnQrRefresh.onclick = startQr;
el.loginModal.addEventListener('click', (e) => { if (e.target === el.loginModal) closeLogin(); });
el.btnCookie.onclick = async () => {
  const v = el.cookieInput.value.trim();
  if (!v) return toast('先把 Cookie 粘进来');
  el.btnCookie.disabled = true;
  el.btnCookie.textContent = '验证中';
  try {
    const r = await fetch('/api/login', { method: 'POST', body: v });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || '登录失败');
    loginInfo = d;
    el.cookieInput.value = '';
    renderLogin();
    toast(`登录成功：${d.name} · 画质里已经出现 1080P 了`, 3600);
    refreshQuality();
  } catch (e) {
    el.loginStatus.className = 'login-status bad';
    el.loginStatus.textContent = e.message;
    toast('登录失败：' + e.message, 4000);
  } finally {
    el.btnCookie.disabled = false;
    el.btnCookie.textContent = '提交';
  }
};
el.btnLogout.onclick = async () => {
  try { await fetch('/api/login', { method: 'DELETE' }); } catch { /* ignore */ }
  loginInfo = { loggedIn: false };
  renderLogin();
  toast('已退出登录');
  refreshQuality();
};
// 点一下代码块 = 复制
el.loginModal.querySelectorAll('.cmd').forEach((node) => {
  node.addEventListener('click', async () => {
    const text = node.dataset.cmd || node.textContent;
    try {
      await navigator.clipboard.writeText(text);
      node.classList.add('copied');
      const old = node.textContent;
      node.textContent = '✓ 已复制';
      setTimeout(() => { node.textContent = old; node.classList.remove('copied'); }, 1200);
    } catch { toast('复制失败，手动选中复制吧'); }
  });
});
refreshLogin();

/* 浏览器自动播放策略：对方发来的 play 可能被拦，任意一次点击后就补上 */
document.addEventListener('pointerdown', () => {
  if (S.ready && S.state.playing && el.vid.paused) applyPlayPause(true);
}, true);

document.addEventListener('keydown', (e) => {
  if (['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
  if (e.code === 'Space') { e.preventDefault(); if (!S.ready) return; el.vid.paused ? doPlay(true) : doPause(true); }
  else if (e.code === 'ArrowRight') { doSeek(el.vid.currentTime + 5); }
  else if (e.code === 'ArrowLeft') { doSeek(el.vid.currentTime - 5); }
  else if (e.key === 'f') toggleFull();
  else if (e.key === 'm') el.btnMute.click();
});

/* 控制条自动隐藏 */
let hideTimer = 0;
el.stage.addEventListener('mousemove', () => {
  el.controls.classList.remove('hide');
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { if (!el.vid.paused) el.controls.classList.add('hide'); }, 2600);
});

/* ================= 聊天 ================= */
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function renderChat(m, silent) {
  const mine = S.me && m.from === S.me.id;
  const d = document.createElement('div');
  d.className = 'msg' + (mine ? ' me' : '');
  d.innerHTML = `<div class="mh"><span style="color:${m.color}">${escapeHtml(m.name)}</span><span>${new Date(m.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span></div>
    <div class="bubble">${escapeHtml(m.text)}</div>`;
  el.chatList.appendChild(d);
  el.chatList.scrollTop = el.chatList.scrollHeight;
  if (!silent) pushChatVisual(m, mine);   // 历史记录只进侧栏，不在画面上重放
}

/* ---------------- 聊天的"画面层"：右下角气泡 或 弹幕 ---------------- */
const CHAT_MODE_KEY = 'lx_chatmode';       // bubble | danmaku | off
let chatMode = localStorage.getItem(CHAT_MODE_KEY) || 'bubble';

function applyChatMode() {
  document.body.classList.toggle('chat-off', chatMode === 'off');
  document.body.classList.toggle('chat-bubble', chatMode === 'bubble');
  document.body.classList.toggle('chat-danmaku', chatMode === 'danmaku');
  if (el.cbubbles) el.cbubbles.innerHTML = '';
  if (el.danmaku) el.danmaku.innerHTML = '';
}

/** 一条聊天的可视化：气泡往上堆 / 弹幕横穿 */
function pushChatVisual(m, mine) {
  if (chatMode === 'off' || !el.cbubbles) return;
  const hue = 330;
  if (chatMode === 'danmaku') {
    const dm = document.createElement('span');
    dm.className = 'dm';
    dm.textContent = m.text;
    dm.style.top = (6 + Math.random() * 34) + '%';      // 只占上 40%，别糊住脸
    dm.style.color = m.color || '#fff';
    el.danmaku.appendChild(dm);
    const w = dm.offsetWidth || 200;
    const stageW = el.stage.clientWidth || 800;
    const dur = Math.max(6, Math.min(14, (stageW + w) / 110));
    dm.style.setProperty('--dist', `${-(stageW + w + 40)}px`);
    dm.style.setProperty('--dur', `${dur}s`);
    let gone = false;
    const kill = () => { if (!gone) { gone = true; dm.remove(); } };
    dm.addEventListener('animationend', kill);
    setTimeout(kill, dur * 1000 + 600);                  // 兜底：动画没触发也要清掉
    return;
  }
  // 气泡：旧的往上淡，只留最近 12 条在 DOM 里
  const b = document.createElement('div');
  b.className = 'cbub' + (mine ? ' mine' : '');
  b.style.setProperty('--h', mine ? 335 : 205);
  b.dataset.from = m.from || '';
  const prev = el.cbubbles.lastElementChild;
  const sameWriter = prev && prev.dataset.from && prev.dataset.from === b.dataset.from;
  b.innerHTML = (sameWriter ? '' : `<span class="who" style="color:${m.color || '#ffd'}">${escapeHtml(m.name || '')}</span>`)
    + escapeHtml(m.text);
  el.cbubbles.appendChild(b);
  const nodes = [...el.cbubbles.querySelectorAll('.cbub')];
  if (nodes.length > 12) nodes.slice(0, nodes.length - 12).forEach((n) => n.remove());
  // 3.5 秒后开始暗，9 秒后更暗（悬停这片区域时 CSS 会全部点亮）
  setTimeout(() => { b.classList.add('dim'); b.classList.remove('old'); }, 3500);
  setTimeout(() => b.classList.add('old'), 9000);
}
function emitEmote(text) {
  // 只发 kind，不发原文。没装 emote.js 时静默跳过（老页面不会报错）。
  if (!window.LXEmote) return;
  const r = window.LXEmote.classify(text);
  if (!r || r.kind === 'neutral') return;
  send({ t: 'emote', kind: r.kind, hard: !!r.hard, gesture: r.gesture || '' });
}
function renderSystem(text) {
  const d = document.createElement('div');
  d.className = 'msg sys';
  d.innerHTML = `<div class="bubble">${escapeHtml(text)}</div>`;
  el.chatList.appendChild(d);
  el.chatList.scrollTop = el.chatList.scrollHeight;
}
function sendChat() {
  const text = el.chatInput.value.trim();
  if (!text) return;
  send({ t: 'chat', text });
  emitEmote(text);
  el.chatInput.value = '';
}
el.btnSend.onclick = sendChat;

/* 画面层的聊天：模式、输入条、以及小屋那边改设置时的实时同步 */
applyChatMode();
if (IS_EMBED && el.composer) {
  el.composer.hidden = false;          // 全屏时才给这条细输入框（侧栏抽屉仍可用来翻历史）
  el.composer.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = (el.qInput.value || '').trim();
    if (!text) return;
    send({ t: 'chat', text });
    emitEmote(text);
    el.qInput.value = '';
  });
}
window.addEventListener('message', (e) => {
  const d = e.data;
  if (!d || d.__lx !== 'chatmode') return;
  const mode = ['bubble', 'danmaku', 'off'].includes(d.mode) ? d.mode : 'bubble';
  chatMode = mode;
  localStorage.setItem(CHAT_MODE_KEY, mode);
  applyChatMode();
});

/* 对方声音滑块：改的是"我这边听到多大"，不影响对方（所以存本机，不存房间） */
if (el.voiceVol) {
  el.voiceVol.addEventListener('input', () => {
    voiceVol = Math.max(0, Math.min(2, Number(el.voiceVol.value) / 100));
    localStorage.setItem(VOL_KEY, String(Math.round(voiceVol * 100)));
    applyVoiceVol();
  });
}
el.chatInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });

function renderMembers() {
  el.members.innerHTML = (S.members || []).map((m) =>
    `<span class="mem"><span class="av" style="background:${m.color}">${escapeHtml(m.name.slice(0, 1))}</span>
     <span class="nm">${escapeHtml(m.name)}</span>${m.mic ? '<span class="mic-on">🎙</span>' : ''}</span>`
  ).join('');
}

/* ================= 语音（WebRTC，两人对等） ================= */
let micStream = null;
let pc = null, pcPeerId = null, makingOffer = false, polite = false;
let audioCtx = null, analyser = null, mraf = 0;
const remoteAudio = document.createElement('audio');
remoteAudio.autoplay = true;
document.body.appendChild(remoteAudio);

/* 收到的语音比 B 站视频轻一大截：视频是"压过响度"的成品，麦克风是原始电平。
   所以对方的声音先过一遍增益再进扬声器，并用一个自动增益把电平拉到固定目标
   （说话小的手机也能听清，说话大的不会盖过视频），峰值再用压缩器兜住防爆音。
   注意：AudioContext 没被用户手势解锁时不要挂图（挂了会直接没声），
   先让元素原样播，等下一次点击再挂上。 */
const VOICE_GAIN = 2.8;          // 起始增益（≈ +9dB）
const VOICE_TARGET_CPS = 0.12;   // 想把对方声音控制在的电平（≈ -18dBFS）
let voiceGraph = null, voiceWanted = false;
/* 手动倍率：自动增益只负责"拉到差不多"，觉得还小/太大就自己拖滑块（0–200%，存本机） */
const VOL_KEY = 'lx_voicevol';
let voiceVol = (() => {
  const v = Number(localStorage.getItem(VOL_KEY));
  if (!Number.isFinite(v) || localStorage.getItem(VOL_KEY) === null) return 1;
  return Math.max(0, Math.min(2, v / 100));
})();
function applyVoiceVol() {
  if (el.voiceVolVal) el.voiceVolVal.textContent = Math.round(voiceVol * 100) + '%';
  if (el.voiceVol) el.voiceVol.value = String(Math.round(voiceVol * 100));
  try { if (!voiceGraph) remoteAudio.volume = Math.min(1, voiceVol); } catch {}
  if (voiceGraph) {
    // 立刻生效一次，别等下一轮 AGC
    const target = Math.max(0, Math.min(8, voiceGraph.autoGain * voiceVol));
    voiceGraph.gain.gain.setTargetAtTime(target, audioCtx.currentTime, 0.08);
  }
}
function voiceBoost() {
  if (!voiceWanted || voiceGraph) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state !== 'running') { audioCtx.resume().catch(() => {}); return; }
    const src = audioCtx.createMediaElementSource(remoteAudio);
    const gain = audioCtx.createGain();
    const g = { src, gain, limiter: null, meter: null, timer: 0, autoGain: VOICE_GAIN };
    gain.gain.value = VOICE_GAIN * voiceVol;
    const limiter = audioCtx.createDynamicsCompressor();
    limiter.threshold.value = -8; limiter.knee.value = 6; limiter.ratio.value = 16;
    limiter.attack.value = 0.003; limiter.release.value = 0.25;
    const meter = audioCtx.createAnalyser();
    meter.fftSize = 512;
    src.connect(meter);        // 量"增益前"的电平，才不会被自己调大调小绕成回授
    src.connect(gain);
    gain.connect(limiter);
    limiter.connect(audioCtx.destination);
    const buf = new Uint8Array(meter.frequencyBinCount);
    g.timer = setInterval(() => {
      if (audioCtx.state !== 'running') return;
      meter.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) { const x = (buf[i] - 128) / 128; sum += x * x; }
      const rms = Math.sqrt(sum / buf.length);
      if (rms < 0.002) return; // 没人说话，别乱动
      // 自动部分收敛到目标电平，再乘用户滑块的倍率（滑块 0 就是静音）
      const auto = Math.max(1, Math.min(6, VOICE_TARGET_CPS / rms));
      g.autoGain = g.autoGain * 0.7 + auto * 0.3;
      const next = g.autoGain * voiceVol;
      gain.gain.setTargetAtTime(next, audioCtx.currentTime, 0.2);
    }, 400);
    Object.assign(g, { limiter, meter });
    voiceGraph = g;
  } catch (e) { try { remoteAudio.volume = Math.min(1, voiceVol); } catch {} }
}
document.addEventListener('pointerdown', () => {
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  voiceBoost();
}, true);
applyVoiceVol();   // 把上次拖到的位置恢复出来

const ICE = [
  { urls: 'stun:stun.qq.com:3478' },
  { urls: 'stun:stun.miwifi.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

function otherMember() {
  if (!S.me) return null;
  return (S.members || []).find((m) => m.id !== S.me.id) || null;
}

function ensurePc(peer) {
  if (!peer) return null;
  if (pc && pcPeerId === peer.id) return pc;
  if (pc) closeRtc();
  pcPeerId = peer.id;
  polite = String(S.me.id) > String(peer.id);
  pc = new RTCPeerConnection({ iceServers: ICE });
  if (micStream) for (const tr of micStream.getTracks()) pc.addTrack(tr, micStream);
  pc.ontrack = (ev) => {
    remoteAudio.srcObject = ev.streams[0];
    voiceWanted = true;
    voiceBoost();
    remoteAudio.play().catch(() => {});
    setVoiceUI('已连接', true);
  };
  pc.onicecandidate = (ev) => {
    if (ev.candidate) send({ t: 'rtc', to: pcPeerId, data: { candidate: ev.candidate } });
  };
  pc.onconnectionstatechange = () => {
    const st = pc ? pc.connectionState : 'closed';
    if (st === 'connected') setVoiceUI('语音已连通', true);
    else if (st === 'failed') setVoiceUI('语音直连失败（可能需要中转服务器）', false);
    else if (st === 'disconnected') setVoiceUI('语音连接不稳定', false);
  };
  pc.onnegotiationneeded = async () => {
    try {
      makingOffer = true;
      await pc.setLocalDescription();
      send({ t: 'rtc', to: pcPeerId, data: { description: pc.localDescription } });
    } catch (e) {} finally { makingOffer = false; }
  };
  return pc;
}

async function onRtc(from, data) {
  const peer = (S.members || []).find((m) => m.id === from);
  if (!peer) return;
  const c = ensurePc(peer);
  if (!c) return;
  try {
    if (data.description) {
      const desc = data.description;
      const offerCollision = desc.type === 'offer' && (makingOffer || c.signalingState !== 'stable');
      const ignore = !polite && offerCollision;
      if (ignore) return;
      await c.setRemoteDescription(desc);
      if (desc.type === 'offer') {
        await c.setLocalDescription();
        send({ t: 'rtc', to: from, data: { description: c.localDescription } });
      }
    } else if (data.candidate) {
      try { await c.addIceCandidate(data.candidate); } catch {}
    }
  } catch (e) { /* ignore */ }
}

function maybeConnectRtc() {
  const peer = otherMember();
  if (!peer) { closeRtc(); return; }
  if (micStream || (peer.mic)) ensurePc(peer);
}

function closeRtc() {
  if (pc) { try { pc.close(); } catch {} }
  pc = null; pcPeerId = null;
  remoteAudio.srcObject = null;
}

function setVoiceUI(text, on) {
  el.voiceText.textContent = text;
  el.voiceDot.className = 'dot' + (on ? ' on' : '');
}

el.btnMic.onclick = async () => {
  if (micStream) {
    micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
    el.btnMic.classList.remove('on');
    el.btnMic.textContent = '🎙';
    setVoiceUI('未开麦', false);
    cancelAnimationFrame(mraf);
    el.meterSelf.style.width = '0';
    send({ t: 'mic', on: false });
    if (pc) closeRtc();
    return;
  }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (e) {
    toast('拿不到麦克风：' + e.message, 3000);
    return;
  }
  el.btnMic.classList.add('on');
  el.btnMic.textContent = '🔴';
  setVoiceUI('麦克风已开，等待对方', true);
  send({ t: 'mic', on: true });
  const peer = otherMember();
  if (peer) ensurePc(peer); else setVoiceUI('麦克风已开 · 等对方进来', true);

  // 电平表
  try {
    audioCtx = audioCtx || new AudioContext();
    const src = audioCtx.createMediaStreamSource(micStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    src.connect(analyser);
    const buf = new Uint8Array(analyser.frequencyBinCount);
    const loop = () => {
      analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) { const x = (buf[i] - 128) / 128; sum += x * x; }
      const rms = Math.sqrt(sum / buf.length);
      el.meterSelf.style.width = Math.min(100, rms * 320) + '%';
      mraf = requestAnimationFrame(loop);
    };
    loop();
  } catch {}
};

/* ================= 启动 ================= */
window.__lx = S;
window.__lxLog = [];

/* 扩展点：小屋和放映厅现在是同一个页面，共用这一条 WS。
   分开开两条连接的话，成员列表里会出现"两个人"，桌面宠物也会各连各的。 */
const extFns = [];
window.__lxExt = {
  on(fn) { if (typeof fn === 'function') extFns.push(fn); },
  send(obj) { send(obj); },
  get me() { return S.me; },
  get video() { return S.video; },
  // 调试用：语音增益挂没挂上、现在多大
  get voice() {
    return {
      wanted: voiceWanted,
      attached: !!voiceGraph,
      gain: voiceGraph ? Math.round(voiceGraph.gain.gain.value * 100) / 100 : 0,
      ctx: audioCtx ? audioCtx.state : 'none',
    };
  },
  closeVideo() { closeVideo(); },
};

connect();
renderMembers();
updateSyncPill();
setTimeout(() => { if (!S.gotVideo) el.inputVideo.focus(); }, 300);

// 点「🏠 小屋」跳去主页时先主动告辞，别在成员列表里留僵尸等 45 秒
addEventListener('pagehide', () => send({ t: 'bye' }));

// 从 URL 带视频进来
const vParam = url.searchParams.get('v');
if (vParam) el.inputVideo.value = vParam;

})();
