/* 网易云歌单：只用来"读名字"，不碰播放地址。
   为什么单独一个文件：它跟 B 站取流是两套完全不同的接口和协议，
   混在 bili.js 里会让那个文件越来越难读。
   实测（2026-11-20）：公开歌单不需要登录就能拿到曲目：
     GET /api/v6/playlist/detail?id=<歌单id>   → playlist.name + trackIds
     GET /api/song/detail?ids=[id,id,...]      → songs[].name / artists[].name
   两个接口都必须带 Referer: https://music.163.com/，否则会被拦。 */
const https = require('https');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function getJSON(path) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'music.163.com',
      path,
      method: 'GET',
      headers: {
        'User-Agent': UA,
        Referer: 'https://music.163.com/',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
      timeout: 12000,
    }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('网易云返回 ' + res.statusCode)); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (e) { reject(new Error('网易云返回的不是 JSON（可能被风控）')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('网易云请求超时')));
    req.on('error', reject);
    req.end();
  });
}

/** 从 https://music.163.com/playlist?id=123 或纯数字里取出 id */
function parsePlaylistId(input) {
  const s = String(input || '').trim();
  if (/^\d{3,}$/.test(s)) return s;
  const m = s.match(/[?&#]id=(\d{3,})/) || s.match(/playlist\/(\d{3,})/);
  return m ? m[1] : '';
}

/**
 * 读一个歌单，返回 { id, name, lines: ['歌名 - 歌手', ...] }
 * max 控制最多读多少首（后面的要再请求一次详情，别一次拉太多）。
 */
async function getPlaylistSongs(idOrUrl, max = 40) {
  const id = parsePlaylistId(idOrUrl);
  if (!id) throw new Error('这不像是网易云歌单链接（应该长这样：https://music.163.com/playlist?id=123456）');

  const detail = await getJSON('/api/v6/playlist/detail?id=' + id);
  const pl = detail && detail.playlist;
  if (!pl) throw new Error('这个歌单读不到（可能是私密歌单，或者链接里的 id 不对）');

  const ids = (pl.trackIds || []).slice(0, Math.max(1, Math.min(100, max))).map((t) => t.id);
  if (!ids.length) throw new Error('这个歌单是空的');

  const out = [];
  // 接口一次能吃一批，这里 50 个一批，避免 URL 太长
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const d = await getJSON('/api/song/detail?ids=' + encodeURIComponent(JSON.stringify(batch)));
    const songs = (d && d.songs) || [];
    for (const s of songs) {
      const artists = (s.artists || s.ar || []).map((a) => a.name).filter(Boolean).join('/');
      if (s.name) out.push(artists ? `${s.name} - ${artists}` : s.name);
    }
  }
  return { id, name: pl.name || '网易云歌单', lines: out };
}

module.exports = { parsePlaylistId, getPlaylistSongs };
