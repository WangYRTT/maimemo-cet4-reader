import assert from 'node:assert/strict';
import test from 'node:test';

const mem = new Map();
globalThis.window = globalThis;
globalThis.localStorage = {
  getItem: (k) => mem.get(k) ?? null,
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};

const {
  isoToBeijingDate,
  shiftDateStr,
  todayBeijingStr,
  loadState,
  recordDailyActivity,
  getDailyGoalProgress,
} = await import('../www/js/store.js');
const {
  getConsolidatedWords,
  analyzeWordCoverage,
  buildWordVariants,
  mergeBackgroundSnapshots,
} = await import('../www/js/maimemo.js');
const {
  buildArticlePrompt,
  buildMissedWordsBridgePrompt,
  extractJsonFromText,
} = await import('../www/js/llm.js');
const {
  setLocalDictData,
  lookupLocalWord,
  searchLocalDict,
  parsePosMeanings,
  findRelatedWords,
  sampleWordsByTag,
  getDistractorEntries,
  filterCandidateVocab,
  buildDictationItems,
  buildPrintableDictationSheet,
  buildWordListDictationItems,
} = await import('../www/js/dict.js');

test('Local dictionary resolves exact words, inflected forms, word families, and EN/CN search', async () => {
  setLocalDictData({
    absorb: ['əbˈsɔːb', 'vt. 吸收；吸引', 'absorb in（全神贯注于）'],
    study: ['ˈstʌdi', 'v./n. 学习；研究', 'study hard（努力学习）'],
    resilient: ['rɪˈzɪliənt', 'adj. 有弹性的；有适应力的', 'resilient economy（弹性经济）'],
    child: ['tʃaɪld', 'n. 孩子', ''],
    seem: ['siːm', 'siːm', 'v. 似乎，好像', 'seem like（看起来像）', '时态: seemed, seeming, seems', '四级/牛津5000'],
    seemingly: ['ˈsiːmɪŋli', 'ˈsiːmɪŋli', 'adv. 表面上看；似乎', '', '', '四级/考研'],
    seemly: ['ˈsiːmli', 'ˈsiːmli', 'adj. 得体的', '', '', 'GRE'],
    catch: ['kætʃ', 'v. 抓住', ''],
    criterion: ['kraɪˈtɪəriən', 'n. 标准', ''],
  });
  const e1 = await lookupLocalWord('absorbing');
  assert.equal(e1?.headword, 'absorb');
  assert.ok(e1?.usage.includes('absorb in'));
  const e2 = await lookupLocalWord('studied');
  assert.equal(e2?.headword, 'study');
  const e3 = await lookupLocalWord('children');
  assert.equal(e3?.headword, 'child');

  const e4 = await lookupLocalWord('seemingly');
  assert.equal(e4?.usphone, '[ˈsiːmɪŋli]');
  assert.equal(e4?.tags, '四级/考研');

  const parsed = parsePosMeanings('vt. 离弃；抛弃; n. 放任');
  assert.equal(parsed[0]?.posBadge, '动');
  assert.ok(parsed[0]?.text.includes('①'));

  const family = await findRelatedWords('seemingly');
  assert.ok(family.some((x) => x.headword === 'seem'));
  assert.ok(family.some((x) => x.headword === 'seemly'));

  const enRes = await searchLocalDict('resil');
  assert.equal(enRes[0]?.headword, 'resilient');
  const cnRes = await searchLocalDict('适应力');
  assert.equal(cnRes[0]?.headword, 'resilient');

  const sampled = await sampleWordsByTag('四级', 5, { seem: true });
  assert.ok(!sampled.includes('seem'));
  assert.ok(sampled.includes('seemingly'));

  const distractors = await getDistractorEntries(new Set(['seem']), 2);
  assert.equal(distractors.length, 2);

  const filtered = await filterCandidateVocab(
    [{ word: 'the' }, { word: 'absorbing' }, { word: 'resilient' }, { word: 'seem' }],
    { seem: true }
  );
  assert.deepEqual(
    filtered.map((x) => x.word),
    ['absorb', 'resilient']
  );

  const dictItems = buildDictationItems(
    ['A resilient economy helps cities recover quickly from sudden shocks.'],
    ['有弹性的经济帮助城市迅速从突发冲击中恢复。'],
    ['resilient'],
    5
  );
  assert.equal(dictItems.length, 1);
  assert.equal(dictItems[0].answerWord, 'resilient');
  assert.ok(dictItems[0].maskedEn.includes('______'));

  const sheet = buildPrintableDictationSheet(['resilient'], { resilient: { phonetic: '[rɪˈzɪliənt]', meaning_cn: 'adj. 有弹性的' } });
  assert.ok(sheet.includes('__________________'));
  assert.ok(sheet.includes('**resilient**'));

  const eCatch = await lookupLocalWord('caught');
  assert.equal(eCatch?.headword, 'catch');
  const eCrit = await lookupLocalWord('criteria');
  assert.equal(eCrit?.headword, 'criterion');

  const wlDict = await buildWordListDictationItems(['resilient'], {
    resilient: { meaning_cn: '有弹性的', examples: [{ en: 'Resilient cities adapt fast.', cn: '有韧性的城市适应得很快。' }] },
  });
  assert.equal(wlDict.length, 1);
  assert.equal(wlDict[0].answerWord, 'Resilient');
});

test('Daily goal progress calculates completion and streak accurately', () => {
  const st = loadState();
  const today = todayBeijingStr();
  const yest = shiftDateStr(today, -1);
  st.dailyGoal.history[yest] = { reads: 1, practices: 1 };
  assert.equal(getDailyGoalProgress(st).streak, 1);
  assert.equal(getDailyGoalProgress(st).doneToday, false);
  recordDailyActivity(st, 'read');
  recordDailyActivity(st, 'practice');
  const prog = getDailyGoalProgress(st);
  assert.equal(prog.doneToday, true);
  assert.equal(prog.streak, 2);
});

test('Beijing time conversion maps 16:00Z to next day UTC+8', () => {
  assert.equal(isoToBeijingDate('2026-12-03T16:00:00.000Z'), '2026-12-04');
  assert.equal(isoToBeijingDate('2026-12-02T16:00:00.000Z'), '2026-12-03');
  assert.equal(shiftDateStr('2026-12-04', -2), '2026-12-02');
});

test('1d / 3d / 7d / 30d consolidation deduplicates, boosts unpracticed, and filters properly', () => {
  const state = loadState();
  const today = todayBeijingStr();
  const d1 = shiftDateStr(today, -1);
  const d5 = shiftDateStr(today, -5);
  const d20 = shiftDateStr(today, -20);
  const d35 = shiftDateStr(today, -35);

  state.dailyLogs[today] = [
    { voc_id: 'v1', voc_spelling: 'probably', order: 1, first_response: 'FAMILIAR', is_new: true, is_finished: true },
    { voc_id: 'v2', voc_spelling: 'pending', order: 2, first_response: '', is_new: false, is_finished: false },
  ];
  state.studyRecords = {
    v1: { voc_id: 'v1', voc_spelling: 'probably', first_study_date_bj: today, last_study_date_bj: today, last_response: 'FAMILIAR', study_count: 1, tags: [] },
    v3: { voc_id: 'v3', voc_spelling: 'resilient', first_study_date_bj: d1, last_study_date_bj: d1, last_response: 'FORGET', study_count: 3, tags: ['STICKING'] },
    v4: { voc_id: 'v4', voc_spelling: 'sustainable', first_study_date_bj: d5, last_study_date_bj: d5, last_response: 'FAMILIAR', study_count: 2, tags: [] },
    v5: { voc_id: 'v5', voc_spelling: 'ambiguous', first_study_date_bj: d20, last_study_date_bj: d20, last_response: 'VAGUE', study_count: 4, tags: [] },
    v6: { voc_id: 'v6', voc_spelling: 'ancient', first_study_date_bj: d35, last_study_date_bj: d35, last_response: 'FAMILIAR', study_count: 8, tags: [] },
  };
  state.articles = [{ used_words: ['probably'] }];
  state.wrongWords = { sustainable: 2 };

  const w1 = getConsolidatedWords(state, '1d', 'finished');
  assert.deepEqual(w1.words.map((x) => x.spelling), ['probably']);

  const w3 = getConsolidatedWords(state, '3d', 'all');
  assert.equal(w3.words[0].spelling, 'resilient');
  assert.ok(w3.words.some((x) => x.spelling === 'probably'));
  assert.ok(!w3.words.some((x) => x.spelling === 'sustainable'));

  const wrongOnly = getConsolidatedWords(state, '7d', 'wrong');
  assert.deepEqual(wrongOnly.words.map((x) => x.spelling), ['sustainable']);

  const unpracticed = getConsolidatedWords(state, '3d', 'unpracticed');
  assert.ok(!unpracticed.words.some((x) => x.spelling === 'probably'));
  assert.ok(unpracticed.words.some((x) => x.spelling === 'resilient'));

  const w7 = getConsolidatedWords(state, '7d', 'all');
  assert.ok(w7.words.some((x) => x.spelling === 'sustainable'));
  assert.ok(!w7.words.some((x) => x.spelling === 'ambiguous'));

  const w30 = getConsolidatedWords(state, '30d', 'all');
  assert.ok(w30.words.some((x) => x.spelling === 'ambiguous'));
  assert.ok(!w30.words.some((x) => x.spelling === 'ancient'));

  state.ignoredWords = { probably: true };
  const activeAfterDel = getConsolidatedWords(state, '1d', 'finished');
  assert.equal(activeAfterDel.words.length, 0);
  assert.equal(activeAfterDel.stats.ignored, 1);
  const ignoredView = getConsolidatedWords(state, '1d', 'ignored');
  assert.deepEqual(ignoredView.words.map((x) => x.spelling), ['probably']);
});

test('Background snapshot merger imports Android background sync logs cleanly', () => {
  const state = loadState();
  const changed = mergeBackgroundSnapshots(state, {
    '2026-12-03': {
      today_items: [{ voc_id: 'v9', voc_spelling: 'momentum', order: 1, is_new: true, is_finished: true }],
    },
  });
  assert.equal(changed, true);
  assert.equal(state.dailyLogs['2026-12-03'][0].voc_spelling, 'momentum');
});

test('Word inflection and coverage analyzer catches inflected forms accurately', () => {
  const variants = buildWordVariants('study');
  assert.ok(variants.includes('studied'));
  assert.ok(variants.includes('studies'));
  const cov = analyzeWordCoverage(
    ['She studied hard and achieved sustainable results despite ambiguities.'],
    ['study', 'sustainable', 'ephemeral']
  );
  assert.deepEqual(cov.used, ['study', 'sustainable']);
  assert.deepEqual(cov.missed, ['ephemeral']);
});

test('Prompt builders and JSON extractor handle trailing commas and markdown fences', () => {
  const prompt = buildArticlePrompt({
    words: ['resilient', 'sustain'],
    windowMode: '3d',
    dateRangeLabel: '2026-12-02 ~ 2026-12-04',
    difficulty: 'cet4_standard',
    targetWordCount: 450,
    topicPreference: '',
    questionTypes: ['careful_reading', 'banked_cloze'],
    avoidTopics: ['科技与生活'],
  });
  assert.ok(prompt.includes('resilient, sustain'));
  assert.ok(prompt.includes('科技与生活'));
  const bridge = buildMissedWordsBridgePrompt({ title: 'Demo', paragraphs: ['End.'] }, ['ephemeral']);
  assert.ok(bridge.includes('ephemeral'));

  const parsed = extractJsonFromText('```json\n{"title":"Test","paragraphs":["One",],}\n```');
  assert.equal(parsed.title, 'Test');
});
