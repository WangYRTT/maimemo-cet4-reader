import {
  consumeNativeBackgroundSnapshots,
  isNativeNotificationGranted,
  openNativeNotificationSettings,
  saveNativeSyncConfig,
  setKeepScreenOn,
  setNativeSystemBarDarkMode,
  speakText,
  stopSpeaking,
  testNativeDailySync,
} from './api.js';
import {
  lookupLocalWord,
  loadLocalDict,
  searchLocalDict,
  getLocalDictSize,
  parsePosMeanings,
  findRelatedWords,
  sampleWordsByTag,
  getDistractorEntries,
  filterCandidateVocab,
  buildDictationItems,
  buildPrintableDictationSheet,
  buildWordListDictationItems,
} from './dict.js';
import {
  LLM_PRESETS,
  defaultState,
  exportStateJson,
  importStateJson,
  loadStateAsync,
  saveState,
  todayBeijingStr,
  recordDailyActivity,
  getDailyGoalProgress,
} from './store.js';
import {
  addWordToMaiMemo,
  analyzeWordCoverage,
  buildWordVariants,
  getConsolidatedWords,
  mergeBackgroundSnapshots,
  syncMaiMemoData,
  testMaiMemoConnection,
} from './maimemo.js';
import {
  EXAM_PROFILES,
  analyzeParagraphWithLLM,
  buildArticlePrompt,
  buildExtraQuestionsPrompt,
  buildMissedWordsBridgePrompt,
  callLLMStream,
  extractOrRepairJson,
  extractSynonymsFromArticleWithLLM,
  extractVocabFromImageWithLLM,
  getExamProfile,
  gradeTranslationWithLLM,
  gradeWritingWithLLM,
  lookupWordWithLLM,
  recognizeHandwrittenEssayWithLLM,
} from './llm.js';
import {
  downloadAndParsePack,
  fetchCloudCatalog,
  getEffectiveCloudBaseUrl,
  groupArticlesIntoLibraryEntries,
  mergeCloudPackIntoState,
  normalizeCloudBaseUrl,
} from './cloud.js';
import { resolveDefaultCloudUrl, sanitizeEndpointText } from './vault.js';

let state = defaultState();
let ui = {
  activeTab: 'words',
  readSubMode: 'article',
  windowMode: '1d',
  filterMode: 'finished',
  mmViewTab: 'all', // 'unselected' | 'selected' | 'all'
  searchQuery: '',
  wordSortMode: 'priority',
  maxWords: 65,
  seqCursor: 0,
  selectedWords: null, // null = auto-initialize from top maxWords on sync/window change; Set<string> = explicit
  collapsedGroups: new Set(),
  currentArticleId: null,
  activeQuizType: 'careful_reading',
  showTranslation: false,
  paraTransShown: new Set(), // `${articleId}:${pidx}`
  paraSentencesShown: new Set(), // `${articleId}:${pidx}`
  paraGrammar: {}, // `${articleId}:${pidx}` -> text
  fontSizePx: 17,
  quizUserAnswers: {},
  quizGraded: {},
  quizWrongOnlyKeys: new Set(),
  matchingRefExpanded: true,
  isSpeakingArticle: false,
  speakingParaIdx: null,
  loopParaIdx: null,
  blindListen: false,
  peekedParas: new Set(),
  highlightMode: 'all', // 'all' | 'focus' | 'none'
  activeGlossWord: '',
  activeGlossContext: '',
  activeGlossData: null,
  glossAccent: '',
  glossShowExCn: true,
  vocabMgrTab: 'wrong',
  overrideWords: null,
  flashcard: null,
  dictation: null,
  photoVocab: [],
  libSearch: '',
  libFilter: 'all',
  libBatchMode: false,
  libSelectedIds: new Set(),
  quizTimers: {},
  activeTimerKey: '',
  isGenerating: false,
  batchStopRequested: false,
  pendingBatches: null,
  cloudCatalog: null,
  cloudExamFilter: 'all',
  cloudSearch: '',
  cloudLoading: false,
  cloudError: '',
  listeningAudio: null,
  listeningAudioSrc: '',
  listeningAudioBoundUrl: '',
  listeningRate: 1.0,
  listeningCueIdx: -1,
  listeningPlayingCues: false,
  listeningCues: [],
  listeningShowScript: false,
  scrollPositions: {},
  _lastRenderedReadKey: '',
};

function debounce(fn, wait = 140) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

const QUIZ_TYPE_LABELS = {
  careful_reading: '阅读',
  banked_cloze: '选词',
  cloze_mc: '完形',
  paragraph_matching: '匹配',
  new_type: '新题',
  listening: '听力',
  translation: '翻译',
  writing: '写作',
};

function getQuizTypeOrderForArticle(article) {
  const base = [...(getExamProfile(article?.exam_type || 'cet4').quizOrder || [])];
  const qObj = article?.questions || {};
  for (const k of Object.keys(qObj)) {
    if (qObj[k] && QUIZ_TYPE_LABELS[k] && !base.includes(k)) {
      base.push(k);
    }
  }
  if (article?.is_past_paper) {
    const present = base.filter((k) => Boolean(qObj[k]));
    if (present.length) return present;
  }
  return base;
}

function pickDefaultQuizTypeForArticle(article) {
  const order = getQuizTypeOrderForArticle(article);
  const qObj = article?.questions || {};
  return order.find((k) => Boolean(qObj[k])) || order[0] || 'careful_reading';
}

function pickDefaultSubModeForArticle(article) {
  if (!article) return 'article';
  const q = article.questions || {};
  if (q.listening && (!article.paragraphs || article.paragraphs.length <= 2)) return 'quiz';
  if (article.is_past_paper) {
    if (q.listening || q.writing || q.translation || q.banked_cloze || q.cloze_mc || q.new_type) {
      return 'quiz';
    }
  }
  return 'article';
}

function isQuizWrongOnly(stateKey) {
  return ui.quizWrongOnlyKeys.has(stateKey);
}

function setQuizWrongOnly(stateKey, val) {
  if (val) ui.quizWrongOnlyKeys.add(stateKey);
  else ui.quizWrongOnlyKeys.delete(stateKey);
}

function hydrateQuizProgressFromState() {
  const qp = state.quizProgress || {};
  ui.quizUserAnswers = {};
  ui.quizGraded = {};
  ui.quizTimers = {};
  for (const [k, v] of Object.entries(qp)) {
    if (v && typeof v === 'object') {
      if (v.answers) ui.quizUserAnswers[k] = { ...v.answers };
      if (v.graded) ui.quizGraded[k] = true;
      if (!v.graded && Number(v.timerMs) > 0) {
        ui.quizTimers[k] = {
          elapsedMs: Number(v.timerMs),
          runningSince: null,
          paused: Boolean(v.timerPaused),
          autoPaused: false,
        };
      }
    }
  }
}

function persistQuizProgress() {
  state.quizProgress = state.quizProgress || {};
  const allKeys = new Set([
    ...Object.keys(ui.quizUserAnswers),
    ...Object.keys(ui.quizGraded),
    ...Object.keys(ui.quizTimers),
  ]);
  for (const k of allKeys) {
    const rawAns = ui.quizUserAnswers[k];
    let cleanAns = undefined;
    if (rawAns && typeof rawAns === 'object') {
      const { photoUrl: _omit, ...rest } = rawAns;
      cleanAns = rest;
    }
    const graded = Boolean(ui.quizGraded[k]);
    const t = ui.quizTimers[k];
    const timerMs = t ? t.elapsedMs + (t.runningSince ? Date.now() - t.runningSince : 0) : 0;
    const hasAns = cleanAns && Object.keys(cleanAns).length > 0;
    if (hasAns || graded || (!graded && timerMs > 0)) {
      state.quizProgress[k] = {
        answers: cleanAns || {},
        graded,
        ...(!graded && timerMs > 0 ? { timerMs, timerPaused: Boolean(t?.paused) } : {}),
      };
    } else {
      delete state.quizProgress[k];
    }
  }
  saveState(state);
}

function flushActiveQuizProgress(freezeTimer = false) {
  const article = getActiveArticle();
  if (article && ui.activeTab === 'read' && ui.readSubMode === 'quiz') {
    const curKey = `${article.id}:${ui.activeQuizType}`;
    const transEl = $('trans-user-input');
    if (ui.activeQuizType === 'translation' && transEl) {
      ui.quizUserAnswers[curKey] = { ...(ui.quizUserAnswers[curKey] || {}), text: transEl.value };
    }
    const writeEl = $('writing-user-input');
    if (ui.activeQuizType === 'writing' && writeEl) {
      const chkEl = $('chk-ocr-autograde');
      ui.quizUserAnswers[curKey] = {
        ...(ui.quizUserAnswers[curKey] || {}),
        essay: writeEl.value,
        autoGrade: chkEl ? chkEl.checked : ui.quizUserAnswers[curKey]?.autoGrade !== false,
      };
    }
  }
  if (freezeTimer) {
    freezeActiveQuizTimer();
    stopListeningPlayback();
  }
  persistQuizProgress();
}

const $ = (id) => document.getElementById(id);

function showToast(msg, duration = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), duration);
}

function setStatus(el, msg, kind = 'info') {
  if (!el) return;
  el.textContent = msg;
  el.className = `status-note ${kind === 'error' ? 'error' : kind === 'success' ? 'success' : ''}`;
  el.classList.remove('hidden');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getCurrentScrollKey() {
  if (ui.activeTab !== 'read') return `tab:${ui.activeTab}`;
  const art = getActiveArticle();
  if (!art) return 'tab:read:empty';
  return ui.readSubMode === 'article'
    ? `art:${art.id}`
    : `quiz:${art.id}:${ui.activeQuizType}`;
}

function saveCurrentScrollPos() {
  ui.scrollPositions[getCurrentScrollKey()] = window.scrollY || 0;
}

function restoreScrollPos(explicitY = null) {
  const y = explicitY !== null ? explicitY : (ui.scrollPositions[getCurrentScrollKey()] || 0);
  ui._ignoreScrollChromeUntil = Date.now() + 260;
  window.scrollTo(0, y);
  requestAnimationFrame(() => {
    window.scrollTo(0, y);
  });
}

function syncTopbarHeightVar() {
  const bar = document.querySelector('.topbar');
  if (bar && bar.offsetHeight) {
    document.documentElement.style.setProperty('--topbar-h', `${bar.offsetHeight}px`);
  }
}

function showFloatingChrome() {
  document.body.classList.remove('chrome-hidden');
}

function switchTab(tabName) {
  if (ui.activeTab !== tabName) {
    saveCurrentScrollPos();
  }
  if (tabName !== 'read' && ui.activeTab === 'read') {
    pauseQuizTimerOnAway();
  }
  ui.activeTab = tabName;
  showFloatingChrome();
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
  document.querySelectorAll('.nav-item').forEach((n) => {
    n.classList.toggle('active', n.dataset.tab === tabName);
  });
  $('btn-open-library').classList.toggle('hidden', tabName !== 'read');
  $('top-lib-count').textContent = state.articles.length ? `(${state.articles.length})` : '';

  syncTopbarHeightVar();
  if (tabName === 'read') {
    resumeQuizTimerOnRead();
    renderReadTab();
  }
  if (tabName === 'me') renderSettings();
  restoreScrollPos();
}

function applyTheme(dark) {
  const isDark = Boolean(dark);
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  const meta = $('meta-theme-color');
  if (meta) meta.setAttribute('content', isDark ? '#111315' : '#ffffff');
  setNativeSystemBarDarkMode(isDark);
  const btn = $('btn-toggle-theme');
  if (btn) btn.textContent = isDark ? '☀️' : '🌙';
  const sel = $('set-dark-mode');
  if (sel) sel.value = isDark ? 'true' : 'false';
}

function pushDictHistory(word) {
  const clean = String(word || '').trim();
  if (!clean) return;
  const hist = Array.isArray(state.dictHistory) ? state.dictHistory : [];
  state.dictHistory = [clean, ...hist.filter((w) => w.toLowerCase() !== clean.toLowerCase())].slice(0, 30);
}

async function saveFavoriteSentence({ en, cn = '', source = '' }) {
  const cleanEn = String(en || '').trim();
  if (!cleanEn) return;
  state.savedSentences = Array.isArray(state.savedSentences) ? state.savedSentences : [];
  if (state.savedSentences.some((s) => s.en === cleanEn)) {
    showToast('该句已在好句收藏中');
    return;
  }
  state.savedSentences.unshift({
    id: Date.now(),
    en: cleanEn,
    cn: String(cn || '').trim(),
    source: String(source || '').trim(),
    createdAt: new Date().toISOString(),
  });
  state.savedSentences = state.savedSentences.slice(0, 120);
  await saveState(state);
  renderSettings();
  showToast('⭐ 已收藏到好句本');
}

function askConfirm(title, message, okText = '确定', cancelText = '否（取消）') {
  return new Promise((resolve) => {
    const modal = $('confirm-modal');
    $('confirm-title').textContent = title || '确认操作';
    $('confirm-msg').textContent = message || '';
    const okBtn = $('btn-confirm-ok');
    const cancelBtn = $('btn-confirm-cancel');
    okBtn.textContent = okText;
    cancelBtn.textContent = cancelText;
    modal.classList.remove('hidden');

    const cleanup = (ans) => {
      modal.classList.add('hidden');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      modal.removeEventListener('click', onBackdrop);
      askConfirm._cancel = null;
      resolve(ans);
    };
    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);
    const onBackdrop = (e) => {
      if (e.target.id === 'confirm-modal') cleanup(false);
    };
    askConfirm._cancel = () => cleanup(false);
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    modal.addEventListener('click', onBackdrop);
  });
}

async function setWordIgnored(word, ignored) {
  const key = String(word || '').trim().toLowerCase();
  if (!key) return;
  state.ignoredWords = state.ignoredWords || {};
  if (ignored) {
    state.ignoredWords[key] = true;
    ui.selectedWords?.delete(key);
    showToast(`"${key}" 已设为熟词，不再参与出题`);
  } else {
    delete state.ignoredWords[key];
    showToast(`"${key}" 已恢复参与出题`);
  }
  await saveState(state);
  renderWordsTab();
  renderSettings();
  if (ui.activeGlossData) renderGlossDetail();
}

async function confirmAndIgnoreWord(word) {
  const key = String(word || '').trim().toLowerCase();
  if (!key) return;
  const ok = await askConfirm(
    '设为熟词并删除',
    `确定将「${key}」设为熟词并从出题列表删除吗？之后将不再参与出题（可在「已删熟词」中随时恢复）。`,
    '确定删除',
    '否（取消）'
  );
  if (ok) await setWordIgnored(key, true);
}

function compressImageToDataUrl(file, maxDim = 1400, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('不支持的图片格式'));
      img.onload = () => {
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (Math.max(w, h) > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function shareOrDownloadText(filename, title, content) {
  if (window.AndroidBridge && typeof window.AndroidBridge.shareText === 'function') {
    window.AndroidBridge.shareText(title, content);
    return;
  }
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

window.__handleAndroidBack = function () {
  if (!$('confirm-modal').classList.contains('hidden')) {
    if (askConfirm._cancel) askConfirm._cancel();
    else $('confirm-modal').classList.add('hidden');
    return true;
  }
  for (const modalId of [
    'quiz-picker-modal',
    'gloss-modal',
    'dictation-modal',
    'photo-vocab-modal',
    'flashcard-modal',
    'offline-tag-modal',
    'vocab-mgr-modal',
    'dict-modal',
    'prompt-modal',
    'addq-modal',
    'gen-modal',
    'cloud-modal',
    'library-modal',
  ]) {
    const m = $(modalId);
    if (m && !m.classList.contains('hidden')) {
      m.classList.add('hidden');
      return true;
    }
  }
  if (ui.activeTab === 'read' && ui.readSubMode === 'quiz') {
    switchReadSubMode('article', -1);
    return true;
  }
  if (ui.activeTab !== 'words') {
    switchTab('words');
    return true;
  }
  return false;
};

function updateSpeechButtonsUI() {
  const topBtn = $('btn-tts-article');
  if (topBtn) {
    topBtn.textContent = (ui.isSpeakingArticle || ui.speakingParaIdx !== null) ? '⏹ 停止' : '🔊 朗读';
  }
  document.querySelectorAll('.art-para-block').forEach((blk) => {
    const idx = Number(blk.dataset.pidx);
    const btn = blk.querySelector('.para-mini-btn[data-pact="speak"]');
    if (btn) {
      const active = ui.speakingParaIdx === idx;
      btn.classList.toggle('speaking', active);
      btn.textContent = active ? '⏹ 停止' : '🔊 读本段';
    }
    const loopBtn = blk.querySelector('.para-mini-btn[data-pact="loop"]');
    if (loopBtn) {
      const looping = ui.loopParaIdx === idx;
      loopBtn.classList.toggle('active-btn', looping);
      loopBtn.textContent = looping ? '🔁 复读中' : '🔁 复读';
    }
  });
}

function ensureSelectionInitialized(poolWords) {
  if (ui.selectedWords === null) {
    const limit = ui.maxWords >= 9999 ? poolWords.length : ui.maxWords;
    ui.selectedWords = new Set(poolWords.slice(0, limit).map((w) => w.spelling.toLowerCase()));
  }
  return ui.selectedWords;
}

function getPoolAndSelection() {
  const res = getConsolidatedWords(state, ui.windowMode, ui.filterMode);
  const poolWords = [...res.words];
  if (ui.wordSortMode === 'alpha') {
    poolWords.sort((a, b) => a.spelling.localeCompare(b.spelling));
  } else if (ui.wordSortMode === 'wrong') {
    poolWords.sort((a, b) => (b.wrong_count - a.wrong_count) || (b.priority - a.priority));
  }
  const selSet = ensureSelectionInitialized(poolWords);

  // Filter selectedSet to words currently in pool for accurate counts
  const poolLower = new Set(poolWords.map((w) => w.spelling.toLowerCase()));
  const selectedInPool = poolWords.filter((w) => selSet.has(w.spelling.toLowerCase()));
  const unselectedInPool = poolWords.filter((w) => !selSet.has(w.spelling.toLowerCase()));

  let visibleWords = poolWords;
  if (ui.mmViewTab === 'selected') visibleWords = selectedInPool;
  else if (ui.mmViewTab === 'unselected') visibleWords = unselectedInPool;

  if (ui.searchQuery.trim()) {
    const q = ui.searchQuery.trim().toLowerCase();
    visibleWords = visibleWords.filter((w) => w.spelling.toLowerCase().includes(q));
  }

  return {
    ...res,
    poolWords,
    poolLower,
    selSet,
    selectedInPool,
    unselectedInPool,
    visibleWords,
  };
}

function renderWordsTab() {
  const meta = state.syncMeta;
  $('prog-finished').textContent = meta.lastSyncAt ? meta.progressFinished : '--';
  $('prog-total').textContent = meta.lastSyncAt ? meta.progressTotal : '--';
  const pct = meta.progressTotal > 0 ? Math.min(100, Math.round((meta.progressFinished / meta.progressTotal) * 100)) : 0;
  $('prog-bar').style.width = `${pct}%`;

  if (meta.lastSyncAt) {
    const t = new Date(meta.lastSyncAt);
    $('last-sync-text').textContent = `同步于 ${t.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
  }

  const dg = getDailyGoalProgress(state);
  const dgBadge = $('today-goal-badge');
  if (dgBadge) {
    const doneSteps = (dg.reads >= dg.targetReads ? 1 : 0) + (dg.practices >= dg.targetPractices ? 1 : 0);
    dgBadge.textContent = dg.doneToday ? `✅ 今日达标 (${dg.streak}天)` : `今日 ${doneSteps}/2`;
    dgBadge.className = `pill ${dg.doneToday ? 'pill-green' : 'pill-gray'}`;
  }

  const ctx = getPoolAndSelection();
  const totalCnt = ctx.poolWords.length;
  const selCnt = ctx.selectedInPool.length;
  const unselCnt = ctx.unselectedInPool.length;
  const selPct = totalCnt ? ((selCnt / totalCnt) * 100).toFixed(1) : '0';

  $('stat-unselected').textContent = unselCnt;
  $('stat-selected-pct').textContent = `${selPct}%`;
  $('stat-selected-cnt').textContent = selCnt;
  $('stat-all').textContent = totalCnt;
  $('cta-sel-count').textContent = selCnt;
  $('cta-total-count').textContent = totalCnt;

  document.querySelectorAll('#mm-view-tabs .mm-stat-tab[data-view]').forEach((t) => {
    t.classList.toggle('active', t.dataset.view === ui.mmViewTab);
  });

  const listEl = $('word-list');
  if (!ctx.visibleWords.length) {
    if (ui.searchQuery.trim()) {
      const q = ui.searchQuery.trim();
      listEl.innerHTML = `
        <div class="empty-hint">
          <p>当前墨墨词表未找到 "${escapeHtml(q)}"</p>
          <button id="btn-search-in-global-dict" class="primary-btn sm">在本地全部词库中搜索 "${escapeHtml(q)}"</button>
        </div>`;
      $('btn-search-in-global-dict')?.addEventListener('click', () => openDictModal(q));
    } else if (!state.settings.maimemoToken?.trim()) {
      listEl.innerHTML = `
        <div class="empty-hint">
          <p>请先前往「我的」填写你自己的墨墨 API Token</p>
          <button id="btn-empty-goto-settings" class="primary-btn sm">去设置 Token</button>
        </div>`;
      $('btn-empty-goto-settings')?.addEventListener('click', () => switchTab('me'));
    } else {
      listEl.innerHTML = `<div class="empty-hint">${
        state.syncMeta.lastSyncAt ? '当前视图下没有单词' : '点击右上角「同步」拉取今日单词'
      }</div>`;
    }
    return;
  }

  // Group words by last_study_date (just like MaiMemo's chapter groups)
  const today = todayBeijingStr();
  const groupsMap = new Map();
  for (const w of ctx.visibleWords) {
    const dateKey = w.last_study_date || today;
    if (!groupsMap.has(dateKey)) groupsMap.set(dateKey, []);
    groupsMap.get(dateKey).push(w);
  }
  const sortedDates = Array.from(groupsMap.keys()).sort().reverse();

  listEl.innerHTML = sortedDates
    .map((dateStr) => {
      const items = groupsMap.get(dateStr);
      const isCollapsed = ui.collapsedGroups.has(dateStr);
      const allSelected = items.every((w) => ctx.selSet.has(w.spelling.toLowerCase()));
      const label = dateStr === today ? `${dateStr} · 今天` : dateStr;

      const rowsHtml = isCollapsed
        ? ''
        : items
            .map((w) => {
              const isChecked = ctx.selSet.has(w.spelling.toLowerCase());
              const isIgnoredView = ui.filterMode === 'ignored';
              const tag = isIgnoredView
                ? '<span class="mm-mini-badge pill-gray">已删熟词</span>'
                : w.wrong_count > 0
                ? '<span class="mm-mini-badge badge-wrong">错题</span>'
                : w.is_difficult
                ? '<span class="mm-mini-badge badge-hard">顽固</span>'
                : w.is_new
                ? '<span class="mm-mini-badge badge-new">新学</span>'
                : '';
              return `
                <div class="mm-row" data-spelling="${escapeHtml(w.spelling)}">
                  <button type="button" class="mm-circle-btn ${isChecked ? 'checked' : ''}" aria-label="选词">${isChecked ? '✓' : ''}</button>
                  <div class="mm-word-area">
                    <span class="mm-word-text">${escapeHtml(w.spelling)} ${tag}</span>
                    <span class="mm-chevron">›</span>
                  </div>
                  <button type="button" class="mm-row-del" title="${isIgnoredView ? '恢复出题' : '设为熟词，不参与出题'}">${isIgnoredView ? '↩' : '✕'}</button>
                </div>`;
            })
            .join('');

      return `
        <div class="mm-group" data-group="${dateStr}">
          <div class="mm-group-header">
            <div class="mm-group-left">
              <button type="button" class="mm-circle-btn ${allSelected ? 'checked' : ''}" data-group-toggle="${dateStr}">${allSelected ? '✓' : ''}</button>
              <span class="mm-group-title">${escapeHtml(label)}</span>
            </div>
            <div class="mm-group-right">
              <span>${items.length}</span>
              <span>${isCollapsed ? '⌄' : '⌃'}</span>
            </div>
          </div>
          ${rowsHtml}
        </div>`;
    })
    .join('');

  // Group circle select/deselect whole day; header area collapse/expand
  listEl.querySelectorAll('.mm-group-header').forEach((hdr) => {
    const dateStr = hdr.closest('.mm-group').dataset.group;
    const circle = hdr.querySelector('[data-group-toggle]');
    circle.addEventListener('click', (e) => {
      e.stopPropagation();
      const items = groupsMap.get(dateStr) || [];
      const allSel = items.every((w) => ctx.selSet.has(w.spelling.toLowerCase()));
      for (const w of items) {
        const key = w.spelling.toLowerCase();
        if (allSel) ctx.selSet.delete(key);
        else ctx.selSet.add(key);
      }
      renderWordsTab();
    });

    hdr.addEventListener('click', () => {
      if (ui.collapsedGroups.has(dateStr)) ui.collapsedGroups.delete(dateStr);
      else ui.collapsedGroups.add(dateStr);
      renderWordsTab();
    });
  });

  // Row left circle = select/deselect; row word area = open local dictionary
  listEl.querySelectorAll('.mm-row').forEach((row) => {
    const sp = row.dataset.spelling;
    row.querySelector('.mm-circle-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      const key = sp.toLowerCase();
      if (ctx.selSet.has(key)) ctx.selSet.delete(key);
      else ctx.selSet.add(key);
      renderWordsTab();
    });
    row.querySelector('.mm-word-area').addEventListener('click', () => {
      openWordGloss(sp);
    });
    row.querySelector('.mm-row-del').addEventListener('click', (e) => {
      e.stopPropagation();
      if (ui.filterMode === 'ignored') {
        setWordIgnored(sp, false);
      } else {
        confirmAndIgnoreWord(sp);
      }
    });
  });
}

async function handleSync() {
  if (!state.settings.maimemoToken?.trim()) {
    showToast('请先在「我的」填写墨墨 API Token');
    switchTab('me');
    return;
  }
  const spin = $('sync-spinner');
  const btn = $('btn-sync-now');
  spin.classList.add('spinning');
  btn.disabled = true;
  try {
    const res = await syncMaiMemoData(state);
    ui.selectedWords = null;
    renderWordsTab();
    showToast(`已同步：今日 ${res.todayItemsCount} 词`);
  } catch (err) {
    showToast(`同步失败: ${err.message}`, 4000);
  } finally {
    spin.classList.remove('spinning');
    btn.disabled = false;
  }
}

function getActiveArticle() {
  return state.articles.find((a) => a.id === ui.currentArticleId) || state.articles[0] || null;
}

function renderInteractiveParagraph(text, targetWords) {
  const tokenToBase = new Map();
  if (ui.highlightMode !== 'none') {
    const focusSet =
      ui.highlightMode === 'focus'
        ? new Set(Object.keys(state.wrongWords || {}))
        : null;
    if (focusSet) {
      for (const r of Object.values(state.studyRecords || {})) {
        const sp = (r.voc_spelling || '').toLowerCase();
        if (sp && r.tags?.includes('STICKING')) focusSet.add(sp);
      }
    }
    for (const base of targetWords || []) {
      const baseLower = base.toLowerCase();
      if (focusSet && !focusSet.has(baseLower)) continue;
      for (const v of buildWordVariants(base)) {
        if (!tokenToBase.has(v)) tokenToBase.set(v, base);
      }
    }
  }

  const wordRegex = /[A-Za-z]+(?:[-'][A-Za-z]+)*/g;
  let out = '';
  let lastIdx = 0;
  let match;
  while ((match = wordRegex.exec(text)) !== null) {
    out += escapeHtml(text.slice(lastIdx, match.index));
    const surface = match[0];
    const lower = surface.toLowerCase();
    const base = tokenToBase.get(lower);
    if (base) {
      out += `<span class="target-word" data-word="${escapeHtml(base)}">${escapeHtml(surface)}</span>`;
    } else if (surface.length >= 2) {
      out += `<span class="plain-word" data-word="${escapeHtml(lower)}">${escapeHtml(surface)}</span>`;
    } else {
      out += escapeHtml(surface);
    }
    lastIdx = wordRegex.lastIndex;
  }
  out += escapeHtml(text.slice(lastIdx));
  return out;
}

let glossLookupSeq = 0;

function highlightTargetInSentence(sentence, targets) {
  const cleanWords = [...new Set(targets.filter(Boolean).map((w) => w.trim().toLowerCase()))].filter((w) => w.length >= 2);
  if (!cleanWords.length) return escapeHtml(sentence);
  const esc = cleanWords.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`\\b(${esc.join('|')}[a-z']*)\\b`, 'gi');
  let out = '';
  let last = 0;
  for (const m of String(sentence || '').matchAll(re)) {
    out += escapeHtml(sentence.slice(last, m.index));
    out += `<span class="gloss-ex-hit">${escapeHtml(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  out += escapeHtml(sentence.slice(last));
  return out;
}

function renderGlossDetail() {
  const data = ui.activeGlossData;
  if (!data) return;
  const { word, localEntry, articleGloss, customInfo, related, rec } = data;
  const accent = ui.glossAccent || state.settings.ttsAccent || 'us';
  const wordLower = word.toLowerCase();

  $('gloss-word').textContent = word;
  $('btn-gloss-accent').textContent = accent === 'uk' ? '英' : '美';

  const chosenPh =
    accent === 'uk'
      ? customInfo?.phonetic_uk || localEntry?.ukphone || customInfo?.phonetic || articleGloss?.phonetic || localEntry?.phonetic || ''
      : customInfo?.phonetic_us || localEntry?.usphone || customInfo?.phonetic || articleGloss?.phonetic || localEntry?.phonetic || '';
  $('gloss-phonetic').textContent = chosenPh;

  const lemmaEl = $('gloss-lemma-hint');
  if (localEntry?.headword && localEntry.headword !== wordLower) {
    lemmaEl.textContent = `原型: ${localEntry.headword}`;
    lemmaEl.dataset.word = localEntry.headword;
    lemmaEl.classList.remove('hidden');
  } else {
    lemmaEl.classList.add('hidden');
  }

  // Meanings with POS badges
  const meaningText = customInfo?.meaning_cn || localEntry?.meaning_cn || articleGloss?.meaning_cn || '';
  const posRows = parsePosMeanings(meaningText);
  if (posRows.length) {
    let html = posRows
      .map(
        (r) => `
        <div class="gloss-meaning-row">
          <span class="gloss-pos-badge">${escapeHtml(r.posBadge)}</span>
          <span>${escapeHtml(r.text)}</span>
        </div>`
      )
      .join('');
    if (!customInfo?.meaning_cn && localEntry?.meaning_cn && articleGloss?.meaning_cn) {
      html += `
        <div class="gloss-meaning-row">
          <span class="gloss-pos-badge">语境</span>
          <span>${escapeHtml(articleGloss.meaning_cn)}</span>
        </div>`;
    }
    $('gloss-meanings').innerHTML = html;
  } else {
    $('gloss-meanings').innerHTML = `
      <div class="gloss-meaning-row">
        <span class="gloss-pos-badge">释义</span>
        <span class="meta-text">本地词书未收录该词，可点下方「✨ AI 精讲」查询</span>
      </div>`;
  }

  // 2x2 real metadata strip
  const wrongKey = localEntry?.headword || wordLower;
  const wrongCnt = Number((state.wrongWords && (state.wrongWords[wordLower] || state.wrongWords[wrongKey])) || 0);
  const tagDisplay = localEntry?.tags ? localEntry.tags.replace(/\//g, ' · ') : articleGloss ? '本文重点词' : '自定义查询';
  const studyDisplay = rec?.study_count
    ? `已学 ${rec.study_count} 次${rec.tags?.includes('STICKING') ? ' · 顽固' : ''}`
    : '墨墨未学习';
  const formTag = (customInfo?.forms && customInfo.forms !== '此单词无变形形态') || localEntry?.forms ? '含变形/派生' : '独立词形';

  $('gloss-meta-grid').innerHTML = `
    <div class="gloss-meta-cell">词书范围<strong>${escapeHtml(tagDisplay)}</strong></div>
    <div class="gloss-meta-cell">单词形态<strong>${word.length} 字母 · ${formTag}</strong></div>
    <div class="gloss-meta-cell">墨墨记录<strong>${escapeHtml(studyDisplay)}${state.pushedMaiMemoWords?.[wordLower] ? ' · ✓已推' : ''}</strong></div>
    <div class="gloss-meta-cell">巩固状态<strong>${wrongCnt > 0 ? `错词本 ×${wrongCnt}` : '未记错词'}</strong></div>
  `;

  // Concise examples section (strictly max 2 sentences)
  $('btn-gloss-toggle-cn').classList.toggle('active', ui.glossShowExCn);
  const exList = [];
  if (Array.isArray(customInfo?.examples)) {
    for (const ex of customInfo.examples) {
      if (ex?.en && exList.length < 2) exList.push(ex);
    }
  }
  if (exList.length < 2 && ui.activeGlossContext) {
    const ctxClean = ui.activeGlossContext.trim();
    const dup = exList.some((x) => x.en && x.en.toLowerCase().includes(ctxClean.slice(0, 24).toLowerCase()));
    if (!dup && ctxClean) {
      exList.unshift({ en: ctxClean, cn: '', source: '本文阅读语境' });
    }
  }
  const finalExamples = exList.slice(0, 2);
  const hlTargets = [word, localEntry?.headword];

  if (finalExamples.length) {
    $('gloss-examples').innerHTML = finalExamples
      .map(
        (ex, eidx) => `
        <div class="gloss-ex-item" data-speak="${escapeHtml(ex.en)}">
          <div class="gloss-ex-en">${highlightTargetInSentence(ex.en, hlTargets)}</div>
          ${ui.glossShowExCn && ex.cn ? `<div class="gloss-ex-cn">${escapeHtml(ex.cn)}</div>` : ''}
          <div class="gloss-ex-src" style="display:flex;justify-content:space-between;align-items:center;">
            <span>${escapeHtml(ex.source || '')}</span>
            <button type="button" class="link-btn gloss-save-ex" data-eidx="${eidx}" style="font-size:11.5px;">⭐ 摘抄</button>
          </div>
        </div>`
      )
      .join('');
    $('gloss-examples').querySelectorAll('.gloss-ex-item').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('.gloss-save-ex')) return;
        speakText(el.dataset.speak, accent, null, state.settings.ttsRate || 1.0);
      });
    });
    $('gloss-examples').querySelectorAll('.gloss-save-ex').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const item = finalExamples[Number(btn.dataset.eidx)];
        if (item) saveFavoriteSentence({ en: item.en, cn: item.cn || '', source: `${word} 例句` });
      });
    });
  } else {
    const hints = [];
    if (localEntry?.usage) hints.push(`常见搭配：${localEntry.usage}`);
    hints.push('点击下方「✨ AI 精讲」可补充 1–2 条精选双语例句');
    $('gloss-examples').innerHTML = `<div class="gloss-ex-empty">${hints.map(escapeHtml).join('<br>')}</div>`;
  }

  // Mnemonic / word-family comparison section
  const mnBadge = customInfo?.mnemonic_type || (related.length > 1 ? '辨析' : '助记');
  let mnBodyHtml = '';
  if (customInfo?.mnemonic) {
    const lines = String(customInfo.mnemonic)
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    mnBodyHtml = `<div class="gloss-mnemonic-lines">${lines.map((ln) => `<div>${escapeHtml(ln)}</div>`).join('')}</div>`;
  } else if (related.length > 1) {
    mnBodyHtml = `
      <div class="gloss-mnemonic-lines">
        ${related
          .map(
            (r) => `
          <div class="gloss-rel-row" data-word="${escapeHtml(r.headword)}">
            <span class="gloss-rel-word ${r.headword === (localEntry?.headword || wordLower) ? 'is-cur' : ''}">${escapeHtml(r.headword)}</span>
            <span> ${escapeHtml(r.meaning_cn)}</span>
          </div>`
          )
          .join('')}
      </div>`;
  } else {
    const fallbackNote = articleGloss?.note || localEntry?.usage || '';
    mnBodyHtml = `<div class="gloss-ex-empty">${
      fallbackNote ? escapeHtml(fallbackNote) : '暂无同源辨析，可点击「✨ AI 精讲」生成词根或近义辨析'
    }</div>`;
  }
  $('gloss-mnemonic-box').innerHTML = `
    <span class="gloss-mnemonic-badge">${escapeHtml(mnBadge)}</span>
    ${mnBodyHtml}
  `;
  $('gloss-mnemonic-box').querySelectorAll('.gloss-rel-row').forEach((el) => {
    el.addEventListener('click', () => {
      const target = el.dataset.word;
      if (target && target !== wordLower) openWordGloss(target);
    });
  });

  // Word forms / inflections
  const formsRaw = customInfo?.forms || localEntry?.forms || '';
  if (!formsRaw || formsRaw.trim() === '此单词无变形形态') {
    $('gloss-forms').innerHTML = '<div class="gloss-forms-empty">此单词无变形形态</div>';
  } else {
    const parts = formsRaw.split(/\s*\|\s*|\n+/).map((s) => s.trim()).filter(Boolean);
    $('gloss-forms').innerHTML = parts.map((p) => `<div>${escapeHtml(p)}</div>`).join('');
  }

  // Bottom bar wrong-word & mastered-ignore buttons
  const wrongBtn = $('btn-gloss-wrong');
  wrongBtn.classList.toggle('active', wrongCnt > 0);
  wrongBtn.textContent = wrongCnt > 0 ? `● 错词(${wrongCnt})` : '○ 错词';

  const ignoreKey = localEntry?.headword || wordLower;
  const isIgnored = Boolean(state.ignoredWords && (state.ignoredWords[wordLower] || state.ignoredWords[ignoreKey]));
  const ignoreBtn = $('btn-gloss-ignore');
  if (ignoreBtn) {
    ignoreBtn.classList.toggle('active', isIgnored);
    ignoreBtn.textContent = isIgnored ? '✓ 已删(点恢复)' : '🗑 熟词不出题';
  }
}

async function openWordGloss(word, contextSentence = '') {
  const seq = ++glossLookupSeq;
  ui.activeGlossWord = word;
  ui.activeGlossContext = contextSentence;
  if (!ui.glossAccent) ui.glossAccent = state.settings.ttsAccent || 'us';

  // Interrupting full-article/paragraph reading to pronounce a word should reset speech button states
  if (ui.isSpeakingArticle || ui.speakingParaIdx !== null) {
    ui.isSpeakingArticle = false;
    ui.speakingParaIdx = null;
    updateSpeechButtonsUI();
  }

  const article = getActiveArticle();
  const glosses = article?.word_glosses || {};
  const gKey = Object.keys(glosses).find((k) => k.toLowerCase() === word.toLowerCase());
  const customKey = Object.keys(state.customWordGlosses || {}).find(
    (k) => k.toLowerCase() === word.toLowerCase()
  );
  const articleGloss = gKey ? glosses[gKey] : null;
  const customInfo = customKey ? state.customWordGlosses[customKey] : null;

  const localEntry = await lookupLocalWord(word);
  const related = await findRelatedWords(localEntry?.headword || word, 6);
  if (seq !== glossLookupSeq) return;

  const rec = Object.values(state.studyRecords || {}).find(
    (r) => (r.voc_spelling || '').toLowerCase() === word.toLowerCase()
  );

  ui.activeGlossData = { word, localEntry, articleGloss, customInfo, related, rec };
  pushDictHistory(word);
  saveState(state);
  renderGlossDetail();

  $('gloss-action-status').classList.add('hidden');
  $('gloss-modal').classList.remove('hidden');

  speakText(word, ui.glossAccent || state.settings.ttsAccent || 'us', null, state.settings.ttsRate || 1.0);
}

function renderReadTab() {
  $('top-lib-count').textContent = state.articles.length ? `(${state.articles.length})` : '';
  const article = getActiveArticle();
  if (!article) {
    ui._lastRenderedReadKey = '';
    $('read-empty').classList.remove('hidden');
    $('read-workspace').classList.add('hidden');
    return;
  }
  const viewKey = `${article.id}:${ui.readSubMode}:${ui.readSubMode === 'quiz' ? ui.activeQuizType : ''}`;
  const isSameView = ui.activeTab === 'read' && ui._lastRenderedReadKey === viewKey;
  const keepY = isSameView ? (window.scrollY || 0) : null;
  ui._lastRenderedReadKey = viewKey;

  $('read-empty').classList.add('hidden');
  $('read-workspace').classList.remove('hidden');

  document.querySelectorAll('#read-mode-tabs .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === ui.readSubMode);
  });

  const isArt = ui.readSubMode === 'article';
  $('subview-article').classList.toggle('hidden', !isArt);
  $('subview-quiz').classList.toggle('hidden', isArt);
  $('reader-tools').classList.toggle('hidden', !isArt);

  if (isArt) {
    clearQuizTimerTicker();
    if (ui.activeTimerKey && !ui.activeTimerKey.startsWith(`${article.id}:`)) {
      freezeActiveQuizTimer();
      ui.activeTimerKey = '';
    }
    renderArticleBody(article);
  } else {
    renderQuiz(article);
  }
  if (keepY !== null) {
    window.scrollTo(0, keepY);
  }
}

function renderArticleBody(article) {
  const winLabel = { '1d': '本日', '3d': '3天整合', '7d': '7天整合', '30d': '30天整合' };
  const examProf = getExamProfile(article.exam_type || 'cet4');
  const winPart = winLabel[article.window_mode] || article.window_mode || '精选';
  $('art-window-badge').textContent = `${examProf.short}${article.is_past_paper ? '真题' : ''} · ${winPart}`;
  $('art-date-badge').textContent = article.date_range_label;

  const total = article.target_words.length;
  const used = article.used_words.length;
  const pct = total ? Math.round((used / total) * 100) : 0;
  $('art-coverage-badge').textContent = total ? `覆盖 ${used}/${total} (${pct}%)` : (article.topic || '真题精读');
  $('coverage-summary-mini').textContent = total ? `${used}/${total} (${pct}%)` : '0 词';

  $('btn-tts-rate').textContent = `${Number(state.settings.ttsRate || 1.0).toFixed(1)}x`;
  $('btn-tts-article').textContent = (ui.isSpeakingArticle || ui.speakingParaIdx !== null) ? '⏹ 停止' : '🔊 朗读';
  const blindBtn = $('btn-blind-listen');
  if (blindBtn) {
    blindBtn.classList.toggle('active-pill', ui.blindListen);
    blindBtn.textContent = ui.blindListen ? '👁 显原文' : '🙈 盲听';
  }
  const hlBtn = $('btn-hl-mode');
  if (hlBtn) {
    const hlLabels = { all: '亮:全', focus: '亮:错', none: '纯净' };
    hlBtn.textContent = hlLabels[ui.highlightMode] || '亮:全';
    hlBtn.classList.toggle('active-pill', ui.highlightMode !== 'all');
  }
  $('art-title').textContent = article.title;
  $('art-subtitle').textContent = article.subtitle_cn || article.topic || '';

  const playParagraph = (idx, isLoop = false) => {
    const text = article.paragraphs?.[idx];
    if (!text) return;
    ui.isSpeakingArticle = false;
    ui.speakingParaIdx = idx;
    updateSpeechButtonsUI();
    speakText(
      text,
      state.settings.ttsAccent || 'us',
      () => {
        if (isLoop && ui.loopParaIdx === idx) {
          playParagraph(idx, true);
          return;
        }
        if (ui.speakingParaIdx === idx) {
          ui.speakingParaIdx = null;
          ui.loopParaIdx = null;
          updateSpeechButtonsUI();
        }
      },
      state.settings.ttsRate || 1.0
    );
  };

  const bodyEl = $('art-paragraphs');
  bodyEl.style.fontSize = `${ui.fontSizePx}px`;
  bodyEl.innerHTML = (article.paragraphs || [])
    .map((p, idx) => {
      const letter = String.fromCharCode(65 + idx);
      const trans = article.translations?.[idx];
      const pKey = `${article.id}:${idx}`;
      const showThisTrans = ui.showTranslation || ui.paraTransShown.has(pKey);
      const showSentences = ui.paraSentencesShown.has(pKey);
      const grammarText = ui.paraGrammar[pKey];
      const isThisSpeaking = ui.speakingParaIdx === idx;
      const isThisLooping = ui.loopParaIdx === idx;
      const isPeeked = ui.peekedParas.has(pKey);
      const blindCls = ui.blindListen ? `blind-blur ${isPeeked ? 'peeked' : ''}` : '';
      const sentencesHtml = showSentences
        ? `<div class="sent-list">${String(p || '')
            .split(/(?<=[.!?])\s+/)
            .filter((s) => s.trim())
            .map(
              (s, sidx) => `
              <div class="sent-box" data-sidx="${sidx}">
                <div>${renderInteractiveParagraph(s.trim(), article.target_words)}</div>
                <div class="sent-actions">
                  <button type="button" class="para-mini-btn" data-sact="speak" data-stext="${escapeHtml(s.trim())}">🔊 读此句</button>
                  <button type="button" class="para-mini-btn" data-sact="save" data-stext="${escapeHtml(s.trim())}">⭐ 摘抄此句</button>
                </div>
              </div>`
            )
            .join('')}</div>`
        : '';
      return `
        <div class="art-para-block" data-pidx="${idx}">
          <div class="art-para-head">
            <span class="para-label">${letter}</span>
            <div class="para-mini-actions">
              <button type="button" class="para-mini-btn ${isThisSpeaking ? 'speaking' : ''}" data-pact="speak">${isThisSpeaking ? '⏹ 停止' : '🔊 读本段'}</button>
              <button type="button" class="para-mini-btn ${isThisLooping ? 'active-btn' : ''}" data-pact="loop">${isThisLooping ? '🔁 复读中' : '🔁 复读'}</button>
              <button type="button" class="para-mini-btn ${showSentences ? 'active-btn' : ''}" data-pact="sentences">${showSentences ? '收起逐句' : '逐句'}</button>
              ${trans ? `<button type="button" class="para-mini-btn" data-pact="trans">${showThisTrans ? '隐译文' : '译本段'}</button>` : ''}
              <button type="button" class="para-mini-btn" data-pact="grammar">${grammarText ? '隐拆解' : '句法'}</button>
              <button type="button" class="para-mini-btn" data-pact="save">⭐ 摘抄</button>
            </div>
          </div>
          ${ui.blindListen && !isPeeked ? '<div class="blind-hint">🙈 盲听中 · 点击下方模糊段落可临时核对原文</div>' : ''}
          <p class="${blindCls}" style="margin:0;">${renderInteractiveParagraph(p, article.target_words)}</p>
          ${sentencesHtml}
          ${showThisTrans && trans ? `<div class="para-cn">${escapeHtml(trans)}</div>` : ''}
          ${grammarText ? `<div class="para-grammar-box">${escapeHtml(grammarText)}</div>` : ''}
        </div>`;
    })
    .join('');

  if (ui.blindListen) {
    bodyEl.querySelectorAll('.blind-blur').forEach((pEl) => {
      pEl.addEventListener('click', (e) => {
        const idx = Number(pEl.closest('.art-para-block').dataset.pidx);
        const pKey = `${article.id}:${idx}`;
        if (!ui.peekedParas.has(pKey)) {
          e.stopPropagation();
          ui.peekedParas.add(pKey);
          renderReadTab();
        }
      });
    });
  }

  bodyEl.querySelectorAll('.para-mini-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.closest('.art-para-block').dataset.pidx);
      const pKey = `${article.id}:${idx}`;
      const act = btn.dataset.pact;
      if (act === 'speak') {
        if (ui.speakingParaIdx === idx) {
          ui.loopParaIdx = null;
          stopSpeaking();
          ui.speakingParaIdx = null;
          updateSpeechButtonsUI();
          return;
        }
        ui.loopParaIdx = null;
        stopSpeaking();
        playParagraph(idx, false);
      } else if (act === 'loop') {
        if (ui.loopParaIdx === idx) {
          ui.loopParaIdx = null;
          stopSpeaking();
          ui.speakingParaIdx = null;
          updateSpeechButtonsUI();
          return;
        }
        ui.loopParaIdx = idx;
        stopSpeaking();
        playParagraph(idx, true);
      } else if (act === 'save') {
        saveFavoriteSentence({
          en: article.paragraphs[idx],
          cn: article.translations?.[idx] || '',
          source: `《${article.title}》[${String.fromCharCode(65 + idx)}]段`,
        });
      } else if (act === 'sentences') {
        if (ui.paraSentencesShown.has(pKey)) ui.paraSentencesShown.delete(pKey);
        else ui.paraSentencesShown.add(pKey);
        renderReadTab();
      } else if (act === 'trans') {
        if (ui.paraTransShown.has(pKey)) ui.paraTransShown.delete(pKey);
        else ui.paraTransShown.add(pKey);
        renderReadTab();
      } else if (act === 'grammar') {
        if (ui.paraGrammar[pKey]) {
          delete ui.paraGrammar[pKey];
          renderReadTab();
          return;
        }
        btn.textContent = '拆解中...';
        btn.disabled = true;
        try {
          const res = await analyzeParagraphWithLLM(state.settings, article.paragraphs[idx], article.exam_type || 'cet4');
          ui.paraGrammar[pKey] = res.trim();
          renderReadTab();
        } catch (err) {
          showToast(`拆解失败: ${err.message}`, 3500);
          renderReadTab();
        }
      }
    });
  });

  bodyEl.querySelectorAll('[data-sact]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const text = btn.dataset.stext || '';
      const pidx = Number(btn.closest('.art-para-block')?.dataset.pidx ?? 0);
      if (btn.dataset.sact === 'speak') {
        speakText(text, state.settings.ttsAccent || 'us', null, state.settings.ttsRate || 1.0);
      } else if (btn.dataset.sact === 'save') {
        saveFavoriteSentence({
          en: text,
          cn: '',
          source: `《${article.title}》[${String.fromCharCode(65 + pidx)}]段`,
        });
      }
    });
  });

  bodyEl.querySelectorAll('.target-word, .plain-word').forEach((el) => {
    el.addEventListener('click', () => {
      const pidx = Number(el.closest('.art-para-block')?.dataset.pidx ?? -1);
      const paraText = pidx >= 0 ? article.paragraphs[pidx] : '';
      openWordGloss(el.dataset.word, paraText.slice(0, 220));
    });
  });

  const covDetails = $('coverage-chips')?.closest('.coverage-details');
  if (covDetails) covDetails.classList.toggle('hidden', !article.target_words.length);
  const missedSet = new Set(article.missed_words.map((w) => w.toLowerCase()));
  $('coverage-chips').innerHTML = article.target_words
    .map((w) => {
      const isMiss = missedSet.has(w.toLowerCase());
      return `<span class="cov-chip ${isMiss ? 'cov-missed' : 'cov-used'}" data-word="${escapeHtml(w)}">${escapeHtml(w)}</span>`;
    })
    .join('');
  $('coverage-chips').querySelectorAll('.cov-chip').forEach((el) => {
    el.addEventListener('click', () => openWordGloss(el.dataset.word));
  });

  const hasMissed = article.missed_words.length > 0;
  $('btn-copy-missed').classList.toggle('hidden', !hasMissed);
  $('btn-fill-missed').classList.toggle('hidden', !hasMissed);
  $('fill-missed-status').classList.add('hidden');

  const syns = Array.isArray(article.synonyms) ? article.synonyms : [];
  $('synonyms-summary-mini').textContent = syns.length ? `${syns.length} 组` : '点击提取';
  $('synonyms-list').innerHTML = syns.length
    ? syns
        .map(
          (s) => `
        <div class="syn-item">
          <div><strong>${escapeHtml(s.word || '')}</strong> ≈ <span style="color:var(--accent);font-weight:600;">${escapeHtml(s.syn || '')}</span></div>
          ${s.note_cn ? `<div class="meta-text" style="margin-top:2px;">${escapeHtml(s.note_cn)}</div>` : ''}
        </div>`
        )
        .join('')
    : `<div class="meta-text">暂无同义替换笔记，点击下方「✨ AI 提取本文同义替换」即可汇总${escapeHtml(examProf.short)}常考同义改写。</div>`;
  $('synonyms-status').classList.add('hidden');
}

function syncGeneratorExamPreset(examType) {
  const prof = getExamProfile(examType);
  const lenSel = $('gen-length');
  if (lenSel) {
    const target = String(prof.defaultWordCount >= 620 ? 650 : 500);
    if (Array.from(lenSel.options).some((o) => o.value === target)) {
      lenSel.value = target;
    }
  }
  const defaults = new Set(prof.defaultTypes || ['careful_reading', 'banked_cloze']);
  document.querySelectorAll('#gen-qtypes input[type="checkbox"]').forEach((c) => {
    c.checked = defaults.has(c.value);
  });
}

function openGenerateSheet(override = null) {
  ui.overrideWords = override;
  const modeSel = $('gen-batch-mode');
  const examSel = $('gen-exam-type');
  if (examSel) {
    const preferredExam = override?.examType || state.settings.examTrack || 'cet4';
    examSel.value = EXAM_PROFILES[preferredExam] ? preferredExam : 'cet4';
    syncGeneratorExamPreset(examSel.value);
  }
  let selCount = 0;
  let poolCount = 0;

  if (override && Array.isArray(override.words) && override.words.length) {
    selCount = override.words.length;
    poolCount = override.words.length;
    modeSel.value = 'single';
    modeSel.options[0].text = `${override.label || '专项抽词'}（共 ${selCount} 词，写 1 篇）`;
    modeSel.options[1].text = `仅使用以上 ${poolCount} 词写 1 篇`;
    modeSel.disabled = true;
  } else {
    const ctx = getPoolAndSelection();
    selCount = ctx.selectedInPool.length;
    poolCount = ctx.poolWords.length;
    if (!poolCount) {
      showToast('当前周期没有可用单词，可先同步或使用「离线词书抽词」');
      return;
    }
    modeSel.disabled = false;
    const step = ui.maxWords >= 9999 ? poolCount : ui.maxWords;
    const batchCount = Math.max(1, Math.ceil(poolCount / step));
    modeSel.options[0].text = `仅写 1 篇（用当前勾选的 ${selCount} 个词）`;
    modeSel.options[1].text = `连续写完 ${batchCount} 篇系列文章（每篇约 ${step} 词，覆盖全部 ${poolCount} 词）`;
  }

  $('gen-word-count').textContent = modeSel.value === 'all_batches' ? poolCount : selCount;

  const hasKey = Boolean(
    state.settings.llmApiKey?.trim() ||
      state.settings.llmBaseUrl?.includes('localhost') ||
      state.settings.llmBaseUrl?.includes('127.0.0.1')
  );
  $('llm-warning-banner').classList.toggle('hidden', hasKey);

  if (!ui.isGenerating) {
    $('btn-generate-ai').disabled = false;
    $('btn-generate-ai').textContent = '开始生成';
    $('btn-stop-batch-gen')?.classList.add('hidden');
    $('gen-status').classList.add('hidden');
  }
  const resumeBtn = $('btn-resume-batch-gen');
  if (resumeBtn) {
    const rem = ui.pendingBatches ? ui.pendingBatches.batches.length - ui.pendingBatches.nextIdx : 0;
    resumeBtn.classList.toggle('hidden', rem <= 0);
    if (rem > 0) resumeBtn.textContent = `▶ 继续剩余 (${rem}篇)`;
  }
  $('gen-modal').classList.remove('hidden');
}

function gatherGeneratorParams() {
  const qtypes = Array.from(
    document.querySelectorAll('#gen-qtypes input[type="checkbox"]:checked')
  ).map((c) => c.value);
  const examType = $('gen-exam-type')?.value || state.settings.examTrack || 'cet4';
  if (ui.overrideWords && Array.isArray(ui.overrideWords.words)) {
    return {
      words: [...ui.overrideWords.words],
      allPoolWords: [...ui.overrideWords.words],
      windowMode: '1d',
      dateRangeLabel: ui.overrideWords.label || '专项词汇',
      examType,
      difficulty: $('gen-difficulty').value,
      targetWordCount: Number($('gen-length').value || 500),
      topicPreference: $('gen-topic').value,
      questionTypes: qtypes,
    };
  }
  const ctx = getPoolAndSelection();
  return {
    words: ctx.selectedInPool.map((w) => w.spelling),
    allPoolWords: ctx.poolWords.map((w) => w.spelling),
    windowMode: ui.windowMode,
    dateRangeLabel: ctx.startDate === ctx.endDate ? ctx.endDate : `${ctx.startDate} ~ ${ctx.endDate}`,
    examType,
    difficulty: $('gen-difficulty').value,
    targetWordCount: Number($('gen-length').value || 500),
    topicPreference: $('gen-topic').value,
    questionTypes: qtypes,
  };
}

async function createArticleFromPayload(payload, { windowMode, dateRangeLabel, difficulty, examType = 'cet4', targetWords, source = 'llm' }) {
  if (!payload || !Array.isArray(payload.paragraphs) || !payload.paragraphs.length) {
    throw new Error('生成的数据缺少文章段落 (paragraphs)');
  }
  const { used, missed } = analyzeWordCoverage(
    payload.paragraphs,
    targetWords,
    payload.word_glosses || {}
  );
  const prof = getExamProfile(examType);
  const article = {
    id: Date.now(),
    created_at: new Date().toISOString(),
    window_mode: windowMode,
    date_range_label: dateRangeLabel,
    exam_type: examType,
    is_past_paper: false,
    title: payload.title || `Generated ${prof.short} Article`,
    subtitle_cn: payload.subtitle_cn || '',
    topic: payload.topic || '',
    difficulty,
    paragraphs: payload.paragraphs,
    translations: Array.isArray(payload.translations) ? payload.translations : [],
    target_words: targetWords,
    used_words: used,
    missed_words: missed,
    word_glosses: payload.word_glosses || {},
    synonyms: Array.isArray(payload.synonyms) ? payload.synonyms : [],
    questions: payload.questions || {},
    source,
  };
  state.articles.unshift(article);
  recordDailyActivity(state, 'read');
  await saveState(state);
  ui.currentArticleId = article.id;
  ui.activeQuizType = pickDefaultQuizTypeForArticle(article);
  return article;
}

async function generateOneBatch(params, statusEl, batchLabel = '') {
  const prompt = buildArticlePrompt(params);
  let lastLen = 0;
  const raw = await callLLMStream({
    baseUrl: state.settings.llmBaseUrl,
    apiKey: state.settings.llmApiKey,
    model: state.settings.llmModel,
    messages: [
      { role: 'system', content: 'You output strictly valid JSON only.' },
      { role: 'user', content: prompt },
    ],
    temperature: 0.7,
    onProgress: (acc) => {
      if (acc.length - lastLen >= 40) {
        lastLen = acc.length;
        const titleMatch = acc.match(/"title"\s*:\s*"([^"]+)"/);
        const titleHint = titleMatch ? `《${titleMatch[1]}》` : '';
        setStatus(statusEl, `${batchLabel}生成中 ${titleHint}（${acc.length} 字）...`);
      }
    },
  });

  const parsed = await extractOrRepairJson(raw, state.settings, (msg) =>
    setStatus(statusEl, `${batchLabel}${msg}`)
  );
  return createArticleFromPayload(parsed, {
    windowMode: params.windowMode,
    dateRangeLabel: batchLabel ? `${params.dateRangeLabel} · ${batchLabel.trim()}` : params.dateRangeLabel,
    difficulty: params.difficulty,
    examType: params.examType || 'cet4',
    targetWords: params.words,
    source: 'llm',
  });
}

async function handleGenerateStart(resumePending = false) {
  if (ui.isGenerating) return;

  const mode = resumePending ? 'all_batches' : $('gen-batch-mode').value;
  const params = resumePending && ui.pendingBatches ? ui.pendingBatches.params : gatherGeneratorParams();
  const btn = $('btn-generate-ai');
  const stopBtn = $('btn-stop-batch-gen');
  const resumeBtn = $('btn-resume-batch-gen');
  const statusEl = $('gen-status');

  if (!resumePending && mode === 'single' && !params.words.length) {
    showToast('请至少勾选 1 个单词再生成');
    return;
  }
  if (!resumePending && mode === 'all_batches' && !params.allPoolWords.length) {
    showToast('当前周期没有单词');
    return;
  }

  ui.isGenerating = true;
  ui.batchStopRequested = false;
  btn.disabled = true;
  btn.textContent = '生成中...';
  resumeBtn?.classList.add('hidden');
  setKeepScreenOn(true);

  try {
    if (mode === 'single') {
      setStatus(statusEl, `正在用 ${params.words.length} 词创作文章...`);
      const art = await generateOneBatch(params, statusEl);
      ui.overrideWords = null;
      ui.pendingBatches = null;
      $('gen-modal').classList.add('hidden');
      ui.readSubMode = 'article';
      switchTab('read');
      showToast(`生成完成：融入 ${art.used_words.length}/${art.target_words.length} 词`);
    } else {
      const step = ui.maxWords >= 9999 ? params.allPoolWords.length : ui.maxWords;
      let batches = [];
      let startIdx = 0;
      let avoidTopics = [];
      if (resumePending && ui.pendingBatches) {
        batches = ui.pendingBatches.batches;
        startIdx = ui.pendingBatches.nextIdx;
        avoidTopics = [...ui.pendingBatches.avoidTopics];
      } else {
        for (let i = 0; i < params.allPoolWords.length; i += step) {
          batches.push(params.allPoolWords.slice(i, i + step));
        }
      }
      if (batches.length > 1) stopBtn?.classList.remove('hidden');

      let completedThisRun = 0;
      for (let i = startIdx; i < batches.length; i += 1) {
        if (ui.batchStopRequested) {
          ui.pendingBatches = { params, batches, nextIdx: i, avoidTopics };
          setStatus(statusEl, `已停止后续生成，前 ${i} 篇已保存（剩余 ${batches.length - i} 篇可随时点「继续剩余」）`, 'info');
          showToast(`已保留前 ${i} 篇，可稍后继续剩余 ${batches.length - i} 篇`);
          return;
        }
        setStatus(statusEl, `正在写第 ${i + 1}/${batches.length} 篇（${batches[i].length} 词）...`);
        try {
          const art = await generateOneBatch(
            { ...params, words: batches[i], avoidTopics: [...avoidTopics] },
            statusEl,
            `[${i + 1}/${batches.length}] `
          );
          if (art.topic) avoidTopics.push(art.topic);
          completedThisRun += 1;
          ui.pendingBatches = { params, batches, nextIdx: i + 1, avoidTopics };
        } catch (batchErr) {
          if (i > startIdx) {
            ui.pendingBatches = { params, batches, nextIdx: i, avoidTopics };
            throw new Error(`第 ${i + 1} 篇出错（前 ${completedThisRun} 篇已保存，可点继续剩余重试）：${batchErr.message}`);
          }
          throw batchErr;
        }
      }
      ui.pendingBatches = null;
      $('gen-modal').classList.add('hidden');
      ui.readSubMode = 'article';
      switchTab('read');
      showToast(`已连续写完 ${batches.length} 篇系列文章！`);
    }
  } catch (err) {
    setStatus(statusEl, `生成失败: ${err.message}`, 'error');
    statusEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    showToast(err.message, 4000);
  } finally {
    setKeepScreenOn(false);
    ui.isGenerating = false;
    stopBtn?.classList.add('hidden');
    btn.disabled = false;
    btn.textContent = '开始生成';
    if (ui.pendingBatches && ui.pendingBatches.nextIdx < ui.pendingBatches.batches.length) {
      const rem = ui.pendingBatches.batches.length - ui.pendingBatches.nextIdx;
      resumeBtn?.classList.remove('hidden');
      if (resumeBtn) resumeBtn.textContent = `▶ 继续剩余 (${rem}篇)`;
    }
  }
}

async function handleFillMissedWords() {
  const article = getActiveArticle();
  if (!article || !article.missed_words.length) return;

  const btn = $('btn-fill-missed');
  const statusEl = $('fill-missed-status');
  btn.disabled = true;
  setStatus(statusEl, `正在用 ${article.missed_words.length} 个未用词补写段落...`);

  try {
    const prompt = buildMissedWordsBridgePrompt(article, article.missed_words);
    const raw = await callLLMStream({
      baseUrl: state.settings.llmBaseUrl,
      apiKey: state.settings.llmApiKey,
      model: state.settings.llmModel,
      messages: [
        { role: 'system', content: 'You output strictly valid JSON only.' },
        { role: 'user', content: prompt },
      ],
      temperature: 0.7,
      onProgress: (acc) => setStatus(statusEl, `补写中（${acc.length} 字）...`),
    });
    const parsed = await extractOrRepairJson(raw, state.settings);
    const extraParas = Array.isArray(parsed.paragraphs) ? parsed.paragraphs : [];
    const extraTrans = Array.isArray(parsed.translations) ? parsed.translations : [];
    if (!extraParas.length) throw new Error('未返回续写段落');

    article.paragraphs = [...article.paragraphs, ...extraParas];
    article.translations = [...(article.translations || []), ...extraTrans];
    article.word_glosses = { ...(article.word_glosses || {}), ...(parsed.word_glosses || {}) };

    const cov = analyzeWordCoverage(article.paragraphs, article.target_words, article.word_glosses);
    article.used_words = cov.used;
    article.missed_words = cov.missed;
    await saveState(state);
    renderReadTab();
    showToast(`补全完成：覆盖 ${cov.used.length}/${article.target_words.length}`);
  } catch (err) {
    setStatus(statusEl, `补写失败: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
  }
}

let quizTimerInterval = null;
const TIMED_QTYPE_MINS = {
  careful_reading: 9,
  banked_cloze: 7,
  cloze_mc: 15,
  paragraph_matching: 8,
  new_type: 10,
  listening: 25,
};

function splitTextForListening(text) {
  return String(text || '')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function stopListeningPlayback() {
  ui.listeningPlayingCues = false;
  ui.listeningCueIdx = -1;
  stopSpeaking();
  if (ui.listeningAudio) {
    try {
      ui.listeningAudio.pause();
    } catch {
      // ignore
    }
  }
}

function playListeningCuesFrom(startIdx = 0) {
  if (!Array.isArray(ui.listeningCues) || !ui.listeningCues.length) return;
  if (ui.listeningAudio) {
    try {
      ui.listeningAudio.pause();
    } catch {
      // ignore
    }
  }
  const idx = Math.max(0, startIdx);
  if (idx >= ui.listeningCues.length) {
    stopListeningPlayback();
    updateListeningCueUI();
    return;
  }
  ui.listeningPlayingCues = true;
  ui.listeningCueIdx = idx;
  updateListeningCueUI();
  const cue = ui.listeningCues[idx];
  speakText(
    cue.text,
    cue.accent || state.settings.ttsAccent || 'us',
    () => {
      if (!ui.listeningPlayingCues) return;
      playListeningCuesFrom(idx + 1);
    },
    ui.listeningRate || 1.0
  );
}

function updateListeningCueUI() {
  const statusEl = $('listening-cue-status');
  const playBtn = $('btn-listening-play');
  const seekEl = $('listening-seek');
  const timeEl = $('listening-time');
  if (statusEl && ui.listeningCues.length && !ui.listeningAudioSrc) {
    const cur = ui.listeningCues[ui.listeningCueIdx];
    statusEl.textContent = cur
      ? `${cur.label} (${ui.listeningCueIdx + 1}/${ui.listeningCues.length})`
      : `准备就绪（共 ${ui.listeningCues.length} 段语音，点击播放）`;
    if (playBtn) playBtn.textContent = ui.listeningPlayingCues ? '⏸' : '▶';
    if (seekEl) {
      seekEl.max = String(Math.max(1, ui.listeningCues.length - 1));
      seekEl.value = String(Math.max(0, ui.listeningCueIdx));
    }
    if (timeEl) {
      timeEl.textContent = `${Math.max(0, ui.listeningCueIdx + 1)}/${ui.listeningCues.length}`;
    }
  }
  document.querySelectorAll('.listening-cue-line').forEach((el) => {
    el.classList.toggle('is-active-cue', Number(el.dataset.cueIdx) === ui.listeningCueIdx);
  });
}

function formatSecMMSS(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function getTimerElapsedSec(stateKey) {
  const t = ui.quizTimers[stateKey];
  if (!t) return 0;
  const extra = t.runningSince ? Date.now() - t.runningSince : 0;
  return Math.floor((t.elapsedMs + extra) / 1000);
}

function freezeActiveQuizTimer() {
  const key = ui.activeTimerKey;
  const t = key ? ui.quizTimers[key] : null;
  if (t && t.runningSince) {
    t.elapsedMs += Date.now() - t.runningSince;
    t.runningSince = null;
  }
}

function clearQuizTimerTicker() {
  if (quizTimerInterval) {
    clearInterval(quizTimerInterval);
    quizTimerInterval = null;
  }
}

function stopQuizTimer() {
  freezeActiveQuizTimer();
  clearQuizTimerTicker();
}

function pauseQuizTimerOnAway() {
  const key = ui.activeTimerKey;
  const t = key ? ui.quizTimers[key] : null;
  if (t && !t.paused && t.runningSince) {
    t.autoPaused = true;
  }
  flushActiveQuizProgress(true);
  clearQuizTimerTicker();
}

function resumeQuizTimerOnRead() {
  const article = getActiveArticle();
  const key = ui.activeTimerKey;
  const t = key ? ui.quizTimers[key] : null;
  if (article && key && key.startsWith(`${article.id}:`) && t && t.autoPaused) {
    t.autoPaused = false;
    if (!t.paused && !t.runningSince) {
      t.runningSince = Date.now();
    }
  }
}

function renderTimerBadgeText(el, stateKey, qtype) {
  const t = ui.quizTimers[stateKey];
  const suggestMin = TIMED_QTYPE_MINS[qtype];
  if (!el || !t || !suggestMin) return;
  const sec = getTimerElapsedSec(stateKey);
  if (t.paused) {
    el.className = 'pill pill-blue';
    el.textContent = `⏸ 已暂停 ${formatSecMMSS(sec)} · ▶`;
  } else {
    el.className = 'pill pill-gray';
    el.textContent = `⏱ ${formatSecMMSS(sec)} / 建议${suggestMin}分 · ⏸`;
  }
}

function syncQuizTimer(stateKey, qtype, graded, attemptObj = null) {
  clearQuizTimerTicker();
  if (ui.activeTimerKey && ui.activeTimerKey !== stateKey) {
    freezeActiveQuizTimer();
  }
  const badge = $('quiz-timer-badge');
  if (!badge) return;
  const suggestMin = TIMED_QTYPE_MINS[qtype];
  if (!suggestMin) {
    ui.activeTimerKey = '';
    badge.classList.add('hidden');
    return;
  }
  badge.classList.remove('hidden');
  if (graded) {
    ui.activeTimerKey = '';
    const dur = attemptObj?.durationSec || 0;
    badge.className = 'pill pill-gray';
    badge.textContent = dur > 0 ? `⏱ 用时 ${formatSecMMSS(dur)}` : `⏱ 已批改`;
    return;
  }
  if (!ui.quizTimers[stateKey]) {
    ui.quizTimers[stateKey] = { elapsedMs: 0, runningSince: Date.now(), paused: false, autoPaused: false };
  }
  const t = ui.quizTimers[stateKey];
  t.autoPaused = false;
  if (!t.paused && !t.runningSince) {
    t.runningSince = Date.now();
  }
  ui.activeTimerKey = stateKey;

  const update = () => {
    const el = $('quiz-timer-badge');
    if (!el || $('subview-quiz').classList.contains('hidden')) {
      clearQuizTimerTicker();
      return;
    }
    renderTimerBadgeText(el, stateKey, qtype);
  };
  update();
  if (!t.paused) {
    quizTimerInterval = setInterval(update, 1000);
  }
}

function renderQuizArticleBar(article) {
  const list = state.articles || [];
  const idx = Math.max(0, list.findIndex((a) => a.id === article?.id));
  const idxEl = $('quiz-article-idx');
  const titleEl = $('quiz-article-title');
  const prevBtn = $('btn-quiz-prev-art');
  const nextBtn = $('btn-quiz-next-art');
  if (idxEl) idxEl.textContent = list.length ? `${idx + 1}/${list.length}` : '0/0';
  const sec = article?.paper_section || '';
  const rawTitle = article?.title || article?.topic || '未命名文章';
  const barText = sec
    ? (rawTitle && rawTitle !== sec && !rawTitle.startsWith(sec) ? `${sec} · ${rawTitle}` : rawTitle)
    : rawTitle;
  if (titleEl) titleEl.textContent = barText;
  if (prevBtn) prevBtn.disabled = idx <= 0;
  if (nextBtn) nextBtn.disabled = idx < 0 || idx >= list.length - 1;
}

function triggerSlideAnim(box, dir) {
  if (!box) return;
  box.classList.remove('slide-next', 'slide-prev');
  void box.offsetWidth;
  box.classList.add(dir > 0 ? 'slide-next' : 'slide-prev');
}

function triggerQuizSlideAnim(dir) {
  triggerSlideAnim($('quiz-content'), dir);
}

function switchReadSubMode(targetMode, slideDir = 0) {
  saveCurrentScrollPos();
  flushActiveQuizProgress(false);
  ui.readSubMode = targetMode;
  showFloatingChrome();
  renderReadTab();
  if (slideDir !== 0) {
    triggerSlideAnim(targetMode === 'article' ? $('subview-article') : $('quiz-content'), slideDir);
  }
  restoreScrollPos();
}

function navigateQuizArticle(delta, targetQuizType = null, targetSubMode = null) {
  const list = state.articles || [];
  if (list.length <= 1) {
    showToast('当前只有 1 篇文章');
    return false;
  }
  const cur = getActiveArticle();
  const curIdx = Math.max(0, list.findIndex((a) => a.id === cur?.id));
  const nextIdx = curIdx + delta;
  if (nextIdx < 0 || nextIdx >= list.length) {
    showToast(delta > 0 ? '已经是最后一篇文章了' : '已经是第一篇文章了');
    return false;
  }
  saveCurrentScrollPos();
  flushActiveQuizProgress(true);
  const nextArt = list[nextIdx];
  ui.currentArticleId = nextArt.id;
  if (targetQuizType) {
    ui.activeQuizType = targetQuizType;
  } else {
    const order = getQuizTypeOrderForArticle(nextArt);
    if (!order.includes(ui.activeQuizType) || !nextArt.questions?.[ui.activeQuizType]) {
      ui.activeQuizType = pickDefaultQuizTypeForArticle(nextArt);
    }
  }
  if (targetSubMode) ui.readSubMode = targetSubMode;
  showFloatingChrome();
  renderReadTab();
  triggerSlideAnim(ui.readSubMode === 'article' ? $('subview-article') : $('quiz-content'), delta);
  restoreScrollPos();
  const label = ui.readSubMode === 'article' ? '精读文章' : (QUIZ_TYPE_LABELS[ui.activeQuizType] || '');
  showToast(`第 ${nextIdx + 1}/${list.length} 篇 · ${label}`, 1800);
  return true;
}

function navigateQuizStep(delta) {
  const article = getActiveArticle();
  const order = getQuizTypeOrderForArticle(article);
  const curIdx = order.indexOf(ui.activeQuizType);
  const nextIdx = (curIdx === -1 ? 0 : curIdx) + delta;
  if (nextIdx >= 0 && nextIdx < order.length) {
    saveCurrentScrollPos();
    flushActiveQuizProgress(true);
    ui.activeQuizType = order[nextIdx];
    showFloatingChrome();
    renderReadTab();
    triggerQuizSlideAnim(delta);
    restoreScrollPos();
    return true;
  }
  if (delta < 0) {
    switchReadSubMode('article', -1);
    return true;
  }
  const list = state.articles || [];
  const curArtIdx = Math.max(0, list.findIndex((a) => a.id === article?.id));
  const nextArt = list[curArtIdx + 1];
  const nextOrder = getQuizTypeOrderForArticle(nextArt);
  return navigateQuizArticle(1, nextOrder[0] || 'careful_reading');
}

function bindHorizontalSwipe(el, onSwipe) {
  if (!el) return;
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let ignore = false;
  el.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1 || document.querySelector('.modal-backdrop:not(.hidden)')) {
        ignore = true;
        return;
      }
      const tag = e.target?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT' || e.target?.isContentEditable) {
        ignore = true;
        return;
      }
      ignore = false;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startTime = Date.now();
    },
    { passive: true }
  );
  el.addEventListener(
    'touchend',
    (e) => {
      if (ignore || e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      const dt = Date.now() - startTime;
      if (dt < 850 && Math.abs(dx) >= 56 && Math.abs(dx) > Math.abs(dy) * 1.6) {
        showFloatingChrome();
        onSwipe(dx < 0 ? 1 : -1);
      }
    },
    { passive: true }
  );
}

function openQuizPickerSheet({ title, hasValue, options, singleCol = false, onSelect }) {
  $('quiz-picker-title').textContent = title || '选择答案';
  $('btn-quiz-picker-clear').classList.toggle('hidden', !hasValue);
  openQuizPickerSheet._onSelect = onSelect;
  const body = $('quiz-picker-body');
  const autoSingle = singleCol || (options || []).some((o) => String(o.label || '').length > 36);
  body.classList.toggle('is-single-col', Boolean(autoSingle));
  body.innerHTML = (options || [])
    .map(
      (opt) => `
      <button type="button" class="quiz-picker-opt ${opt.picked ? 'is-picked' : ''} ${opt.usedElsewhere ? 'is-used-elsewhere' : ''}" data-pick-val="${escapeHtml(opt.value)}">
        <strong>${escapeHtml(opt.label)}</strong>
        ${opt.sub ? `<span class="opt-sub">${escapeHtml(opt.sub)}</span>` : ''}
      </button>`
    )
    .join('');
  body.querySelectorAll('.quiz-picker-opt').forEach((el) => {
    el.addEventListener('click', () => {
      $('quiz-picker-modal').classList.add('hidden');
      onSelect?.(el.dataset.pickVal);
    });
  });
  $('quiz-picker-modal').classList.remove('hidden');
}

function renderQuizTypeTabs(article) {
  const tabsEl = $('quiz-type-tabs');
  if (!tabsEl) return;
  const order = getQuizTypeOrderForArticle(article);
  if (!order.includes(ui.activeQuizType)) {
    ui.activeQuizType = order[0] || 'careful_reading';
  }
  tabsEl.className = `segmented ${order.length <= 5 ? `seg-${order.length}` : 'seg-scroll'}`;
  tabsEl.innerHTML = order
    .map((qt) => {
      const hasQ = Boolean(article?.questions?.[qt]);
      const label = QUIZ_TYPE_LABELS[qt] || qt;
      return `<button type="button" class="seg-btn ${qt === ui.activeQuizType ? 'active' : ''}" data-qtype="${qt}">${escapeHtml(label)}${hasQ ? '' : '·'}</button>`;
    })
    .join('');
  tabsEl.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      saveCurrentScrollPos();
      flushActiveQuizProgress(true);
      ui.activeQuizType = btn.dataset.qtype;
      renderReadTab();
      restoreScrollPos();
    });
  });
}

function renderQuiz(article) {
  renderQuizArticleBar(article);
  renderQuizTypeTabs(article);

  const container = $('quiz-content');
  const examProf = getExamProfile(article.exam_type || 'cet4');
  let qData = article.questions?.[ui.activeQuizType];
  if (!qData && ui.activeQuizType === 'writing') {
    qData = {
      title: `Writing Practice: ${article.topic || article.title}`,
      prompt_cn: `结合文章《${article.title}》的主题，写一篇符合${examProf.short}要求的英文作文，尽量用上下列核心词：`,
      target_words: (article.target_words || []).slice(0, 6),
    };
  }
  if (!qData) {
    clearQuizTimerTicker();
    freezeActiveQuizTimer();
    ui.activeTimerKey = '';
    $('quiz-timer-badge')?.classList.add('hidden');
    $('btn-quiz-wrong-only')?.classList.add('hidden');
    container.innerHTML = `
      <div class="empty-hint">
        <p>本文尚未生成该题型</p>
        <button id="btn-gen-this-q" class="primary-btn sm">立即生成该题型</button>
      </div>`;
    $('btn-gen-this-q').addEventListener('click', () => generateExtraQuestions([ui.activeQuizType]));
    return;
  }

  const stateKey = `${article.id}:${ui.activeQuizType}`;
  const ans = ui.quizUserAnswers[stateKey] || {};
  const graded = Boolean(ui.quizGraded[stateKey]);
  const wrongOnly = isQuizWrongOnly(stateKey);
  const attemptObj = state.attempts?.[article.id]?.[ui.activeQuizType] || null;
  const historyList = state.attemptsHistory?.[stateKey] || [];
  const bestScore = historyList.length ? Math.max(...historyList.map((h) => h.score || 0)) : null;
  const histSummary =
    historyList.length > 1 && bestScore !== null
      ? ` ｜ 历史${historyList.length}次·最高${bestScore}`
      : '';
  syncQuizTimer(stateKey, ui.activeQuizType, graded, attemptObj);

  const wrongOnlyBtn = $('btn-quiz-wrong-only');
  const canFilterWrong =
    graded && ['careful_reading', 'banked_cloze', 'cloze_mc', 'paragraph_matching', 'new_type', 'listening'].includes(ui.activeQuizType);
  if (wrongOnlyBtn) {
    wrongOnlyBtn.classList.toggle('hidden', !canFilterWrong);
    wrongOnlyBtn.classList.toggle('active-pill', canFilterWrong && wrongOnly);
    wrongOnlyBtn.textContent = wrongOnly ? '看全部题' : '仅看错题';
  }

  if (ui.activeQuizType === 'careful_reading') {
    const qs = qData.questions || [];
    let score = 0;
    const html = qs
      .map((q, idx) => {
        const qid = String(q.id || idx + 1);
        const picked = ans[qid] || '';
        const isRight = picked === q.answer;
        if (graded && isRight) score += 1;
        if (graded && wrongOnly && isRight) return '';

        const optsHtml = Object.entries(q.options || {})
          .map(([letter, text]) => {
            let cls = '';
            if (graded) {
              if (letter === q.answer) cls = 'correct';
              else if (letter === picked && letter !== q.answer) cls = 'wrong';
            } else if (letter === picked) {
              cls = 'selected';
            }
            return `<div class="q-opt ${cls}" data-qid="${qid}" data-letter="${letter}"><strong>${letter}.</strong><span>${escapeHtml(text)}</span></div>`;
          })
          .join('');

        return `
          <div class="q-item">
            <div class="q-stem">${idx + 1}. ${escapeHtml(q.stem)}</div>
            <div class="q-options">${optsHtml}</div>
            ${graded ? `<div class="q-explain"><strong>答案 ${q.answer}</strong> · ${escapeHtml(q.explanation || '')}</div>` : ''}
          </div>`;
      })
      .join('');

    const durText = graded && attemptObj?.durationSec ? ` · 用时 ${formatSecMMSS(attemptObj.durationSec)}` : '';
    container.innerHTML = `
      ${graded ? `<div class="status-note success" style="margin-bottom:8px;">得分：${score} / ${qs.length}${durText}${histSummary}</div>` : ''}
      ${graded && wrongOnly && !html ? '<div class="empty-hint">🎉 本大题全部答对，没有错题！</div>' : html}
      <button id="btn-submit-quiz" class="primary-btn full-btn" style="margin-top:12px;">${graded ? '重新作答' : '提交批改'}</button>`;

    if (!graded) {
      container.querySelectorAll('.q-opt').forEach((el) => {
        el.addEventListener('click', () => {
          ui.quizUserAnswers[stateKey] = { ...ans, [el.dataset.qid]: el.dataset.letter };
          persistQuizProgress();
          renderReadTab();
        });
      });
    }
    $('btn-submit-quiz').addEventListener('click', async () => {
      if (graded) {
        ui.quizGraded[stateKey] = false;
        ui.quizUserAnswers[stateKey] = {};
        setQuizWrongOnly(stateKey, false);
        persistQuizProgress();
      } else {
        ui.quizGraded[stateKey] = true;
        state.wrongWords = state.wrongWords || {};
        for (let i = 0; i < qs.length; i += 1) {
          const q = qs[i];
          const qid = String(q.id || i + 1);
          const isRight = (ans[qid] || '') === q.answer;
          const stemLower = (q.stem || '').toLowerCase();
          for (const tw of article.target_words || []) {
            if (stemLower.includes(tw.toLowerCase())) {
              const k = tw.toLowerCase();
              if (!isRight) {
                state.wrongWords[k] = (state.wrongWords[k] || 0) + 1;
              } else if (state.wrongWords[k]) {
                state.wrongWords[k] -= 1;
                if (state.wrongWords[k] <= 0) delete state.wrongWords[k];
              }
            }
          }
        }
        await saveAttempt(article.id, 'careful_reading', score, qs.length);
        persistQuizProgress();
      }
      renderReadTab();
    });
  } else if (ui.activeQuizType === 'banked_cloze') {
    const bank = qData.word_bank || [];
    const answersMap = qData.answers || {};
    const explainsMap = qData.explanations || {};
    const bankMap = new Map(bank.map((b) => [b.letter, b]));
    const keys = Object.keys(answersMap).sort((a, b) => Number(a) - Number(b));

    const usedLetters = new Set(Object.values(ans).filter(Boolean));
    let score = 0;
    if (graded) {
      for (const num of keys) if (ans[num] === answersMap[num]) score += 1;
    }

    const passageHtml = escapeHtml(qData.passage || '').replace(/___(\d+)___/g, (_, num) => {
      const pickedLetter = ans[num] || '';
      const pickedObj = pickedLetter ? bankMap.get(pickedLetter) : null;
      let cls = 'cloze-inline-select';
      if (graded) cls += pickedLetter === answersMap[num] ? ' correct' : ' wrong';
      else if (pickedLetter) cls += ' filled';

      const btnLabel = pickedObj ? `${pickedLetter}. ${pickedObj.word}` : `(${num}) 选词 ▾`;
      const hint = graded && pickedLetter !== answersMap[num]
        ? `<span class="pill pill-red" style="margin-left:3px;">${answersMap[num]}.${escapeHtml(bankMap.get(answersMap[num])?.word || '')}</span>`
        : '';

      return `<button type="button" class="${cls}" data-blank="${num}" ${graded ? 'disabled' : ''}>${escapeHtml(btnLabel)}</button>${hint}`;
    });

    const bankHtml = bank
      .map(
        (b) =>
          `<div class="bank-item ${usedLetters.has(b.letter) ? 'used' : ''}"><strong>${b.letter}.</strong> ${escapeHtml(b.word)} <span class="meta-text">${escapeHtml(b.pos || '')}</span></div>`
      )
      .join('');

    const explainHtml = graded
      ? keys
          .filter((num) => !(wrongOnly && ans[num] === answersMap[num]))
          .map(
            (num) =>
              `<div class="q-explain"><strong>${num}. [${answersMap[num]} ${escapeHtml(bankMap.get(answersMap[num])?.word || '')}]</strong> ${escapeHtml(explainsMap[num] || '')}</div>`
          )
          .join('')
      : '';

    const durText = graded && attemptObj?.durationSec ? ` · 用时 ${formatSecMMSS(attemptObj.durationSec)}` : '';
    container.innerHTML = `
      ${graded ? `<div class="status-note success" style="margin-bottom:8px;">得分：${score} / ${keys.length}${durText}${histSummary}</div>` : ''}
      <div class="cloze-passage">${passageHtml}</div>
      <div class="word-bank">${bankHtml}</div>
      ${explainHtml}
      <button id="btn-submit-cloze" class="primary-btn full-btn" style="margin-top:12px;">${graded ? '重新作答' : '提交核对'}</button>`;

    if (!graded) {
      container.querySelectorAll('button.cloze-inline-select').forEach((btn) => {
        btn.addEventListener('click', () => {
          const blankNum = btn.dataset.blank;
          const curPicked = ans[blankNum] || '';
          openQuizPickerSheet({
            title: `第 (${blankNum}) 空选词`,
            hasValue: Boolean(curPicked),
            options: bank.map((b) => {
              const usedElsewhere = usedLetters.has(b.letter) && curPicked !== b.letter;
              return {
                value: b.letter,
                label: `${b.letter}. ${b.word}`,
                sub: `${b.pos || ''}${usedElsewhere ? ' · 他空已选' : curPicked === b.letter ? ' · 当前已选' : ''}`.replace(/^ · /, ''),
                picked: curPicked === b.letter,
                usedElsewhere,
              };
            }),
            onSelect: (val) => {
              const nextAns = { ...ans };
              if (val) nextAns[blankNum] = val;
              else delete nextAns[blankNum];
              ui.quizUserAnswers[stateKey] = nextAns;
              persistQuizProgress();
              renderReadTab();
            },
          });
        });
      });
    }
    $('btn-submit-cloze').addEventListener('click', async () => {
      if (graded) {
        ui.quizGraded[stateKey] = false;
        ui.quizUserAnswers[stateKey] = {};
        setQuizWrongOnly(stateKey, false);
        persistQuizProgress();
      } else {
        ui.quizGraded[stateKey] = true;
        state.wrongWords = state.wrongWords || {};
        for (const num of keys) {
          const rightWord = bankMap.get(answersMap[num])?.word?.toLowerCase();
          if (!rightWord) continue;
          if (ans[num] !== answersMap[num]) {
            state.wrongWords[rightWord] = (state.wrongWords[rightWord] || 0) + 1;
          } else if (state.wrongWords[rightWord]) {
            state.wrongWords[rightWord] -= 1;
            if (state.wrongWords[rightWord] <= 0) delete state.wrongWords[rightWord];
          }
        }
        await saveAttempt(article.id, 'banked_cloze', score, keys.length);
        persistQuizProgress();
      }
      renderReadTab();
    });
  } else if (ui.activeQuizType === 'paragraph_matching') {
    const stmts = qData.statements || [];
    const letters = (article.paragraphs || []).map((_, idx) => String.fromCharCode(65 + idx));
    let score = 0;

    const refParasHtml = (article.paragraphs || [])
      .map((p, idx) => `<p><span class="para-label">${String.fromCharCode(65 + idx)}</span>${escapeHtml(p)}</p>`)
      .join('');

    const stmtsHtml = stmts
      .map((st, idx) => {
        const sid = String(st.id || idx + 1);
        const rightAns = String(st.answer || '').trim().toUpperCase();
        const picked = ans[sid] || '';
        const isRight = picked === rightAns;
        if (graded && isRight) score += 1;
        if (graded && wrongOnly && isRight) return '';
        const stmtText = st.statement || st.text || '';
        return `
          <div class="q-item">
            <div class="q-stem">${sid}. ${escapeHtml(stmtText)}</div>
            <div class="row-gap">
              <button type="button" data-sid="${sid}" class="clean-input match-pick-btn ${picked ? 'picked' : ''}" ${graded ? 'disabled' : ''}>${picked ? `已选 [${picked}]` : '选择段落 ▾'}</button>
              ${graded ? (isRight ? '<span class="pill pill-green">✓</span>' : `<span class="pill pill-red">答案 [${rightAns}]</span>`) : ''}
            </div>
            ${graded && st.explanation ? `<div class="q-explain">${escapeHtml(st.explanation)}</div>` : ''}
          </div>`;
      })
      .join('');

    container.innerHTML = `
      <div class="matching-ref-box">
        <div class="block-head" style="margin-bottom:0;">
          <span style="font-size:13px;font-weight:600;">原文段落 ([A]~[${letters[letters.length - 1] || 'E'}])</span>
          <button id="btn-toggle-match-ref" class="link-btn">${ui.matchingRefExpanded ? '收起' : '展开'}</button>
        </div>
        <div class="matching-ref-body ${ui.matchingRefExpanded ? '' : 'hidden'}">${refParasHtml}</div>
      </div>
      ${graded ? `<div class="status-note success" style="margin-bottom:8px;">得分：${score} / ${stmts.length}${graded && attemptObj?.durationSec ? ` · 用时 ${formatSecMMSS(attemptObj.durationSec)}` : ''}${histSummary}</div>` : ''}
      ${graded && wrongOnly && !stmtsHtml ? '<div class="empty-hint">🎉 段落匹配全部答对！</div>' : stmtsHtml}
      <button id="btn-submit-match" class="primary-btn full-btn" style="margin-top:12px;">${graded ? '重新作答' : '提交匹配'}</button>`;

    $('btn-toggle-match-ref').addEventListener('click', () => {
      ui.matchingRefExpanded = !ui.matchingRefExpanded;
      renderReadTab();
    });
    if (!graded) {
      container.querySelectorAll('button[data-sid]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sid = btn.dataset.sid;
          const curPicked = ans[sid] || '';
          openQuizPickerSheet({
            title: `第 ${sid} 题匹配段落`,
            hasValue: Boolean(curPicked),
            options: letters.map((L) => ({
              value: L,
              label: `[${L}] 段`,
              sub: curPicked === L ? '当前已选' : '',
              picked: curPicked === L,
              usedElsewhere: false,
            })),
            onSelect: (val) => {
              const nextAns = { ...ans };
              if (val) nextAns[sid] = val;
              else delete nextAns[sid];
              ui.quizUserAnswers[stateKey] = nextAns;
              persistQuizProgress();
              renderReadTab();
            },
          });
        });
      });
    }
    $('btn-submit-match').addEventListener('click', async () => {
      if (graded) {
        ui.quizGraded[stateKey] = false;
        ui.quizUserAnswers[stateKey] = {};
        setQuizWrongOnly(stateKey, false);
        persistQuizProgress();
      } else {
        ui.quizGraded[stateKey] = true;
        await saveAttempt(article.id, 'paragraph_matching', score, stmts.length);
        persistQuizProgress();
      }
      renderReadTab();
    });
  } else if (ui.activeQuizType === 'cloze_mc') {
    const qs = qData.questions || [];
    const qMap = new Map(qs.map((q, idx) => [String(q.id || idx + 1), q]));
    let score = 0;
    if (graded) {
      for (const q of qs) {
        const qid = String(q.id);
        if (ans[qid] === q.answer) score += 1;
      }
    }

    const openBlankPicker = (qid) => {
      const q = qMap.get(String(qid));
      if (!q || graded) return;
      const curPicked = ans[qid] || '';
      openQuizPickerSheet({
        title: `完形填空 第 (${qid}) 空`,
        hasValue: Boolean(curPicked),
        options: Object.entries(q.options || {}).map(([letter, text]) => ({
          value: letter,
          label: `${letter}. ${text}`,
          sub: curPicked === letter ? '当前已选' : '',
          picked: curPicked === letter,
          usedElsewhere: false,
        })),
        onSelect: (val) => {
          const nextAns = { ...ans };
          if (val) nextAns[qid] = val;
          else delete nextAns[qid];
          ui.quizUserAnswers[stateKey] = nextAns;
          persistQuizProgress();
          renderReadTab();
        },
      });
    };

    const passageHtml = escapeHtml(qData.passage || '').replace(/___(\d+)___/g, (_, num) => {
      const q = qMap.get(String(num));
      const pickedLetter = ans[num] || '';
      const pickedWord = pickedLetter && q?.options?.[pickedLetter] ? q.options[pickedLetter] : '';
      let cls = 'cloze-inline-select';
      if (graded) cls += pickedLetter === q?.answer ? ' correct' : ' wrong';
      else if (pickedLetter) cls += ' filled';
      const label = pickedWord ? `(${num}) ${pickedWord}` : `(${num}) 选词 ▾`;
      const hint = graded && q && pickedLetter !== q.answer
        ? `<span class="pill pill-red" style="margin-left:3px;">${q.answer}.${escapeHtml(q.options?.[q.answer] || '')}</span>`
        : '';
      return `<button type="button" class="${cls}" data-cloze-mc="${num}" ${graded ? 'disabled' : ''}>${escapeHtml(label)}</button>${hint}`;
    });

    const pillsHtml = qs
      .map((q, idx) => {
        const qid = String(q.id || idx + 1);
        const picked = ans[qid] || '';
        const word = picked ? q.options?.[picked] || picked : '未选';
        const isRight = picked === q.answer;
        let cls = 'cloze-mc-pill';
        if (graded) cls += isRight ? ' is-correct' : ' is-wrong';
        else if (picked) cls += ' is-picked';
        return `<button type="button" class="${cls}" data-cloze-mc="${qid}" ${graded ? 'disabled' : ''}><span><strong>${qid}.</strong> ${escapeHtml(word)}</span><span>${picked || '▾'}</span></button>`;
      })
      .join('');

    const explainHtml = graded
      ? qs
          .filter((q) => !(wrongOnly && ans[String(q.id)] === q.answer))
          .map(
            (q) =>
              `<div class="q-explain"><strong>${q.id}. [${q.answer} ${escapeHtml(q.options?.[q.answer] || '')}]</strong> ${escapeHtml(q.explanation || '')}</div>`
          )
          .join('')
      : '';

    const durText = graded && attemptObj?.durationSec ? ` · 用时 ${formatSecMMSS(attemptObj.durationSec)}` : '';
    container.innerHTML = `
      ${graded ? `<div class="status-note success" style="margin-bottom:8px;">得分：${score} / ${qs.length}${durText}${histSummary}</div>` : ''}
      ${qData.passage ? `<div class="cloze-passage">${passageHtml}</div>` : ''}
      <div class="cloze-mc-grid">${pillsHtml}</div>
      ${explainHtml}
      <button id="btn-submit-cloze-mc" class="primary-btn full-btn" style="margin-top:12px;">${graded ? '重新作答' : '提交核对'}</button>`;

    if (!graded) {
      container.querySelectorAll('[data-cloze-mc]').forEach((btn) => {
        btn.addEventListener('click', () => openBlankPicker(btn.dataset.clozeMc));
      });
    }
    $('btn-submit-cloze-mc').addEventListener('click', async () => {
      if (graded) {
        ui.quizGraded[stateKey] = false;
        ui.quizUserAnswers[stateKey] = {};
        setQuizWrongOnly(stateKey, false);
        persistQuizProgress();
      } else {
        ui.quizGraded[stateKey] = true;
        state.wrongWords = state.wrongWords || {};
        for (const q of qs) {
          const qid = String(q.id);
          const rightOptWord = String(q.options?.[q.answer] || '').toLowerCase();
          if (/^[a-z-]{3,}$/.test(rightOptWord)) {
            if (ans[qid] !== q.answer) state.wrongWords[rightOptWord] = (state.wrongWords[rightOptWord] || 0) + 1;
            else if (state.wrongWords[rightOptWord]) {
              state.wrongWords[rightOptWord] -= 1;
              if (state.wrongWords[rightOptWord] <= 0) delete state.wrongWords[rightOptWord];
            }
          }
        }
        await saveAttempt(article.id, 'cloze_mc', score, qs.length);
        persistQuizProgress();
      }
      renderReadTab();
    });
  } else if (ui.activeQuizType === 'new_type') {
    const rawOpts = qData.options;
    const opts = Array.isArray(rawOpts)
      ? rawOpts.map((o) => ({ letter: String(o.letter || '').trim(), text: String(o.text || '') }))
      : Object.entries(rawOpts || {}).map(([letter, text]) => ({ letter: String(letter).trim(), text: String(text || '') }));
    const items = Array.isArray(qData.items) ? qData.items : [];
    const optMap = new Map(opts.map((o) => [o.letter, o.text]));
    const itemMap = new Map(items.map((it, idx) => [String(it.id || idx + 1), it]));
    const usedLetters = new Set(Object.values(ans).filter(Boolean));
    let score = 0;
    if (graded) {
      items.forEach((it, idx) => {
        const iid = String(it.id || idx + 1);
        if (ans[iid] === it.answer) score += 1;
      });
    }

    const optsHtml = opts
      .map((o) => `<div class="newtype-opt-card"><strong>${escapeHtml(o.letter)}.</strong> ${escapeHtml(o.text)}</div>`)
      .join('');

    const rawNtPassage =
      qData.passage ||
      ((article.paragraphs || []).some((p) => /\{\{\d+\}\}|___\d+___/.test(p))
        ? article.paragraphs.join('\n\n')
        : '');

    const passageHtml = rawNtPassage
      ? `<div class="cloze-passage" style="margin-bottom:10px;">${escapeHtml(rawNtPassage).replace(/(?:\{\{(\d+)\}\}|___(\d+)___)/g, (_, n1, n2) => {
          const num = n1 || n2;
          const it = itemMap.get(String(num));
          const picked = ans[num] || '';
          const isRight = it && picked === it.answer;
          let cls = 'cloze-inline-select';
          if (graded) cls += isRight ? ' correct' : ' wrong';
          else if (picked) cls += ' filled';
          const preview = picked ? `[${picked}] ${(optMap.get(picked) || '').slice(0, 14)}${(optMap.get(picked) || '').length > 14 ? '…' : ''}` : `(${num}) 选配 ▾`;
          const hint = graded && it && !isRight ? `<span class="pill pill-red" style="margin-left:3px;">答案 ${escapeHtml(it.answer)}</span>` : '';
          return `<button type="button" class="${cls}" data-ntid="${num}" ${graded ? 'disabled' : ''}>${escapeHtml(preview)}</button>${hint}`;
        })}</div>`
      : '';

    const itemsHtml = items
      .map((it, idx) => {
        const iid = String(it.id || idx + 1);
        const picked = ans[iid] || '';
        const isRight = picked === it.answer;
        if (graded && wrongOnly && isRight) return '';
        const itemLabel = it.prompt || it.stem || `第 ${iid} 空`;
        return `
          <div class="q-item">
            <div class="q-stem">${iid}. ${escapeHtml(itemLabel)}</div>
            <div class="row-gap">
              <button type="button" data-ntid="${iid}" class="clean-input match-pick-btn ${picked ? 'picked' : ''}" ${graded ? 'disabled' : ''}>${picked ? `已选 [${picked}] ${escapeHtml((optMap.get(picked) || '').slice(0, 26))}` : '选择匹配项 ▾'}</button>
              ${graded ? (isRight ? '<span class="pill pill-green">✓</span>' : `<span class="pill pill-red">答案 [${it.answer}]</span>`) : ''}
            </div>
            ${graded && it.explanation ? `<div class="q-explain">${escapeHtml(it.explanation)}</div>` : ''}
          </div>`;
      })
      .join('');

    const durText = graded && attemptObj?.durationSec ? ` · 用时 ${formatSecMMSS(attemptObj.durationSec)}` : '';
    container.innerHTML = `
      ${qData.instructions ? `<p class="meta-text" style="margin:0 0 8px;">${escapeHtml(qData.instructions)}</p>` : ''}
      ${passageHtml}
      <div class="matching-ref-box">
        <div class="block-head" style="margin-bottom:4px;">
          <span style="font-size:13px;font-weight:600;">备选段落/小标题 (${opts.length} 项)</span>
          <button id="btn-toggle-nt-opts" class="link-btn" type="button">${ui.matchingRefExpanded ? '收起' : '展开'}</button>
        </div>
        <div class="${ui.matchingRefExpanded ? '' : 'hidden'}">${optsHtml}</div>
      </div>
      ${graded ? `<div class="status-note success" style="margin-bottom:8px;">得分：${score} / ${items.length}${durText}${histSummary}</div>` : ''}
      ${graded && wrongOnly && !itemsHtml ? '<div class="empty-hint">🎉 新题型全部答对！</div>' : itemsHtml}
      <button id="btn-submit-newtype" class="primary-btn full-btn" style="margin-top:12px;">${graded ? '重新作答' : '提交核对'}</button>`;

    $('btn-toggle-nt-opts').addEventListener('click', () => {
      ui.matchingRefExpanded = !ui.matchingRefExpanded;
      renderReadTab();
    });
    if (!graded) {
      container.querySelectorAll('button[data-ntid]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const iid = btn.dataset.ntid;
          const curPicked = ans[iid] || '';
          openQuizPickerSheet({
            title: `新题型 第 ${iid} 题`,
            hasValue: Boolean(curPicked),
            singleCol: true,
            options: opts.map((o) => {
              const usedElsewhere = usedLetters.has(o.letter) && curPicked !== o.letter;
              const clipped = o.text.length > 140 ? `${o.text.slice(0, 140)}...` : o.text;
              return {
                value: o.letter,
                label: `[${o.letter}] ${clipped}`,
                sub: usedElsewhere ? '他题已选' : curPicked === o.letter ? '当前已选' : '',
                picked: curPicked === o.letter,
                usedElsewhere,
              };
            }),
            onSelect: (val) => {
              const nextAns = { ...ans };
              if (val) nextAns[iid] = val;
              else delete nextAns[iid];
              ui.quizUserAnswers[stateKey] = nextAns;
              persistQuizProgress();
              renderReadTab();
            },
          });
        });
      });
    }
    $('btn-submit-newtype').addEventListener('click', async () => {
      if (graded) {
        ui.quizGraded[stateKey] = false;
        ui.quizUserAnswers[stateKey] = {};
        setQuizWrongOnly(stateKey, false);
        persistQuizProgress();
      } else {
        ui.quizGraded[stateKey] = true;
        await saveAttempt(article.id, 'new_type', score, items.length);
        persistQuizProgress();
      }
      renderReadTab();
    });
  } else if (ui.activeQuizType === 'listening') {
    const rawSections = Array.isArray(qData.sections) && qData.sections.length
      ? qData.sections
      : Array.isArray(qData.questions) && qData.questions.length
      ? [{
          title: qData.title || article.paper_section || '听力理解',
          audio_url: qData.audio_url || '',
          dialogue: qData.dialogue || null,
          script: qData.script || qData.transcript || '',
          script_cn: qData.script_cn || '',
          questions: qData.questions,
        }]
      : [];
    const sections = rawSections;
    const topAudioUrl = qData.audio_url || '';
    const allQuestions = [];
    const cues = [];

    sections.forEach((sec, sIdx) => {
      const secTitle = sec.title || `Section ${sIdx + 1}`;
      const secScript = sec.script || sec.transcript || '';
      if (Array.isArray(sec.dialogue) && sec.dialogue.length) {
        sec.dialogue.forEach((line, lIdx) => {
          const sp = String(line.speaker || '').toUpperCase();
          cues.push({
            secIdx: sIdx,
            label: `${secTitle}${sp ? ` · ${sp}` : ''}`,
            text: line.text || line.en || '',
            accent: sp === 'M' || lIdx % 2 === 1 ? 'uk' : 'us',
          });
        });
      } else if (secScript) {
        splitTextForListening(secScript).forEach((sent) => {
          cues.push({ secIdx: sIdx, label: secTitle, text: sent, accent: state.settings.ttsAccent || 'us' });
        });
      }
      (sec.questions || []).forEach((q) => {
        allQuestions.push({ secIdx: sIdx, q });
        if (q.question_audio_prompt) {
          cues.push({ secIdx: sIdx, label: `Question ${q.id}`, text: q.question_audio_prompt, accent: 'us' });
        }
      });
    });

    ui.listeningCues = cues;
    const defaultAudioSrc = topAudioUrl || sections.find((s) => s.audio_url)?.audio_url || '';
    if (defaultAudioSrc && ui.listeningAudioSrc !== defaultAudioSrc) {
      ui.listeningAudioSrc = defaultAudioSrc;
    } else if (!defaultAudioSrc) {
      ui.listeningAudioSrc = '';
    }

    let score = 0;
    const scriptVisible = graded || ui.listeningShowScript;
    const sectionsHtml = sections
      .map((sec, sIdx) => {
        const qsHtml = (sec.questions || [])
          .map((q, qIdx) => {
            const qid = String(q.id || `${sIdx}_${qIdx + 1}`);
            const picked = ans[qid] || '';
            const isRight = picked === q.answer;
            if (graded && isRight) score += 1;
            if (graded && wrongOnly && isRight) return '';

            const optsHtml = Object.entries(q.options || {})
              .map(([letter, text]) => {
                let cls = '';
                if (graded) {
                  if (letter === q.answer) cls = 'correct';
                  else if (letter === picked && letter !== q.answer) cls = 'wrong';
                } else if (letter === picked) {
                  cls = 'selected';
                }
                return `<div class="q-opt ${cls}" data-qid="${qid}" data-letter="${letter}"><strong>${letter}.</strong><span>${escapeHtml(text)}</span></div>`;
              })
              .join('');

            const stemLine = q.stem
              ? `${q.id || qIdx + 1}. ${escapeHtml(q.stem)}`
              : `Question ${q.id || qIdx + 1}`;
            return `
              <div class="q-item">
                <div class="block-head" style="margin-bottom:6px;">
                  <div class="q-stem" style="margin-bottom:0;">${stemLine}</div>
                  ${
                    q.question_audio_prompt
                      ? `<button type="button" class="para-mini-btn" data-speak-q="${escapeHtml(q.question_audio_prompt)}">🔊 听题干</button>`
                      : ''
                  }
                </div>
                <div class="q-options">${optsHtml}</div>
                ${graded ? `<div class="q-explain"><strong>答案 ${q.answer}</strong> · ${escapeHtml(q.explanation || '')}</div>` : ''}
              </div>`;
          })
          .join('');

        if (graded && wrongOnly && !qsHtml) return '';

        const hasSectionAudio = Boolean(sec.audio_url || (topAudioUrl && Number.isFinite(Number(sec.start_sec))));
        let transcriptHtml = '';
        if (scriptVisible) {
          const secScript = sec.script || sec.transcript || '';
          if (Array.isArray(sec.dialogue) && sec.dialogue.length) {
            transcriptHtml = `<div class="listening-script-box">${sec.dialogue
              .map((line) => {
                const sp = line.speaker ? `<strong>${escapeHtml(line.speaker)}:</strong> ` : '';
                return `<div style="margin-bottom:5px;">
                  <div>${sp}${renderInteractiveParagraph(line.text || line.en || '', article.target_words)}</div>
                  ${line.cn ? `<div class="meta-text">${escapeHtml(line.cn)}</div>` : ''}
                </div>`;
              })
              .join('')}</div>`;
          } else if (secScript) {
            transcriptHtml = `<div class="listening-script-box">
              <div>${renderInteractiveParagraph(secScript, article.target_words)}</div>
              ${sec.script_cn ? `<div class="meta-text" style="margin-top:6px;">${escapeHtml(sec.script_cn)}</div>` : ''}
            </div>`;
          }
        }

        const firstCueIdx = cues.findIndex((c) => c.secIdx === sIdx);
        return `
          <div class="listening-sec-box">
            <div class="block-head" style="margin-bottom:8px;">
              <strong style="font-size:14px;">${escapeHtml(sec.title || `Section ${sIdx + 1}`)}</strong>
              ${
                hasSectionAudio
                  ? `<button type="button" class="icon-pill" data-sec-play="${sIdx}">🎧 播放本段</button>`
                  : firstCueIdx >= 0
                  ? `<button type="button" class="icon-pill" data-cue-play="${firstCueIdx}">🔊 朗读本段</button>`
                  : ''
              }
            </div>
            ${transcriptHtml}
            ${qsHtml}
          </div>`;
      })
      .join('');

    const hasRemoteAudio = Boolean(ui.listeningAudioSrc);
    const isPlayingRemote = Boolean(hasRemoteAudio && ui.listeningAudio && !ui.listeningAudio.paused);
    const durText = graded && attemptObj?.durationSec ? ` · 用时 ${formatSecMMSS(attemptObj.durationSec)}` : '';
    container.innerHTML = `
      <div class="listening-player-card">
        <div class="listening-ctrl-row">
          <button id="btn-listening-play" class="listening-play-btn" type="button">${isPlayingRemote || ui.listeningPlayingCues ? '⏸' : '▶'}</button>
          <input id="listening-seek" class="listening-seek" type="range" min="0" max="100" value="0" />
          <span id="listening-time" class="meta-text" style="min-width:68px;text-align:right;">${hasRemoteAudio ? '00:00' : `0/${cues.length}`}</span>
        </div>
        <div class="row-gap" style="margin-top:7px;justify-content:space-between;flex-wrap:wrap;">
          <span id="listening-cue-status" class="meta-text" style="flex:1;min-width:120px;">${
            hasRemoteAudio ? '原声音频' : '语音播放'
          }</span>
          <div class="row-gap">
            ${hasRemoteAudio ? '<button id="btn-listening-back5" class="icon-pill" type="button">-5s</button><button id="btn-listening-fwd5" class="icon-pill" type="button">+5s</button>' : ''}
            <button id="btn-listening-rate" class="icon-pill" type="button">${Number(ui.listeningRate || 1).toFixed(1)}x</button>
            ${!graded ? `<button id="btn-listening-script" class="icon-pill ${ui.listeningShowScript ? 'active-pill' : ''}" type="button">${ui.listeningShowScript ? '🙈 隐原文' : '👁 原文'}</button>` : ''}
          </div>
        </div>
      </div>
      ${graded ? `<div class="status-note success" style="margin-bottom:8px;">得分：${score} / ${allQuestions.length}${durText}${histSummary}</div>` : ''}
      ${graded && wrongOnly && !sectionsHtml ? '<div class="empty-hint">🎉 听力题目全部答对！</div>' : sectionsHtml}
      <button id="btn-submit-listening" class="primary-btn full-btn" style="margin-top:12px;">${graded ? '重新作答' : '提交核对'}</button>`;

    const bindAudioUi = (audioEl) => {
      const syncAudioBar = () => {
        const seek = $('listening-seek');
        const tEl = $('listening-time');
        const pBtn = $('btn-listening-play');
        if (!seek || !tEl || !audioEl) return;
        const dur = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : 100;
        seek.max = String(Math.floor(dur));
        seek.value = String(Math.floor(audioEl.currentTime || 0));
        tEl.textContent = `${formatSecMMSS(audioEl.currentTime || 0)}/${formatSecMMSS(audioEl.duration || 0)}`;
        if (pBtn) pBtn.textContent = audioEl.paused ? '▶' : '⏸';
      };
      audioEl.ontimeupdate = syncAudioBar;
      audioEl.onloadedmetadata = syncAudioBar;
      audioEl.onended = () => syncAudioBar();
      syncAudioBar();
    };

    const ensureAudioElement = (srcUrl) => {
      if (ui.listeningPlayingCues || ui.isSpeakingArticle || ui.speakingParaIdx !== null) {
        stopSpeaking();
        ui.listeningPlayingCues = false;
      }
      if (!ui.listeningAudio) {
        ui.listeningAudio = new Audio();
      }
      if (ui.listeningAudioBoundUrl !== srcUrl && srcUrl) {
        ui.listeningAudioBoundUrl = srcUrl;
        ui.listeningAudio.src = srcUrl;
      }
      ui.listeningAudio.playbackRate = ui.listeningRate || 1.0;
      bindAudioUi(ui.listeningAudio);
      return ui.listeningAudio;
    };

    if (hasRemoteAudio) {
      ensureAudioElement(ui.listeningAudioSrc);
    } else {
      updateListeningCueUI();
    }

    $('btn-listening-play')?.addEventListener('click', () => {
      if (ui.listeningAudioSrc) {
        const au = ensureAudioElement(ui.listeningAudioSrc);
        if (au.paused) {
          au.play().catch((err) => showToast(`音频播放失败: ${err.message}`, 3200));
        } else {
          au.pause();
        }
        $('btn-listening-play').textContent = au.paused ? '▶' : '⏸';
      } else if (ui.listeningPlayingCues) {
        stopListeningPlayback();
        updateListeningCueUI();
      } else {
        playListeningCuesFrom(Math.max(0, ui.listeningCueIdx));
      }
    });

    $('listening-seek')?.addEventListener('input', (e) => {
      const val = Number(e.target.value || 0);
      if (ui.listeningAudioSrc && ui.listeningAudio) {
        ui.listeningAudio.currentTime = val;
      } else if (cues.length) {
        playListeningCuesFrom(val);
      }
    });

    $('btn-listening-back5')?.addEventListener('click', () => {
      if (ui.listeningAudio) ui.listeningAudio.currentTime = Math.max(0, (ui.listeningAudio.currentTime || 0) - 5);
    });
    $('btn-listening-fwd5')?.addEventListener('click', () => {
      if (ui.listeningAudio) ui.listeningAudio.currentTime = (ui.listeningAudio.currentTime || 0) + 5;
    });

    $('btn-listening-rate')?.addEventListener('click', () => {
      const rates = [0.8, 1.0, 1.2];
      const next = rates[(rates.findIndex((r) => Math.abs(r - (ui.listeningRate || 1.0)) < 0.05) + 1) % rates.length];
      ui.listeningRate = next;
      if (ui.listeningAudio) ui.listeningAudio.playbackRate = next;
      $('btn-listening-rate').textContent = `${next.toFixed(1)}x`;
      if (ui.listeningPlayingCues) {
        playListeningCuesFrom(Math.max(0, ui.listeningCueIdx));
      }
    });

    $('btn-listening-script')?.addEventListener('click', () => {
      ui.listeningShowScript = !ui.listeningShowScript;
      renderReadTab();
    });

    container.querySelectorAll('[data-sec-play]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sIdx = Number(btn.dataset.secPlay);
        const sec = sections[sIdx];
        const src = sec?.audio_url || topAudioUrl;
        if (!src) return;
        ui.listeningAudioSrc = src;
        const au = ensureAudioElement(src);
        if (Number.isFinite(Number(sec?.start_sec))) {
          au.currentTime = Number(sec.start_sec);
        } else {
          au.currentTime = 0;
        }
        au.play().catch((err) => showToast(`音频播放失败: ${err.message}`, 3200));
        $('btn-listening-play').textContent = '⏸';
      });
    });

    container.querySelectorAll('[data-cue-play]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.listeningAudioSrc = '';
        playListeningCuesFrom(Number(btn.dataset.cuePlay || 0));
      });
    });

    container.querySelectorAll('[data-speak-q]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (ui.listeningAudio && !ui.listeningAudio.paused) ui.listeningAudio.pause();
        ui.listeningPlayingCues = false;
        speakText(btn.dataset.speakQ, state.settings.ttsAccent || 'us', null, ui.listeningRate || 1.0);
      });
    });

    container.querySelectorAll('.listening-script-box .target-word, .listening-script-box .plain-word').forEach((el) => {
      el.addEventListener('click', () => openWordGloss(el.dataset.word));
    });

    if (!graded) {
      container.querySelectorAll('.q-opt').forEach((el) => {
        el.addEventListener('click', () => {
          ui.quizUserAnswers[stateKey] = { ...ans, [el.dataset.qid]: el.dataset.letter };
          persistQuizProgress();
          renderReadTab();
        });
      });
    }

    $('btn-submit-listening').addEventListener('click', async () => {
      stopListeningPlayback();
      if (graded) {
        ui.quizGraded[stateKey] = false;
        ui.quizUserAnswers[stateKey] = {};
        setQuizWrongOnly(stateKey, false);
        persistQuizProgress();
      } else {
        ui.quizGraded[stateKey] = true;
        await saveAttempt(article.id, 'listening', score, allQuestions.length);
        persistQuizProgress();
      }
      renderReadTab();
    });
  } else if (ui.activeQuizType === 'translation') {
    const isEnToCn =
      qData.direction === 'en_to_cn' ||
      Array.isArray(qData.english_sentences) ||
      Boolean(qData.english_prompt);
    const userText = ans.text || '';
    const refShown = Boolean(ans.showRef);
    const aiFeedback = ans.aiFeedback || null;
    const enSents = Array.isArray(qData.english_sentences) ? qData.english_sentences : [];
    const cnSents = Array.isArray(qData.chinese_sentences) ? qData.chinese_sentences : [];
    const effectiveCnPrompt =
      qData.chinese_prompt ||
      (cnSents.length ? cnSents.map((s) => s.zh || s.text || '').join('') : '') ||
      (!isEnToCn && article.paragraphs?.length ? article.paragraphs.join('\n') : '');
    const effectiveRefTrans = qData.reference_translation || qData.reference || '';
    const maxTransScore = examProf.transScoreMax || 15;

    const enSourceBlock = isEnToCn
      ? (enSents.length
          ? enSents
              .map(
                (s, i) => {
                  const refLine = s.ref_cn || s.zh || '';
                  return `
              <div class="en-trans-card">
                <div style="font-family:Georgia,serif;font-size:14.5px;line-height:1.65;"><strong>(${s.id || i + 1})</strong> ${escapeHtml(s.en)}</div>
                ${
                  refShown && refLine
                    ? `<div class="q-explain" style="margin-top:6px;"><strong>参考译文：</strong>${escapeHtml(refLine)}${
                        s.explanation ? `<br/><span class="meta-text">${escapeHtml(s.explanation)}</span>` : ''
                      }</div>`
                    : ''
                }
              </div>`;
                }
              )
              .join('')
          : `<p style="background:var(--bg);padding:10px 12px;border-radius:10px;font-family:Georgia,serif;margin-top:0;">${escapeHtml(qData.english_prompt || effectiveCnPrompt)}</p>`)
      : `<div style="background:var(--surface-soft);padding:10px 12px;border-radius:10px;margin-bottom:10px;line-height:1.7;">${
          cnSents.length
            ? cnSents.map((s, i) => `<div style="margin-bottom:4px;"><span class="meta-text">(${s.id || i + 1})</span> ${escapeHtml(s.zh || '')}</div>`).join('')
            : escapeHtml(effectiveCnPrompt)
        }</div>`;

    container.innerHTML = `
      ${isEnToCn && qData.chinese_prompt ? `<p class="meta-text" style="margin-top:0;">${escapeHtml(qData.chinese_prompt)}</p>` : ''}
      ${enSourceBlock}
      ${qData.key_words?.length ? `<p class="meta-text">核心词：${qData.key_words.map(escapeHtml).join(' · ')}</p>` : ''}
      <textarea id="trans-user-input" rows="5" class="clean-input" placeholder="${isEnToCn ? '请按题号依次输入中文翻译...' : '输入英文翻译...'}">${escapeHtml(userText)}</textarea>
      <div class="row-gap" style="margin-top:10px;">
        <button id="btn-toggle-ref-trans" class="outline-btn flex-1">${refShown ? '隐藏参考' : '参考译文'}</button>
        <button id="btn-ai-grade-trans" class="primary-btn flex-1">AI 评分</button>
      </div>
      <div id="trans-grade-status" class="status-note hidden"></div>
      ${
        refShown && effectiveRefTrans
          ? `<div class="q-explain" style="margin-top:10px;"><strong>参考译文：</strong>${escapeHtml(effectiveRefTrans)}${
              qData.scoring_points?.length ? `<br/><br/><strong>要点：</strong><br/>${qData.scoring_points.map(escapeHtml).join('<br/>')}` : ''
            }</div>`
          : ''
      }
      ${
        aiFeedback
          ? `<div class="q-explain" style="margin-top:10px;"><strong>AI 评分：${aiFeedback.score}/${aiFeedback.max_score || maxTransScore}</strong><br/>${escapeHtml(
              aiFeedback.comment || ''
            )}<br/><strong>建议：</strong>${(aiFeedback.improvements || []).map(escapeHtml).join('；')}<br/><strong>润色：</strong>${escapeHtml(
              aiFeedback.polished || ''
            )}</div>`
          : ''
      }`;

    const saveTransDraft = debounce(() => persistQuizProgress(), 350);
    $('trans-user-input').addEventListener('input', (e) => {
      ui.quizUserAnswers[stateKey] = { ...ans, text: e.target.value };
      saveTransDraft();
    });
    $('btn-toggle-ref-trans').addEventListener('click', () => {
      ui.quizUserAnswers[stateKey] = { ...ans, text: $('trans-user-input').value, showRef: !refShown };
      persistQuizProgress();
      renderReadTab();
    });
    $('btn-ai-grade-trans').addEventListener('click', async () => {
      const txt = $('trans-user-input').value.trim();
      if (!txt) return showToast('请先输入翻译');
      const st = $('trans-grade-status');
      setStatus(st, '正在评分...');
      try {
        const srcText = enSents.length
          ? enSents.map((s, i) => `(${s.id || i + 1}) ${s.en}`).join('\n')
          : qData.english_prompt || effectiveCnPrompt;
        const refAll = effectiveRefTrans || enSents.map((s, i) => `(${s.id || i + 1}) ${s.ref_cn || s.zh || ''}`).join('\n');
        const fb = await gradeTranslationWithLLM(state.settings, {
          chinesePrompt: effectiveCnPrompt,
          englishSource: srcText,
          referenceTranslation: refAll,
          userTranslation: txt,
          targetWords: qData.key_words || [],
          direction: isEnToCn ? 'en_to_cn' : 'cn_to_en',
          examType: article.exam_type || 'cet4',
        });
        ui.quizUserAnswers[stateKey] = { ...ans, text: txt, showRef: true, aiFeedback: fb };
        persistQuizProgress();
        renderReadTab();
      } catch (err) {
        setStatus(st, `评分失败: ${err.message}`, 'error');
      }
    });
  } else if (ui.activeQuizType === 'writing') {
    const firstWq = Array.isArray(qData.questions) ? qData.questions[0] : null;
    const writePromptText = qData.prompt_cn || firstWq?.stem || (article.paragraphs || []).join('\n\n') || '';
    const writeRefEssay = qData.reference_essay || firstWq?.answer || '';
    const writeTitle =
      qData.title && qData.title !== '写作'
        ? qData.title
        : (article.paper_section || `${examProf.short}短文写作`);
    const userEssay = ans.essay || '';
    const photoUrl = ans.photoUrl || '';
    const autoGrade = ans.autoGrade !== false;
    const refShown = Boolean(ans.showRefEssay);
    const fb = ans.aiFeedback || null;
    const targets = qData.target_words || (article.target_words || []).slice(0, 6);
    const essayLower = userEssay.toLowerCase();
    const wordCount = userEssay.trim() ? userEssay.trim().split(/\s+/).length : 0;
    const maxWriteScore = examProf.writingScoreMax || 15;

    container.innerHTML = `
      <div style="background:var(--surface-soft);padding:10px 12px;border-radius:10px;margin-bottom:10px;line-height:1.65;">
        <strong>${escapeHtml(writeTitle)}</strong><br/>
        <span style="white-space:pre-wrap;">${escapeHtml(writePromptText)}</span>
      </div>
      ${
        targets.length
          ? `<div class="word-cloud" style="margin-bottom:8px;">
        ${targets
          .map((w) => {
            const hit = new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(essayLower);
            return `<span class="cov-chip ${hit ? 'cov-used' : 'cov-missed'}">${escapeHtml(w)}</span>`;
          })
          .join('')}
      </div>`
          : ''
      }
      <div class="writing-photo-bar">
        <button id="btn-writing-photo" class="outline-btn sm" type="button">📷 拍照/选图识字</button>
        ${(writeRefEssay || qData.sample_outline) ? `<button id="btn-toggle-ref-essay" class="outline-btn sm" type="button">${refShown ? '隐藏范文' : '📖 提纲/范文'}</button>` : ''}
        <label class="meta-text" style="display:flex;align-items:center;gap:4px;cursor:pointer;">
          <input id="chk-ocr-autograde" type="checkbox" ${autoGrade ? 'checked' : ''} style="width:auto;margin:0;" />
          识别后自动批改
        </label>
        <input id="writing-photo-input" type="file" accept="image/*" class="hidden" />
      </div>
      ${
        refShown && (writeRefEssay || qData.sample_outline)
          ? `<div class="q-explain" style="margin-bottom:8px;">
              ${qData.sample_outline ? `<div><strong>写作思路：</strong>${escapeHtml(qData.sample_outline)}</div>` : ''}
              ${writeRefEssay ? `<div style="margin-top:6px;white-space:pre-wrap;font-family:Georgia,serif;"><strong>参考范文：</strong>\n${escapeHtml(writeRefEssay)}</div>` : ''}
            </div>`
          : ''
      }
      ${photoUrl ? `<img id="writing-photo-preview" class="writing-thumb" src="${photoUrl}" alt="手写作文预览" />` : ''}
      <textarea id="writing-user-input" rows="7" class="clean-input" placeholder="输入英文短文，或点上方「📷 拍照/选图识字」直接识别手写作文...">${escapeHtml(userEssay)}</textarea>
      <div class="block-head" style="margin:8px 0 0;">
        <span id="writing-word-count" class="meta-text">已写 ${wordCount} 词</span>
        <button id="btn-ai-grade-writing" class="primary-btn sm">✨ AI 作文评分</button>
      </div>
      <div id="writing-grade-status" class="status-note hidden"></div>
      ${
        fb
          ? `<div class="q-explain" style="margin-top:10px;">
              <strong>AI 评分：${fb.score}/${fb.max_score || maxWriteScore}</strong><br/>
              ${escapeHtml(fb.comment || '')}<br/>
              ${fb.suggestions?.length ? `<strong>修改建议：</strong>${fb.suggestions.map(escapeHtml).join('；')}<br/>` : ''}
              ${fb.polished ? `<strong>高分润色：</strong><br/>${escapeHtml(fb.polished)}` : ''}
            </div>`
          : ''
      }`;

    const runGrade = async (txtToGrade) => {
      const st = $('writing-grade-status');
      setStatus(st, 'AI 阅卷老师正在评分...');
      const res = await gradeWritingWithLLM(state.settings, {
        promptCn: `${writeTitle} - ${writePromptText}`,
        targetWords: targets,
        userEssay: txtToGrade,
        examType: article.exam_type || 'cet4',
      });
      state.quizStats = state.quizStats || { answered: 0, correct: 0, writingDone: 0 };
      state.quizStats.writingDone = (state.quizStats.writingDone || 0) + 1;
      await saveState(state);
      ui.quizUserAnswers[stateKey] = {
        ...(ui.quizUserAnswers[stateKey] || {}),
        essay: txtToGrade,
        aiFeedback: res,
      };
      persistQuizProgress();
      renderReadTab();
    };

    const saveEssayDraft = debounce(() => persistQuizProgress(), 350);
    $('btn-toggle-ref-essay')?.addEventListener('click', () => {
      ui.quizUserAnswers[stateKey] = {
        ...(ui.quizUserAnswers[stateKey] || ans),
        essay: $('writing-user-input')?.value ?? userEssay,
        showRefEssay: !refShown,
      };
      persistQuizProgress();
      renderReadTab();
    });
    $('writing-user-input').addEventListener('input', (e) => {
      ui.quizUserAnswers[stateKey] = { ...(ui.quizUserAnswers[stateKey] || ans), essay: e.target.value };
      const wc = e.target.value.trim() ? e.target.value.trim().split(/\s+/).length : 0;
      $('writing-word-count').textContent = `已写 ${wc} 词`;
      saveEssayDraft();
    });
    $('chk-ocr-autograde').addEventListener('change', (e) => {
      ui.quizUserAnswers[stateKey] = { ...(ui.quizUserAnswers[stateKey] || ans), autoGrade: e.target.checked };
    });
    $('btn-writing-photo').addEventListener('click', () => $('writing-photo-input').click());
    $('writing-photo-input').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const st = $('writing-grade-status');
      setStatus(st, '正在压缩并识别手写作文...');
      try {
        const dataUrl = await compressImageToDataUrl(file);
        ui.quizUserAnswers[stateKey] = { ...(ui.quizUserAnswers[stateKey] || ans), photoUrl: dataUrl };
        const recognized = await recognizeHandwrittenEssayWithLLM(state.settings, dataUrl);
        if (!recognized) throw new Error('未能识别出英文文字，请拍清晰一点重试');
        const shouldAuto = $('chk-ocr-autograde')?.checked;
        ui.quizUserAnswers[stateKey] = {
          ...(ui.quizUserAnswers[stateKey] || ans),
          photoUrl: dataUrl,
          essay: recognized,
          autoGrade: shouldAuto,
          aiFeedback: null,
        };
        $('writing-user-input').value = recognized;
        const wc = recognized.trim() ? recognized.trim().split(/\s+/).length : 0;
        $('writing-word-count').textContent = `已写 ${wc} 词`;
        if (shouldAuto) {
          await runGrade(recognized);
        } else {
          setStatus(st, '已识别填入下方文本框，可核对修改后点击「AI 作文评分」', 'success');
        }
      } catch (err) {
        const msg = err.message || '';
        const isVisionErr = /image_url|vision|multimodal|unknown variant|400|not support/i.test(msg);
        setStatus(
          st,
          isVisionErr
            ? `识图失败（${msg}）。当前模型可能不支持图片输入，请在「我的 → 高级接口与密钥配置 → 拍照识图视觉模型」填写视觉模型（如 glm-4v-flash / qwen-vl-plus / gpt-4o-mini）。`
            : `识图失败: ${msg}`,
          'error'
        );
      }
    });
    $('btn-ai-grade-writing').addEventListener('click', async () => {
      const txt = $('writing-user-input').value.trim();
      if (txt.length < 20) return showToast('请先写几句英文短文');
      const st = $('writing-grade-status');
      try {
        await runGrade(txt);
      } catch (err) {
        setStatus(st, `评分失败: ${err.message}`, 'error');
      }
    });
  }
}

async function saveAttempt(articleId, qtype, score, total) {
  const stateKey = `${articleId}:${qtype}`;
  freezeActiveQuizTimer();
  const durationSec = ui.quizTimers[stateKey] ? Math.max(1, getTimerElapsedSec(stateKey)) : 0;
  delete ui.quizTimers[stateKey];
  const entry = { score, total, durationSec, at: new Date().toISOString() };
  state.attempts[articleId] = state.attempts[articleId] || {};
  state.attempts[articleId][qtype] = entry;
  state.attemptsHistory = state.attemptsHistory || {};
  const hist = state.attemptsHistory[stateKey] || [];
  state.attemptsHistory[stateKey] = [entry, ...hist].slice(0, 5);
  state.quizStats = state.quizStats || { answered: 0, correct: 0, writingDone: 0 };
  state.quizStats.answered = (state.quizStats.answered || 0) + Number(total || 0);
  state.quizStats.correct = (state.quizStats.correct || 0) + Number(score || 0);
  recordDailyActivity(state, 'practice');
  await saveState(state);
  renderWordsTab();
}

async function generateExtraQuestions(qtypes) {
  const article = getActiveArticle();
  if (!article || !qtypes.length) return;
  showToast('正在生成补充题型...', 3500);
  try {
    const prompt = buildExtraQuestionsPrompt(article, qtypes);
    const raw = await callLLMStream({
      baseUrl: state.settings.llmBaseUrl,
      apiKey: state.settings.llmApiKey,
      model: state.settings.llmModel,
      messages: [
        { role: 'system', content: 'You output strictly valid JSON only.' },
        { role: 'user', content: prompt },
      ],
      temperature: 0.6,
    });
    const parsed = await extractOrRepairJson(raw, state.settings);
    article.questions = { ...(article.questions || {}), ...parsed };
    await saveState(state);
    ui.activeQuizType = qtypes[0];
    renderReadTab();
    showToast('新题型已生成！');
  } catch (err) {
    showToast(`生成失败: ${err.message}`, 4000);
  }
}

let dictSearchSeq = 0;

async function renderDictResults(query) {
  const seq = ++dictSearchSeq;
  const resultsEl = $('dict-search-results');
  const total = await getLocalDictSize();
  if (seq !== dictSearchSeq) return;
  $('dict-total-cnt').textContent = total;

  const items = await searchLocalDict(query, 45);
  if (seq !== dictSearchSeq) return;

  const trimmed = String(query || '').trim();
  const quickEl = $('dict-quick-shelf');
  if (quickEl) {
    if (!trimmed) {
      const hist = (state.dictHistory || []).slice(0, 12);
      quickEl.innerHTML = hist.length
        ? `<div class="block-head" style="margin-bottom:2px;"><span class="meta-text">最近查词</span><button id="btn-clear-dict-hist" class="link-btn" style="font-size:12px;">清空</button></div>
           <div class="dict-chip-row">${hist.map((w) => `<button type="button" class="dict-chip" data-hw="${escapeHtml(w)}">${escapeHtml(w)}</button>`).join('')}</div>`
        : '';
      quickEl.querySelectorAll('[data-hw]').forEach((b) => {
        b.addEventListener('click', () => openWordGloss(b.dataset.hw));
      });
      $('btn-clear-dict-hist')?.addEventListener('click', async () => {
        state.dictHistory = [];
        await saveState(state);
        renderDictResults('');
      });
    } else {
      quickEl.innerHTML = '';
    }
  }

  if (!items.length) {
    resultsEl.innerHTML = `
      <div class="empty-hint">
        <p>本地词典暂无 "${escapeHtml(trimmed)}"</p>
        ${/^[A-Za-z-]+$/.test(trimmed) ? `<button id="btn-dict-ai-lookup" class="primary-btn sm">用 AI 查词 / 加入墨墨</button>` : ''}
      </div>`;
    $('btn-dict-ai-lookup')?.addEventListener('click', () => openWordGloss(trimmed));
    return;
  }

  resultsEl.innerHTML = items
    .map(
      (item) => {
        const hasAi = Boolean(state.customWordGlosses?.[item.headword.toLowerCase()]);
        return `
      <div class="dict-res-item" data-word="${escapeHtml(item.headword)}">
        <div class="dict-res-main">
          <div class="dict-res-word">${escapeHtml(item.headword)}<span class="dict-res-ph">${escapeHtml(item.phonetic || '')}</span> ${hasAi ? '<span class="mm-mini-badge badge-new">AI精讲</span>' : ''}</div>
          <div class="dict-res-cn">${escapeHtml(item.meaning_cn || '')}</div>
          ${item.usage ? `<div class="dict-res-usage">${escapeHtml(item.usage)}</div>` : ''}
        </div>
        <span class="mm-chevron">›</span>
      </div>`;
      }
    )
    .join('');

  resultsEl.querySelectorAll('.dict-res-item').forEach((el) => {
    el.addEventListener('click', () => openWordGloss(el.dataset.word));
  });
}

function openDictModal(initialQuery = '') {
  $('dict-modal').classList.remove('hidden');
  const inp = $('dict-search-input');
  inp.value = initialQuery;
  renderDictResults(initialQuery);
  setTimeout(() => inp.focus(), 80);
}

function removeArticlesAndCleanupState(idList = [], packId = '') {
  const idSet = new Set(idList.map(Number));
  state.articles = (state.articles || []).filter((a) => !idSet.has(a.id));
  for (const id of idSet) {
    ui.libSelectedIds.delete(id);
    if (state.attempts) delete state.attempts[id];
    if (state.quizProgress) {
      const prefix = `${id}:`;
      for (const k of Object.keys(state.quizProgress)) {
        if (k.startsWith(prefix)) delete state.quizProgress[k];
      }
    }
  }
  if (state.downloadedPacks) {
    if (packId && state.downloadedPacks[packId]) {
      delete state.downloadedPacks[packId];
    } else {
      for (const [pid, rec] of Object.entries(state.downloadedPacks)) {
        const remain = (rec?.articleIds || []).filter((aid) => state.articles.some((a) => a.id === aid));
        if (!remain.length) delete state.downloadedPacks[pid];
        else rec.articleIds = remain;
      }
    }
  }
  if (!state.articles.some((a) => a.id === ui.currentArticleId)) {
    ui.currentArticleId = state.articles[0]?.id || null;
  }
}

function openLibraryModal() {
  document.querySelectorAll('#lib-filter-tabs .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.lf === ui.libFilter);
  });
  const batchToggleBtn = $('btn-lib-batch-toggle');
  if (batchToggleBtn) {
    batchToggleBtn.textContent = ui.libBatchMode ? '完成' : '批量管理';
    batchToggleBtn.classList.toggle('active-pill', ui.libBatchMode);
  }
  $('lib-batch-bar')?.classList.toggle('hidden', !ui.libBatchMode);

  const q = (ui.libSearch || '').trim().toLowerCase();
  const downloadedPacks = state.downloadedPacks || {};
  const filtered = (state.articles || []).filter((a) => {
    const lbl = a.date_range_label || '';
    const exam = a.exam_type || 'cet4';
    const isOffline = lbl.startsWith('离线抽词');
    const isSpecial = lbl.includes('错词') || lbl.includes('拍照');
    if (ui.libFilter === 'past' && !a.is_past_paper) return false;
    if (ui.libFilter === 'kaoyan' && exam !== 'kaoyan1' && exam !== 'kaoyan2') return false;
    if (ui.libFilter === 'cet6' && exam !== 'cet6') return false;
    if (ui.libFilter === 'cet4' && exam !== 'cet4') return false;
    if (ui.libFilter === 'offline' && !isOffline) return false;
    if (ui.libFilter === 'maimemo' && (isOffline || isSpecial || a.is_past_paper)) return false;
    if (!q) return true;
    const packTitle = (a.cloud_pack_id ? downloadedPacks[a.cloud_pack_id]?.title : '') || a.cloud_pack_title || '';
    return (
      (a.title || '').toLowerCase().includes(q) ||
      packTitle.toLowerCase().includes(q) ||
      (a.subtitle_cn || '').toLowerCase().includes(q) ||
      (a.topic || '').toLowerCase().includes(q) ||
      String(a.paper_year || '').includes(q) ||
      (a.target_words || []).some((w) => w.toLowerCase().includes(q))
    );
  });

  const allEntries = groupArticlesIntoLibraryEntries(state.articles || [], downloadedPacks);
  const entries = groupArticlesIntoLibraryEntries(filtered, downloadedPacks);

  const selectedSetCount = entries.filter((en) => en.items.some((it) => ui.libSelectedIds.has(it.id))).length;
  $('library-count').textContent = `${entries.length}/${allEntries.length} 套·篇`;
  const delBtn = $('btn-lib-del-selected');
  if (delBtn) delBtn.textContent = `🗑 删除选中 (${selectedSetCount || ui.libSelectedIds.size})`;

  const listEl = $('library-list');
  if (!entries.length) {
    listEl.innerHTML = `<div class="empty-hint">${state.articles.length ? '未找到匹配的套卷或文章' : '暂无保存的套卷'}</div>`;
  } else {
    const winLabel = { '1d': '1天', '3d': '3天', '7d': '7天', '30d': '30天' };
    const sections = [];
    const secMap = new Map();
    for (const en of entries) {
      const secKey = en.year > 0 ? `y:${en.year}` : 'custom';
      let sec = secMap.get(secKey);
      if (!sec) {
        sec = {
          key: secKey,
          label: en.year > 0 ? `${en.year} 年` : 'AI 生成 / 自主精读',
          entries: [],
        };
        secMap.set(secKey, sec);
        sections.push(sec);
      }
      sec.entries.push(en);
    }

    const renderEntryCard = (en) => {
      const idsAttr = en.items.map((x) => x.id).join(',');
      const allChecked = en.items.length > 0 && en.items.every((x) => ui.libSelectedIds.has(x.id));
      const prof = getExamProfile(en.exam_type || 'cet4');
      if (en.kind === 'pack') {
        const rightPill = en.year > 0 ? `${en.year}年` : '真题套卷';
        const listenTag = en.hasListening ? ' · 含听力' : '';
        return `
          <div class="library-item" data-ids="${idsAttr}" data-pack-id="${escapeHtml(en.packId)}" data-entry-key="${escapeHtml(en.key)}">
            <div class="block-head" style="margin-bottom:4px;">
              <div class="row-gap" style="min-width:0;">
                ${ui.libBatchMode ? `<input type="checkbox" class="lib-chk" ${allChecked ? 'checked' : ''} style="width:17px;height:17px;accent-color:var(--accent);flex-shrink:0;" />` : ''}
                <span class="exam-badge is-past">${escapeHtml(prof.short)}真题</span>
                <strong style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(en.title)}</strong>
              </div>
              <span class="pill pill-gray">${escapeHtml(rightPill)}</span>
            </div>
            <div class="meta-text" style="margin-bottom:8px;">共 ${en.items.length} 部分${listenTag}</div>
            <div class="row-gap">
              <button class="primary-btn sm flex-1" data-act="open">阅读</button>
              <button class="outline-btn sm flex-1" data-act="quiz">刷题</button>
              <button class="outline-btn sm" data-act="del">删除</button>
            </div>
          </div>`;
      }
      const a = en.items[0];
      const pct = a.target_words.length ? Math.round((a.used_words.length / a.target_words.length) * 100) : 0;
      const covMeta = a.target_words.length ? ` · 覆盖 ${a.used_words.length}/${a.target_words.length} (${pct}%)` : '';
      return `
        <div class="library-item" data-ids="${a.id}" data-pack-id="" data-entry-key="${escapeHtml(en.key)}">
          <div class="block-head" style="margin-bottom:4px;">
            <div class="row-gap" style="min-width:0;">
              ${ui.libBatchMode ? `<input type="checkbox" class="lib-chk" ${allChecked ? 'checked' : ''} style="width:17px;height:17px;accent-color:var(--accent);flex-shrink:0;" />` : ''}
              <span class="exam-badge ${a.is_past_paper ? 'is-past' : ''}">${escapeHtml(prof.short)}${a.is_past_paper ? '真题' : ''}</span>
              <strong style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(a.title)}</strong>
            </div>
            <span class="pill pill-gray">${escapeHtml(winLabel[a.window_mode] || a.window_mode)}</span>
          </div>
          <div class="meta-text" style="margin-bottom:8px;">${escapeHtml(a.date_range_label)}${covMeta}</div>
          <div class="row-gap">
            <button class="primary-btn sm flex-1" data-act="open">阅读</button>
            <button class="outline-btn sm flex-1" data-act="quiz">刷题</button>
            <button class="outline-btn sm" data-act="del">删除</button>
          </div>
        </div>`;
    };

    const showYearHeader = sections.length > 1 || (sections[0] && sections[0].key !== 'custom');
    listEl.innerHTML = sections
      .map(
        (sec) => `
        <div class="lib-year-group">
          ${showYearHeader ? `<div class="lib-year-header"><span>${escapeHtml(sec.label)}</span><span class="meta-text">${sec.entries.length} ${sec.key === 'custom' ? '篇' : '套'}</span></div>` : ''}
          ${sec.entries.map(renderEntryCard).join('')}
        </div>`
      )
      .join('');

    const entryMap = new Map(entries.map((en) => [en.key, en]));
    listEl.querySelectorAll('.library-item').forEach((card) => {
      const en = entryMap.get(card.dataset.entryKey);
      if (!en) return;
      const itemIds = en.items.map((x) => x.id);

      const chk = card.querySelector('.lib-chk');
      if (chk) {
        chk.addEventListener('change', () => {
          if (chk.checked) itemIds.forEach((id) => ui.libSelectedIds.add(id));
          else itemIds.forEach((id) => ui.libSelectedIds.delete(id));
          const cnt = entries.filter((x) => x.items.some((it) => ui.libSelectedIds.has(it.id))).length;
          if (delBtn) delBtn.textContent = `🗑 删除选中 (${cnt})`;
        });
      }

      card.querySelector('[data-act="open"]')?.addEventListener('click', () => {
        saveCurrentScrollPos();
        flushActiveQuizProgress(true);
        const curInside = en.items.find((x) => x.id === ui.currentArticleId);
        const target =
          curInside ||
          en.items.find((x) => !x.questions?.listening && !x.questions?.writing && !x.questions?.translation) ||
          en.items[0];
        if (!target) return;
        ui.currentArticleId = target.id;
        ui.readSubMode = 'article';
        ui.activeQuizType = pickDefaultQuizTypeForArticle(target);
        $('library-modal').classList.add('hidden');
        switchTab('read');
      });

      card.querySelector('[data-act="quiz"]')?.addEventListener('click', () => {
        saveCurrentScrollPos();
        flushActiveQuizProgress(true);
        const curInside = en.items.find((x) => x.id === ui.currentArticleId);
        const target = curInside || en.items[0];
        if (!target) return;
        ui.currentArticleId = target.id;
        ui.readSubMode = 'quiz';
        ui.activeQuizType = pickDefaultQuizTypeForArticle(target);
        $('library-modal').classList.add('hidden');
        switchTab('read');
      });

      card.querySelector('[data-act="del"]')?.addEventListener('click', async () => {
        if (en.items.length > 1) {
          const ok = await askConfirm('删除整套真题', `确定从书架移除《${en.title}》（共 ${en.items.length} 部分）吗？`);
          if (!ok) return;
        }
        removeArticlesAndCleanupState(itemIds, en.packId);
        await saveState(state);
        openLibraryModal();
        renderReadTab();
        renderSettings();
      });
    });
  }
  $('library-modal').classList.remove('hidden');
}

function openVocabManager(initialTab = null) {
  if (initialTab) ui.vocabMgrTab = initialTab;
  document.querySelectorAll('#vocab-mgr-tabs .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mgr === ui.vocabMgrTab);
  });

  const actionsEl = $('vocab-mgr-actions');
  const listEl = $('vocab-mgr-list');
  const wrongEntries = Object.entries(state.wrongWords || {}).sort((a, b) => b[1] - a[1]);
  const ignoredKeys = Object.keys(state.ignoredWords || {}).sort();
  const sentences = state.savedSentences || [];

  const tabCounts = {
    wrong: `错词本 (${wrongEntries.length})`,
    ignored: `已删熟词 (${ignoredKeys.length})`,
    sentences: `好句收藏 (${sentences.length})`,
  };
  document.querySelectorAll('#vocab-mgr-tabs .seg-btn').forEach((b) => {
    if (tabCounts[b.dataset.mgr]) b.textContent = tabCounts[b.dataset.mgr];
  });

  if (ui.vocabMgrTab === 'wrong') {
    actionsEl.innerHTML = wrongEntries.length
      ? `<button id="btn-mgr-flash-wrong" class="outline-btn sm">⚡ 速刷</button>
         <button id="btn-mgr-dict-wrong" class="outline-btn sm">✍️ 听写</button>
         <button id="btn-mgr-export-sheet" class="outline-btn sm">📄 默写单</button>
         <button id="btn-mgr-gen-wrong" class="primary-btn sm flex-1">📝 写短文</button>`
      : '';
    listEl.innerHTML = wrongEntries.length
      ? wrongEntries
          .map(
            ([w, cnt]) => `
            <div class="library-item" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <div class="flex-1" data-vw="${escapeHtml(w)}" style="cursor:pointer;">
                <strong>${escapeHtml(w)}</strong> <span class="mm-mini-badge badge-wrong">错 ${cnt} 次</span>
              </div>
              <div class="row-gap">
                <button class="icon-pill" data-vspeak="${escapeHtml(w)}">🔊</button>
                <button class="icon-pill" data-vdel-wrong="${escapeHtml(w)}">移出</button>
              </div>
            </div>`
          )
          .join('')
      : '<div class="empty-hint">错词本目前为空，做题或查词时标记的错词会自动汇总在这里。</div>';

    $('btn-mgr-flash-wrong')?.addEventListener('click', () => {
      $('vocab-mgr-modal').classList.add('hidden');
      startFlashcards(wrongEntries.map(([w]) => w));
    });
    $('btn-mgr-dict-wrong')?.addEventListener('click', () => {
      $('vocab-mgr-modal').classList.add('hidden');
      startDictationPractice(wrongEntries.map(([w]) => w));
    });
    $('btn-mgr-gen-wrong')?.addEventListener('click', () => {
      $('vocab-mgr-modal').classList.add('hidden');
      openGenerateSheet({ words: wrongEntries.slice(0, 45).map(([w]) => w), label: '错词强化' });
    });
    $('btn-mgr-export-sheet')?.addEventListener('click', async () => {
      const wordsOnly = wrongEntries.map(([w]) => w);
      const entriesMap = {};
      for (const w of wordsOnly) {
        entriesMap[w.toLowerCase()] = await lookupLocalWord(w);
      }
      const txt = buildPrintableDictationSheet(wordsOnly, entriesMap, true);
      shareOrDownloadText(`错词默写单_${todayBeijingStr()}.md`, '墨墨词文通 · 错词默写单', txt);
    });
    listEl.querySelectorAll('[data-vw]').forEach((el) => el.addEventListener('click', () => openWordGloss(el.dataset.vw)));
    listEl.querySelectorAll('[data-vspeak]').forEach((el) =>
      el.addEventListener('click', () => speakText(el.dataset.vspeak, state.settings.ttsAccent || 'us', null, state.settings.ttsRate || 1.0))
    );
    listEl.querySelectorAll('[data-vdel-wrong]').forEach((el) =>
      el.addEventListener('click', async () => {
        delete state.wrongWords[el.dataset.vdelWrong];
        await saveState(state);
        openVocabManager();
        renderWordsTab();
        renderSettings();
      })
    );
  } else if (ui.vocabMgrTab === 'ignored') {
    actionsEl.innerHTML = ignoredKeys.length
      ? `<button id="btn-mgr-restore-all" class="outline-btn sm flex-1">全部恢复出题 (${ignoredKeys.length})</button>`
      : '';
    listEl.innerHTML = ignoredKeys.length
      ? ignoredKeys
          .map(
            (w) => `
            <div class="library-item" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <strong data-vw="${escapeHtml(w)}" style="cursor:pointer;">${escapeHtml(w)}</strong>
              <button class="icon-pill" data-vrestore="${escapeHtml(w)}">↩ 恢复出题</button>
            </div>`
          )
          .join('')
      : '<div class="empty-hint">暂无已删熟词。在选词列表点右侧 ✕ 或查词页面点「熟词不出题」即可加入。</div>';

    $('btn-mgr-restore-all')?.addEventListener('click', async () => {
      state.ignoredWords = {};
      await saveState(state);
      openVocabManager();
      renderWordsTab();
      renderSettings();
      showToast('已恢复全部熟词参与出题');
    });
    listEl.querySelectorAll('[data-vw]').forEach((el) => el.addEventListener('click', () => openWordGloss(el.dataset.vw)));
    listEl.querySelectorAll('[data-vrestore]').forEach((el) =>
      el.addEventListener('click', async () => {
        await setWordIgnored(el.dataset.vrestore, false);
        openVocabManager();
      })
    );
  } else {
    actionsEl.innerHTML = sentences.length
      ? `<button id="btn-mgr-copy-sents" class="outline-btn sm flex-1">复制全部好句</button>
         <button id="btn-mgr-export-sents" class="outline-btn sm flex-1">📄 导出好句本</button>`
      : '';
    listEl.innerHTML = sentences.length
      ? sentences
          .map(
            (s, idx) => `
            <div class="library-item">
              <div style="font-size:14px;line-height:1.5;margin-bottom:4px;">${escapeHtml(s.en)}</div>
              ${s.cn ? `<div class="meta-text" style="margin-bottom:6px;">${escapeHtml(s.cn)}</div>` : ''}
              <div class="block-head" style="margin-bottom:0;">
                <span class="meta-text">${escapeHtml(s.source || '')}</span>
                <div class="row-gap">
                  <button class="icon-pill" data-sspeak="${idx}">🔊</button>
                  <button class="icon-pill" data-sdel="${idx}">删除</button>
                </div>
              </div>
            </div>`
          )
          .join('')
      : '<div class="empty-hint">暂无好句收藏。在精读段落或查词例句点击 ⭐ 摘抄即可收集到这里。</div>';

    $('btn-mgr-copy-sents')?.addEventListener('click', async () => {
      const txt = sentences.map((s) => `${s.en}${s.cn ? `\n${s.cn}` : ''}`).join('\n\n');
      try {
        await navigator.clipboard.writeText(txt);
        showToast(`已复制 ${sentences.length} 条好句`);
      } catch {
        showToast('复制失败');
      }
    });
    $('btn-mgr-export-sents')?.addEventListener('click', () => {
      const txt = [
        `# 墨墨词文通 · 好句摘抄本 (${todayBeijingStr()})`,
        '',
        ...sentences.map((s, i) => `${i + 1}. ${s.en}${s.cn ? `\n   ${s.cn}` : ''}${s.source ? `  [${s.source}]` : ''}`),
      ].join('\n\n');
      shareOrDownloadText(`好句摘抄本_${todayBeijingStr()}.md`, '墨墨词文通 · 好句摘抄本', txt);
    });
    listEl.querySelectorAll('[data-sspeak]').forEach((el) =>
      el.addEventListener('click', () => {
        const s = sentences[Number(el.dataset.sspeak)];
        if (s) speakText(s.en, state.settings.ttsAccent || 'us', null, state.settings.ttsRate || 1.0);
      })
    );
    listEl.querySelectorAll('[data-sdel]').forEach((el) =>
      el.addEventListener('click', async () => {
        state.savedSentences.splice(Number(el.dataset.sdel), 1);
        await saveState(state);
        openVocabManager();
        renderSettings();
      })
    );
  }
  $('vocab-mgr-modal').classList.remove('hidden');
}

async function startFlashcards(preferredWords = null) {
  let pool = [];
  if (Array.isArray(preferredWords) && preferredWords.length) {
    pool = [...preferredWords];
  } else {
    const wrong = Object.keys(state.wrongWords || {});
    const consolidated = getConsolidatedWords(state, ui.windowMode, 'all').words.map((w) => w.spelling);
    pool = Array.from(new Set([...wrong, ...consolidated]));
  }
  if (pool.length < 4) {
    const sampled = await sampleWordsByTag('四级', 12, state.ignoredWords || {});
    pool = Array.from(new Set([...pool, ...sampled]));
  }
  const deck = [];
  for (const w of pool.sort(() => Math.random() - 0.5)) {
    if (deck.length >= 10) break;
    const entry = await lookupLocalWord(w);
    if (!entry || !entry.meaning_cn) continue;
    const dist = await getDistractorEntries(new Set([entry.headword]), 3);
    if (dist.length < 3) continue;
    const opts = [
      { text: entry.meaning_cn, correct: true },
      ...dist.map((d) => ({ text: d.meaning_cn, correct: false })),
    ].sort(() => Math.random() - 0.5);
    deck.push({ word: w, entry, opts, pickedIdx: null });
  }
  if (!deck.length) {
    showToast('词库准备中，请稍后再试');
    return;
  }
  ui.flashcard = { deck, idx: 0, rightCount: 0 };
  renderFlashcard();
  $('flashcard-modal').classList.remove('hidden');
}

function renderFlashcard() {
  const fc = ui.flashcard;
  if (!fc) return;
  const body = $('fc-body');
  if (fc.idx >= fc.deck.length) {
    if (!fc.goalRecorded) {
      fc.goalRecorded = true;
      recordDailyActivity(state, 'practice');
      saveState(state);
      renderWordsTab();
      renderSettings();
    }
    $('fc-progress').textContent = '完成';
    body.innerHTML = `
      <div class="fc-word-card">
        <div class="fc-word-title">本轮完成！</div>
        <p class="meta-text">答对 ${fc.rightCount} / ${fc.deck.length} 题</p>
      </div>
      <div class="row-gap">
        <button id="btn-fc-again" class="primary-btn flex-1">再来一轮</button>
        <button id="btn-fc-done" class="outline-btn flex-1">关闭</button>
      </div>`;
    $('btn-fc-again').addEventListener('click', () => startFlashcards());
    $('btn-fc-done').addEventListener('click', () => $('flashcard-modal').classList.add('hidden'));
    return;
  }

  const card = fc.deck[fc.idx];
  $('fc-progress').textContent = `${fc.idx + 1}/${fc.deck.length}`;
  const answered = card.pickedIdx !== null;
  body.innerHTML = `
    <div class="fc-word-card">
      <div class="fc-word-title">${escapeHtml(card.word)}</div>
      <div class="fc-word-ph">${escapeHtml(card.entry.phonetic || '')}
        <button id="btn-fc-speak" class="link-btn" style="margin-left:6px;">🔊 发音</button>
      </div>
    </div>
    <div class="fc-options">
      ${card.opts
        .map((o, i) => {
          let cls = '';
          if (answered) {
            if (o.correct) cls = 'correct';
            else if (i === card.pickedIdx) cls = 'wrong';
          }
          return `<button type="button" class="fc-opt ${cls}" data-fopt="${i}" ${answered ? 'disabled' : ''}>${escapeHtml(o.text)}</button>`;
        })
        .join('')}
    </div>
    ${
      answered
        ? `<div class="row-gap" style="margin-top:12px;">
            <button id="btn-fc-detail" class="outline-btn sm">查详情</button>
            <button id="btn-fc-next" class="primary-btn sm flex-1">${fc.idx + 1 >= fc.deck.length ? '查看成绩' : '下一词 →'}</button>
          </div>`
        : ''
    }`;

  $('btn-fc-speak').addEventListener('click', () =>
    speakText(card.word, state.settings.ttsAccent || 'us', null, state.settings.ttsRate || 1.0)
  );
  if (!answered) {
    speakText(card.word, state.settings.ttsAccent || 'us', null, state.settings.ttsRate || 1.0);
    body.querySelectorAll('[data-fopt]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.fopt);
        card.pickedIdx = idx;
        const ok = card.opts[idx].correct;
        const k = card.entry.headword.toLowerCase();
        state.wrongWords = state.wrongWords || {};
        state.quizStats = state.quizStats || { answered: 0, correct: 0, writingDone: 0 };
        state.quizStats.answered += 1;
        if (ok) {
          fc.rightCount += 1;
          state.quizStats.correct += 1;
          if (state.wrongWords[k]) {
            state.wrongWords[k] -= 1;
            if (state.wrongWords[k] <= 0) delete state.wrongWords[k];
          }
        } else {
          state.wrongWords[k] = (state.wrongWords[k] || 0) + 1;
        }
        await saveState(state);
        renderFlashcard();
      });
    });
  } else {
    $('btn-fc-detail').addEventListener('click', () => openWordGloss(card.word));
    $('btn-fc-next').addEventListener('click', () => {
      fc.idx += 1;
      renderFlashcard();
    });
  }
}

function renderPhotoVocabList() {
  const listEl = $('photo-vocab-list');
  const actEl = $('photo-vocab-actions');
  if (!ui.photoVocab.length) {
    listEl.innerHTML = '';
    actEl.classList.add('hidden');
    return;
  }
  actEl.classList.remove('hidden');
  listEl.innerHTML = ui.photoVocab
    .map(
      (item, idx) => {
        const pushed = Boolean(state.pushedMaiMemoWords?.[item.word.toLowerCase()]);
        return `
      <label class="pv-row">
        <input type="checkbox" class="pv-chk" data-pidx="${idx}" ${item.checked ? 'checked' : ''} />
        <div class="flex-1" style="min-width:0;">
          <div><strong>${escapeHtml(item.word)}</strong> <span class="meta-text">${escapeHtml(item.phonetic || '')}</span> ${pushed ? '<span class="mm-mini-badge badge-new">✓ 已推墨墨</span>' : ''}</div>
          <div class="meta-text" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(item.meaning_cn || '')}</div>
        </div>
      </label>`;
      }
    )
    .join('');

  listEl.querySelectorAll('.pv-chk').forEach((chk) => {
    chk.addEventListener('change', () => {
      ui.photoVocab[Number(chk.dataset.pidx)].checked = chk.checked;
    });
  });
}

function openPhotoVocabModal() {
  $('photo-vocab-status').classList.add('hidden');
  renderPhotoVocabList();
  $('photo-vocab-modal').classList.remove('hidden');
}

async function startDictationPractice(customWords = null) {
  let items = [];
  if (Array.isArray(customWords) && customWords.length) {
    items = await buildWordListDictationItems(customWords, state.customWordGlosses || {}, 8);
  } else {
    const article = getActiveArticle();
    if (article) {
      items = buildDictationItems(article.paragraphs, article.translations, article.target_words, 8);
    }
    if (!items.length) {
      const wrongKeys = Object.keys(state.wrongWords || {});
      if (wrongKeys.length) {
        items = await buildWordListDictationItems(wrongKeys, state.customWordGlosses || {}, 8);
      }
    }
  }
  if (!items.length) {
    showToast('暂无可听写的文章句或错词，请先生成阅读或标记错词');
    return;
  }
  ui.dictation = {
    customWords: Array.isArray(customWords) ? [...customWords] : null,
    items,
    idx: 0,
    rightCount: 0,
    checked: false,
    userAns: '',
    showHint: false,
    goalRecorded: false,
  };
  renderDictation();
  $('dictation-modal').classList.remove('hidden');
}

function renderDictation() {
  const dc = ui.dictation;
  if (!dc) return;
  const body = $('dictation-body');
  if (dc.idx >= dc.items.length) {
    if (!dc.goalRecorded) {
      dc.goalRecorded = true;
      recordDailyActivity(state, 'practice');
      saveState(state);
      renderWordsTab();
      renderSettings();
    }
    $('dictation-progress').textContent = '完成';
    body.innerHTML = `
      <div class="fc-word-card">
        <div class="fc-word-title">听写完成！</div>
        <p class="meta-text">答对 ${dc.rightCount} / ${dc.items.length} 句</p>
      </div>
      <div class="row-gap">
        <button id="btn-dict-again" class="primary-btn flex-1">再练一次</button>
        <button id="btn-dict-done" class="outline-btn flex-1">关闭</button>
      </div>`;
    $('btn-dict-again').addEventListener('click', () => startDictationPractice(dc.customWords));
    $('btn-dict-done').addEventListener('click', () => $('dictation-modal').classList.add('hidden'));
    return;
  }

  const item = dc.items[dc.idx];
  $('dictation-progress').textContent = `${dc.idx + 1}/${dc.items.length}`;
  const isCorrect =
    dc.checked && dc.userAns.trim().toLowerCase() === item.answerWord.toLowerCase();

  body.innerHTML = `
    <div class="row-gap" style="margin-bottom:8px;">
      <button id="btn-dc-play" class="outline-btn sm flex-1" type="button">🔊 播放原句</button>
      <button id="btn-dc-hint" class="outline-btn sm" type="button">${dc.showHint ? '隐藏提示' : '中文提示'}</button>
    </div>
    <div class="dictation-sent">${escapeHtml(dc.checked ? item.sentenceEn : item.maskedEn)}</div>
    ${dc.showHint && item.hintCn ? `<p class="meta-text" style="margin:0 0 8px;">${escapeHtml(item.hintCn)}</p>` : ''}
    <input id="dc-input" type="text" class="clean-input" placeholder="听音拼写空缺单词..." value="${escapeHtml(dc.userAns)}" ${dc.checked ? 'disabled' : ''} autocomplete="off" autocapitalize="none" />
    ${
      dc.checked
        ? `<div class="status-note ${isCorrect ? 'success' : 'error'}" style="margin-top:8px;">
            ${isCorrect ? `✅ 拼写正确：${escapeHtml(item.answerWord)}` : `❌ 你的拼写：${escapeHtml(dc.userAns || '（空）')} ｜ 正确答案：${escapeHtml(item.answerWord)}`}
          </div>`
        : ''
    }
    <div class="row-gap" style="margin-top:10px;">
      ${
        dc.checked
          ? `<button id="btn-dc-next" class="primary-btn flex-1" type="button">${dc.idx + 1 >= dc.items.length ? '查看成绩' : '下一句 →'}</button>`
          : `<button id="btn-dc-check" class="primary-btn flex-1" type="button">核对拼写</button>`
      }
    </div>`;

  const playSent = () =>
    speakText(item.speakTarget || item.sentenceEn, state.settings.ttsAccent || 'us', null, state.settings.ttsRate || 1.0);
  $('btn-dc-play').addEventListener('click', playSent);
  $('btn-dc-hint').addEventListener('click', () => {
    dc.userAns = $('dc-input')?.value ?? dc.userAns;
    dc.showHint = !dc.showHint;
    renderDictation();
  });

  if (!dc.checked) {
    playSent();
    setTimeout(() => $('dc-input')?.focus(), 80);
    $('btn-dc-check').addEventListener('click', async () => {
      dc.userAns = ($('dc-input')?.value || '').trim();
      dc.checked = true;
      const ok = dc.userAns.toLowerCase() === item.answerWord.toLowerCase();
      const k = item.targetBase.toLowerCase();
      state.wrongWords = state.wrongWords || {};
      state.quizStats = state.quizStats || { answered: 0, correct: 0, writingDone: 0 };
      state.quizStats.answered += 1;
      if (ok) {
        dc.rightCount += 1;
        state.quizStats.correct += 1;
      } else {
        state.wrongWords[k] = (state.wrongWords[k] || 0) + 1;
      }
      await saveState(state);
      renderDictation();
    });
  } else {
    $('btn-dc-next').addEventListener('click', () => {
      dc.idx += 1;
      dc.checked = false;
      dc.userAns = '';
      dc.showHint = false;
      renderDictation();
    });
  }
}

function renderSettings() {
  $('set-maimemo-token').value = state.settings.maimemoToken || '';
  $('set-auto-sync').value = state.settings.autoSyncEnabled ? 'true' : 'false';
  const hh = String(state.settings.autoSyncHour ?? 22).padStart(2, '0');
  const mm = String(state.settings.autoSyncMinute ?? 0).padStart(2, '0');
  $('set-auto-sync-time').value = `${hh}:${mm}`;
  $('set-dark-mode').value = state.settings.darkMode ? 'true' : 'false';
  $('set-tts-accent').value = state.settings.ttsAccent || 'us';
  $('set-llm-preset').value = state.settings.llmPreset || 'deepseek';
  $('set-llm-base-url').value = state.settings.llmBaseUrl || '';
  $('set-llm-api-key').value = state.settings.llmApiKey || '';
  $('set-llm-model').value = state.settings.llmModel || '';
  $('set-llm-vision-model').value = state.settings.llmVisionModel || '';
  $('me-article-count').textContent = `${state.articles.length} 篇`;
  const cloudCntEl = $('me-cloud-count');
  if (cloudCntEl) {
    const cachedCount = Object.keys(state.downloadedPacks || {}).length;
    const totalCloud = ui.cloudCatalog?.packs?.length || 0;
    cloudCntEl.textContent = totalCloud
      ? `共 ${totalCloud} 套 · 已下 ${cachedCount} 套`
      : cachedCount
      ? `已下 ${cachedCount} 套`
      : '';
  }

  // Discreet API status pill (no URLs/tokens shown)
  const mmOk = Boolean(state.settings.maimemoToken?.trim());
  const aiOk = Boolean(
    state.settings.llmApiKey?.trim() ||
      state.settings.llmBaseUrl?.includes('localhost') ||
      state.settings.llmBaseUrl?.includes('127.0.0.1')
  );
  const pill = $('secrets-status-pill');
  if (pill) {
    pill.textContent = `${mmOk ? '墨墨已配' : '墨墨未配'} · ${aiOk ? 'AI已配' : 'AI未配'}`;
    pill.className = `pill ${mmOk && aiOk ? 'pill-green' : 'pill-gray'}`;
  }

  // Real learning stats
  const uniqueReadWords = new Set();
  for (const a of state.articles || []) {
    for (const w of a.used_words || []) uniqueReadWords.add(w.toLowerCase());
  }
  const qAns = state.quizStats?.answered || 0;
  const qCor = state.quizStats?.correct || 0;
  const acc = qAns > 0 ? `${Math.round((qCor / qAns) * 100)}%` : '--';
  const syncDays = Object.keys(state.dailyLogs || {}).filter((k) => (state.dailyLogs[k] || []).length > 0).length;
  $('me-stats-days').textContent = `已同步 ${syncDays} 天`;
  $('me-stats-grid').innerHTML = `
    <div class="me-stat-box"><strong>${state.articles.length}</strong><span>阅读篇数</span></div>
    <div class="me-stat-box"><strong>${uniqueReadWords.size}</strong><span>读过词数</span></div>
    <div class="me-stat-box"><strong>${acc}</strong><span>做题正确率</span></div>
    <div class="me-stat-box"><strong>${Object.keys(state.wrongWords || {}).length}</strong><span>待攻克错词</span></div>
    <div class="me-stat-box"><strong>${Object.keys(state.ignoredWords || {}).length}</strong><span>已删熟词</span></div>
    <div class="me-stat-box"><strong>${(state.savedSentences || []).length}</strong><span>收藏好句</span></div>
  `;

  const dg = getDailyGoalProgress(state);
  $('set-goal-reads').value = String(dg.targetReads);
  $('set-goal-practices').value = String(dg.targetPractices);
  $('me-daily-goal-bar').innerHTML = `
    <div class="block-head" style="margin-bottom:4px;">
      <strong>${dg.doneToday ? '✅ 今日打卡已完成！' : '📅 今日轻量学习打卡'}</strong>
      <span class="pill ${dg.doneToday ? 'pill-green' : 'pill-gray'}">连续 ${dg.streak} 天</span>
    </div>
    <div class="meta-text">今日阅读：${dg.reads}/${dg.targetReads} 篇 ｜ 今日刷题/听写/闪卡：${dg.practices}/${dg.targetPractices} 轮</div>
  `;

  const notifStatusEl = $('notif-perm-status');
  if (notifStatusEl) {
    const granted = isNativeNotificationGranted();
    notifStatusEl.textContent = granted ? '通知权限：已授权' : '通知权限：未开启';
  }
}

function renderCloudModal() {
  document.querySelectorAll('#cloud-exam-tabs .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.ce === ui.cloudExamFilter);
  });

  const banner = $('cloud-server-banner');
  const listEl = $('cloud-pack-list');
  if (ui.cloudLoading && !ui.cloudCatalog) {
    banner.textContent = '正在加载云端题库...';
    banner.className = 'status-note';
    banner.classList.remove('hidden');
    listEl.innerHTML = '<div class="empty-hint">加载中...</div>';
    return;
  }

  if (ui.cloudError) {
    banner.textContent = ui.cloudCatalog ? `刷新失败：${ui.cloudError}` : `加载失败：${ui.cloudError}`;
    banner.className = 'status-note error';
    banner.classList.remove('hidden');
  } else if (ui.cloudLoading) {
    banner.textContent = '正在同步最新目录...';
    banner.className = 'status-note';
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }

  const packs = ui.cloudCatalog?.packs || [];
  const cq = (ui.cloudSearch || '').trim().toLowerCase();
  const filtered = packs.filter((p) => {
    if (ui.cloudExamFilter !== 'all' && p.exam_type !== ui.cloudExamFilter) return false;
    if (!cq) return true;
    return (
      (p.title || '').toLowerCase().includes(cq) ||
      (p.subtitle || '').toLowerCase().includes(cq) ||
      String(p.year || '').includes(cq) ||
      (p.tags || []).some((t) => t.toLowerCase().includes(cq))
    );
  });

  const loadAllBtn = $('btn-cloud-load-all');
  if (loadAllBtn) {
    loadAllBtn.textContent = filtered.length ? `载入 (${filtered.length}套)` : '载入全部';
    loadAllBtn.disabled = !filtered.length;
  }

  if (!filtered.length) {
    listEl.innerHTML = '<div class="empty-hint">未找到匹配的套卷</div>';
    return;
  }

  const downloaded = state.downloadedPacks || {};
  listEl.innerHTML = filtered
    .map((p) => {
      const prof = getExamProfile(p.exam_type);
      const localRec = downloaded[p.id];
      const hasLocalArticles =
        localRec?.articleIds?.length && localRec.articleIds.some((id) => state.articles.some((a) => a.id === id));
      const needsUpdate = hasLocalArticles && Number(p.version || 1) > Number(localRec.version || 1);
      const sizePart = p.size_kb ? ` · ${p.size_kb} KB` : '';
      return `
        <div class="cloud-pack-card" data-pack-id="${escapeHtml(p.id)}">
          <div class="block-head" style="margin-bottom:2px;">
            <div class="row-gap" style="min-width:0;">
              <span class="exam-badge is-past">${escapeHtml(prof.short)}</span>
              <strong>${escapeHtml(p.title)}</strong>
            </div>
            <span class="pill ${hasLocalArticles ? (needsUpdate ? 'pill-red' : 'pill-green') : 'pill-gray'}">${
              hasLocalArticles ? (needsUpdate ? `有更新 v${p.version}` : '已入书架') : `v${p.version}`
            }</span>
          </div>
          ${p.subtitle ? `<div class="meta-text">${escapeHtml(p.subtitle)}</div>` : ''}
          <div class="cloud-pack-meta">
            ${p.year ? `<span>${p.year}套卷</span>` : ''}
            <span>共 ${p.article_count} 篇/部分${sizePart}</span>
            ${(p.tags || []).slice(0, 3).map((t) => `<span class="pill pill-gray">${escapeHtml(t)}</span>`).join('')}
          </div>
          <div class="row-gap">
            ${
              hasLocalArticles
                ? `<button class="primary-btn sm flex-1" data-cact="open">打开做题</button>
                   <button class="outline-btn sm" data-cact="download">${needsUpdate ? '更新套卷' : '重新载入'}</button>`
                : `<button class="primary-btn sm flex-1" data-cact="download">⚡ 载入并做题</button>`
            }
          </div>
        </div>`;
    })
    .join('');

  listEl.querySelectorAll('.cloud-pack-card').forEach((card) => {
    const pid = card.dataset.packId;
    const packMeta = packs.find((x) => x.id === pid);
    if (!packMeta) return;

    card.querySelector('[data-cact="open"]')?.addEventListener('click', () => {
      const rec = state.downloadedPacks?.[pid];
      const targetArt = (rec?.articleIds || [])
        .map((id) => state.articles.find((a) => a.id === id))
        .find(Boolean);
      if (!targetArt) {
        handleCloudPackDownload(packMeta);
        return;
      }
      flushActiveQuizProgress(true);
      ui.currentArticleId = targetArt.id;
      ui.readSubMode = pickDefaultSubModeForArticle(targetArt);
      ui.activeQuizType = pickDefaultQuizTypeForArticle(targetArt);
      $('cloud-modal').classList.add('hidden');
      switchTab('read');
    });

    card.querySelector('[data-cact="download"]')?.addEventListener('click', () => {
      handleCloudPackDownload(packMeta);
    });
  });
}

async function refreshCloudCatalog() {
  const customUrl = state.settings.cloudServerUrl || '';
  ui.cloudLoading = true;
  ui.cloudError = '';
  renderCloudModal();
  try {
    ui.cloudCatalog = await fetchCloudCatalog(customUrl);
  } catch (err) {
    ui.cloudError = sanitizeEndpointText(err.message || '网络异常') || '目录加载失败';
  } finally {
    ui.cloudLoading = false;
    renderCloudModal();
    if (ui.activeTab === 'me') renderSettings();
  }
}

async function handleCloudPackDownload(packMeta) {
  showToast(`正在载入《${packMeta.title}》...`, 3000);
  try {
    const baseUrl =
      ui.cloudCatalog?.baseUrl ?? (await getEffectiveCloudBaseUrl(state.settings.cloudServerUrl));
    const parsed = await downloadAndParsePack({ baseUrl, packMeta });
    const res = mergeCloudPackIntoState(state, parsed);
    await saveState(state);
    renderCloudModal();
    renderSettings();
    const openArt = state.articles.find((a) => a.id === res.firstArticleId);
    if (openArt) {
      flushActiveQuizProgress(true);
      ui.currentArticleId = openArt.id;
      ui.readSubMode = pickDefaultSubModeForArticle(openArt);
      ui.activeQuizType = pickDefaultQuizTypeForArticle(openArt);
      $('cloud-modal').classList.add('hidden');
      switchTab('read');
    }
    showToast(`已载入 ${res.totalCount} 篇，全量离线可用`, 2200);
  } catch (err) {
    showToast(`载入失败: ${sanitizeEndpointText(err.message)}`, 4000);
  }
}

async function handleLoadAllCloudPacks() {
  try {
    const customUrl = state.settings.cloudServerUrl || '';
    const catalog = ui.cloudCatalog || (await fetchCloudCatalog(customUrl));
    ui.cloudCatalog = catalog;
    const cq = (ui.cloudSearch || '').trim().toLowerCase();
    const listToLoad = (catalog.packs || []).filter((p) => {
      if (ui.cloudExamFilter !== 'all' && p.exam_type !== ui.cloudExamFilter) return false;
      if (!cq) return true;
      return (
        (p.title || '').toLowerCase().includes(cq) ||
        (p.subtitle || '').toLowerCase().includes(cq) ||
        String(p.year || '').includes(cq)
      );
    });
    if (!listToLoad.length) return showToast('当前筛选没有可载入的套卷');
    if (listToLoad.length > 20) {
      const ok = await askConfirm(
        '批量载入云端真题',
        `当前共匹配 ${listToLoad.length} 套云端真题，批量下载约需几秒，确定全部载入离线书架吗？`
      );
      if (!ok) return;
    }

    showToast(`正在载入 ${listToLoad.length} 套真题到书架...`, 4000);
    let totalLoaded = 0;
    const chunkSize = 6;
    for (let i = 0; i < listToLoad.length; i += chunkSize) {
      const chunk = listToLoad.slice(i, i + chunkSize);
      const parsedList = await Promise.all(
        chunk.map((p) => downloadAndParsePack({ baseUrl: catalog.baseUrl, packMeta: p }))
      );
      for (const parsed of parsedList) {
        const res = mergeCloudPackIntoState(state, parsed);
        totalLoaded += res.totalCount;
      }
    }
    await saveState(state);
    if (!ui.currentArticleId && state.articles[0]) {
      ui.currentArticleId = state.articles[0].id;
      ui.activeQuizType = pickDefaultQuizTypeForArticle(state.articles[0]);
    }
    renderCloudModal();
    renderSettings();
    renderReadTab();
    showToast(`已载入 ${listToLoad.length} 套（共 ${totalLoaded} 篇/部分）到书架`, 2600);
  } catch (err) {
    showToast(`批量载入失败: ${sanitizeEndpointText(err.message)}`, 4000);
  }
}

function openCloudModal() {
  $('cloud-modal').classList.remove('hidden');
  refreshCloudCatalog();
}

function bindEvents() {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('btn-quick-sync').addEventListener('click', handleSync);
  $('btn-sync-now').addEventListener('click', handleSync);

  $('window-tabs').querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('window-tabs').querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ui.windowMode = btn.dataset.window;
      ui.seqCursor = 0;
      ui.selectedWords = null;
      if (ui.windowMode !== '1d' && ui.filterMode === 'finished') {
        ui.filterMode = 'all';
        $('word-filter-select').value = 'all';
      }
      renderWordsTab();
    });
  });

  $('mm-view-tabs').querySelectorAll('.mm-stat-tab[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.mmViewTab = btn.dataset.view;
      renderWordsTab();
    });
  });

  $('word-filter-select').addEventListener('change', (e) => {
    ui.filterMode = e.target.value;
    ui.seqCursor = 0;
    ui.selectedWords = null;
    renderWordsTab();
  });

  const debouncedWordSearch = debounce((val) => {
    ui.searchQuery = val;
    renderWordsTab();
  }, 140);
  $('word-search').addEventListener('input', (e) => debouncedWordSearch(e.target.value));

  $('word-sort-select').addEventListener('change', async (e) => {
    ui.wordSortMode = e.target.value || 'priority';
    state.settings.wordSortMode = ui.wordSortMode;
    await saveState(state);
    renderWordsTab();
  });

  $('max-words-select').addEventListener('change', async (e) => {
    ui.maxWords = Number(e.target.value);
    state.settings.preferredMaxWords = ui.maxWords;
    ui.seqCursor = 0;
    ui.selectedWords = null;
    await saveState(state);
    renderWordsTab();
  });

  // Bottom MaiMemo actions: 顺选 / 随机 / 清空 / 生成文章
  $('btn-pick-seq').addEventListener('click', () => {
    const ctx = getPoolAndSelection();
    if (!ctx.poolWords.length) return showToast('请先同步单词');
    const step = ui.maxWords >= 9999 ? ctx.poolWords.length : ui.maxWords;
    if (ui.seqCursor >= ctx.poolWords.length) ui.seqCursor = 0;
    const slice = ctx.poolWords.slice(ui.seqCursor, ui.seqCursor + step);
    const batchNo = Math.floor(ui.seqCursor / step) + 1;
    const totalBatches = Math.max(1, Math.ceil(ctx.poolWords.length / step));
    ui.seqCursor += step;
    ui.selectedWords = new Set(slice.map((w) => w.spelling.toLowerCase()));
    renderWordsTab();
    showToast(`顺选第 ${batchNo}/${totalBatches} 批（${slice.length} 词）`);
  });

  $('btn-pick-random').addEventListener('click', () => {
    const ctx = getPoolAndSelection();
    if (!ctx.poolWords.length) return showToast('请先同步单词');
    const count = ui.maxWords >= 9999 ? ctx.poolWords.length : Math.min(ui.maxWords, ctx.poolWords.length);
    const shuffled = [...ctx.poolWords].sort(() => Math.random() - 0.5).slice(0, count);
    ui.selectedWords = new Set(shuffled.map((w) => w.spelling.toLowerCase()));
    renderWordsTab();
    showToast(`已随机抽取 ${shuffled.length} 词`);
  });

  $('btn-clear-sel').addEventListener('click', () => {
    ui.selectedWords = new Set();
    renderWordsTab();
  });

  $('btn-go-generate').addEventListener('click', () => openGenerateSheet(null));
  $('btn-close-gen').addEventListener('click', () => {
    ui.overrideWords = null;
    $('gen-modal').classList.add('hidden');
  });
  $('gen-batch-mode').addEventListener('change', () => {
    if (ui.overrideWords?.words) {
      $('gen-word-count').textContent = ui.overrideWords.words.length;
      return;
    }
    const ctx = getPoolAndSelection();
    $('gen-word-count').textContent =
      $('gen-batch-mode').value === 'all_batches' ? ctx.poolWords.length : ctx.selectedInPool.length;
  });
  $('btn-generate-ai').addEventListener('click', () => handleGenerateStart(false));
  $('btn-stop-batch-gen').addEventListener('click', () => {
    ui.batchStopRequested = true;
    showToast('将在当前篇完成后停止后续生成...');
  });
  $('btn-resume-batch-gen').addEventListener('click', () => handleGenerateStart(true));

  // Dark/Light theme, offline tag sampling, vocab manager, flashcards
  const toggleTheme = async () => {
    state.settings.darkMode = !state.settings.darkMode;
    applyTheme(state.settings.darkMode);
    await saveState(state);
  };
  $('btn-toggle-theme').addEventListener('click', toggleTheme);
  $('set-dark-mode').addEventListener('change', async (e) => {
    state.settings.darkMode = e.target.value === 'true';
    applyTheme(state.settings.darkMode);
    await saveState(state);
  });
  $('set-tts-accent').addEventListener('change', async (e) => {
    state.settings.ttsAccent = e.target.value || 'us';
    await saveState(state);
  });

  $('btn-offline-pick').addEventListener('click', () => $('offline-tag-modal').classList.remove('hidden'));
  $('btn-close-quiz-picker').addEventListener('click', () => $('quiz-picker-modal').classList.add('hidden'));
  $('btn-quiz-picker-clear').addEventListener('click', () => {
    $('quiz-picker-modal').classList.add('hidden');
    openQuizPickerSheet._onSelect?.('');
  });
  $('quiz-picker-modal').addEventListener('click', (e) => {
    if (e.target.id === 'quiz-picker-modal') $('quiz-picker-modal').classList.add('hidden');
  });
  $('btn-close-offline-tag').addEventListener('click', () => $('offline-tag-modal').classList.add('hidden'));
  $('offline-tag-modal').addEventListener('click', (e) => {
    if (e.target.id === 'offline-tag-modal') $('offline-tag-modal').classList.add('hidden');
  });
  $('btn-confirm-offline-pick').addEventListener('click', async () => {
    const tag = $('offline-tag-select').value;
    const count = Number($('offline-tag-count').value || 35);
    const words = await sampleWordsByTag(tag, count, state.ignoredWords || {});
    if (!words.length) {
      showToast('该分类暂无可用词（或已全部设为熟词）');
      return;
    }
    $('offline-tag-modal').classList.add('hidden');
    const tagExamMap = { 六级: 'cet6', 考研: 'kaoyan1', 四级: 'cet4' };
    openGenerateSheet({ words, label: `离线抽词·${tag}`, examType: tagExamMap[tag] || 'cet4' });
  });

  $('btn-open-vocab-mgr').addEventListener('click', () => openVocabManager('wrong'));
  $('btn-me-vocab-mgr').addEventListener('click', () => openVocabManager('wrong'));
  $('btn-close-vocab-mgr').addEventListener('click', () => $('vocab-mgr-modal').classList.add('hidden'));
  $('vocab-mgr-modal').addEventListener('click', (e) => {
    if (e.target.id === 'vocab-mgr-modal') $('vocab-mgr-modal').classList.add('hidden');
  });
  $('vocab-mgr-tabs').querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => openVocabManager(btn.dataset.mgr));
  });

  $('btn-open-flashcard').addEventListener('click', () => startFlashcards());
  $('btn-me-flashcard').addEventListener('click', () => startFlashcards());
  $('btn-batch-ignore').addEventListener('click', async () => {
    const ctx = getPoolAndSelection();
    const list = ctx.selectedInPool.map((w) => w.spelling);
    if (!list.length) return showToast('请先勾选至少 1 个词');
    const ok = await askConfirm(
      '批量设为熟词',
      `确定将选中的 ${list.length} 个词全部设为熟词并移出出题词池吗？（可在「已删熟词」中恢复）`,
      '确定批量删除',
      '否（取消）'
    );
    if (!ok) return;
    state.ignoredWords = state.ignoredWords || {};
    for (const w of list) {
      const key = w.toLowerCase();
      state.ignoredWords[key] = true;
      ui.selectedWords?.delete(key);
    }
    await saveState(state);
    renderWordsTab();
    renderSettings();
    showToast(`已将 ${list.length} 个词设为熟词`);
  });
  $('btn-close-flashcard').addEventListener('click', () => $('flashcard-modal').classList.add('hidden'));
  $('flashcard-modal').addEventListener('click', (e) => {
    if (e.target.id === 'flashcard-modal') $('flashcard-modal').classList.add('hidden');
  });

  // Photo vocabulary importer
  $('btn-open-photo-vocab').addEventListener('click', openPhotoVocabModal);
  $('btn-close-photo-vocab').addEventListener('click', () => $('photo-vocab-modal').classList.add('hidden'));
  $('photo-vocab-modal').addEventListener('click', (e) => {
    if (e.target.id === 'photo-vocab-modal') $('photo-vocab-modal').classList.add('hidden');
  });
  $('btn-pick-photo-vocab').addEventListener('click', () => $('photo-vocab-file').click());
  $('photo-vocab-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const st = $('photo-vocab-status');
    setStatus(st, '正在识别图片中的生词与短语...');
    try {
      const dataUrl = await compressImageToDataUrl(file);
      const prev = $('photo-vocab-preview');
      prev.src = dataUrl;
      prev.classList.remove('hidden');
      const rawItems = await extractVocabFromImageWithLLM(state.settings, dataUrl);
      const filtered = await filterCandidateVocab(rawItems, state.ignoredWords || {});
      ui.photoVocab = filtered.map((x) => ({ ...x, checked: true }));
      renderPhotoVocabList();
      if (!ui.photoVocab.length) {
        setStatus(st, '未识别到新词汇（可能已全部被设为熟词或仅含基础词）', 'info');
      } else {
        setStatus(st, `已识别并匹配 ${ui.photoVocab.length} 个候选生词`, 'success');
      }
    } catch (err) {
      const msg = err.message || '';
      const isVisionErr = /image_url|vision|multimodal|unknown variant|400|not support/i.test(msg);
      setStatus(
        st,
        isVisionErr
          ? `识图失败（${msg}）。请在「我的 → 高级接口与密钥配置 → 拍照识图视觉模型」填入支持识图的模型（如 glm-4v-flash / qwen-vl-plus / gpt-4o-mini）。`
          : `识别失败: ${msg}`,
        'error'
      );
    }
  });
  const getCheckedPhotoWords = () => ui.photoVocab.filter((x) => x.checked).map((x) => x.word);
  $('btn-pv-wrong').addEventListener('click', async () => {
    const picked = getCheckedPhotoWords();
    if (!picked.length) return showToast('请先勾选至少 1 个词');
    state.wrongWords = state.wrongWords || {};
    for (const w of picked) state.wrongWords[w.toLowerCase()] = state.wrongWords[w.toLowerCase()] || 1;
    await saveState(state);
    renderWordsTab();
    renderSettings();
    showToast(`已将 ${picked.length} 词加入错词本`);
  });
  $('btn-pv-maimemo').addEventListener('click', async () => {
    const picked = getCheckedPhotoWords();
    if (!picked.length) return showToast('请先勾选至少 1 个词');
    if (!state.settings.maimemoToken?.trim()) return showToast('请先在「我的 → 高级接口配置」填写墨墨 Token');
    const st = $('photo-vocab-status');
    state.pushedMaiMemoWords = state.pushedMaiMemoWords || {};
    let okCnt = 0;
    let skipped = 0;
    for (let i = 0; i < picked.length; i += 1) {
      const w = picked[i];
      const kl = w.toLowerCase();
      if (state.pushedMaiMemoWords[kl]) {
        skipped += 1;
        okCnt += 1;
        continue;
      }
      setStatus(st, `正在推送 (${i + 1}/${picked.length})：${w}...`);
      try {
        await addWordToMaiMemo(state.settings.maimemoToken, w, false);
        state.pushedMaiMemoWords[kl] = true;
        okCnt += 1;
      } catch {
        // continue remaining words
      }
    }
    await saveState(state);
    renderPhotoVocabList();
    setStatus(
      st,
      `推送完成：成功 ${okCnt}/${picked.length} 个词${skipped ? `（含 ${skipped} 个此前已推过）` : ''}`,
      okCnt > 0 ? 'success' : 'error'
    );
  });
  $('btn-pv-generate').addEventListener('click', () => {
    const picked = getCheckedPhotoWords();
    if (!picked.length) return showToast('请先勾选至少 1 个词');
    $('photo-vocab-modal').classList.add('hidden');
    openGenerateSheet({ words: picked.slice(0, 45), label: '拍照加词' });
  });

  // Dictation modal & Synonyms extraction & Library search/filter/batch
  $('btn-open-dictation').addEventListener('click', () => startDictationPractice(null));
  $('btn-quiz-wrong-only').addEventListener('click', () => {
    const art = getActiveArticle();
    if (!art) return;
    const key = `${art.id}:${ui.activeQuizType}`;
    setQuizWrongOnly(key, !isQuizWrongOnly(key));
    renderReadTab();
  });
  $('btn-quiz-prev-art').addEventListener('click', () => navigateQuizArticle(-1));
  $('btn-quiz-next-art').addEventListener('click', () => navigateQuizArticle(1));
  $('quiz-article-pill').addEventListener('click', openLibraryModal);
  bindHorizontalSwipe($('quiz-content'), (dir) => navigateQuizStep(dir));
  bindHorizontalSwipe($('quiz-article-bar'), (dir) => navigateQuizArticle(dir));
  bindHorizontalSwipe($('subview-article'), (dir) => {
    if (dir > 0) switchReadSubMode('quiz', 1);
    else navigateQuizArticle(-1, null, 'article');
  });
  bindHorizontalSwipe($('read-mode-sticky'), (dir) => {
    if (dir > 0 && ui.readSubMode === 'article') switchReadSubMode('quiz', 1);
    else if (dir < 0 && ui.readSubMode === 'quiz') switchReadSubMode('article', -1);
  });

  syncTopbarHeightVar();
  window.addEventListener('resize', syncTopbarHeightVar);
  let lastScrollY = window.scrollY || 0;
  window.addEventListener(
    'scroll',
    () => {
      const y = window.scrollY || 0;
      const dy = y - lastScrollY;
      lastScrollY = y;
      if (Date.now() < (ui._ignoreScrollChromeUntil || 0)) {
        return;
      }
      if (y <= 60 || dy < -3) {
        showFloatingChrome();
      } else if (dy > 10 && y > 110) {
        document.body.classList.add('chrome-hidden');
      }
    },
    { passive: true }
  );
  $('btn-open-notif-settings').addEventListener('click', () => {
    if (!openNativeNotificationSettings()) {
      showToast('请在手机 APK 的系统设置中开启通知并关闭省电限制');
    }
  });
  $('btn-close-dictation').addEventListener('click', () => {
    stopSpeaking();
    $('dictation-modal').classList.add('hidden');
  });
  $('dictation-modal').addEventListener('click', (e) => {
    if (e.target.id === 'dictation-modal') {
      stopSpeaking();
      $('dictation-modal').classList.add('hidden');
    }
  });
  $('btn-extract-synonyms').addEventListener('click', async () => {
    const art = getActiveArticle();
    if (!art) return;
    const st = $('synonyms-status');
    setStatus(st, 'AI 正在提炼本文四级同义替换...');
    try {
      const syns = await extractSynonymsFromArticleWithLLM(state.settings, art);
      art.synonyms = syns;
      await saveState(state);
      renderArticleBody(art);
      $('synonyms-details').open = true;
      showToast(`已提取 ${syns.length} 组同义替换`);
    } catch (err) {
      setStatus(st, `提取失败: ${err.message}`, 'error');
    }
  });

  $('lib-search-input').addEventListener('input', (e) => {
    ui.libSearch = e.target.value;
    openLibraryModal();
  });
  $('lib-filter-tabs').querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.libFilter = btn.dataset.lf;
      openLibraryModal();
    });
  });
  $('btn-lib-batch-toggle').addEventListener('click', () => {
    ui.libBatchMode = !ui.libBatchMode;
    if (!ui.libBatchMode) ui.libSelectedIds.clear();
    openLibraryModal();
  });
  $('btn-lib-select-all').addEventListener('click', () => {
    document.querySelectorAll('#library-list .library-item').forEach((card) => {
      const raw = card.dataset.ids || card.dataset.id || '';
      raw.split(',').forEach((s) => {
        const id = Number(s.trim());
        if (id) ui.libSelectedIds.add(id);
      });
    });
    openLibraryModal();
  });
  $('quiz-timer-badge').addEventListener('click', () => {
    const key = ui.activeTimerKey;
    const t = key ? ui.quizTimers[key] : null;
    if (!t) return;
    if (t.paused) {
      t.paused = false;
      t.runningSince = Date.now();
    } else {
      if (t.runningSince) {
        t.elapsedMs += Date.now() - t.runningSince;
        t.runningSince = null;
      }
      t.paused = true;
    }
    const art = getActiveArticle();
    if (art) renderQuiz(art);
  });
  $('btn-lib-del-selected').addEventListener('click', async () => {
    if (!ui.libSelectedIds.size) return showToast('请先勾选要删除的套卷或文章');
    const ok = await askConfirm('批量删除', `确定永久删除选中的 ${ui.libSelectedIds.size} 个部分吗？`);
    if (!ok) return;
    removeArticlesAndCleanupState(Array.from(ui.libSelectedIds));
    ui.libBatchMode = false;
    await saveState(state);
    openLibraryModal();
    renderReadTab();
    renderSettings();
    showToast('已批量删除');
  });

  $('set-goal-reads').addEventListener('change', async (e) => {
    state.dailyGoal = state.dailyGoal || {};
    state.dailyGoal.targetReads = Number(e.target.value || 1);
    await saveState(state);
    renderWordsTab();
    renderSettings();
  });
  $('set-goal-practices').addEventListener('change', async (e) => {
    state.dailyGoal = state.dailyGoal || {};
    state.dailyGoal.targetPractices = Number(e.target.value || 1);
    await saveState(state);
    renderWordsTab();
    renderSettings();
  });

  // Read & Quiz switch
  $('btn-open-dict').addEventListener('click', () => openDictModal(''));
  $('btn-close-dict').addEventListener('click', () => $('dict-modal').classList.add('hidden'));
  $('dict-modal').addEventListener('click', (e) => {
    if (e.target.id === 'dict-modal') $('dict-modal').classList.add('hidden');
  });
  const debouncedDictSearch = debounce((val) => renderDictResults(val), 140);
  $('dict-search-input').addEventListener('input', (e) => {
    debouncedDictSearch(e.target.value);
  });

  $('btn-empty-open-cloud')?.addEventListener('click', openCloudModal);
  $('btn-open-cloud')?.addEventListener('click', openCloudModal);
  $('btn-open-cloud-demo')?.addEventListener('click', openCloudModal);
  $('btn-lib-open-cloud')?.addEventListener('click', () => {
    $('library-modal').classList.add('hidden');
    openCloudModal();
  });
  $('btn-close-cloud')?.addEventListener('click', () => $('cloud-modal').classList.add('hidden'));
  $('cloud-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'cloud-modal') $('cloud-modal').classList.add('hidden');
  });
  const debouncedCloudSearch = debounce((val) => {
    ui.cloudSearch = val;
    renderCloudModal();
  }, 120);
  $('cloud-search-input')?.addEventListener('input', (e) => debouncedCloudSearch(e.target.value));
  $('cloud-exam-tabs')?.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.cloudExamFilter = btn.dataset.ce || 'all';
      renderCloudModal();
    });
  });
  $('btn-cloud-load-all')?.addEventListener('click', handleLoadAllCloudPacks);
  $('gen-exam-type')?.addEventListener('change', async (e) => {
    const nextExam = e.target.value || 'cet4';
    state.settings.examTrack = nextExam;
    syncGeneratorExamPreset(nextExam);
    await saveState(state);
  });

  $('btn-empty-pick-words').addEventListener('click', () => switchTab('words'));
  $('btn-empty-open-lib').addEventListener('click', openLibraryModal);
  $('btn-open-library').addEventListener('click', openLibraryModal);
  $('btn-me-open-lib').addEventListener('click', openLibraryModal);
  $('btn-close-lib').addEventListener('click', () => $('library-modal').classList.add('hidden'));

  $('read-mode-tabs').querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchReadSubMode(btn.dataset.mode);
    });
  });

  $('btn-jump-quiz').addEventListener('click', () => {
    switchReadSubMode('quiz', 1);
  });

  $('btn-manual-prompt').addEventListener('click', () => {
    const params = gatherGeneratorParams();
    if ($('gen-batch-mode').value === 'all_batches' && !params.words.length) {
      const step = ui.maxWords >= 9999 ? params.allPoolWords.length : ui.maxWords;
      params.words = params.allPoolWords.slice(0, step);
    }
    if (!params.words.length) return showToast('请先同步或选词');
    $('manual-prompt-text').value = buildArticlePrompt(params);
    $('prompt-modal').classList.remove('hidden');
  });
  $('btn-close-prompt').addEventListener('click', () => $('prompt-modal').classList.add('hidden'));
  $('btn-copy-prompt').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('manual-prompt-text').value);
      showToast('已复制提示词');
    } catch {
      $('manual-prompt-text').select();
      document.execCommand('copy');
      showToast('已复制');
    }
  });
  $('btn-import-manual').addEventListener('click', async () => {
    try {
      const params = gatherGeneratorParams();
      const parsed = await extractOrRepairJson($('manual-import-text').value, state.settings);
      await createArticleFromPayload(parsed, {
        windowMode: params.windowMode,
        dateRangeLabel: params.dateRangeLabel,
        difficulty: params.difficulty,
        examType: params.examType,
        targetWords: params.words,
        source: 'manual',
      });
      ui.overrideWords = null;
      $('prompt-modal').classList.add('hidden');
      $('gen-modal').classList.add('hidden');
      $('manual-import-text').value = '';
      ui.readSubMode = 'article';
      switchTab('read');
      showToast('导入成功');
    } catch (err) {
      showToast(`导入失败: ${err.message}`, 4000);
    }
  });

  $('btn-tts-rate').addEventListener('click', async () => {
    const rates = [0.8, 1.0, 1.2];
    const cur = Number(state.settings.ttsRate || 1.0);
    const nextIdx = (rates.findIndex((r) => Math.abs(r - cur) < 0.05) + 1) % rates.length;
    state.settings.ttsRate = rates[nextIdx];
    await saveState(state);
    $('btn-tts-rate').textContent = `${rates[nextIdx].toFixed(1)}x`;
    showToast(`朗读语速: ${rates[nextIdx].toFixed(1)}x`);
  });

  $('btn-tts-article').addEventListener('click', () => {
    const art = getActiveArticle();
    if (!art) return;
    if (ui.isSpeakingArticle || ui.speakingParaIdx !== null) {
      ui.loopParaIdx = null;
      stopSpeaking();
      ui.isSpeakingArticle = false;
      ui.speakingParaIdx = null;
    } else {
      ui.loopParaIdx = null;
      stopSpeaking();
      ui.speakingParaIdx = null;
      ui.isSpeakingArticle = true;
      speakText(
        `${art.title}. ${art.paragraphs.join(' ')}`,
        state.settings.ttsAccent || 'us',
        () => {
          ui.isSpeakingArticle = false;
          updateSpeechButtonsUI();
        },
        state.settings.ttsRate || 1.0
      );
    }
    updateSpeechButtonsUI();
  });

  $('btn-blind-listen').addEventListener('click', () => {
    ui.blindListen = !ui.blindListen;
    ui.peekedParas.clear();
    renderReadTab();
  });
  $('btn-hl-mode').addEventListener('click', () => {
    const modes = ['all', 'focus', 'none'];
    ui.highlightMode = modes[(modes.indexOf(ui.highlightMode) + 1) % modes.length];
    renderReadTab();
    const tips = { all: '高亮全部目标词', focus: '仅高亮错词/顽固词', none: '纯净考场阅读模式' };
    showToast(tips[ui.highlightMode]);
  });

  $('btn-font-dec').addEventListener('click', async () => {
    ui.fontSizePx = Math.max(14, ui.fontSizePx - 1);
    state.settings.fontSizePx = ui.fontSizePx;
    await saveState(state);
    renderReadTab();
  });
  $('btn-font-inc').addEventListener('click', async () => {
    ui.fontSizePx = Math.min(22, ui.fontSizePx + 1);
    state.settings.fontSizePx = ui.fontSizePx;
    await saveState(state);
    renderReadTab();
  });
  $('btn-toggle-trans').addEventListener('click', () => {
    ui.showTranslation = !ui.showTranslation;
    renderReadTab();
  });

  $('btn-fill-missed').addEventListener('click', handleFillMissedWords);
  $('btn-copy-missed').addEventListener('click', async () => {
    const art = getActiveArticle();
    if (!art?.missed_words.length) return;
    try {
      await navigator.clipboard.writeText(art.missed_words.join(', '));
      showToast(`已复制 ${art.missed_words.length} 词`);
    } catch {
      showToast(art.missed_words.join(', '));
    }
  });

  $('btn-export-md').addEventListener('click', () => {
    const art = getActiveArticle();
    if (!art) return;
    const md = `# ${art.title}\n${art.subtitle_cn}\n\n${art.paragraphs.join('\n\n')}\n\nTarget words: ${art.target_words.join(', ')}`;
    shareOrDownloadText(`${art.date_range_label}_${art.window_mode}.md`, art.title, md);
  });

  // Gloss modal
  $('btn-speak-word').addEventListener('click', () => {
    if (ui.activeGlossWord) {
      speakText(ui.activeGlossWord, ui.glossAccent || state.settings.ttsAccent || 'us', null, state.settings.ttsRate || 1.0);
    }
  });
  $('btn-gloss-accent').addEventListener('click', () => {
    ui.glossAccent = (ui.glossAccent || state.settings.ttsAccent || 'us') === 'uk' ? 'us' : 'uk';
    renderGlossDetail();
    if (ui.activeGlossWord) {
      speakText(ui.activeGlossWord, ui.glossAccent, null, state.settings.ttsRate || 1.0);
    }
  });
  $('btn-gloss-toggle-cn').addEventListener('click', () => {
    ui.glossShowExCn = !ui.glossShowExCn;
    renderGlossDetail();
  });
  $('gloss-lemma-hint').addEventListener('click', () => {
    const w = $('gloss-lemma-hint').dataset.word;
    if (w) openWordGloss(w);
  });
  $('btn-gloss-wrong').addEventListener('click', async () => {
    const word = ui.activeGlossWord;
    if (!word) return;
    const key = (ui.activeGlossData?.localEntry?.headword || word).toLowerCase();
    state.wrongWords = state.wrongWords || {};
    if (state.wrongWords[key]) {
      delete state.wrongWords[key];
      showToast(`已将 "${key}" 移出错词本`);
    } else {
      state.wrongWords[key] = 1;
      showToast(`已将 "${key}" 记入错词本`);
    }
    await saveState(state);
    renderGlossDetail();
  });
  $('btn-gloss-ignore').addEventListener('click', async () => {
    const word = ui.activeGlossWord;
    if (!word) return;
    const key = (ui.activeGlossData?.localEntry?.headword || word).toLowerCase();
    const isIgnored = Boolean(state.ignoredWords && (state.ignoredWords[word.toLowerCase()] || state.ignoredWords[key]));
    if (isIgnored) {
      await setWordIgnored(key, false);
    } else {
      await confirmAndIgnoreWord(key);
    }
  });
  const triggerAiGloss = async () => {
    const word = ui.activeGlossWord;
    if (!word) return;
    const st = $('gloss-action-status');
    setStatus(st, `AI 正在精讲 "${word}"...`);
    try {
      const info = await lookupWordWithLLM(state.settings, word, ui.activeGlossContext);
      state.customWordGlosses[word.toLowerCase()] = info;
      await saveState(state);
      if (ui.activeGlossData && ui.activeGlossWord.toLowerCase() === word.toLowerCase()) {
        ui.activeGlossData.customInfo = info;
        renderGlossDetail();
      }
      st.classList.add('hidden');
    } catch (err) {
      setStatus(st, `查词失败: ${err.message}`, 'error');
    }
  };
  $('btn-ai-lookup-word').addEventListener('click', triggerAiGloss);
  $('btn-gloss-ai-top').addEventListener('click', triggerAiGloss);
  $('btn-add-to-maimemo').addEventListener('click', async () => {
    const word = ui.activeGlossWord;
    if (!word) return;
    const st = $('gloss-action-status');
    setStatus(st, `添加 "${word}"...`);
    try {
      const res = await addWordToMaiMemo(state.settings.maimemoToken, word, false);
      state.pushedMaiMemoWords = state.pushedMaiMemoWords || {};
      state.pushedMaiMemoWords[word.toLowerCase()] = true;
      await saveState(state);
      renderGlossDetail();
      setStatus(
        st,
        res.addedCount > 0 ? `已将 "${res.voc.spelling}" 加入墨墨` : `"${res.voc.spelling}" 已在墨墨学习计划中`,
        res.addedCount > 0 ? 'success' : 'info'
      );
    } catch (err) {
      setStatus(st, `添加失败: ${err.message}`, 'error');
    }
  });
  $('btn-close-gloss').addEventListener('click', () => $('gloss-modal').classList.add('hidden'));
  $('gloss-modal').addEventListener('click', (e) => {
    if (e.target.id === 'gloss-modal') $('gloss-modal').classList.add('hidden');
  });

  // Extra questions
  $('btn-add-more-q').addEventListener('click', () => $('addq-modal').classList.remove('hidden'));
  $('btn-close-addq').addEventListener('click', () => $('addq-modal').classList.add('hidden'));
  $('btn-confirm-addq').addEventListener('click', () => {
    const picked = Array.from(document.querySelectorAll('#addq-types input[type="checkbox"]:checked')).map((c) => c.value);
    $('addq-modal').classList.add('hidden');
    generateExtraQuestions(picked);
  });

  // Settings
  $('btn-toggle-mm-token').addEventListener('click', () => {
    const inp = $('set-maimemo-token');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  });
  $('btn-toggle-llm-key').addEventListener('click', () => {
    const inp = $('set-llm-api-key');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  });
  $('set-llm-preset').addEventListener('change', (e) => {
    const p = LLM_PRESETS[e.target.value];
    if (p) {
      $('set-llm-base-url').value = p.baseUrl;
      $('set-llm-model').value = p.model;
    }
  });
  $('btn-save-settings').addEventListener('click', async () => {
    const [hhStr, mmStr] = ($('set-auto-sync-time').value || '22:00').split(':');
    state.settings = {
      ...state.settings,
      maimemoToken: $('set-maimemo-token').value.trim(),
      autoSyncEnabled: $('set-auto-sync').value === 'true',
      autoSyncHour: Number(hhStr || 22),
      autoSyncMinute: Number(mmStr || 0),
      ttsAccent: $('set-tts-accent').value || 'us',
      ttsRate: state.settings.ttsRate || 1.0,
      darkMode: $('set-dark-mode').value === 'true',
      llmPreset: $('set-llm-preset').value,
      llmBaseUrl: $('set-llm-base-url').value.trim(),
      llmApiKey: $('set-llm-api-key').value.trim(),
      llmModel: $('set-llm-model').value.trim(),
      llmVisionModel: $('set-llm-vision-model').value.trim(),
    };
    applyTheme(state.settings.darkMode);
    await saveState(state);
    saveNativeSyncConfig(
      state.settings.maimemoToken,
      state.settings.autoSyncEnabled,
      state.settings.autoSyncHour,
      state.settings.autoSyncMinute
    );
    renderWordsTab();
    renderSettings();
    showToast('已保存');
  });
  $('btn-test-daily-sync').addEventListener('click', async () => {
    const token = $('set-maimemo-token').value.trim();
    if (!token) return showToast('请先填写墨墨 API Token');
    const el = $('test-mm-result');
    setStatus(el, '正在测试后台同步与通知...');
    saveNativeSyncConfig(token, true, 22, 0);
    const ok = testNativeDailySync((success, msg) => {
      setStatus(el, msg || (success ? '后台同步与通知成功' : '后台同步失败'), success ? 'success' : 'error');
    });
    if (!ok) {
      setStatus(el, '浏览器预览模式无法发送手机系统通知，请在手机 APK 中测试', 'info');
    }
  });

  // Hide bottom navigation when virtual keyboard opens
  let kbTimer = null;
  document.addEventListener('focusin', (e) => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) {
      clearTimeout(kbTimer);
      $('app').classList.add('keyboard-open');
    }
  });
  document.addEventListener('focusout', () => {
    kbTimer = setTimeout(() => {
      const active = document.activeElement;
      if (!active || (active.tagName !== 'INPUT' && active.tagName !== 'TEXTAREA')) {
        $('app').classList.remove('keyboard-open');
      }
    }, 120);
  });

  $('btn-test-maimemo').addEventListener('click', async () => {
    const el = $('test-mm-result');
    setStatus(el, '测试连接...');
    try {
      const prog = await testMaiMemoConnection($('set-maimemo-token').value.trim());
      setStatus(el, `连接成功 · 今日 ${prog.finished}/${prog.total} 词`, 'success');
    } catch (err) {
      setStatus(el, `失败: ${err.message}`, 'error');
    }
  });
  $('btn-test-llm').addEventListener('click', async () => {
    const el = $('test-llm-result');
    setStatus(el, '测试 AI...');
    try {
      const reply = await callLLMStream({
        baseUrl: $('set-llm-base-url').value.trim(),
        apiKey: $('set-llm-api-key').value.trim(),
        model: $('set-llm-model').value.trim(),
        messages: [{ role: 'user', content: 'Reply with just OK' }],
      });
      setStatus(el, `可用: ${reply.slice(0, 40)}`, 'success');
    } catch (err) {
      setStatus(el, `失败: ${err.message}`, 'error');
    }
  });
  $('btn-export-backup').addEventListener('click', () => {
    const jsonText = exportStateJson(state);
    if (window.AndroidBridge && typeof window.AndroidBridge.shareText === 'function') {
      window.AndroidBridge.shareText('墨墨词文通备份 JSON', jsonText);
      return;
    }
    const blob = new Blob([jsonText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `maimemo_cet4_backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });
  $('btn-import-backup').addEventListener('click', () => $('file-import-backup').click());
  $('file-import-backup').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      state = await importStateJson(await file.text());
      applyLoadedStatePreferences();
      renderWordsTab();
      renderSettings();
      showToast('备份已导入');
    } catch (err) {
      showToast(`导入失败: ${err.message}`, 4000);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      pauseQuizTimerOnAway();
    } else if (ui.activeTab === 'read') {
      resumeQuizTimerOnRead();
      if (ui.readSubMode === 'quiz') renderReadTab();
    }
  });
  window.__onAppBackground = () => {
    pauseQuizTimerOnAway();
  };
}

function applyLoadedStatePreferences() {
  ui.currentArticleId = state.articles[0]?.id || null;
  if (state.articles[0]) {
    ui.activeQuizType = pickDefaultQuizTypeForArticle(state.articles[0]);
  }
  ui.fontSizePx = Number(state.settings.fontSizePx || 17);
  ui.maxWords = Number(state.settings.preferredMaxWords || 65);
  ui.wordSortMode = state.settings.wordSortMode || 'priority';
  if ($('max-words-select')) $('max-words-select').value = String(ui.maxWords);
  if ($('word-sort-select')) $('word-sort-select').value = ui.wordSortMode;
  hydrateQuizProgressFromState();
  applyTheme(state.settings.darkMode);
}

async function init() {
  bindEvents();
  state = await loadStateAsync();
  applyLoadedStatePreferences();

  resolveDefaultCloudUrl()
    .then(async (resolved) => {
      if (state.settings.cloudServerUrl && normalizeCloudBaseUrl(state.settings.cloudServerUrl) === resolved) {
        state.settings.cloudServerUrl = '';
        await saveState(state);
        renderSettings();
      }
    })
    .catch(() => {});

  const bgSnaps = consumeNativeBackgroundSnapshots();
  if (mergeBackgroundSnapshots(state, bgSnaps)) {
    await saveState(state);
  }
  saveNativeSyncConfig(
    state.settings.maimemoToken,
    state.settings.autoSyncEnabled,
    state.settings.autoSyncHour,
    state.settings.autoSyncMinute
  );

  renderWordsTab();
  loadLocalDict();

  if (state.settings.maimemoToken) {
    const lastMs = state.syncMeta.lastSyncAt ? new Date(state.syncMeta.lastSyncAt).getTime() : 0;
    if (Date.now() - lastMs > 10 * 60 * 1000) {
      handleSync();
    }
  }
}

init();
