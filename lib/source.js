/* 取流层的唯一入口（"可插拔"的那一层）

   为什么单独抽出来：
   这个项目对内容平台的依赖只在"把视频/音频换成一条能播的 URL"这一件事上，
   其它所有逻辑（房间、同步、聊天、歌单、猫）都跟平台无关。
   以后要换源（比如只允许本地文件、或者换个平台），只改这个文件 + 环境变量，
   不用动 server.js 里那一堆业务代码。

   开关：环境变量 ENABLE_BILI_FETCH=0 时，所有 B 站相关接口返回 403，
   实例退化成"只会放你已经有的地址"的播放器。
*/

const bili = require('./bili');

function biliEnabled() {
  const v = String(process.env.ENABLE_BILI_FETCH ?? '1').trim().toLowerCase();
  return !(v === '0' || v === 'false' || v === 'off' || v === 'no');
}

const DISABLED = {
  error: '这个实例没有开启 B 站取流（ENABLE_BILI_FETCH=0）。可以自己部署一份，或在配置里打开。',
  code: 'bili-disabled',
};

module.exports = {
  biliEnabled,
  DISABLED,
  // 直接转发，保持调用方的写法和以前一样
  get parseInput() { return bili.parseInput; },
  get resolveShort() { return bili.resolveShort; },
  get getView() { return bili.getView; },
  get getBangumi() { return bili.getBangumi; },
  get getStream() { return bili.getStream; },
  get getAudioStream() { return bili.getAudioStream; },
  get searchVideos() { return bili.searchVideos; },
  get getFavFolders() { return bili.getFavFolders; },
  get getFavList() { return bili.getFavList; },
  get hasLogin() { return bili.hasLogin; },
  get whoami() { return bili.whoami; },
  get setCookie() { return bili.setCookie; },
  get clearCookie() { return bili.clearCookie; },
  get qrNew() { return bili.qrNew; },
  get qrPoll() { return bili.qrPoll; },
  get QN_NAME() { return bili.QN_NAME; },
};
