/**
 * Offline CET-4 / CET-6 / GaoKao / KaoYan / IELTS / TOEFL / GRE / Oxford local dictionary loader + stemmer.
 * Loaded lazily from ./data/dict.json (bundled inside APK assets).
 * Entry format:
 *   - v2.5 (6 items): [usphone, ukphone, meaning_cn, usage, forms, tags]
 *   - legacy (3 items): [phonetic, meaning_cn, usage]
 */

let dictPromise = null;
let dictMap = null;

const IRREGULAR_MAP = {
  am: 'be', is: 'be', are: 'be', was: 'be', were: 'be', been: 'be', being: 'be',
  has: 'have', had: 'have', having: 'have',
  does: 'do', did: 'do', done: 'do', doing: 'do',
  went: 'go', gone: 'go', goes: 'go',
  came: 'come', comes: 'come', coming: 'come',
  made: 'make', makes: 'make', making: 'make',
  took: 'take', taken: 'take', takes: 'take', taking: 'take',
  gave: 'give', given: 'give', gives: 'give', giving: 'give',
  saw: 'see', seen: 'see', sees: 'see', seeing: 'see',
  knew: 'know', known: 'know', knows: 'know',
  thought: 'think', thinks: 'think',
  told: 'tell', tells: 'tell',
  found: 'find', finds: 'find',
  felt: 'feel', feels: 'feel',
  became: 'become', becomes: 'become',
  left: 'leave', leaves: 'leave',
  meant: 'mean', means: 'mean',
  kept: 'keep', keeps: 'keep',
  began: 'begin', begun: 'begin',
  wrote: 'write', written: 'write', writes: 'write',
  held: 'hold', holds: 'hold',
  brought: 'bring', brings: 'bring',
  stood: 'stand', stands: 'stand',
  lost: 'lose', loses: 'lose',
  paid: 'pay', pays: 'pay',
  met: 'meet', meets: 'meet',
  ran: 'run', runs: 'run', running: 'run',
  sat: 'sit', sits: 'sit', sitting: 'sit',
  spoke: 'speak', spoken: 'speak',
  grew: 'grow', grown: 'grow',
  led: 'lead', leads: 'lead',
  understood: 'understand',
  drew: 'draw', drawn: 'draw',
  broke: 'break', broken: 'break',
  spent: 'spend', spends: 'spend',
  built: 'build', builds: 'build',
  sent: 'send', sends: 'send',
  fell: 'fall', fallen: 'fall',
  drove: 'drive', driven: 'drive',
  bought: 'buy', buys: 'buy',
  wore: 'wear', worn: 'wear',
  chose: 'choose', chosen: 'choose',
  children: 'child', men: 'man', women: 'woman', people: 'person',
  teeth: 'tooth', feet: 'foot', mice: 'mouse',
  better: 'good', best: 'good', worse: 'bad', worst: 'bad',
  more: 'much', most: 'much', less: 'little', least: 'little',
  caught: 'catch', taught: 'teach', fought: 'fight', sought: 'seek',
  laid: 'lay', slid: 'slide', struck: 'strike', stuck: 'stick',
  rode: 'ride', ridden: 'ride', rose: 'rise', risen: 'rise',
  froze: 'freeze', frozen: 'freeze', stole: 'steal', stolen: 'steal',
  swam: 'swim', swum: 'swim', sang: 'sing', sung: 'sing',
  rang: 'ring', rung: 'ring', drank: 'drink', drunk: 'drink',
  shook: 'shake', shaken: 'shake', woke: 'wake', woken: 'wake',
  forgave: 'forgive', forgiven: 'forgive', forgot: 'forget', forgotten: 'forget',
  hid: 'hide', hidden: 'hide', bit: 'bite', bitten: 'bite',
  blew: 'blow', blown: 'blow', flew: 'fly', flown: 'fly',
  threw: 'throw', thrown: 'throw', wove: 'weave', woven: 'weave',
  tore: 'tear', torn: 'tear', swore: 'swear', sworn: 'swear',
  bore: 'bear', borne: 'bear', forbade: 'forbid', forbidden: 'forbid',
  bled: 'bleed', fed: 'feed', fled: 'flee', sped: 'speed',
  wept: 'weep', swept: 'sweep', slept: 'sleep', knelt: 'kneel',
  dealt: 'deal', learnt: 'learn', burnt: 'burn', dreamt: 'dream',
  geese: 'goose', leaves: 'leaf', lives: 'life', knives: 'knife',
  wives: 'wife', halves: 'half', shelves: 'shelf', thieves: 'thief',
  criteria: 'criterion', phenomena: 'phenomenon', analyses: 'analysis',
  bases: 'basis', crises: 'crisis', theses: 'thesis',
};

export function setLocalDictData(data) {
  dictMap = data || {};
  dictPromise = Promise.resolve(dictMap);
}

export async function loadLocalDict() {
  if (dictMap) return dictMap;
  if (!dictPromise) {
    dictPromise = fetch('./data/dict.json')
      .then((res) => (res.ok ? res.json() : {}))
      .then((json) => {
        dictMap = json || {};
        return dictMap;
      })
      .catch(() => {
        dictMap = {};
        return dictMap;
      });
  }
  return dictPromise;
}

function wrapPh(raw) {
  const s = String(raw || '').trim().replace(/^\/+|\/+$/g, '').replace(/^\[+|\]+$/g, '');
  return s ? `[${s}]` : '';
}

function formatEntry(matchedKey, arr) {
  if (!Array.isArray(arr)) return null;
  if (arr.length >= 6) {
    const us = wrapPh(arr[0]);
    const uk = wrapPh(arr[1]);
    return {
      headword: matchedKey,
      phonetic: us || uk,
      usphone: us || uk,
      ukphone: uk || us,
      meaning_cn: arr[2] || '',
      usage: arr[3] || '',
      forms: arr[4] || '',
      tags: arr[5] || '',
    };
  }
  const ph = wrapPh(arr[0]);
  return {
    headword: matchedKey,
    phonetic: ph,
    usphone: ph,
    ukphone: ph,
    meaning_cn: arr[1] || '',
    usage: arr[2] || '',
    forms: '',
    tags: '',
  };
}

const POS_ZH_MAP = {
  n: '名',
  v: '动',
  vt: '动',
  vi: '动',
  'v./n.': '动/名',
  'n./v.': '名/动',
  adj: '形',
  adv: '副',
  prep: '介',
  conj: '连',
  pron: '代',
  num: '数',
  art: '冠',
  int: '感',
  aux: '助',
};

const CIRCLED_NUMS = ['①', '②', '③', '④', '⑤', '⑥'];

export function parsePosMeanings(meaningStr) {
  const raw = String(meaningStr || '').trim();
  if (!raw) return [];
  const chunks = raw
    .split(/\s*(?=(?:[a-zA-Z]{1,4}\.\/[a-zA-Z]{1,4}\.|(?:vt|vi|adj|adv|prep|conj|pron|num|art|int|aux|n|v)\.)\s*)/)
    .map((c) => c.trim().replace(/^[;；\s]+|[;；\s]+$/g, ''))
    .filter(Boolean);

  const rows = [];
  for (const chunk of chunks) {
    const m = chunk.match(/^([a-zA-Z]{1,4}\.(?:\/[a-zA-Z]{1,4}\.)?)\s*(.+)$/);
    let posBadge = '释义';
    let body = chunk;
    if (m) {
      const posKey = m[1].toLowerCase().replace(/\.$/, '');
      posBadge = POS_ZH_MAP[m[1].toLowerCase()] || POS_ZH_MAP[posKey] || m[1];
      body = m[2].trim();
    }
    const senses = body
      .split(/[;；]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 4);
    const formatted =
      senses.length > 1
        ? senses.map((s, idx) => `${CIRCLED_NUMS[idx] || `${idx + 1}.`}${s}`).join('  ')
        : senses[0] || body;
    rows.push({ posBadge, text: formatted });
  }
  return rows;
}

const DERIV_SUFFIXES = [
  'ingly', 'edly', 'ability', 'ibility', 'ation', 'ition', 'ness', 'ment', 'tion', 'sion',
  'able', 'ible', 'less', 'fully', 'ing', 'ily', 'ous', 'ive', 'ize', 'ise', 'ful',
  'ed', 'ly', 'er', 'est', 'al', 'ic', 'ty', 'y', 's',
];

function extractBaseStem(word) {
  let w = String(word || '').toLowerCase().trim();
  for (const suf of DERIV_SUFFIXES) {
    if (w.endsWith(suf) && w.length - suf.length >= 3) {
      return w.slice(0, -suf.length);
    }
  }
  return w;
}

export async function findRelatedWords(word, limit = 6) {
  const dict = await loadLocalDict();
  const target = String(word || '').toLowerCase().trim();
  if (!target || target.length < 3) return [];

  const stem = extractBaseStem(target);
  const rootPrefix = stem.length >= 4 ? stem : (dict[stem] ? stem : target.slice(0, Math.min(4, target.length)));
  if (rootPrefix.length < 3) return [];

  const related = [];
  for (const [k, arr] of Object.entries(dict)) {
    if (!k.startsWith(rootPrefix)) continue;
    // Keep genuine word-family derivations (avoid unrelated longer prefixes unless exact root word exists)
    const tail = k.slice(rootPrefix.length);
    if (tail && tail.length > 7) continue;
    if (tail && !/^(e|es|s|ed|ing|er|est|ly|ily|y|ty|ity|ness|ment|tion|sion|able|ible|ful|less|ous|ive|ic|al|ize|ise|ance|ence|ant|ent|ry|ory|ary)?$/.test(tail) && k !== target && k !== stem) {
      continue;
    }
    const info = formatEntry(k, arr);
    if (info) related.push(info);
  }

  related.sort((a, b) => a.headword.length - b.headword.length || a.headword.localeCompare(b.headword));
  return related.slice(0, limit);
}

function candidateStems(w) {
  const candidates = [w];
  if (IRREGULAR_MAP[w]) candidates.push(IRREGULAR_MAP[w]);

  if (w.endsWith('ies') && w.length > 4) candidates.push(`${w.slice(0, -3)}y`);
  if (w.endsWith('ied') && w.length > 4) candidates.push(`${w.slice(0, -3)}y`);
  if (w.endsWith('ily') && w.length > 4) candidates.push(`${w.slice(0, -3)}y`);
  if (w.endsWith('ier') && w.length > 4) candidates.push(`${w.slice(0, -3)}y`);
  if (w.endsWith('iest') && w.length > 5) candidates.push(`${w.slice(0, -4)}y`);

  if (w.endsWith('es') && w.length > 3) {
    candidates.push(w.slice(0, -2));
    candidates.push(w.slice(0, -1));
  }
  if (w.endsWith('s') && w.length > 2) candidates.push(w.slice(0, -1));

  if (w.endsWith('ing') && w.length > 4) {
    const stem = w.slice(0, -3);
    candidates.push(stem);
    candidates.push(`${stem}e`);
    if (stem.length >= 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
      candidates.push(stem.slice(0, -1));
    }
  }
  if (w.endsWith('ed') && w.length > 3) {
    const stem = w.slice(0, -2);
    candidates.push(stem);
    candidates.push(`${stem}e`);
    candidates.push(w.slice(0, -1));
    if (stem.length >= 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
      candidates.push(stem.slice(0, -1));
    }
  }
  if (w.endsWith('ly') && w.length > 3) {
    const stem = w.slice(0, -2);
    candidates.push(stem);
    candidates.push(`${stem}e`);
    if (w.endsWith('ally')) candidates.push(w.slice(0, -2));
  }
  if (w.endsWith('er') && w.length > 3) {
    candidates.push(w.slice(0, -2));
    candidates.push(w.slice(0, -1));
  }
  if (w.endsWith('est') && w.length > 4) {
    candidates.push(w.slice(0, -3));
    candidates.push(w.slice(0, -2));
  }
  return candidates;
}

export async function lookupLocalWord(word) {
  const w = String(word || '').trim().toLowerCase();
  if (!w) return null;
  const dict = await loadLocalDict();
  for (const cand of candidateStems(w)) {
    if (dict[cand]) {
      return formatEntry(cand, dict[cand]);
    }
  }
  return null;
}

export async function getLocalDictSize() {
  const dict = await loadLocalDict();
  return Object.keys(dict).length;
}

export async function searchLocalDict(query, limit = 40) {
  const q = String(query || '').trim().toLowerCase();
  const dict = await loadLocalDict();
  const entries = Object.entries(dict);
  if (!q) {
    return entries.slice(0, limit).map(([k, arr]) => formatEntry(k, arr));
  }

  const seen = new Set();
  const exactBucket = [];
  const prefixBucket = [];
  const containsBucket = [];
  const cnBucket = [];

  // Stem/exact match first
  for (const cand of candidateStems(q)) {
    if (dict[cand] && !seen.has(cand)) {
      seen.add(cand);
      exactBucket.push(formatEntry(cand, dict[cand]));
    }
  }

  const isAscii = /^[a-z\s'-]+$/.test(q);
  for (const [k, arr] of entries) {
    if (seen.has(k)) continue;
    if (isAscii) {
      if (k.startsWith(q)) {
        prefixBucket.push([k, arr]);
      } else if (k.includes(q) && containsBucket.length < limit) {
        containsBucket.push([k, arr]);
      }
    } else {
      const m = ((arr.length >= 6 ? arr[2] : arr[1]) || '').toLowerCase();
      const u = ((arr.length >= 6 ? arr[3] : arr[2]) || '').toLowerCase();
      if (m.includes(q) || u.includes(q)) {
        cnBucket.push([k, arr]);
        if (cnBucket.length >= limit) break;
      }
    }
  }

  prefixBucket.sort((a, b) => a[0].length - b[0].length || a[0].localeCompare(b[0]));
  containsBucket.sort((a, b) => a[0].length - b[0].length || a[0].localeCompare(b[0]));

  const combined = [...exactBucket];
  for (const [k, arr] of prefixBucket) {
    if (combined.length >= limit) break;
    combined.push(formatEntry(k, arr));
  }
  for (const [k, arr] of containsBucket) {
    if (combined.length >= limit) break;
    combined.push(formatEntry(k, arr));
  }
  for (const [k, arr] of cnBucket) {
    if (combined.length >= limit) break;
    combined.push(formatEntry(k, arr));
  }
  return combined;
}

export async function getDictTagsSummary() {
  const dict = await loadLocalDict();
  const counts = {};
  for (const arr of Object.values(dict)) {
    const tagStr = arr.length >= 6 ? arr[5] || '' : '';
    if (!tagStr) continue;
    for (const t of tagStr.split('/')) {
      if (t) counts[t] = (counts[t] || 0) + 1;
    }
  }
  return counts;
}

export async function sampleWordsByTag(tag, count = 35, ignoredWords = {}) {
  const dict = await loadLocalDict();
  const pool = [];
  for (const [k, arr] of Object.entries(dict)) {
    if (ignoredWords && ignoredWords[k]) continue;
    const tagStr = arr.length >= 6 ? arr[5] || '' : '';
    const m = (arr.length >= 6 ? arr[2] : arr[1]) || '';
    if (!m) continue;
    if (!tag || tag === '全部词库' || tagStr.split('/').includes(tag)) {
      pool.push(k);
    }
  }
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

export async function getDistractorEntries(excludeWords = new Set(), count = 3) {
  const dict = await loadLocalDict();
  const keys = Object.keys(dict);
  if (!keys.length) return [];
  const picked = [];
  let tries = 0;
  while (picked.length < count && tries < count * 25) {
    tries += 1;
    const k = keys[Math.floor(Math.random() * keys.length)];
    if (excludeWords.has(k) || picked.some((x) => x.headword === k)) continue;
    const info = formatEntry(k, dict[k]);
    if (info && info.meaning_cn) picked.push(info);
  }
  return picked;
}

const BASIC_STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her', 'was',
  'one', 'our', 'out', 'day', 'get', 'has', 'him', 'his', 'how', 'man', 'new', 'now',
  'old', 'see', 'two', 'way', 'who', 'boy', 'did', 'its', 'let', 'put', 'say', 'she',
  'too', 'use', 'that', 'with', 'have', 'this', 'will', 'your', 'from', 'they', 'know',
  'want', 'been', 'good', 'much', 'some', 'time', 'very', 'when', 'come', 'here', 'just',
  'like', 'long', 'make', 'many', 'more', 'only', 'over', 'such', 'take', 'than', 'them',
  'well', 'were', 'what', 'into', 'also', 'back', 'even', 'give', 'most', 'only', 'then',
  'there', 'these', 'think', 'those', 'about', 'after', 'again', 'could', 'every', 'first',
  'found', 'great', 'house', 'large', 'other', 'place', 'right', 'small', 'sound', 'still',
  'study', 'their', 'thing', 'three', 'under', 'water', 'where', 'which', 'world', 'would',
  'write', 'years', 'being', 'between', 'should', 'because', 'through',
]);

export async function filterCandidateVocab(items, ignoredWords = {}) {
  const seen = new Set();
  const out = [];
  for (const item of items || []) {
    const rawWord = typeof item === 'string' ? item : item?.word || '';
    const cleaned = String(rawWord).trim().replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '');
    const lower = cleaned.toLowerCase();
    if (!lower || lower.length < 3 || !/^[a-z][a-z\s'-]*$/.test(lower)) continue;
    if (BASIC_STOP_WORDS.has(lower) || (ignoredWords && ignoredWords[lower]) || seen.has(lower)) continue;

    const local = await lookupLocalWord(lower);
    const key = local?.headword || lower;
    if ((ignoredWords && ignoredWords[key]) || seen.has(key)) continue;
    seen.add(key);

    out.push({
      word: key,
      surface: cleaned,
      phonetic: local?.phonetic || '',
      meaning_cn: local?.meaning_cn || (typeof item === 'object' ? item?.meaning_cn || '' : ''),
    });
  }
  return out;
}

export function buildDictationItems(paragraphs = [], translations = [], targetWords = [], limit = 8) {
  const targets = (targetWords || []).map((w) => String(w).trim()).filter((w) => w.length >= 3);
  if (!paragraphs.length || !targets.length) return [];
  const items = [];
  const usedTargets = new Set();

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx += 1) {
    const pText = String(paragraphs[pIdx] || '');
    const sentences = pText.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length >= 25);
    const paraCn = translations?.[pIdx] || '';

    for (const sent of sentences) {
      for (const t of targets) {
        const tl = t.toLowerCase();
        if (usedTargets.has(tl)) continue;
        const esc = tl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`\\b(${esc}[a-z']*)\\b`, 'i');
        const m = sent.match(re);
        if (m) {
          usedTargets.add(tl);
          const surface = m[1];
          const maskedEn = sent.replace(re, '______');
          items.push({
            sentenceEn: sent.trim(),
            maskedEn,
            answerWord: surface,
            targetBase: t,
            hintCn: paraCn,
          });
          break;
        }
      }
      if (items.length >= limit) return items;
    }
  }
  return items;
}

export function buildPrintableDictationSheet(wordsList = [], entriesMap = {}, withAnswers = true) {
  const dateStr = new Date().toISOString().slice(0, 10);
  const lines = [`# 墨墨词文通 · 单词默写单 (${dateStr})`, `共 ${wordsList.length} 词`, ''];
  const ansLines = ['', '---', '## 参考答案'];
  wordsList.forEach((w, idx) => {
    const key = String(w).toLowerCase();
    const info = entriesMap[key];
    const ph = info?.phonetic ? ` ${info.phonetic}` : '';
    const cn = info?.meaning_cn || '（自行补充释义）';
    lines.push(`${idx + 1}. __________________   ${cn}`);
    if (withAnswers) {
      ansLines.push(`${idx + 1}. **${w}**${ph} — ${cn}`);
    }
  });
  return (withAnswers ? lines.concat(ansLines) : lines).join('\n');
}

export async function buildWordListDictationItems(wordsList = [], customGlosses = {}, limit = 8) {
  const cleanWords = [...new Set((wordsList || []).map((w) => String(w).trim()).filter((w) => w.length >= 2))];
  const out = [];
  for (const w of cleanWords.slice(0, limit)) {
    const lower = w.toLowerCase();
    const g = customGlosses?.[lower];
    const local = await lookupLocalWord(w);
    const ex = Array.isArray(g?.examples) ? g.examples.find((x) => x?.en) : null;
    if (ex && new RegExp(`\\b${lower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(ex.en)) {
      const esc = lower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`\\b(${esc}[a-z']*)\\b`, 'i');
      const m = ex.en.match(re);
      out.push({
        sentenceEn: ex.en,
        maskedEn: ex.en.replace(re, '______'),
        answerWord: m ? m[1] : w,
        targetBase: w,
        hintCn: `${g?.meaning_cn || local?.meaning_cn || ''} ｜ ${ex.cn || ''}`.trim(),
        speakTarget: ex.en,
      });
    } else {
      out.push({
        sentenceEn: `${w} — ${local?.phonetic || ''} ${local?.meaning_cn || g?.meaning_cn || ''}`.trim(),
        maskedEn: `🔊 请听单词发音并拼写单词：______`,
        answerWord: w,
        targetBase: w,
        hintCn: local?.meaning_cn || g?.meaning_cn || '点击「🔊 播放原句/发音」收听',
        speakTarget: w,
      });
    }
  }
  return out;
}
