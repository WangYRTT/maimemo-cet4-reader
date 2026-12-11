/**
 * Static cloud exam-pack catalog loader, pack normalizer, and local cache merger.
 * Works over AndroidBridge HTTP/HTTPS (no CORS issue) or local dev proxy / bundled samples.
 */

import { httpRequest } from './api.js';
import { analyzeWordCoverage } from './maimemo.js';
import { resolveDefaultCloudUrl, sanitizeEndpointText } from './vault.js';

export function normalizeCloudBaseUrl(rawUrl) {
  let s = String(rawUrl || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s) && !s.startsWith('./') && !s.startsWith('/')) {
    s = `http://${s}`;
  }
  s = s.replace(/\/catalog\.json(?:\?.*)?$/i, '');
  return s.replace(/\/+$/, '');
}

export function resolvePackUrl(baseUrl, packUrl) {
  const target = String(packUrl || '').trim();
  if (!target) throw new Error('套卷地址为空');
  if (/^https?:\/\//i.test(target) || target.startsWith('./') || target.startsWith('/')) {
    return target;
  }
  const cleanBase = normalizeCloudBaseUrl(baseUrl);
  const rel = target.replace(/^\/+/, '');
  return cleanBase ? `${cleanBase}/${rel}` : `./${rel}`;
}

async function fetchJsonResource(url) {
  if (url.startsWith('./') || url.startsWith('/')) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`内置数据加载失败 (${res.status})`);
    return res.json();
  }
  const res = await httpRequest({
    url,
    method: 'GET',
    headers: { Accept: 'application/json' },
    timeoutMs: 25000,
  });
  if (!res.ok) {
    throw new Error(`服务器请求失败 (${res.status}): ${(res.text || '').slice(0, 120)}`);
  }
  try {
    return JSON.parse(res.text);
  } catch {
    throw new Error('服务器返回的不是合法 JSON 数据');
  }
}

export async function getEffectiveCloudBaseUrl(rawServerUrl = '') {
  const custom = normalizeCloudBaseUrl(rawServerUrl);
  if (custom) return custom;
  return resolveDefaultCloudUrl();
}

export async function fetchCloudCatalog(rawServerUrl = '') {
  const custom = normalizeCloudBaseUrl(rawServerUrl);
  const baseUrl = custom || (await resolveDefaultCloudUrl());
  const url = `${baseUrl}/catalog.json`;
  let catalog;
  try {
    catalog = await fetchJsonResource(url);
  } catch (err) {
    throw new Error(sanitizeEndpointText(err.message || '目录请求失败'));
  }
  if (!catalog || !Array.isArray(catalog.packs)) {
    throw new Error('catalog.json 格式错误：缺少 packs 数组');
  }
  return {
    baseUrl,
    isDefaultEncrypted: !custom,
    schemaVersion: Number(catalog.schema_version || 1),
    serverName: catalog.server_name || (custom ? '自定义题库源' : '云端真题库'),
    notice: catalog.notice || '',
    updatedAt: catalog.updated_at || '',
    latestAppVersion: catalog.latest_app_version || '',
    downloadApkUrl: catalog.download_apk_url || '',
    packs: catalog.packs.map((p, idx) => ({
      id: String(p.id || `pack_${idx + 1}`),
      exam_type: String(p.exam_type || 'cet4'),
      year: p.year ? Number(p.year) : null,
      title: String(p.title || '未命名题包'),
      subtitle: String(p.subtitle || ''),
      version: Number(p.version || 1),
      article_count: Number(p.article_count || 1),
      size_kb: Number(p.size_kb || 0),
      tags: Array.isArray(p.tags) ? p.tags.map(String) : [],
      url: String(p.url || ''),
    })),
  };
}

function resolveListeningUrls(questions, baseUrl) {
  if (!questions || !questions.listening || typeof questions.listening !== 'object') {
    return questions || {};
  }
  const orig = questions.listening;
  const resolvedAudio = orig.audio_url ? resolvePackUrl(baseUrl, orig.audio_url) : '';
  const resolvedSections = Array.isArray(orig.sections)
    ? orig.sections.map((sec) => ({
        ...sec,
        audio_url: sec?.audio_url ? resolvePackUrl(baseUrl, sec.audio_url) : '',
      }))
    : orig.sections;
  return {
    ...questions,
    listening: {
      ...orig,
      ...(resolvedAudio ? { audio_url: resolvedAudio } : {}),
      ...(resolvedSections ? { sections: resolvedSections } : {}),
    },
  };
}

function buildFallbackListeningParagraphs(raw) {
  const secs = raw?.questions?.listening?.sections;
  if (!Array.isArray(secs) || !secs.length) return null;
  const out = [];
  for (const s of secs) {
    if (Array.isArray(s.dialogue) && s.dialogue.length) {
      out.push(s.dialogue.map((d) => `${d.speaker ? `${d.speaker}: ` : ''}${d.text || ''}`).join(' '));
    } else if (s.script) {
      out.push(String(s.script));
    }
  }
  return out.length ? out : ['Listening Practice Section — please switch to the Quiz tab to play audio and answer questions.'];
}

function normalizeArticleItem(raw, packMeta, idx, baseUrl = '') {
  if (!raw || typeof raw !== 'object') return null;
  const rawParas =
    Array.isArray(raw.paragraphs) && raw.paragraphs.length
      ? raw.paragraphs
      : buildFallbackListeningParagraphs(raw);
  if (!rawParas || !rawParas.length) {
    return null;
  }
  const targetWords = Array.isArray(raw.target_words) ? raw.target_words.map(String) : [];
  const wordGlosses = raw.word_glosses || {};
  const { used, missed } = targetWords.length
    ? analyzeWordCoverage(rawParas, targetWords, wordGlosses)
    : { used: [], missed: [] };

  const examType = String(raw.exam_type || packMeta.exam_type || 'cet4');
  const remoteId = String(raw.remote_id || raw.id || `${packMeta.id}_art_${idx + 1}`);
  const sectionLabel = raw.paper_section ? ` · ${raw.paper_section}` : '';
  const yearPrefix = raw.paper_year || packMeta.year ? `${raw.paper_year || packMeta.year}真题卷` : '本地题库';
  const normalizedQuestions = resolveListeningUrls(raw.questions || {}, baseUrl);
  let cleanTitle = String(raw.title || `${packMeta.title} (${idx + 1})`).trim();
  if (cleanTitle.length > 90 && raw.paper_section) {
    cleanTitle = `${raw.paper_section} · ${cleanTitle.slice(0, 42).replace(/\s+/g, ' ')}...`;
  }

  return {
    remote_id: remoteId,
    cloud_pack_id: packMeta.id,
    cloud_pack_title: packMeta.title || '',
    cloud_pack_version: Number(packMeta.version || 1),
    exam_type: examType,
    is_past_paper: raw.is_past_paper !== false,
    paper_year: raw.paper_year || packMeta.year || null,
    paper_section: raw.paper_section || '',
    window_mode: String(raw.window_mode || (raw.paper_year || packMeta.year ? String(raw.paper_year || packMeta.year) : '真题')),
    date_range_label: raw.date_range_label || `${yearPrefix}${sectionLabel}`,
    title: cleanTitle,
    subtitle_cn: String(raw.subtitle_cn || ''),
    topic: String(raw.topic || packMeta.title || ''),
    difficulty: String(raw.difficulty || `${examType}_paper`),
    paragraphs: rawParas.map(String),
    translations: Array.isArray(raw.translations) ? raw.translations.map(String) : [],
    target_words: targetWords,
    used_words: used,
    missed_words: missed,
    word_glosses: wordGlosses,
    synonyms: Array.isArray(raw.synonyms) ? raw.synonyms : [],
    questions: normalizedQuestions,
    source: raw.source || 'cloud_pack',
  };
}

export async function downloadAndParsePack({ baseUrl, packMeta }) {
  const url = resolvePackUrl(baseUrl, packMeta.url);
  const rawPack = await fetchJsonResource(url);
  return parseCloudPackPayload(rawPack, packMeta, baseUrl);
}

export function parseCloudPackPayload(rawPack, packMeta = {}, baseUrl = '') {
  if (!rawPack || typeof rawPack !== 'object') {
    throw new Error('题包 JSON 为空');
  }
  const effectiveMeta = {
    id: String(rawPack.id || packMeta.id || `local_${Date.now()}`),
    exam_type: String(rawPack.exam_type || packMeta.exam_type || 'cet4'),
    year: rawPack.year || packMeta.year || null,
    title: String(rawPack.title || packMeta.title || '真题套卷'),
    version: Number(rawPack.version || packMeta.version || 1),
  };

  const rawItems = Array.isArray(rawPack.articles)
    ? rawPack.articles
    : (Array.isArray(rawPack.paragraphs) || rawPack.questions?.listening)
    ? [rawPack]
    : [];

  const articles = rawItems
    .map((item, idx) => normalizeArticleItem(item, effectiveMeta, idx, baseUrl))
    .filter(Boolean);

  if (!articles.length) {
    throw new Error('题包中没有有效的文章段落 (articles / paragraphs)');
  }
  return { meta: effectiveMeta, articles };
}

export function mergeCloudPackIntoState(state, { meta, articles }) {
  state.articles = state.articles || [];
  state.downloadedPacks = state.downloadedPacks || {};
  const existingByRemote = new Map();
  for (const a of state.articles) {
    if (a.remote_id) existingByRemote.set(a.remote_id, a);
  }

  const baseTs = Date.now();
  const insertedOrUpdatedIds = [];
  const toPrepend = [];

  articles.forEach((incoming, idx) => {
    const prev = existingByRemote.get(incoming.remote_id);
    if (prev) {
      Object.assign(prev, {
        ...incoming,
        id: prev.id,
        created_at: prev.created_at || new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      insertedOrUpdatedIds.push(prev.id);
    } else {
      const created = {
        ...incoming,
        id: baseTs + idx,
        created_at: new Date(baseTs - idx * 1000).toISOString(),
      };
      toPrepend.push(created);
      insertedOrUpdatedIds.push(created.id);
    }
  });

  if (toPrepend.length) {
    state.articles = [...toPrepend, ...state.articles];
  }

  state.downloadedPacks[meta.id] = {
    version: meta.version,
    year: meta.year || null,
    exam_type: meta.exam_type,
    title: meta.title,
    articleIds: insertedOrUpdatedIds,
    updatedAt: new Date().toISOString(),
  };

  return {
    firstArticleId: insertedOrUpdatedIds[0] || null,
    totalCount: insertedOrUpdatedIds.length,
    newCount: toPrepend.length,
    updatedCount: insertedOrUpdatedIds.length - toPrepend.length,
  };
}

function extractYearNum(rawYear, ...texts) {
  const num = Number(rawYear || 0);
  if (num >= 1990 && num <= 2099) return num;
  for (const t of texts) {
    const m = String(t || '').match(/\b(19\d{2}|20\d{2})\b|(19\d{2}|20\d{2})年/);
    if (m) return Number(m[1] || m[2]);
  }
  return 0;
}

export function groupArticlesIntoLibraryEntries(articles = [], downloadedPacks = {}) {
  const packMap = new Map();
  const singleEntries = [];

  for (const a of articles) {
    if (!a || typeof a !== 'object') continue;
    const pid = String(a.cloud_pack_id || '').trim();
    const isGroupedPaper = Boolean(pid) || Boolean(a.is_past_paper && (a.paper_year || a.topic));
    if (!isGroupedPaper) {
      singleEntries.push({
        kind: 'single',
        key: `single:${a.id}`,
        packId: '',
        exam_type: a.exam_type || 'cet4',
        year: extractYearNum(a.paper_year, a.title),
        title: a.title || '未命名文章',
        isPastPaper: Boolean(a.is_past_paper),
        hasListening: Boolean(a.questions?.listening),
        createdAt: a.created_at || '',
        items: [a],
      });
      continue;
    }

    const dp = pid ? downloadedPacks?.[pid] : null;
    const groupKey = pid ? `pack:${pid}` : `paper:${a.exam_type || 'cet4'}:${a.paper_year || 0}:${a.topic || a.title}`;
    let entry = packMap.get(groupKey);
    if (!entry) {
      const guessedTitle =
        dp?.title ||
        a.cloud_pack_title ||
        (a.topic && a.topic !== a.paper_section ? a.topic : '') ||
        a.title ||
        '真题套卷';
      const yr = extractYearNum(dp?.year || a.paper_year, guessedTitle, pid);
      entry = {
        kind: 'pack',
        key: groupKey,
        packId: pid,
        exam_type: a.exam_type || dp?.exam_type || 'cet4',
        year: yr,
        title: guessedTitle,
        isPastPaper: true,
        hasListening: false,
        createdAt: dp?.updatedAt || a.created_at || '',
        items: [],
      };
      packMap.set(groupKey, entry);
    }
    entry.items.push(a);
    if (a.questions?.listening) entry.hasListening = true;
    if (!entry.year) entry.year = extractYearNum(a.paper_year, a.title);
  }

  for (const entry of packMap.values()) {
    const orderedIds = entry.packId ? downloadedPacks?.[entry.packId]?.articleIds : null;
    if (Array.isArray(orderedIds) && orderedIds.length) {
      const orderIdx = new Map(orderedIds.map((id, idx) => [id, idx]));
      entry.items.sort((x, y) => {
        const ix = orderIdx.has(x.id) ? orderIdx.get(x.id) : 9999;
        const iy = orderIdx.has(y.id) ? orderIdx.get(y.id) : 9999;
        return ix - iy;
      });
    }
  }

  const packEntries = Array.from(packMap.values()).sort((a, b) => {
    if (b.year !== a.year) return b.year - a.year;
    return String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN', { numeric: true });
  });

  singleEntries.sort((a, b) => {
    if (b.year !== a.year) return b.year - a.year;
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });

  return [...packEntries, ...singleEntries];
}
