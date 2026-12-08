// Lightweight Romaji-to-Hiragana converter for manual typing without Japanese IME
(function (global) {
  const ROMAJI_MAP = {
    // 3-char & special
    ltsu: 'っ', xtsu: 'っ',
    kya: 'きゃ', kyu: 'きゅ', kyo: 'きょ',
    gya: 'ぎゃ', gyu: 'ぎゅ', gyo: 'ぎょ',
    sha: 'しゃ', shi: 'し', shu: 'しゅ', sho: 'しょ',
    sya: 'しゃ', syu: 'しゅ', syo: 'しょ',
    ja: 'じゃ', ji: 'じ', ju: 'じゅ', jo: 'じょ',
    jya: 'じゃ', jyu: 'じゅ', jyo: 'じょ',
    zya: 'じゃ', zyu: 'じゅ', zyo: 'じょ',
    cha: 'ちゃ', chi: 'ち', chu: 'ちゅ', cho: 'ちょ',
    tya: 'ちゃ', tyu: 'ちゅ', tyo: 'ちょ',
    cya: 'ちゃ', cyu: 'ちゅ', cyo: 'ちょ',
    tsu: 'つ',
    nya: 'にゃ', nyu: 'にゅ', nyo: 'にょ',
    hya: 'ひゃ', hyu: 'ひゅ', hyo: 'ひょ',
    bya: 'びゃ', byu: 'びゅ', byo: 'びょ',
    pya: 'ぴゃ', pyu: 'ぴゅ', pyo: 'ぴょ',
    mya: 'みゃ', myu: 'みゅ', myo: 'みょ',
    rya: 'りゃ', ryu: 'りゅ', ryo: 'りょ',
    fa: 'ふぁ', fi: 'ふぃ', fu: 'ふ', fe: 'ふぇ', fo: 'ふぉ',
    // 2-char
    ka: 'か', ki: 'き', ku: 'く', ke: 'け', ko: 'こ',
    ga: 'が', gi: 'ぎ', gu: 'ぐ', ge: 'げ', go: 'ご',
    sa: 'さ', si: 'し', su: 'す', se: 'せ', so: 'そ',
    za: 'ざ', zi: 'じ', zu: 'ず', ze: 'ぜ', zo: 'ぞ',
    ta: 'た', ti: 'ち', tu: 'つ', te: 'て', to: 'と',
    da: 'だ', di: 'ぢ', du: 'づ', de: 'で', do: 'ど',
    na: 'な', ni: 'に', nu: 'ぬ', ne: 'ね', no: 'の',
    ha: 'は', hi: 'ひ', hu: 'ふ', he: 'へ', ho: 'ほ',
    ba: 'ば', bi: 'び', bu: 'ぶ', be: 'べ', bo: 'ぼ',
    pa: 'ぱ', pi: 'ぴ', pu: 'ぷ', pe: 'ぺ', po: 'ぽ',
    ma: 'ま', mi: 'み', mu: 'む', me: 'め', mo: 'も',
    ya: 'や', yu: 'ゆ', yo: 'よ',
    ra: 'ら', ri: 'り', ru: 'る', re: 'れ', ro: 'ろ',
    wa: 'わ', wi: 'ゐ', we: 'ゑ', wo: 'を',
    nn: 'ん', "n'": 'ん',
    la: 'ぁ', li: 'ぃ', lu: 'ぅ', le: 'ぇ', lo: 'ぉ',
    xa: 'ぁ', xi: 'ぃ', xu: 'ぅ', xe: 'ぇ', xo: 'ぉ',
    lya: 'ゃ', lyu: 'ゅ', lyo: 'ょ',
    xya: 'ゃ', xyu: 'ゅ', xyo: 'ょ',
    // 1-char vowels
    a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お',
    '-': 'ー'
  };

  const VOWELS = new Set(['a', 'i', 'u', 'e', 'o', 'y']);

  function romajiToHiragana(input, flushN = false) {
    const str = String(input || '').toLowerCase();
    let out = '';
    let i = 0;

    while (i < str.length) {
      const ch = str[i];

      // Handle 'n' followed by consonant or end-of-string (if flushN)
      if (ch === 'n') {
        const next = str[i + 1];
        if (!next) {
          out += flushN ? 'ん' : 'n';
          i += 1;
          continue;
        }
        if (next === 'n' || next === "'") {
          out += 'ん';
          i += 2;
          continue;
        }
        if (!VOWELS.has(next)) {
          out += 'ん';
          i += 1;
          continue;
        }
      }

      // Handle double consonant -> small tsu (っ), e.g., kka -> っか, tta -> った
      if (
        i + 1 < str.length &&
        ch === str[i + 1] &&
        ch >= 'a' &&
        ch <= 'z' &&
        !VOWELS.has(ch) &&
        ch !== 'n'
      ) {
        out += 'っ';
        i += 1;
        continue;
      }

      // Try 4, 3, 2, 1 char matches
      let matched = false;
      for (const len of [4, 3, 2, 1]) {
        const sub = str.slice(i, i + len);
        if (sub.length === len && ROMAJI_MAP[sub]) {
          out += ROMAJI_MAP[sub];
          i += len;
          matched = true;
          break;
        }
      }

      if (!matched) {
        out += str[i];
        i += 1;
      }
    }

    return out;
  }

  global.romajiToHiragana = romajiToHiragana;
})(window);
