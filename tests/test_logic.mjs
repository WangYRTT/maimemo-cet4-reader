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
  getExamProfile,
  buildArticlePrompt,
  buildMissedWordsBridgePrompt,
  extractJsonFromText,
} = await import('../www/js/llm.js');
const {
  normalizeCloudBaseUrl,
  resolvePackUrl,
  getEffectiveCloudBaseUrl,
  groupArticlesIntoLibraryEntries,
  parseCloudPackPayload,
  mergeCloudPackIntoState,
} = await import('../www/js/cloud.js');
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

test('Multi-exam profiles and KaoYan/CET-6 prompt generation produce exam-specific schemas', () => {
  const kyProf = getExamProfile('kaoyan1');
  assert.equal(kyProf.transDir, 'en_to_cn');
  assert.ok(kyProf.quizOrder.includes('cloze_mc'));
  assert.ok(kyProf.quizOrder.includes('new_type'));

  const kyPrompt = buildArticlePrompt({
    words: ['deliberation', 'resilience'],
    windowMode: '1d',
    dateRangeLabel: '2026-12-08',
    examType: 'kaoyan1',
    difficulty: 'standard',
    targetWordCount: 600,
    topicPreference: '',
    questionTypes: ['cloze_mc', 'new_type', 'translation'],
  });
  assert.ok(kyPrompt.includes('考研英语（一）'));
  assert.ok(kyPrompt.includes('"cloze_mc"'));
  assert.ok(kyPrompt.includes('"new_type"'));
  assert.ok(kyPrompt.includes('"en_to_cn"'));

  const cet6Prompt = buildArticlePrompt({
    words: ['transformative'],
    windowMode: '1d',
    dateRangeLabel: '2026-12-08',
    examType: 'cet6',
    difficulty: 'hard',
    targetWordCount: 650,
    questionTypes: ['careful_reading'],
  });
  assert.ok(cet6Prompt.includes('CET-6'));
});

test('Cloud URL resolution and static exam pack merging deduplicates updates cleanly', () => {
  assert.equal(normalizeCloudBaseUrl('nl-ams01.altare.global:25369/catalog.json'), 'http://nl-ams01.altare.global:25369');
  assert.equal(
    resolvePackUrl('https://cdn.example.com/exam/', 'packs/kaoyan1/2024.json'),
    'https://cdn.example.com/exam/packs/kaoyan1/2024.json'
  );
  assert.equal(
    resolvePackUrl('http://1.2.3.4:8080', 'https://other.cdn.com/p.json'),
    'https://other.cdn.com/p.json'
  );

  const st = loadState();
  const parsedV1 = parseCloudPackPayload(
    {
      id: 'ky1-2024',
      exam_type: 'kaoyan1',
      year: 2024,
      version: 1,
      title: '2024 考研英语一',
      articles: [
        {
          remote_id: 'ky1-2024-t1',
          paper_section: 'Text 1',
          title: 'Initial Title',
          paragraphs: ['Urban resilience requires deliberation.'],
          target_words: ['resilience', 'deliberation'],
        },
      ],
    },
    {}
  );
  const res1 = mergeCloudPackIntoState(st, parsedV1);
  assert.equal(res1.newCount, 1);
  const assignedId = res1.firstArticleId;
  assert.equal(st.articles[0].exam_type, 'kaoyan1');
  assert.equal(st.articles[0].is_past_paper, true);
  assert.deepEqual(st.articles[0].used_words, ['resilience', 'deliberation']);

  const parsedV2 = parseCloudPackPayload(
    {
      id: 'ky1-2024',
      exam_type: 'kaoyan1',
      year: 2024,
      version: 2,
      title: '2024 考研英语一',
      articles: [
        {
          remote_id: 'ky1-2024-t1',
          paper_section: 'Text 1',
          title: 'Updated Title',
          paragraphs: ['Urban resilience requires deliberation and reform.'],
          target_words: ['resilience', 'deliberation'],
        },
      ],
    },
    {}
  );
  const res2 = mergeCloudPackIntoState(st, parsedV2);
  assert.equal(res2.updatedCount, 1);
  assert.equal(res2.newCount, 0);
  assert.equal(st.articles.length, 1);
  assert.equal(st.articles[0].id, assignedId);
  assert.equal(st.articles[0].title, 'Updated Title');
  assert.equal(st.downloadedPacks['ky1-2024'].version, 2);
});

test('Cloud endpoint resolution resolves vault URL cleanly with no bundled pack fallback', async () => {
  const fs = await import('node:fs');
  assert.equal(fs.existsSync(new URL('../www/data/sample_catalog.json', import.meta.url)), false);
  assert.equal(fs.existsSync(new URL('../www/data/sample_packs', import.meta.url)), false);

  const defaultBase = await getEffectiveCloudBaseUrl('');
  assert.ok(defaultBase.startsWith('https://'));
  assert.equal(await getEffectiveCloudBaseUrl('mirror.example.org/'), 'http://mirror.example.org');

  const st = loadState();
  for (const exam of ['cet4', 'cet6', 'kaoyan1', 'kaoyan2']) {
    const parsed = parseCloudPackPayload(
      {
        id: `${exam}-2025`,
        exam_type: exam,
        year: 2025,
        version: 1,
        title: `2025 ${exam}`,
        articles: [{ remote_id: `${exam}-2025-r1`, title: `Sample ${exam}`, paragraphs: ['Passage content here.'] }],
      },
      {},
      defaultBase
    );
    const res = mergeCloudPackIntoState(st, parsed);
    assert.equal(res.totalCount, 1);
  }
  assert.equal(st.articles.length, 4);
});

test('Listening question schema resolves relative MP3 URLs and builds listening-only fallback paragraphs', () => {
  const kyListeningPrompt = buildArticlePrompt({
    words: ['consensus', 'privacy'],
    windowMode: '1d',
    dateRangeLabel: '2026-12-08',
    examType: 'cet4',
    difficulty: 'standard',
    targetWordCount: 500,
    questionTypes: ['listening'],
  });
  assert.ok(kyListeningPrompt.includes('"listening"'));

  const parsed = parseCloudPackPayload(
    {
      id: 'cet4-listening-test',
      exam_type: 'cet4',
      version: 1,
      title: 'CET4 Listening Only',
      articles: [
        {
          remote_id: 'listen-only-1',
          title: 'Campus Interview',
          questions: {
            listening: {
              audio_url: 'audio/cet4/full.mp3',
              sections: [
                {
                  title: 'Section B',
                  audio_url: 'audio/cet4/secb.mp3',
                  dialogue: [
                    { speaker: 'W', text: 'Where is the seminar today?' },
                    { speaker: 'M', text: 'In the main library auditorium.' },
                  ],
                  questions: [
                    { id: 1, options: { A: 'Gym', B: 'Auditorium', C: 'Cafe', D: 'Dorm' }, answer: 'B' },
                  ],
                },
              ],
            },
          },
        },
      ],
    },
    {},
    'https://example.invalid'
  );
  assert.equal(parsed.articles.length, 1);
  assert.equal(parsed.articles[0].questions.listening.audio_url, 'https://example.invalid/audio/cet4/full.mp3');
  assert.equal(parsed.articles[0].questions.listening.sections[0].audio_url, 'https://example.invalid/audio/cet4/secb.mp3');
  assert.ok(parsed.articles[0].paragraphs[0].includes('main library auditorium'));
});

test('Live Cloudflare schema variants (long titles, object new_type options, cn/en sentences, writing.questions) parse cleanly', () => {
  const longTitle = 'A '.repeat(60) + 'exceeding ninety characters.';
  const parsed = parseCloudPackPayload(
    {
      id: 'ky1-2016',
      exam_type: 'kaoyan1',
      year: 2016,
      version: 1,
      title: '2016年考研英语一',
      articles: [
        {
          remote_id: 'ky1-2016-nt',
          paper_section: '新题型',
          title: longTitle,
          paragraphs: ['Intro.', '{{41}}', 'Outro.'],
          questions: {
            new_type: {
              options: { A: 'Opt A', B: 'Opt B' },
              items: [{ id: 41, stem: 'Hannah', answer: 'B' }],
            },
          },
        },
      ],
    },
    {},
    'https://example.invalid'
  );
  assert.equal(parsed.articles.length, 1);
  assert.ok(parsed.articles[0].title.length < 90);
  assert.ok(parsed.articles[0].title.startsWith('新题型'));
  assert.equal(parsed.articles[0].questions.new_type.options.B, 'Opt B');
});

test('Multi-layer endpoint vault unseals cleanly, round-trips, rejects tampering, and masks errors', async () => {
  const {
    sealEndpointBundle,
    unsealEndpointBundle,
    resolveDefaultCloudUrl,
    sanitizeEndpointText,
  } = await import('../www/js/vault.js');

  const resolved = await resolveDefaultCloudUrl();
  assert.ok(resolved.startsWith('https://'));
  const u = new URL(resolved);
  assert.ok(u.hostname.length > 5);

  const sanitized = sanitizeEndpointText(`Request failed for ${resolved}/catalog.json on ${u.host}`);
  assert.ok(!sanitized.includes(u.host));
  assert.ok(sanitized.includes('[云端库]'));

  const sample = 'https://cdn.example.org/pack-mirror';
  const bundle = await sealEndpointBundle(sample);
  assert.equal(await unsealEndpointBundle(bundle), sample);

  // Flip a byte in armored payload to verify Feistel/S-Box + AES-GCM auth tag rejection
  const tampered = {
    ...bundle,
    payloadParts: bundle.payloadParts.map((part, idx) =>
      idx === 0 ? (part[0] === 'A' ? 'B' : 'A') + part.slice(1) : part
    ),
  };
  await assert.rejects(() => unsealEndpointBundle(tampered));
});

test('Library grouping collapses pack sections into one set sorted by year descending', () => {
  const st = loadState();
  const pack2024 = parseCloudPackPayload({
    id: 'cet6-2024-06-1',
    exam_type: 'cet6',
    year: 2024,
    version: 1,
    title: '2024年6月大学英语六级真题（第1套）',
    articles: [
      { remote_id: 'c6-24-w', paper_section: '写作', paragraphs: ['Writing prompt'], questions: { writing: { prompt_cn: 'Write' } } },
      { remote_id: 'c6-24-r', paper_section: '阅读', paragraphs: ['Reading passage'], questions: { careful_reading: { questions: [] } } },
    ],
  });
  const pack2025 = parseCloudPackPayload({
    id: 'cet4-2025-06-1',
    exam_type: 'cet4',
    year: 2025,
    version: 1,
    title: '2025年6月大学英语四级真题（第1套）',
    articles: [
      { remote_id: 'c4-25-w', paper_section: '写作', paragraphs: ['Writing prompt'], questions: { writing: { prompt_cn: 'Write' } } },
      { remote_id: 'c4-25-l', paper_section: '听力', questions: { listening: { sections: [{ title: 'Section A', script: 'News report.', questions: [{ id: 1, options: { A: 'a', B: 'b' }, answer: 'A' }] }] } } },
      { remote_id: 'c4-25-r', paper_section: '阅读', paragraphs: ['Reading passage'], questions: { careful_reading: { questions: [] } } },
    ],
  });

  mergeCloudPackIntoState(st, pack2024);
  mergeCloudPackIntoState(st, pack2025);
  st.articles.push({
    id: 999999,
    title: 'Custom AI Passage',
    is_past_paper: false,
    exam_type: 'cet4',
    paragraphs: ['Custom'],
    target_words: [],
    used_words: [],
    created_at: '2026-12-09T10:00:00Z',
  });

  const entries = groupArticlesIntoLibraryEntries(st.articles, st.downloadedPacks);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].kind, 'pack');
  assert.equal(entries[0].year, 2025);
  assert.equal(entries[0].title, '2025年6月大学英语四级真题（第1套）');
  assert.equal(entries[0].items.length, 3);
  assert.equal(entries[0].hasListening, true);
  assert.equal(entries[1].kind, 'pack');
  assert.equal(entries[1].year, 2024);
  assert.equal(entries[1].items.length, 2);
  assert.equal(entries[1].hasListening, false);
  assert.equal(entries[2].kind, 'single');
  assert.equal(entries[2].title, 'Custom AI Passage');
});
