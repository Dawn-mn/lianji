/* 一起看 · 情绪判定（纯本地、零依赖）
 *
 * 为什么放在浏览器：聊天内容不该为了"让猫动一下"就发去第三方。
 * 这里只在本地把一句话压成一个 kind，真正发出去的是 kind，不是原文。
 *
 * 只做判定，不做呈现——呈现方式（气泡上色 / 猫的动作 / 以后的立绘）
 * 全在调用方决定，所以换 UI 不用动这个文件。
 */
(function (root) {
  'use strict';

  // 五类 + neutral（不发表情）。顺序有意义：先看强的，再看弱的。
  const BUCKETS = [
    {
      kind: 'angry',
      words: ['生气', '气死', '烦死', '讨厌', '滚', '别烦', '无语', '受不了', '讨厌死', '烦人', '气人'],
    },
    {
      kind: 'sad',
      words: ['难过', '想哭', '哭了', '委屈', '伤心', '好累', '累死', '疲惫', 'emo', '低落', '丧', '不开心'],
    },
    {
      kind: 'happy',
      words: ['哈哈', '笑死', '好耶', '开心', '太棒', '好棒', '喜欢', '爱你', '哇', '嘿嘿', '好耶！', '快乐'],
    },
    {
      kind: 'surprise',
      words: ['居然', '竟然', '天啊', '卧槽', '啊这', '真的假的', '不会吧', '诶', '咦', '震惊'],
    },
    {
      kind: 'cozy',
      words: ['抱抱', '摸摸', '贴贴', '晚安', '想你', '在吗', '一起', '陪你', '爱你哦', '辛苦', '乖'],
    },
  ];

  // 否定词：出现在关键词前面 3 个字内，就翻面（"不难过" ≠ 难过）
  const NEGATIONS = ['不', '没', '别', '无', '并非', '不是'];

  // 叠词/加强：连打两个字，算"强"（"气死我了！！" 也算强）
  function isHard(text, idx, word) {
    if (/[!！]{2,}|[?？]{2,}/.test(text)) return true;
    const i = text.indexOf(word, idx);
    if (i < 0) return false;
    const after = text.slice(i + word.length, i + word.length + 2);
    if (after && after[0] === after[1]) return true;
    return false;
  }

  function negated(text, idx) {
    const head = text.slice(Math.max(0, idx - 3), idx);
    return NEGATIONS.some((n) => head.includes(n));
  }

  /**
   * @param {string} text 一句话
   * @returns {{kind: string, hard: boolean, hit: string|null}}
   *   kind: 'happy' | 'cozy' | 'sad' | 'angry' | 'surprise' | 'neutral'
   */
  function classify(text) {
    const s = String(text || '').toLowerCase();
    if (!s.trim()) return { kind: 'neutral', hard: false, hit: null };

    // 显式手势：//抱 //拍（不参与情绪判定，直接当动作，交给调用方）
    const gesture = s.match(/\/\/(抱|拍|摸)/);
    if (gesture) {
      return { kind: 'gesture', hard: false, hit: gesture[1], gesture: gesture[1] };
    }

    let best = { kind: 'neutral', hard: false, hit: null };
    let bestLen = 0;
    for (const b of BUCKETS) {
      for (const w of b.words) {
        const idx = s.indexOf(w);
        if (idx < 0) continue;
        if (negated(s, idx)) continue;          // "不难过" 不算难过
        if (w.length < bestLen) continue;       // 长词优先（"不开心" 胜过 "开心"）
        best = { kind: b.kind, hard: isHard(s, idx, w), hit: w };
        bestLen = w.length;
      }
    }
    return best;
  }

  root.LXEmote = { classify, KINDS: ['happy', 'cozy', 'sad', 'angry', 'surprise', 'gesture', 'neutral'] };
})(window);
