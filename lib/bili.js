'use strict';
/**
 * B 站接口封装：视频信息 / 取流地址（含登录态、清晰度、失败重试）
 * 只做「拿地址」，真正的字节由 server.js 的 /stream/:id 反代出去。
 */
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// 画质表（qn -> 展示名）
const QN_NAME = {
  127: '8K 超高清', 126: '杜比视界', 125: 'HDR 真彩', 120: '4K 超清',
  116: '1080P60', 112: '1080P+', 80: '1080P 高清', 74: '720P60',
  64: '720P 高清', 32: '480P 清晰', 16: '360P 流畅', 6: '240P 极速',
};

/* ---------------- 登录态 ---------------- */
const COOKIE_FILE = path.join(__dirname, '..', 'cookies.txt');
let COOKIE = '';

/**
 * 把用户粘贴的东西整理成 Cookie 头。容忍四种粘贴方式：
 *   1. 整段 Cookie 头        SESSDATA=xxx; bili_jct=yyy
 *   2. 只贴 SESSDATA 的值    3a8f...%2C1792...*31
 *   3. document.cookie 的输出（同上，带分号）
 *   4. 浏览器插件导出的 JSON  {"SESSDATA":"xxx","bili_jct":"yyy"}
 */
function normalizeCookie(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (s[0] === '{' || s[0] === '[') {
    try {
      const j = JSON.parse(s);
      const arr = Array.isArray(j) ? j : j.cookies || [];
      if (Array.isArray(arr) && arr.length) {
        return arr
          .filter((c) => c && (c.name || c.key) && (c.value !== undefined))
          .map((c) => `${c.name || c.key}=${c.value}`)
          .join('; ');
      }
    } catch { /* 不是 JSON，继续当文本处理 */ }
  }
  s = s.replace(/^cookie:\s*/i, '').replace(/\s*\n\s*/g, '; ');
  s = s.replace(/;\s*;+/g, ';').replace(/\s*;\s*/g, '; ').replace(/^;+|;+$/g, '').trim();
  // 只贴了 SESSDATA 的值：没有等号、没有分号、长得像一串编码
  if (!s.includes('=') && !s.includes(';') && s.length >= 16) return 'SESSDATA=' + s;
  // 少了 SESSDATA= 前缀，但以 SESSDATA 开头（比如贴了 "SESSDATA%3D..."）
  return s;
}

function baseCookie(extra) {
  const parts = [];
  if (extra) parts.push(extra);
  if (process.env.BILI_SESSDATA) parts.push('SESSDATA=' + process.env.BILI_SESSDATA.trim());
  if (process.env.BILI_COOKIE) parts.push(process.env.BILI_COOKIE.trim());
  let fromFile = '';
  try {
    if (fs.existsSync(COOKIE_FILE)) fromFile = fs.readFileSync(COOKIE_FILE, 'utf8').trim();
  } catch { /* ignore */ }
  if (fromFile) parts.push(normalizeCookie(fromFile));
  const joined = parts.filter(Boolean).join('; ');
  // buvid3 缺失时部分接口会 403/风控，随机补一个
  return /buvid3=/.test(joined) ? joined : (joined ? joined + '; ' : '') + 'buvid3=' + crypto.randomUUID().toUpperCase() + 'infoc';
}

function loadCookie() { COOKIE = baseCookie(''); }
loadCookie();

const getCookie = () => COOKIE;
const hasLogin = () => /SESSDATA=[^;\s]+/.test(COOKIE);

/** 当前登录状态（顺便刷新 COOKIE，session 过期时 hasLogin 会跟着变 false） */
async function whoami() {
  try {
    const d = await json('https://api.bilibili.com/x/web-interface/nav');
    const u = (d && d.data) || {};
    return {
      loggedIn: !!(d.code === 0 && u.isLogin),
      name: u.uname || '',
      mid: u.mid || 0,
      vip: (u.vipStatus === 1 && '大会员') || '',
      level: u.level_info ? u.level_info.current_level : 0,
      hasCookie: hasLogin(),
      message: d.code === 0 ? '' : d.message || String(d.code),
    };
  } catch (e) {
    return { loggedIn: false, name: '', hasCookie: hasLogin(), message: e.message };
  }
}

/**
 * 设置登录 Cookie：验证通过才写入 cookies.txt，失败就回滚到原来的。
 * 返回 whoami() 的结果，调用方据此提示用户。
 */
async function setCookie(raw) {
  const norm = normalizeCookie(raw);
  if (!norm) throw new Error('没收到 Cookie');
  const backup = COOKIE;
  COOKIE = baseCookie(/SESSDATA=/.test(norm) ? norm : 'SESSDATA=' + norm);
  let info;
  try {
    info = await whoami();
  } catch (e) {
    COOKIE = backup;
    throw e;
  }
  if (!info.loggedIn) {
    COOKIE = backup;
    throw new Error('没登录成功（' + (info.message || 'Cookie 可能已过期') + '）。确认复制的是 SESSDATA，且 B 站网页上是登录状态');
  }
  try { fs.writeFileSync(COOKIE_FILE, norm, 'utf8'); } catch { /* 写不进去也不影响本次运行 */ }
  return whoami();
}

function clearCookie() {
  COOKIE = baseCookie('');
  try { if (fs.existsSync(COOKIE_FILE)) fs.unlinkSync(COOKIE_FILE); } catch { /* ignore */ }
  loadCookie();
}

/* ---------------- 扫码登录 ----------------
 * 为什么要有这条：SESSDATA 是 HttpOnly cookie，网页里的 JS（document.cookie）读不到它，
 * 所以"在控制台 copy(document.cookie)"这条路对多数账号无效。扫码走 passport 官方接口，
 * 服务器自己拿到 Cookie，用户一个字都不用粘。
 */
const QR_SOURCE = 'main-fe-site-header';

async function qrNew() {
  const d = await json('https://passport.bilibili.com/x/passport-login/web/qrcode/generate?source=' + QR_SOURCE);
  if (d.code !== 0) throw new Error('取登录二维码失败：' + (d.message || d.code));
  const q = d.data || {};
  if (!q.qrcode_key || !q.url) throw new Error('B 站没返回二维码，稍后再试');
  return { key: q.qrcode_key, url: q.url };
}

/**
 * 从扫码成功返回的 url 里抠出 Cookie。
 * B 站以前把 SESSDATA 放在 query 上，新版本有时塞进 #hash，所以两边都翻一遍；
 * 解析不到时不要静默返回空串（会表现成"授权完了没反应"），直接抛带原因的错。
 */
function cookieFromLoginUrl(u) {
  const keep = ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid'];
  const raw = String(u || '');
  const hashAt = raw.indexOf('#');
  const head = hashAt >= 0 ? raw.slice(0, hashAt) : raw;
  const tail = hashAt >= 0 ? raw.slice(hashAt + 1) : '';
  const found = [];
  const collect = (search) => {
    keep.forEach((k) => {
      const v = search.get(k);
      if (v) found.push(k + '=' + v);
    });
  };
  try { collect(new URL(head).searchParams); } catch { /* 不是完整 URL 就跳过 */ }
  if (tail) { try { collect(new URLSearchParams(tail)); } catch { /* 忽略 */ } }
  const seen = new Set();
  const cookie = found.filter((kv) => {
    const k = kv.split('=')[0];
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).join('; ');
  if (!/SESSDATA=/.test(cookie)) {
    throw new Error('B 站说登录成功了，但没把 SESSDATA 给我们（可能是接口改版）。请改用「粘贴 SESSDATA」那条路');
  }
  return cookie;
}

/** 查询扫码状态：waiting 未扫 / scanned 已扫待确认 / expired 过期 / ok 成功（带 cookie） */
async function qrPoll(key) {
  if (!/^[0-9a-zA-Z]{16,64}$/.test(String(key || ''))) throw new Error('二维码无效，刷新一下');
  const url = 'https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=' + encodeURIComponent(key) + '&source=' + QR_SOURCE;
  const { data: d, headers } = await jsonFull(url);
  if (d.code !== 0) throw new Error('查询扫码状态失败：' + (d.message || d.code));
  const data = d.data || {};
  if (data.code === 86101) return { status: 'waiting' };
  if (data.code === 86090) return { status: 'scanned' };
  if (data.code === 86038) return { status: 'expired' };
  if (data.code !== 0) return { status: 'waiting', note: data.message || String(data.code) };

  // 成功：优先从响应头 Set-Cookie 里拿（新版行为），拿不到再从 data.url 里翻（老版兼容）
  let cookie = cookieFromSetCookie(headers['set-cookie']);
  if (!/SESSDATA=/.test(cookie) && data.url) {
    // 跟一次跳转，B 站有时在这一步才把 Cookie 落地
    try {
      const follow = await request(data.url);
      cookie = cookieFromSetCookie(follow.headers['set-cookie']) || cookie;
    } catch { /* 跳转失败不影响下面再试 url 解析 */ }
  }
  if (!/SESSDATA=/.test(cookie) && data.url) {
    try { cookie = cookieFromLoginUrl(data.url); } catch { /* 交给下面统一报错 */ }
  }
  if (!/SESSDATA=/.test(cookie)) {
    const names = Object.keys(headers || {}).filter((k) => k === 'set-cookie').length;
    throw new Error('扫码成功了，但 B 站没把登录 Cookie 交给我们（' + (names ? '收到响应头但里面没有 SESSDATA' : '没有 Set-Cookie 响应头') + '）。换成「粘贴 SESSDATA」那条路试试');
  }
  return { status: 'ok', cookie };
}

/* ---------------- 基础请求 ---------------- */
function request(url, { headers = {}, method = 'GET', timeout = 15000, redirect = 5 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error('链接格式不对: ' + url)); }
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.request(
      {
        protocol: u.protocol, hostname: u.hostname, port: u.port || undefined,
        path: u.pathname + u.search, method,
        headers: {
          'User-Agent': UA,
          Referer: 'https://www.bilibili.com/',
          Origin: 'https://www.bilibili.com',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          ...(COOKIE ? { Cookie: COOKIE } : {}),
          ...headers,
        },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirect > 0) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          return resolve(request(next, { headers, method, timeout, redirect: redirect - 1 }));
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) })
        );
      }
    );
    req.setTimeout(timeout, () => req.destroy(new Error('请求超时: ' + url.slice(0, 80))));
    req.on('error', reject);
    req.end();
  });
}

async function json(url, opt) {
  const r = await request(url, opt);
  if (r.status !== 200) throw new Error(`B 站接口返回 HTTP ${r.status}`);
  try { return JSON.parse(r.body.toString('utf8')); }
  catch { throw new Error('B 站接口返回的不是 JSON（可能被风控了）'); }
}

/** 和 json() 一样，但把响应头也带回来（扫码登录要靠 Set-Cookie 拿 SESSDATA） */
async function jsonFull(url, opt) {
  const r = await request(url, opt);
  if (r.status !== 200) throw new Error(`B 站接口返回 HTTP ${r.status}`);
  let data;
  try { data = JSON.parse(r.body.toString('utf8')); }
  catch { throw new Error('B 站接口返回的不是 JSON（可能被风控了）'); }
  return { data, headers: r.headers || {} };
}

/**
 * 从 Set-Cookie 响应头里抠登录 Cookie。
 * 新版 B 站的扫码成功是把 SESSDATA 放在响应头里下发（老版本塞在 data.url 的 query 上），
 * 只认 url 就会出现"手机上点了确认、这边一直没反应"，两种都收才是对的。
 */
function cookieFromSetCookie(list) {
  const keep = ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid'];
  const arr = Array.isArray(list) ? list : (list ? [list] : []);
  const found = [];
  const seen = new Set();
  arr.forEach((line) => {
    const pair = String(line).split(';')[0];
    const eq = pair.indexOf('=');
    if (eq <= 0) return;
    const k = pair.slice(0, eq).trim();
    const v = pair.slice(eq + 1).trim();
    if (!keep.includes(k) || !v || seen.has(k)) return;
    seen.add(k);
    found.push(k + '=' + v);
  });
  return found.join('; ');
}

/* ---------------- 搜索 ---------------- */
function stripHtml(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

// "5:33" / "1:02:03" → 秒；数字原样返回
function hmsToSec(v) {
  if (!v) return 0;
  if (typeof v === 'number') return v;
  const parts = String(v).trim().split(':').map((x) => Number(x) || 0).reverse();
  return parts.reduce((acc, n, i) => acc + n * Math.pow(60, i), 0) | 0;
}

/**
 * 搜索视频。实测这个接口不需要 wbi 签名，但要带 buvid3（否则返回风控页）。
 */
async function searchVideos(keyword, page = 1) {
  const kw = String(keyword || '').trim();
  if (!kw) throw new Error('请输入搜索关键词');
  const p = Math.max(1, Number(page) || 1);
  const url = `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(kw)}&page=${p}`;
  const d = await json(url);
  if (d.code === -412) throw new Error('B 站风控了，等一分钟再搜（登录后基本不触发）');
  if (d.code !== 0) throw new Error('搜索失败：' + (d.message || d.code));
  const data = d.data || {};
  const items = (data.result || [])
    .filter((x) => x && (x.bvid || x.type === 'video'))
    .map((x) => ({
      bvid: x.bvid,
      title: stripHtml(x.title),
      author: x.author,
      mid: x.mid,
      duration: x.duration || '',
      dur: hmsToSec(x.duration),
      play: x.play,
      danmaku: x.video_review,
      pubdate: x.pubdate,
      cover: x.pic ? (x.pic.startsWith('//') ? 'https:' + x.pic : x.pic) : '',
    }));
  return { total: data.numResults || items.length, page: p, items };
}

/* ---------------- 收藏夹（要登录，私有数据） ---------------- */
async function getFavFolders(mid) {
  const me = mid || (await whoami()).mid;
  if (!me) throw new Error('先登录 B 站，才能读你自己的收藏夹');
  const d = await json(`https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=${me}`);
  if (d.code === -101 || d.code === -400) throw new Error('登录状态失效了，重新登录一次');
  if (d.code !== 0) throw new Error('读收藏夹失败：' + (d.message || d.code));
  const list = (d.data && d.data.list) || [];
  return list.map((f) => ({ id: f.id, title: stripHtml(f.title), count: f.media_count || 0 }));
}

async function getFavList(mediaId, pn = 1, ps = 20) {
  const id = Number(mediaId);
  if (!Number.isFinite(id) || id <= 0) throw new Error('收藏夹 ID 不对');
  const page = Math.max(1, Number(pn) || 1);
  const d = await json(`https://api.bilibili.com/x/v3/fav/resource/list?media_id=${id}&pn=${page}&ps=${ps}&platform=web`);
  if (d.code === -101) throw new Error('登录状态失效了，重新登录一次');
  if (d.code !== 0) throw new Error('读收藏夹内容失败：' + (d.message || d.code));
  const data = d.data || {};
  const items = (data.medias || []).filter((x) => x && x.bvid && x.type === 2).map((x) => ({
    bvid: x.bvid,
    title: stripHtml(x.title),
    author: x.upper && x.upper.name,
    dur: x.duration || 0,
    cover: x.cover ? (x.cover.startsWith('//') ? 'https:' + x.cover : x.cover) : '',
  }));
  return { title: stripHtml(data.info && data.info.title), total: data.info && data.info.media_count, page, items };
}

/* ---------------- 视频信息 ---------------- */
function parseInput(input) {
  const s = String(input || '').trim();
  // 先摘出分P：以前这里把 BV 放在最前面 return，导致 BV 后面的 ?p=2 永远读到不到
  const pm = s.match(/[?&]p=(\d+)/);
  const page = pm ? Number(pm[1]) : 0;
  let m;
  if ((m = s.match(/(BV[0-9A-Za-z]{10})/))) return page ? { bvid: m[1], page } : { bvid: m[1] };
  if ((m = s.match(/av(\d+)/i))) return page ? { aid: Number(m[1]), page } : { aid: Number(m[1]) };
  if ((m = s.match(/ep(\d+)/i))) return { ep: Number(m[1]) };
  if (page) return { page };
  return { bvid: s };
}

async function resolveShort(url) {
  const r = await request(url, { method: 'HEAD' }).catch(() => null);
  if (r && r.headers && r.headers.location) return r.headers.location;
  return url;
}

async function getView({ bvid, aid, page = 1 }) {
  const q = bvid ? `bvid=${encodeURIComponent(bvid)}` : `aid=${aid}`;
  const d = await json(`https://api.bilibili.com/x/web-interface/view?${q}`);
  if (d.code !== 0) throw new Error('找不到这个视频：' + (d.message || d.code));
  const v = d.data;
  const pages = (v.pages && v.pages.length ? v.pages : [{ cid: v.cid, page: 1, part: v.title, duration: v.duration }])
    .map((p) => ({ page: p.page, cid: p.cid, part: p.part, duration: p.duration }));
  const sel = pages.find((p) => p.page === Number(page)) || pages[0];
  return {
    bvid: v.bvid,
    aid: v.aid,
    title: v.title,
    cover: v.pic,
    desc: (v.desc || '').slice(0, 300),
    owner: v.owner ? v.owner.name : '',
    duration: sel.duration || v.duration,
    pages,
    page: sel.page,
    cid: sel.cid,
  };
}

async function getBangumi(epId) {
  const d = await json(`https://api.bilibili.com/pgc/view/web/season?ep_id=${epId}`);
  if (d.code !== 0) throw new Error('找不到这一集：' + (d.message || d.code));
  const eps = d.result.episodes || [];
  const ep = eps.find((e) => e.id === Number(epId)) || eps[0];
  if (!ep) throw new Error('这一集没有可播放地址');
  return {
    bvid: ep.bvid,
    aid: ep.aid,
    title: `${d.result.season_title || ''} ${ep.title || ''}`.trim(),
    cover: ep.cover || d.result.cover,
    desc: d.result.evaluate || '',
    owner: d.result.season_title || '',
    duration: ep.duration ? Math.round(ep.duration / 1000) : 0,
    pages: [{ page: 1, cid: ep.cid, part: ep.title, duration: Math.round((ep.duration || 0) / 1000) }],
    page: 1,
    cid: ep.cid,
    isBangumi: true,
  };
}

/**
 * 取流：优先「音视频合一的 mp4」（单个 video 标签即可，天然零音画不同步），
 * 合一流拿不到目标画质时退回 DASH（视频轨 + 音频轨分两条）。
 */
async function getStream(info, qnWanted) {
  const base = 'https://api.bilibili.com/x/player/playurl';
  const common = `bvid=${info.bvid}&cid=${info.cid}&fnver=0&fourk=1&platform=html5&high_quality=1`;
  // 实测：qn 传 0/16/32 只会给 360P，必须显式 qn>=64 才给 720P 合一文件
  const qn = qnWanted || 64;

  // 1) 合一 mp4
  let durlResp = null;
  try {
    durlResp = await json(`${base}?${common}&fnval=1&qn=${qn}`);
  } catch (e) { durlResp = null; }
  const durlData = durlResp && durlResp.code === 0 ? durlResp.data : null;
  const acceptQuality = (durlData && durlData.accept_quality) || [];

  let muxed = null;
  if (durlData && durlData.durl && durlData.durl.length) {
    const q = durlData.quality || 0;
    muxed = {
      qn: q,
      urls: durlData.durl.map((x) => x.url),
      backups: [], // 合一文件的备用地址在 durl[].backup_url
      size: durlData.durl[0].size,
      duration: (durlData.durl[0].length || 0) / 1000,
    };
    const bk = durlData.durl[0].backup_url || durlData.durl[0].backupUrl;
    if (Array.isArray(bk)) muxed.backups = bk;
  }

  // 2) DASH
  let dash = null;
  try {
    const d = await json(`${base}?${common}&fnval=4048&qn=${qn}`);
    if (d.code === 0 && d.data && d.data.dash) dash = d.data;
  } catch (e) { /* ignore */ }

  const wantQn = qnWanted || 64;
  const dashBest = dash && dash.video && dash.video.length ? Math.max(...dash.video.map((v) => v.id)) : 0;

  // 合一流够用就用合一流（单文件，音画天然同步、原生 seek 最顺）
  if (muxed && (muxed.qn >= wantQn || dashBest <= muxed.qn)) {
    return { mode: 'muxed', qn: muxed.qn, urls: [...muxed.urls, ...muxed.backups], qualities: qualityList(acceptQuality || (dash ? dash.accept_quality : []), muxed.qn) };
  }

  // DASH 画质更高（登录后 1080P+ 只有分离轨）才走双轨
  if (dash) return dashStream(dash, wantQn, acceptQuality);
  if (muxed) return { mode: 'muxed', qn: muxed.qn, urls: [...muxed.urls, ...muxed.backups], qualities: qualityList(acceptQuality, muxed.qn) };
  throw new Error('这个视频没有拿到可播放地址（可能需要登录或大会员）');
}

/* 只要音频：一起听用的就是这条。
   DASH 的 dash.audio 有三档（30216 低 / 30232 中 / 30280 高），未登录也能拿到全部，取码率最高的一条，
   返回的是 m4a 容器，<audio> 直接能放。
   注意：不能带 platform=html5&high_quality=1——那样 playurl 会退回 durl（合一 mp4），dash.audio 直接是空。 */
async function getAudioStream(info, wantId) {
  const base = 'https://api.bilibili.com/x/player/playurl';
  const common = `bvid=${info.bvid}&cid=${info.cid}&fnver=0&fourk=1&qn=80`;
  const d = await json(`${base}?${common}&fnval=4048`);
  if (d.code !== 0) throw new Error('取音频失败：' + (d.message || d.code));
  const dash = d.data && d.data.dash;
  const audios = (dash && dash.audio) || [];

  // 少数老投稿是单文件 mp4（没有独立音频轨）：拿合一文件凑合，<audio> 也能放出声音
  if (!audios.length) {
    const d2 = await json(`${base}?${common}&fnval=1&platform=html5&high_quality=1`);
    const durl = d2.code === 0 && d2.data && d2.data.durl;
    if (durl && durl.length) {
      return {
        urls: [durl[0].url, ...(durl[0].backup_url || durl[0].backupUrl || [])],
        id: 0,
        bandwidth: 0,
        mime: 'video/mp4',
        codecs: '',
        duration: (durl[0].length || d2.data.timelength || 0) / 1000,
        tiers: [],
        fallback: 'muxed',
      };
    }
    throw new Error('这个视频没有可用的音频轨');
  }

  // id 30280 > 30232 > 30216；同 id 里再按带宽兜底
  const sorted = audios.slice().sort((a, b) => (b.id - a.id) || (b.bandwidth - a.bandwidth));
  const pick = sorted.find((a) => a.id === Number(wantId)) || sorted[0];
  return {
    urls: [pick.baseUrl, ...(pick.backupUrl || [])],
    id: pick.id,
    bandwidth: pick.bandwidth,
    mime: pick.mimeType || pick.mime_type || 'audio/mp4',
    codecs: pick.codecs,
    duration: dash.duration || info.duration || 0,
    tiers: sorted.map((a) => ({ id: a.id, bandwidth: a.bandwidth })),
  };
}

function qualityList(accept, current) {
  const list = (accept || []).map((q) => ({ qn: q, name: QN_NAME[q] || `${q}P` }));
  if (current && !list.some((x) => x.qn === current)) list.unshift({ qn: current, name: QN_NAME[current] || `${current}P` });
  list.sort((a, b) => b.qn - a.qn);
  return list;
}

function dashStream(dash, wantQn, accept) {
  const codecRank = (c) => (c === 7 ? 0 : c === 12 ? 1 : c === 13 ? 2 : 3); // AVC 最稳
  const videos = (dash.video || []).slice().sort((a, b) => {
    if (b.id !== a.id) return b.id - a.id;
    return codecRank(a.codecid) - codecRank(b.codecid);
  });
  const audios = (dash.audio || []).slice().sort((a, b) => b.id - a.id);
  if (!videos.length) throw new Error('没有可用的视频轨');
  const pick = videos.find((v) => v.id === wantQn) || videos[0];
  const audio = audios[0];
  return {
    mode: 'dash',
    qn: pick.id,
    duration: dash.duration,
    video: { urls: [pick.baseUrl, ...(pick.backupUrl || [])], codecs: pick.codecs, width: pick.width, height: pick.height },
    audio: audio ? { urls: [audio.baseUrl, ...(audio.backupUrl || [])], codecs: audio.codecs } : null,
    qualities: qualityList(accept || dash.accept_quality, pick.id),
  };
}

module.exports = {
  parseInput, resolveShort, getView, getBangumi, getStream, getAudioStream, searchVideos,
  getFavFolders, getFavList,
  hasLogin, whoami, setCookie, clearCookie, getCookie, qrNew, qrPoll,
  QN_NAME, request, UA,
};
Object.defineProperty(module.exports, 'COOKIE', { get: () => COOKIE, enumerable: true });
