/**
 * MaiMemo OpenAPI v1 client + 1d/3d/7d/30d word consolidation + add_words support.
 */

import { httpRequest } from './api.js';
import { isoToBeijingDate, saveState, shiftDateStr, todayBeijingStr } from './store.js';

const MAIMEMO_BASE = 'https://open.maimemo.com/open';
const WINDOW_DAYS = { '1d': 1, '3d': 3, '7d': 7, '30d': 30 };
const DIFFICULT_RESPONSES = new Set(['VAGUE', 'FORGET']);

async function callMaiMemo(token, method, path, body = null, query = null) {
  if (!token || !token.trim()) {
    throw new Error('请先在设置中填写墨墨 API Token');
  }
  let url = `${MAIMEMO_BASE}${path}`;
  if (query && typeof query === 'object') {
    const qs = new URLSearchParams(query).toString();
    if (qs) url += `?${qs}`;
  }
  const res = await httpRequest({
    url,
    method,
    headers: {
      Authorization: `Bearer ${token.trim()}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body,
  });

  if (res.status === 401) throw new Error('墨墨 Token 无效或已过期 (401)');
  if (res.status === 429) throw new Error('触发墨墨 API 限流 (429)，请稍后再试');
  if (!res.ok) throw new Error(`墨墨 API 请求失败 (${res.status}): ${res.text.slice(0, 180)}`);

  const json = JSON.parse(res.text);
  if (json.success === false) {
    throw new Error(`墨墨返回错误: ${JSON.stringify(json.errors || [])}`);
  }
  return json.data || {};
}

export async function testMaiMemoConnection(token) {
  const data = await callMaiMemo(token, 'POST', '/api/v1/memo/study/get_study_progress', {});
  return data.progress || { finished: 0, total: 0, study_time: 0 };
}

export async function getVocabularyBySpelling(token, spelling) {
  const data = await callMaiMemo(token, 'GET', '/api/v1/memo/vocabulary', null, {
    spelling: spelling.trim(),
  });
  return data.voc || null;
}

export async function addWordToMaiMemo(token, spelling, advance = false) {
  const voc = await getVocabularyBySpelling(token, spelling);
  if (!voc || !voc.id) {
    throw new Error(`墨墨词库未找到单词 "${spelling}"`);
  }
  const data = await callMaiMemo(token, 'POST', '/api/v1/memo/study/add_words', {
    words: [{ id: voc.id }],
    advance,
  });
  return { voc, addedCount: Number(data.added_count || 0) };
}

export async function syncMaiMemoData(state) {
  const token = state.settings.maimemoToken;
  const progressData = await callMaiMemo(
    token,
    'POST',
    '/api/v1/memo/study/get_study_progress',
    {}
  );
  const progress = progressData.progress || { finished: 0, total: 0, study_time: 0 };

  const todayData = await callMaiMemo(
    token,
    'POST',
    '/api/v1/memo/study/get_today_items',
    { limit: 1000 }
  );
  const todayItems = todayData.today_items || [];

  const countData = await callMaiMemo(
    token,
    'POST',
    '/api/v1/memo/study/query_study_records',
    { as_count: true }
  );
  const totalCount = Number(countData.count || 0);

  const allRecords = [];
  const seen = new Set();
  let cursorStart = null;
  for (let page = 0; page < 10; page += 1) {
    const reqBody = { limit: 1000 };
    if (cursorStart) {
      reqBody.next_study_date = { start: cursorStart };
    }
    const recData = await callMaiMemo(
      token,
      'POST',
      '/api/v1/memo/study/query_study_records',
      reqBody
    );
    const batch = recData.records || [];
    if (!batch.length) break;

    let added = 0;
    for (const r of batch) {
      if (r.voc_id && !seen.has(r.voc_id)) {
        seen.add(r.voc_id);
        allRecords.push(r);
        added += 1;
      }
    }
    if (batch.length < 1000 || allRecords.length >= totalCount || added === 0) {
      break;
    }
    const lastNext = batch[batch.length - 1].next_study_date;
    if (!lastNext || lastNext === cursorStart) break;
    cursorStart = lastNext;
  }

  const todayStr = todayBeijingStr();
  state.dailyLogs[todayStr] = todayItems.map((item) => ({
    voc_id: item.voc_id,
    voc_spelling: item.voc_spelling,
    order: item.order || 0,
    first_response: item.first_response || '',
    is_new: Boolean(item.is_new),
    is_finished: Boolean(item.is_finished),
  }));

  for (const r of allRecords) {
    state.studyRecords[r.voc_id] = {
      voc_id: r.voc_id,
      voc_spelling: r.voc_spelling,
      first_study_date_bj: isoToBeijingDate(r.first_study_date),
      last_study_date_bj: isoToBeijingDate(r.last_study_date),
      last_response: r.last_response || '',
      study_count: Number(r.study_count || 0),
      tags: Array.isArray(r.tags) ? r.tags : [],
    };
  }

  state.syncMeta = {
    lastSyncAt: new Date().toISOString(),
    progressFinished: Number(progress.finished || 0),
    progressTotal: Number(progress.total || 0),
    studyTimeMs: Number(progress.study_time || 0),
    totalRecordsCount: totalCount,
  };

  await saveState(state);
  return { todayStr, progress, todayItemsCount: todayItems.length, totalCount };
}

export function mergeBackgroundSnapshots(state, bgSnapshots) {
  if (!bgSnapshots || typeof bgSnapshots !== 'object') return false;
  let changed = false;
  for (const [dateStr, snap] of Object.entries(bgSnapshots)) {
    if (!snap || !Array.isArray(snap.today_items)) continue;
    state.dailyLogs[dateStr] = snap.today_items.map((item) => ({
      voc_id: item.voc_id,
      voc_spelling: item.voc_spelling,
      order: item.order || 0,
      first_response: item.first_response || '',
      is_new: Boolean(item.is_new),
      is_finished: Boolean(item.is_finished),
    }));
    changed = true;
  }
  return changed;
}

export function getWindowBounds(windowMode = '1d') {
  const days = WINDOW_DAYS[windowMode] || 1;
  const endDate = todayBeijingStr();
  const startDate = shiftDateStr(endDate, -(days - 1));
  return { startDate, endDate, days };
}

export function getRecentDailyCounts(state, days = 7) {
  const endDate = todayBeijingStr();
  const out = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = shiftDateStr(endDate, -i);
    const words = new Set();
    const daily = state.dailyLogs[d] || [];
    for (const item of daily) {
      if (item.is_finished) words.add((item.voc_spelling || '').toLowerCase());
    }
    for (const rec of Object.values(state.studyRecords || {})) {
      if (rec.last_study_date_bj === d) {
        words.add((rec.voc_spelling || '').toLowerCase());
      }
    }
    out.push({ date: d, label: d.slice(5), count: words.size });
  }
  return out;
}

export function buildArticleEncounterCounts(articles) {
  const counts = new Map();
  for (const art of articles || []) {
    for (const w of art.used_words || []) {
      const key = String(w).toLowerCase();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  return counts;
}

export function getConsolidatedWords(state, windowMode = '1d', filterMode = 'finished') {
  const { startDate, endDate } = getWindowBounds(windowMode);
  const merged = new Map();
  const encounterCounts = buildArticleEncounterCounts(state.articles);
  const wrongWords = state.wrongWords || {};
  const ignoredWords = state.ignoredWords || {};

  for (const [dateStr, items] of Object.entries(state.dailyLogs || {})) {
    if (dateStr < startDate || dateStr > endDate) continue;
    for (const item of items) {
      const sp = (item.voc_spelling || '').trim();
      if (!sp) continue;
      const key = sp.toLowerCase();
      if (!merged.has(key)) {
        merged.set(key, {
          voc_id: item.voc_id,
          spelling: sp,
          is_new: false,
          is_finished: false,
          first_response: '',
          last_response: '',
          study_count: 0,
          tags: [],
          study_dates: new Set(),
          order: item.order || 9999,
          last_study_date: dateStr,
        });
      }
      const entry = merged.get(key);
      entry.study_dates.add(dateStr);
      entry.is_new = entry.is_new || Boolean(item.is_new);
      entry.is_finished = entry.is_finished || Boolean(item.is_finished);
      if (item.first_response && !entry.first_response) {
        entry.first_response = item.first_response;
      }
      if (dateStr >= entry.last_study_date) {
        entry.last_study_date = dateStr;
      }
    }
  }

  for (const rec of Object.values(state.studyRecords || {})) {
    const sp = (rec.voc_spelling || '').trim();
    if (!sp) continue;
    const inLast = rec.last_study_date_bj && rec.last_study_date_bj >= startDate && rec.last_study_date_bj <= endDate;
    const inFirst = rec.first_study_date_bj && rec.first_study_date_bj >= startDate && rec.first_study_date_bj <= endDate;
    if (!inLast && !inFirst) continue;

    const key = sp.toLowerCase();
    const recDate = rec.last_study_date_bj || rec.first_study_date_bj || '';
    if (!merged.has(key)) {
      merged.set(key, {
        voc_id: rec.voc_id,
        spelling: sp,
        is_new: false,
        is_finished: true,
        first_response: '',
        last_response: rec.last_response || '',
        study_count: rec.study_count || 0,
        tags: [...(rec.tags || [])],
        study_dates: new Set(),
        order: 9999,
        last_study_date: recDate,
      });
    }
    const entry = merged.get(key);
    if (inLast) {
      entry.study_dates.add(rec.last_study_date_bj);
      entry.is_finished = true;
    }
    if (inFirst) {
      entry.study_dates.add(rec.first_study_date_bj);
      if (rec.first_study_date_bj === rec.last_study_date_bj) {
        entry.is_new = true;
      }
    }
    if (rec.last_response) entry.last_response = rec.last_response;
    entry.study_count = Math.max(entry.study_count, rec.study_count || 0);
    if (rec.tags && rec.tags.length) {
      entry.tags = Array.from(new Set([...entry.tags, ...rec.tags]));
    }
    if (recDate > entry.last_study_date) {
      entry.last_study_date = recDate;
    }
  }

  const all = Array.from(merged.values()).map((entry) => {
    const resp = entry.last_response || entry.first_response;
    const isDifficult =
      entry.tags.includes('STICKING') ||
      DIFFICULT_RESPONSES.has(entry.first_response) ||
      DIFFICULT_RESPONSES.has(entry.last_response);
    const encountered = encounterCounts.get(entry.spelling.toLowerCase()) || 0;
    const wrongCount = Number(wrongWords[entry.spelling.toLowerCase()] || 0);
    const isIgnored = Boolean(ignoredWords[entry.spelling.toLowerCase()]);

    let priority = 0;
    if (wrongCount > 0) priority += 40;
    if (entry.tags.includes('STICKING')) priority += 50;
    if (DIFFICULT_RESPONSES.has(resp)) priority += 35;
    if (entry.is_new) priority += 20;
    if (entry.is_finished) priority += 10;
    if (encountered === 0) priority += 15; // Boost words not yet practiced in articles
    priority += Math.min(entry.study_dates.size * 5, 15);

    return {
      ...entry,
      study_dates: Array.from(entry.study_dates).sort().reverse(),
      is_difficult: isDifficult,
      encounter_count: encountered,
      wrong_count: wrongCount,
      is_ignored: isIgnored,
      priority,
    };
  });

  all.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    if (b.last_study_date !== a.last_study_date) {
      return b.last_study_date.localeCompare(a.last_study_date);
    }
    if (a.order !== b.order) return a.order - b.order;
    return a.spelling.localeCompare(b.spelling);
  });

  const active = all.filter((w) => !w.is_ignored);
  const ignoredList = all.filter((w) => w.is_ignored);

  const stats = {
    all: active.length,
    finished: active.filter((w) => w.is_finished).length,
    new: active.filter((w) => w.is_new).length,
    difficult: active.filter((w) => w.is_difficult).length,
    unpracticed: active.filter((w) => w.encounter_count === 0).length,
    wrong: active.filter((w) => w.wrong_count > 0).length,
    ignored: ignoredList.length,
  };

  let filtered = active;
  if (filterMode === 'ignored') filtered = ignoredList;
  else if (filterMode === 'finished') filtered = active.filter((w) => w.is_finished);
  else if (filterMode === 'new') filtered = active.filter((w) => w.is_new);
  else if (filterMode === 'difficult') filtered = active.filter((w) => w.is_difficult);
  else if (filterMode === 'unpracticed') filtered = active.filter((w) => w.encounter_count === 0);
  else if (filterMode === 'wrong') filtered = active.filter((w) => w.wrong_count > 0);

  return { startDate, endDate, stats, words: filtered };
}

export function buildWordVariants(word) {
  const w = word.trim().toLowerCase();
  const variants = new Set([w]);
  if (!w || w.includes(' ')) return Array.from(variants);

  variants.add(`${w}s`);
  variants.add(`${w}es`);
  variants.add(`${w}ed`);
  variants.add(`${w}d`);
  variants.add(`${w}ing`);
  variants.add(`${w}ly`);
  variants.add(`${w}er`);
  variants.add(`${w}est`);

  if (w.endsWith('e') && w.length > 2) {
    const stem = w.slice(0, -1);
    variants.add(`${stem}ing`);
    variants.add(`${stem}ed`);
    variants.add(`${stem}er`);
    variants.add(`${stem}est`);
  }
  if (w.endsWith('y') && w.length > 2) {
    const stem = w.slice(0, -1);
    variants.add(`${stem}ies`);
    variants.add(`${stem}ied`);
    variants.add(`${stem}ily`);
    variants.add(`${stem}ier`);
    variants.add(`${stem}iest`);
  }
  return Array.from(variants);
}

export function analyzeWordCoverage(paragraphs, targetWords, wordGlosses = {}) {
  const fullText = (paragraphs || []).join('\n').toLowerCase();
  const used = [];
  const missed = [];

  for (const word of targetWords) {
    const variants = buildWordVariants(word);
    const glossForm = wordGlosses?.[word]?.form_used || wordGlosses?.[word.toLowerCase()]?.form_used;
    if (glossForm) variants.push(String(glossForm).toLowerCase());

    let found = false;
    for (const v of variants) {
      const escaped = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`\\b${escaped}\\b`, 'i');
      if (re.test(fullText)) {
        found = true;
        break;
      }
    }
    if (found) used.push(word);
    else missed.push(word);
  }
  return { used, missed };
}
