/**
 * IndexedDB + Android Native Backup persistence + Beijing Time (UTC+8) helpers.
 * Automatically migrates legacy v1.0 localStorage data without data loss.
 */

const LEGACY_STORAGE_KEY = 'maimemo_cet4_reader_v1';
const DB_NAME = 'maimemo_cet4_db';
const STORE_NAME = 'kv';
const STATE_KEY = 'app_state';

export const DEFAULT_MAIMEMO_TOKEN = '';

export const LLM_PRESETS = {
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  zhipu: {
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
  },
  qwen: {
    label: '通义千问 (DashScope)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
  },
  moonshot: {
    label: 'Moonshot Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
  },
  gemini: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
  ollama: {
    label: 'Ollama / 自定义',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5:7b',
  },
};

export function todayBeijingStr(dateObj = new Date()) {
  const utcMs = dateObj.getTime() + dateObj.getTimezoneOffset() * 60000;
  const bj = new Date(utcMs + 8 * 3600 * 1000);
  const y = bj.getUTCFullYear();
  const m = String(bj.getUTCMonth() + 1).padStart(2, '0');
  const d = String(bj.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function shiftDateStr(dateStr, deltaDays) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function isoToBeijingDate(isoStr) {
  if (!isoStr) return null;
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) {
    return isoStr.length >= 10 ? isoStr.slice(0, 10) : null;
  }
  const bj = new Date(dt.getTime() + 8 * 3600 * 1000);
  const y = bj.getUTCFullYear();
  const m = String(bj.getUTCMonth() + 1).padStart(2, '0');
  const d = String(bj.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function defaultState() {
  return {
    settings: {
      maimemoToken: DEFAULT_MAIMEMO_TOKEN,
      llmPreset: 'deepseek',
      llmBaseUrl: LLM_PRESETS.deepseek.baseUrl,
      llmApiKey: '',
      llmModel: LLM_PRESETS.deepseek.model,
      llmVisionModel: '',
      ttsAccent: 'us',
      ttsRate: 1.0,
      darkMode: false,
      fontSizePx: 17,
      preferredMaxWords: 65,
      wordSortMode: 'priority',
      autoSyncEnabled: true,
      autoSyncHour: 22,
      autoSyncMinute: 0,
      examTrack: 'cet4',
      cloudServerUrl: '',
    },
    downloadedPacks: {},
    syncMeta: {
      lastSyncAt: null,
      progressFinished: 0,
      progressTotal: 0,
      studyTimeMs: 0,
      totalRecordsCount: 0,
    },
    dailyLogs: {},
    studyRecords: {},
    articles: [],
    attempts: {},
    attemptsHistory: {},
    quizProgress: {},
    customWordGlosses: {},
    wrongWords: {},
    ignoredWords: {},
    pushedMaiMemoWords: {},
    dictHistory: [],
    savedSentences: [],
    quizStats: { answered: 0, correct: 0, writingDone: 0 },
    dailyGoal: {
      targetReads: 1,
      targetPractices: 1,
      history: {}, // { 'YYYY-MM-DD': { reads: 0, practices: 0 } }
    },
  };
}

function mergeWithDefaults(parsed) {
  const base = defaultState();
  if (!parsed || typeof parsed !== 'object') return base;
  return {
    ...base,
    ...parsed,
    settings: {
      ...base.settings,
      ...(parsed.settings || {}),
    },
    syncMeta: { ...base.syncMeta, ...(parsed.syncMeta || {}) },
    quizStats: { ...base.quizStats, ...(parsed.quizStats || {}) },
    downloadedPacks: { ...((parsed && parsed.downloadedPacks) || {}) },
    dailyGoal: {
      ...base.dailyGoal,
      ...(parsed.dailyGoal || {}),
      history: { ...((parsed.dailyGoal && parsed.dailyGoal.history) || {}) },
    },
  };
}

export function recordDailyActivity(state, kind = 'practice') {
  const today = todayBeijingStr();
  state.dailyGoal = state.dailyGoal || defaultState().dailyGoal;
  state.dailyGoal.history = state.dailyGoal.history || {};
  const cur = state.dailyGoal.history[today] || { reads: 0, practices: 0 };
  if (kind === 'read') cur.reads += 1;
  else cur.practices += 1;
  state.dailyGoal.history[today] = cur;
}

export function getDailyGoalProgress(state) {
  const dg = state.dailyGoal || defaultState().dailyGoal;
  const hist = dg.history || {};
  const targetReads = Math.max(1, Number(dg.targetReads || 1));
  const targetPractices = Math.max(1, Number(dg.targetPractices || 1));
  const today = todayBeijingStr();
  const todayRec = hist[today] || { reads: 0, practices: 0 };

  const isDayDone = (rec) =>
    Boolean(rec && rec.reads >= targetReads && rec.practices >= targetPractices);

  let streak = 0;
  let cursor = isDayDone(todayRec) ? today : shiftDateStr(today, -1);
  while (isDayDone(hist[cursor])) {
    streak += 1;
    cursor = shiftDateStr(cursor, -1);
  }
  return {
    today,
    reads: todayRec.reads || 0,
    practices: todayRec.practices || 0,
    targetReads,
    targetPractices,
    doneToday: isDayDone(todayRec),
    streak,
  };
}

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('indexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key, val) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const req = tx.objectStore(STORE_NAME).put(val, key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function loadStateAsync() {
  try {
    const idbData = await idbGet(STATE_KEY);
    if (idbData) {
      return mergeWithDefaults(idbData);
    }
  } catch {
    // Fallback to localStorage / native file
  }

  // Migrate legacy v1.0 localStorage if present
  try {
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacy) {
      const merged = mergeWithDefaults(JSON.parse(legacy));
      await saveState(merged);
      return merged;
    }
  } catch {
    // ignore
  }

  // Recover from Android native filesDir backup if available
  if (window.AndroidBridge && typeof window.AndroidBridge.loadBackupFile === 'function') {
    try {
      const nativeJson = window.AndroidBridge.loadBackupFile();
      if (nativeJson) {
        const merged = mergeWithDefaults(JSON.parse(nativeJson));
        await saveState(merged);
        return merged;
      }
    } catch {
      // ignore
    }
  }

  return defaultState();
}

// Synchronous helper preserved for unit tests
export function loadState() {
  try {
    const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
    return raw ? mergeWithDefaults(JSON.parse(raw)) : defaultState();
  } catch {
    return defaultState();
  }
}

export async function saveState(state) {
  const jsonStr = JSON.stringify(state);
  try {
    await idbSet(STATE_KEY, state);
  } catch {
    try {
      localStorage.setItem(LEGACY_STORAGE_KEY, jsonStr);
    } catch {
      // quota exceeded in localStorage only happens when IDB is missing
    }
  }

  if (window.AndroidBridge && typeof window.AndroidBridge.saveBackupFile === 'function') {
    window.AndroidBridge.saveBackupFile(jsonStr);
  }
}

export function exportStateJson(state) {
  return JSON.stringify(state, null, 2);
}

export async function importStateJson(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== 'object' || !parsed.settings) {
    throw new Error('备份文件格式无效');
  }
  const merged = mergeWithDefaults(parsed);
  await saveState(merged);
  return merged;
}
