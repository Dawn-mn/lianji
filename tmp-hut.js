
(() => {
  const el = {
    roomCode: document.getElementById('roomCode'),
    members: document.getElementById('members'),
    pet: document.getElementById('pet'),
    bubble: document.getElementById('bubble'),
    hungerBar: document.querySelector('#hungerBar > i'),
    moodBar: document.querySelector('#moodBar > i'),
    hungerTxt: document.getElementById('hungerTxt'),
    moodTxt: document.getElementById('moodTxt'),
    hint: document.getElementById('hint'),
    tv: document.getElementById('tv'),
    headphone: document.getElementById('headphone'),
    btnSettings: document.getElementById('btnSettings'),
    btnCall: document.getElementById('btnCall'),
  };

  const q = new URLSearchParams(location.search);
  const roomCode = (q.get('r') || '公共放映厅').toUpperCase().replace(/[^A-Z0-9\u4e00-\u9fa5]/g, '').slice(0, 10) || '公共放映厅';
  el.roomCode.textContent = roomCode;

  const myName = sessionStorage.getItem('lx_name') || ('观众' + Math.random().toString(36).slice(2, 4).toUpperCase());
  sessionStorage.setItem('lx_name', myName);

  /* ---------------- 本地偏好（不存服务端，两人互不覆盖） ---------------- */
  const PREF_KEY = 'lx_prefs';
  const PREF_DEFAULTS = { interact: true, interactNeg: false, sfx: true, quality: '30280', autoplayNext: true };
  function loadPrefs() {
    const out = { ...PREF_DEFAULTS };
    try {
      const raw = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
      for (const k of Object.keys(PREF_DEFAULTS)) {
        if (typeof raw[k] === typeof PREF_DEFAULTS[k]) out[k] = raw[k];
      }
    } catch { /* 存了坏 JSON 就当没存过，别让整页白屏 */ }
    return out;
  }
  const prefs = loadPrefs();
  function savePrefs() { try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch {} }
  function syncPrefsUI() {
    document.querySelectorAll('[data-pref]').forEach((n) => {
      const k = n.dataset.pref;
      if (n.type === 'checkbox') n.checked = !!prefs[k]; else n.value = prefs[k];
    });
  }
  document.querySelectorAll('[data-pref]').forEach((n) => {
    n.addEventListener('change', () => {
      const k = n.dataset.pref;
      prefs[k] = n.type === 'checkbox' ? n.checked : n.value;
      savePrefs();
    });
  });

  const settingsModal = document.getElementById('settingsModal');
  function openSettings() { syncPrefsUI(); settingsModal.hidden = false; }
  function closeSettings() { settingsModal.hidden = true; }
  el.btnSettings.addEventListener('click', openSettings);
  document.getElementById('btnCloseSettings').addEventListener('click', closeSettings);
  settingsModal.addEventListener('click', (e) => { if (e.target === settingsModal) closeSettings(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !settingsModal.hidden) closeSettings(); });

  /* ---------------- 电话：把邀请链接掏出来 ----------------
     地址由服务端按网卡枚举（/api/links），和放映厅那个「邀请」同一份数据源，
     所以两边给出的地址不会打架。二维码优先用"对方真能打开"的那条（不是 VPN 虚拟 IP）。 */
  const callModal = document.getElementById('callModal');
  const callLinks = document.getElementById('callLinks');
  const callQr = document.getElementById('callQr');
  const callQrImg = document.getElementById('callQrImg');
  const callQrHint = document.getElementById('callQrHint');

  function withRoom(u) { return u.replace(/\/+$/, '') + '/?r=' + encodeURIComponent(roomCode); }

  async function openCall() {
    callModal.hidden = false;
    callLinks.innerHTML = '<p class="dim">正在获取地址…</p>';
    try {
      const d = await (await fetch('/api/links')).json();
      const all = d.links || [];
      const reachable = all.filter((l) => !/只有你/.test(l.label));
      const list = reachable.length ? reachable : all;
      callLinks.innerHTML = list.map((l) => (
        '<div class="call-item" data-url="' + escapeHtml(withRoom(l.url)) + '">'
        + '<div class="u"><b>' + escapeHtml(withRoom(l.url)) + '</b><span>' + escapeHtml(l.label) + '</span></div>'
        + '<button type="button">复制</button></div>'
      )).join('') || '<p class="dim">这个网络里没找到可用的地址。</p>';
      const best = reachable.find((l) => !/虚拟局域网|VPN/i.test(l.label)) || reachable[0];
      if (best) {
        callQrImg.src = '/api/qr.svg?u=' + encodeURIComponent(withRoom(best.url)) + '&size=4';
        callQrHint.textContent = /虚拟局域网|VPN/i.test(best.label)
          ? '这条是虚拟局域网的地址，手机不装同样的工具就连不上；扫不动就手打上面那条。'
          : '要连同一个 WiFi（或同一个 Radmin 网络）。';
        callQr.hidden = false;
      } else {
        callQr.hidden = true;
      }
    } catch (e) {
      callLinks.innerHTML = '<p class="dim">拿不到地址：' + escapeHtml(e.message) + '</p>';
    }
  }
  function closeCall() { callModal.hidden = true; }
  el.btnCall.addEventListener('click', openCall);
  document.getElementById('btnCloseCall').addEventListener('click', closeCall);
  callModal.addEventListener('click', (e) => { if (e.target === callModal) closeCall(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !callModal.hidden) closeCall(); });
  callLinks.addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const url = btn.closest('.call-item').dataset.url;
    try {
      await navigator.clipboard.writeText(url);
      btn.textContent = '已复制';
    } catch {
      btn.textContent = '按 Ctrl+C';
      const r = document.createRange(); r.selectNodeContents(btn.closest('.call-item').querySelector('b'));
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    }
    setTimeout(() => { btn.textContent = '复制'; }, 1600);
  });

  const S = { me: null, pet: { hunger: 70, mood: 60, x: 50 }, walkTimer: 0 };

  /* ---------------- WebSocket（和放映厅同一个房间、同一条连接协议） ---------------- */
  let ws = null;
  const wsUrl = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';

  function connect() {
    ws = new WebSocket(wsUrl);
    ws.onopen = () => { send({ t: 'hello', room: roomCode, name: myName }); startPing(); };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.t === 'welcome') {
        S.me = m.you;
        if (m.room.pet) applyPet(m.room.pet);
        renderMembers(m.room.members);
        onRoomVideo(!!m.room.video);
        if (m.room.music) { musicApply(m.room.music); openListen(); }
      }
      if (m.t === 'pong') onPong(m);
      if (m.t === 'music') musicApply(m.music, m.act, m.name);
      if (m.t === 'music-error') { showBubble('放不出来：' + (m.error || '未知原因')); }
      if (m.t === 'members') renderMembers(m.members);
      if (m.t === 'video') onRoomVideo(!!m.video);
      if (m.t === 'pet') {
        applyPet(m.pet);
        const mine = S.me && m.act && m.by && m.by === myName;
        if (m.act === 'pat') { popHearts(5); showBubble(mine ? '它被摸得舒服地眯起眼' : `${m.by} 摸了摸猫`); }
        if (m.act === 'feed') { popHearts(3, '🍚'); showBubble(mine ? '吃得很香' : `${m.by} 喂了一口`); }
        if (m.act === 'walk') { el.pet.style.left = m.pet.x + '%'; }
      }
    };
    ws.onclose = () => setTimeout(connect, 1500);
  }
  function send(o) { if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify(o)); } catch {} } }

  /* 时钟对齐：一起听要比"播放位置"，两台机器的本地时间差几秒就会明显不同步，
     所以先 ping 几轮，取 RTT 最小的那次估出 serverNow - Date.now() 的偏移 */
  let clockOff = 0;
  const pings = [];
  let pingTimer = 0;
  function startPing() {
    clearInterval(pingTimer);
    const once = () => send({ t: 'ping', t0: Date.now() });
    once();
    pingTimer = setInterval(once, 3000);
  }
  function onPong(m) {
    const rtt = Date.now() - m.t0;
    pings.push({ rtt, off: m.serverNow - (m.t0 + rtt / 2) });
    while (pings.length > 6) pings.shift();
    let best = pings[0];
    for (const p of pings) if (p.rtt < best.rtt) best = p;
    clockOff = best.off;
  }
  const serverNow = () => Date.now() + clockOff;

  function renderMembers(list) {
    el.members.innerHTML = (list || []).map((m) =>
      `<span style="color:${m.color}">${escapeHtml(m.name)}</span>`).join('');
    const n = (list || []).length;
    el.hint.textContent = n > 1 ? `屋里 ${n} 个人，猫有人陪了` : '等 TA 进来…';
  }
  function escapeHtml(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  /* ---------------- 桌宠 ---------------- */
  function applyPet(p) {
    if (!p) return;
    const clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));
    S.pet.hunger = clamp(p.hunger); S.pet.mood = clamp(p.mood);
    if (typeof p.x === 'number') S.pet.x = p.x;
    el.hungerBar.style.width = S.pet.hunger + '%'; el.hungerTxt.textContent = S.pet.hunger;
    el.moodBar.style.width = S.pet.mood + '%'; el.moodTxt.textContent = S.pet.mood;
    el.pet.style.left = S.pet.x + '%';
  }

  function act(a) {
    send({ t: 'pet', act: a, x: S.pet.x });
    el.pet.classList.remove('squish');
    void el.pet.offsetWidth;
    el.pet.classList.add('squish');
  }

  function showBubble(text) {
    el.bubble.textContent = text;
    const r = el.pet.getBoundingClientRect(), host = document.getElementById('room').getBoundingClientRect();
    el.bubble.style.left = Math.max(8, Math.min(host.width - 180, r.left - host.left - 20)) + 'px';
    el.bubble.style.top = Math.max(8, r.top - host.top - 42) + 'px';
    el.bubble.classList.add('on');
    clearTimeout(showBubble._t);
    showBubble._t = setTimeout(() => el.bubble.classList.remove('on'), 2200);
  }

  function popHearts(n, ch = '❤') {
    const host = document.getElementById('room');
    const r = el.pet.getBoundingClientRect(), h = host.getBoundingClientRect();
    for (let i = 0; i < n; i++) {
      const s = document.createElement('span');
      s.className = 'heart'; s.textContent = ch;
      s.style.left = (r.left - h.left + 40 + Math.random() * 50) + 'px';
      s.style.top = (r.top - h.top + 30) + 'px';
      s.style.animationDelay = (i * 90) + 'ms';
      host.appendChild(s);
      setTimeout(() => s.remove(), 1700 + i * 90);
    }
  }

  /* 自己溜达：位置本地随机，但把 x 报给服务器，另一端也能看到它挪窝 */
  function wander() {
    clearTimeout(S.walkTimer);
    S.walkTimer = setTimeout(() => {
      const x = 12 + Math.round(Math.random() * 76);
      S.pet.x = x;
      el.pet.classList.add('walk');
      el.pet.style.left = x + '%';
      send({ t: 'pet', act: 'walk', x });
      setTimeout(() => el.pet.classList.remove('walk'), 2400);
      wander();
    }, 4000 + Math.random() * 5000);
  }

  el.pet.addEventListener('click', () => act('pat'));

  /* ---------------- 两个物件：电视=一起看，耳机=一起听 ---------------- */
  // 电视里的放映厅跑在一个 iframe 里：位置靠 CSS 过渡在"贴着电视"和"全屏"之间挪，
  // iframe 元素本身一直待在 DOM 里 —— 不重新加载，所以缩回来时片子还在放。
  const tvScreen = document.getElementById('tvScreen');
  const TV = { full: false, hasVideo: false, loaded: false };

  function tvRect() {
    const r = el.tv.getBoundingClientRect();
    const pad = Math.max(3, Math.round(r.width * 0.055));
    return {
      left: Math.round(r.left + pad), top: Math.round(r.top + pad),
      width: Math.max(40, Math.round(r.width - pad * 2)),
      height: Math.max(24, Math.round(r.height - pad * 2)),
    };
  }
  function placeCompact() {
    const r = tvRect();
    tvScreen.style.left = r.left + 'px';
    tvScreen.style.top = r.top + 'px';
    tvScreen.style.width = r.width + 'px';
    tvScreen.style.height = r.height + 'px';
    tvScreen.style.borderRadius = '8px';
  }
  function ensureScreen() {
    if (TV.loaded) return;
    tvScreen.src = '/theater.html?r=' + encodeURIComponent(roomCode) + '&embed=1';
    TV.loaded = true;
    tvScreen.addEventListener('load', () => postMini(!TV.full), { once: true });
  }
  // 通知里层：现在是在电视框里（mini=只留画面）还是全屏（完整界面）
  function postMini(on) {
    try { tvScreen.contentWindow.postMessage({ __lx: 'mini', on: !!on }, '*'); } catch {}
  }
  function openScreen() {
    ensureScreen();
    placeCompact();          // 先摆到电视位置，再放大，过渡才自然
    tvScreen.classList.add('on');
    postMini(false);
    requestAnimationFrame(() => {
      TV.full = true;
      tvScreen.classList.add('full');
      tvScreen.style.left = '0px';
      tvScreen.style.top = '0px';
      tvScreen.style.width = '100vw';
      tvScreen.style.height = '100dvh';
      tvScreen.style.borderRadius = '0px';
      try { tvScreen.focus(); } catch { /* 有的浏览器不让跨文档 focus */ }
    });
  }
  function closeScreen() {
    if (!TV.full) return;
    TV.full = false;
    tvScreen.classList.remove('full');
    placeCompact();
    postMini(true);
    if (!TV.hasVideo) setTimeout(() => { if (!TV.full) tvScreen.classList.remove('on'); }, 280);
  }
  function onRoomVideo(has) {
    TV.hasVideo = !!has;
    el.tv.classList.toggle('lit', TV.hasVideo);
    if (TV.hasVideo) {
      ensureScreen();
      tvScreen.classList.add('on');
      if (!TV.full) { placeCompact(); postMini(true); }
    } else {
      // 电视被关了（自己按的 ⏻ 或对方关的）：如果正全屏，就退回小屋
      if (TV.full) closeScreen();
      if (!TV.full) setTimeout(() => { if (!TV.hasVideo && !TV.full) tvScreen.classList.remove('on'); }, 280);
    }
  }

  /* ---------------- 迷你播放条：位置记忆 + 拖动（M2 才放歌） ---------------- */
  const bar = document.getElementById('listenBar');
  const barDrag = document.getElementById('listenDrag');
  const listenPanel = document.getElementById('listenPanel');
  const BAR_DEFAULT = { xPct: 0.72, yPct: 0.84 };

  function loadBarPos() {
    try {
      const o = JSON.parse(localStorage.getItem('lx_bar') || '{}');
      if (typeof o.xPct === 'number' && typeof o.yPct === 'number') return o;
    } catch { /* 坏值就当没有 */ }
    return { ...BAR_DEFAULT };
  }
  let barPos = loadBarPos();
  function saveBarPos() { try { localStorage.setItem('lx_bar', JSON.stringify(barPos)); } catch {} }

  function barBox() {
    const w = bar.offsetWidth || 320, h = bar.offsetHeight || 56;
    return { w, h, maxX: Math.max(1, innerWidth - w - 8), maxY: Math.max(1, innerHeight - h - 8) };
  }
  function placeBar() {
    if (bar.hidden) return;
    const b = barBox();
    const x = Math.min(Math.max(8, Math.round(barPos.xPct * b.maxX)), b.maxX);
    const y = Math.min(Math.max(8, Math.round(barPos.yPct * b.maxY)), b.maxY);
    bar.style.left = x + 'px';
    bar.style.top = y + 'px';
  }

  function openListen() {
    bar.hidden = false;
    placeBar();
  }
  function closeListen() { bar.hidden = true; }

  let dragOn = false, grabX = 0, grabY = 0;
  barDrag.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    dragOn = true;
    try { barDrag.setPointerCapture(e.pointerId); } catch { /* 捕获失败也能拖：move/up 挂在 window 上 */ }
    const r = bar.getBoundingClientRect();
    grabX = e.clientX - r.left;
    grabY = e.clientY - r.top;
  });
  // move/up 一律挂 window：不依赖 pointer capture，鼠标/触屏/笔都靠得住
  addEventListener('pointermove', (e) => {
    if (!dragOn) return;
    const b = barBox();
    const x = Math.min(Math.max(8, e.clientX - grabX), b.maxX);
    const y = Math.min(Math.max(8, e.clientY - grabY), b.maxY);
    bar.style.left = x + 'px';
    bar.style.top = y + 'px';
  });
  addEventListener('pointerup', () => {
    if (!dragOn) return;
    dragOn = false;
    const b = barBox();
    let x = parseFloat(bar.style.left) || 8, y = parseFloat(bar.style.top) || 8;
    // 离边缘很近就吸附过去，别留一条缝
    if (x < 48) x = 8; else if (x > b.maxX - 40) x = b.maxX;
    if (y < 48) y = 8; else if (y > b.maxY - 40) y = b.maxY;
    bar.style.left = x + 'px';
    bar.style.top = y + 'px';
    barPos = { xPct: x / b.maxX, yPct: y / b.maxY };
    saveBarPos();
  });
  addEventListener('pointercancel', () => { dragOn = false; });
  barDrag.addEventListener('dblclick', () => { barPos = { ...BAR_DEFAULT }; placeBar(); saveBarPos(); });

  addEventListener('resize', placeBar);
  document.getElementById('lbClose').addEventListener('click', closeListen);
  document.getElementById('listenMeta').addEventListener('click', () => { listenPanel.hidden = false; });
  document.getElementById('lpClose').addEventListener('click', () => { listenPanel.hidden = true; });
  document.getElementById('lbDisc').addEventListener('click', () => openNP());

  el.tv.addEventListener('click', openScreen);
  el.headphone.addEventListener('click', openListen);
  // 键盘也能进（tabindex 已在 HTML 里）
  [el.tv, el.headphone].forEach((n) => n.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); n.click(); }
  }));

  /* 电视状态：里层（iframe 里的放映厅）说有没有片子；Esc 让我缩回去 */
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d) return;
    if (d.__lx === 'tv') { TV.playing = !!d.playing; TV.title = d.title || ''; onRoomVideo(!!d.video); }
    if (d.__lx === 'escape') closeScreen();
    // 里层点了 ⤡（退出界面但不关机）：缩回电视框，画面声音继续
    if (d.__lx === 'shrink') closeScreen();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeScreen(); });
  addEventListener('resize', () => { if (tvScreen.classList.contains('on') && !TV.full) placeCompact(); });
  addEventListener('scroll', () => { if (!TV.full) placeCompact(); });
  document.getElementById('btnFeed').onclick = () => act('feed');
  document.getElementById('btnPat').onclick = () => act('pat');
  document.getElementById('btnPlay').onclick = () => { act('pat'); popHearts(8, '✨'); };

  /* 衰减：饱食和心情随时间掉，得两个人轮流来照顾 */
  setInterval(() => {
    S.pet.hunger = Math.max(0, S.pet.hunger - 1);
    S.pet.mood = Math.max(0, S.pet.mood - 0.6);
    applyPet(S.pet);
  }, 60000);

  /* ================= 一起听（M2）：真的放歌，两边同步 ================= */
  const audio = document.getElementById('musicAudio');
  const npBox = document.getElementById('np');
  const MU = { track: null, queue: [], idx: -1, playing: false, pos: 0, at: 0 };
  const barEl = { title: document.getElementById('lbTitle'), sub: document.getElementById('lbSub'), disc: document.getElementById('lbDisc'),
    play: document.getElementById('lbPlay'), prog: document.getElementById('lbProgress') };
  const npEl = { disc: document.getElementById('npDisc'), title: document.getElementById('npTitle'), sub: document.getElementById('npSub'),
    cur: document.getElementById('npCur'), dur: document.getElementById('npDur'), range: document.getElementById('npRange'),
    play: document.getElementById('npPlay'), queue: document.getElementById('npQueue') };
  let npDragging = false;

  const fmt = (s) => {
    s = Math.max(0, Math.floor(Number(s) || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };

  // 现在应该播到第几秒（用对齐后的服务器时间算，两边算出来一样）
  function musicExpect() {
    if (!MU.track) return 0;
    const extra = MU.playing ? (serverNow() - MU.at) / 1000 : 0;
    return Math.max(0, MU.pos + extra);
  }

  function musicApply(m, act, byName) {
    if (!m) return;
    const changed = !MU.track || !m.track || m.track.bvid !== MU.track.bvid;
    MU.track = m.track || null;
    MU.queue = m.queue || [];
    MU.idx = typeof m.idx === 'number' ? m.idx : -1;
    MU.playing = !!m.playing;
    MU.pos = Number(m.pos) || 0;
    MU.at = m.at || Date.now();
    if (MU.track && MU.track.audioUrl && changed) {
      audio.src = MU.track.audioUrl;
      try { audio.load(); } catch {}
      // 换歌时浏览器要求有用户手势才让出声，先试一次，被拦就提示点一下
      audio.play().catch(() => {});
    }
    musicSync(true);
    renderMusic();
    if (act && byName && byName !== myName) {
      if (act === 'load') showBubble(`${byName} 放了一首`);
      else if (act === 'next' || act === 'prev') showBubble(`${byName} 切歌了`);
    }
  }

  /* 纠偏分三段（借鉴 Syncplay 的"慢放追 + 二次确认"思路）：
     - < 120ms：不动（人体感不出来，也不值当挪）
     - 120ms–2s：改 playbackRate（0.97–1.03 慢慢追）。音频元素默认 preservesPitch=true，
       所以调速率只变快慢、不变调，±3% 听不出来；绝不做"跳"——跳一下比走音更刺耳。
     - > 2s 或 force：才真的 seek，而且**连续两次超阈值才动手**，
       避免某一次测量误差（比如标签切到后台被节流）造成假跳段。 */
  let seekPending = 0;
  function musicSync(force) {
    if (!MU.track) { try { audio.pause(); } catch {} return; }
    if (!audio.src) return;
    const want = musicExpect();
    const dur = Number(audio.duration);
    if (Number.isFinite(dur) && dur > 0 && want > dur - 0.25) {
      if (!MU.playing) return;
    }
    const drift = (audio.currentTime || 0) - want;
    const ad = Math.abs(drift);
    const hard = 2;            // 秒，超过才考虑硬跳
    if (force) {
      try { audio.currentTime = want; } catch {}
      seekPending = 0;
      audio.playbackRate = 1;
    } else if (ad > hard) {
      seekPending += 1;
      if (seekPending >= 2) { try { audio.currentTime = want; } catch {} seekPending = 0; audio.playbackRate = 1; }
    } else if (ad > 0.12 && MU.playing && !audio.paused) {
      seekPending = 0;
      // drift 为正 = 我跑快了 → 减速；为负 → 加速。系数 0.6 让它几秒内收敛。
      const r = Math.max(0.97, Math.min(1.03, 1 - drift * 0.6));
      audio.playbackRate = r;
    } else {
      seekPending = 0;
      if (audio.playbackRate !== 1) audio.playbackRate = 1;
    }
    if (MU.playing) {
      if (audio.paused) audio.play().catch(() => { showBubble('点一下页面，浏览器才允许放声音'); });
    } else if (!audio.paused) {
      audio.pause();
    }
  }
  setInterval(() => musicSync(false), 1000);

  function musicCmd(act, extra) { send(Object.assign({ t: 'music', act, by: myName }, extra || {})); }

  function togglePlay() {
    if (!MU.track) { listenPanel.hidden = false; return; }
    const pos = audio.currentTime || MU.pos || 0;
    MU.playing = !MU.playing;
    MU.pos = pos;
    MU.at = serverNow();
    musicSync(true);
    renderMusic();
    musicCmd(MU.playing ? 'play' : 'pause', { pos });
  }
  function seekTo(sec) {
    if (!MU.track) return;
    const dur = Number(audio.duration) || 0;
    const want = Math.max(0, Math.min(Number(sec) || 0, dur || 1e9));
    MU.pos = want;
    MU.at = serverNow();
    try { audio.currentTime = want; } catch {}
    renderMusic();
    musicCmd('seek', { pos: want });
  }

  function renderMusic() {
    const t = MU.track;
    barEl.title.textContent = t ? t.title : '还没有放歌';
    barEl.sub.textContent = t ? `${t.author || ''} · ${fmt(t.dur || audio.duration || 0)}` : '点耳机开始一起听';
    barEl.disc.innerHTML = t && t.cover ? `<img src="${t.cover}" alt="">` : '';
    barEl.play.textContent = MU.playing ? '❚❚' : '▶';
    bar.classList.toggle('spinning', !!MU.playing && !!t);
    npEl.title.textContent = t ? t.title : '还没有放歌';
    npEl.sub.textContent = t ? (t.author || '') : '两个人听同一首';
    npEl.play.textContent = MU.playing ? '❚❚' : '▶';
    npBox.classList.toggle('playing', !!MU.playing && !!t);
    npEl.disc.innerHTML = t && t.cover ? `<img src="${t.cover}" alt="">` : '';
    npEl.queue.innerHTML = (MU.queue || []).map((it, i) =>
      `<div class="q${i === MU.idx ? ' on' : ''}" data-i="${i}">${i + 1}. ${escapeHtml(it.title || '')}</div>`).join('');
    updateProgress();
  }
  function updateProgress() {
    const dur = Number(audio.duration) || (MU.track && MU.track.dur) || 0;
    const cur = audio.currentTime || 0;
    const pct = dur ? Math.min(100, cur / dur * 100) : 0;
    barEl.prog.style.width = pct + '%';
    npEl.cur.textContent = fmt(cur);
    npEl.dur.textContent = fmt(dur);
    if (!npDragging) npEl.range.value = String(Math.round(pct * 10));
  }
  audio.addEventListener('timeupdate', updateProgress);
  audio.addEventListener('durationchange', updateProgress);
  audio.addEventListener('ended', () => musicCmd('end'));
  document.addEventListener('pointerdown', () => {
    if (MU.track && MU.playing && audio.paused) musicSync(true);
  }, true);

  function openNP() { npBox.hidden = false; renderMusic(); }
  function closeNP() { npBox.hidden = true; }
  npEl.range.addEventListener('input', () => { npDragging = true; });
  npEl.range.addEventListener('change', () => {
    const dur = Number(audio.duration) || 0;
    npDragging = false;
    seekTo(Number(npEl.range.value) / 1000 * dur);
  });
  npEl.queue.addEventListener('click', (e) => {
    const n = e.target.closest('.q');
    if (!n) return;
    musicCmd('load', { queue: MU.queue, idx: Number(n.dataset.i) });
  });

  /* 搜歌 → 点结果就放（整页结果就是歌单） */
  const lpSearch = document.getElementById('lpSearch');
  const lpList = document.getElementById('lpList');
  let searchSeq = 0;
  lpSearch.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    const kw = lpSearch.value.trim();
    if (!kw) return;
    const seq = ++searchSeq;
    lpList.innerHTML = '<div class="lp-empty">搜…</div>';
    try {
      const r = await (await fetch('/api/search?q=' + encodeURIComponent(kw))).json();
      if (seq !== searchSeq) return;
      if (!r.items || !r.items.length) { lpList.innerHTML = '<div class="lp-empty">没搜到，换个词试试</div>'; return; }
      lpList._items = r.items;
      lpList.innerHTML = r.items.map((it, i) =>
        `<div class="lp-item" data-i="${i}"><img src="${it.cover}" alt="">`
        + `<div class="t"><b>${escapeHtml(it.title)}</b><span>${escapeHtml(it.author)} · ${escapeHtml(it.duration)} · ${escapeHtml(it.play)}</span></div></div>`).join('');
    } catch (err) {
      lpList.innerHTML = '<div class="lp-empty">搜索失败：' + escapeHtml(err.message) + '</div>';
    }
  });
  lpList.addEventListener('click', (e) => {
    const n = e.target.closest('.lp-item');
    if (!n || !lpList._items) return;
    const queue = lpList._items.map((it) => ({ bvid: it.bvid, title: it.title, author: it.author, cover: it.cover }));
    musicCmd('load', { queue, idx: Number(n.dataset.i) });
    listenPanel.hidden = true;
  });

  document.getElementById('lbPlay').addEventListener('click', togglePlay);
  document.getElementById('lbNext').addEventListener('click', () => { if (MU.track) musicCmd('next'); else listenPanel.hidden = false; });
  document.getElementById('lbOpen').addEventListener('click', openNP);
  document.getElementById('npPlay').addEventListener('click', togglePlay);
  document.getElementById('npNext').addEventListener('click', () => { if (MU.track) musicCmd('next'); });
  document.getElementById('npPrev').addEventListener('click', () => { if (MU.track) musicCmd('prev'); });
  document.getElementById('npClose').addEventListener('click', closeNP);
  npBox.addEventListener('click', (e) => { if (e.target === npBox) closeNP(); });

  connect();
  wander();

  // 调试用：控制台里 __tv.TV 能看到电视状态，__tv.open()/close() 手动开关
  window.__tv = { TV, open: openScreen, close: closeScreen, screen: tvScreen };
  // 点电视跳去放映厅时先主动告辞：成员列表里就不会留一条僵尸等 45 秒
  addEventListener('pagehide', () => send({ t: 'bye' }));
})();
