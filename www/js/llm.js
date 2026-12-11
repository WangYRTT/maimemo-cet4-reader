/**
 * OpenAI-compatible LLM integration: streaming, auto JSON repair,
 * missed-word bridge paragraph generation, and single-word dictionary lookup.
 */

import { httpRequest, httpStreamLines } from './api.js';

export const EXAM_PROFILES = {
  cet4: {
    id: 'cet4',
    label: '大学英语四级 (CET-4)',
    short: '四级',
    defaultWordCount: 500,
    defaultTypes: ['careful_reading', 'banked_cloze'],
    quizOrder: ['careful_reading', 'banked_cloze', 'paragraph_matching', 'listening', 'translation', 'writing'],
    role: '资深的大学英语四级（CET-4）命题专家和英文主编',
    styleMap: {
      standard: '大学英语四级（CET-4）真题风格说明文/议论文，逻辑清晰、句式地道，适合精读与做题',
      cet4_standard: '大学英语四级（CET-4）真题风格说明文/议论文，逻辑清晰、句式地道，适合精读与做题',
      hard: '大学英语四级高分进阶长篇学术评论，包含适度复合句与精准学术表达',
      cet4_hard: '大学英语四级高分进阶长篇学术评论，包含适度复合句与精准学术表达',
      story: '生动有趣的英文叙事短篇（故事串联记忆法），情节连贯自然，便于画面感记忆单词',
    },
    transDir: 'cn_to_en',
    transScoreMax: 15,
    writingScoreMax: 15,
    writingDesc: '四级短文写作要求（120-160词，结合本文话题，尽量用上核心词）',
  },
  cet6: {
    id: 'cet6',
    label: '大学英语六级 (CET-6)',
    short: '六级',
    defaultWordCount: 650,
    defaultTypes: ['careful_reading', 'banked_cloze'],
    quizOrder: ['careful_reading', 'banked_cloze', 'paragraph_matching', 'listening', 'translation', 'writing'],
    role: '资深的大学英语六级（CET-6）命题专家和英文主编',
    styleMap: {
      standard: '大学英语六级（CET-6）真题风格社会科学/科技评论文章，句式紧凑、同义替换隐蔽、思辨性强',
      cet4_standard: '大学英语六级（CET-6）真题风格社会科学/科技评论文章，句式紧凑、同义替换隐蔽、思辨性强',
      hard: '大学英语六级冲刺高分长篇深度综述（仿《经济学人》/六级真题风格），多从句嵌套与高阶学术词汇',
      cet4_hard: '大学英语六级冲刺高分长篇深度综述（仿《经济学人》/六级真题风格），多从句嵌套与高阶学术词汇',
      story: '富有张力与思辨色彩的英文叙事散文，自然融入高阶词汇',
    },
    transDir: 'cn_to_en',
    transScoreMax: 15,
    writingScoreMax: 15,
    writingDesc: '六级短文写作要求（150-200词，观点鲜明、论证充分，尽量用上核心词）',
  },
  kaoyan1: {
    id: 'kaoyan1',
    label: '考研英语（一）',
    short: '考研一',
    defaultWordCount: 600,
    defaultTypes: ['careful_reading', 'cloze_mc'],
    quizOrder: ['cloze_mc', 'careful_reading', 'new_type', 'translation', 'writing'],
    role: '资深全国硕士研究生招生考试英语（一）命题专家与外刊精读主编',
    styleMap: {
      standard: '考研英语（一）外刊学术议论文（The Economist / Scientific American / Atlantic 风格），包含长难句、插入语、倒装与作者态度暗线',
      cet4_standard: '考研英语（一）外刊学术议论文，长难句密集、逻辑严谨',
      hard: '考研英语（一）高难度哲学/法学/社会文化深度评论文，句法结构复杂，干扰项高度迷惑',
      cet4_hard: '考研英语（一）高难度深度评论文',
      story: '结合考研高频抽象词的文化与人物非虚构叙事（New Yorker 风格）',
    },
    transDir: 'en_to_cn',
    transScoreMax: 10,
    writingScoreMax: 20,
    writingDesc: '考研英语（一）写作要求（小作文应用文约100词，或大作文图画议论文160-200词）',
  },
  kaoyan2: {
    id: 'kaoyan2',
    label: '考研英语（二）',
    short: '考研二',
    defaultWordCount: 550,
    defaultTypes: ['careful_reading', 'cloze_mc'],
    quizOrder: ['cloze_mc', 'careful_reading', 'new_type', 'translation', 'writing'],
    role: '资深全国硕士研究生招生考试英语（二）命题专家与外刊精读主编',
    styleMap: {
      standard: '考研英语（二）真题风格商业管理/科技民生/教育心理说明议论文，条理清晰且贴近现实热点',
      cet4_standard: '考研英语（二）真题风格经济管理与社会热点评论文章',
      hard: '考研英语（二）进阶经管评论文章，注重数据分析表述与对比论证',
      cet4_hard: '考研英语（二）进阶经管评论文章',
      story: '紧扣职场、科技与当代生活主题的流畅叙事短篇',
    },
    transDir: 'en_to_cn',
    transScoreMax: 15,
    writingScoreMax: 15,
    writingDesc: '考研英语（二）写作要求（应用文约100词，或图表/现象分析作文约150词）',
  },
};

export function getExamProfile(examType = 'cet4') {
  return EXAM_PROFILES[examType] || EXAM_PROFILES.cet4;
}

function buildQtypeDesc(qtype, examType = 'cet4') {
  const prof = getExamProfile(examType);
  const isKy = examType === 'kaoyan1' || examType === 'kaoyan2';
  switch (qtype) {
    case 'careful_reading':
      return `
"careful_reading": {
  "questions": [
    {
      "id": 1,
      "type": "细节理解 | 推理判断 | 主旨大意 | 词义猜测 | 观点态度",
      "stem": "English question stem...",
      "options": {"A": "...", "B": "...", "C": "...", "D": "..."},
      "answer": "A",
      "explanation": "中文详细解析（说明原文定位段落、长难句逻辑及干扰项设错原因）"
    }
  ]
} (生成5道标准${prof.short}仔细阅读选择题)`;
    case 'banked_cloze':
      return `
"banked_cloze": {
  "passage": "一篇约220-260词的独立或延伸${prof.short}短文，包含10个编号空位 ___1___ 到 ___10___，优先挖空目标单词。",
  "word_bank": [
    {"letter": "A", "word": "example", "pos": "n."}
  ],
  "answers": {"1": "A", "2": "C", "3": "D", "4": "E", "5": "F", "6": "G", "7": "H", "8": "I", "9": "J", "10": "M"},
  "explanations": {"1": "此处缺动词原形，结合语境...", "2": "..."}
} (标准${prof.short}15选10选词填空：word_bank 须包含15个词 A-O)`;
    case 'cloze_mc':
      return `
"cloze_mc": {
  "passage": "一篇约220-280词的${prof.short}完形填空短文，包含10个编号空位 ___1___ 到 ___10___，考查词义辨析、逻辑衔接与固定搭配。",
  "questions": [
    {
      "id": 1,
      "options": {"A": "wordA", "B": "wordB", "C": "wordC", "D": "wordD"},
      "answer": "B",
      "explanation": "结合上下文逻辑与词汇搭配解释为何选 B，并简述其他三项排除理由"
    }
  ]
} (生成10道完形填空四选一题目，编号1-10与passage中的___1___~___10___一一对应)`;
    case 'paragraph_matching':
      return `
"paragraph_matching": {
  "statements": [
    {
      "id": 1,
      "statement": "A concise English statement paraphrasing a specific detail from one paragraph.",
      "answer": "B",
      "explanation": "对应[B]段中的原句与同义改写说明"
    }
  ]
} (生成5-6道${prof.short}长篇阅读段落信息匹配题，answer必须是正文段落字母 A/B/C/D/E...)`;
    case 'new_type':
      return `
"new_type": {
  "mode": "seven_choose_five",
  "instructions": "请从下方 A-G 七个选项中选出最恰当的 5 项，填入 ___1___ - ___5___ 处（${prof.short}新题型七选五/小标题匹配）。",
  "passage": "一篇包含 ___1___ 到 ___5___ 五处衔接空位的英文短文（或5个需要匹配小标题的段落标记）。",
  "options": [
    {"letter": "A", "text": "Candidate sentence or heading A..."},
    {"letter": "B", "text": "..."}
  ],
  "items": [
    {
      "id": 1,
      "prompt": "第1空（上文/下文关键词线索提示）",
      "answer": "C",
      "explanation": "解释指代关系、逻辑衔接词或段落中心匹配依据"
    }
  ]
} (生成5道${prof.short}新题型，options 含 A-G 共7项，items 共5题 id 1-5)`;
    case 'translation':
      if (isKy) {
        return `
"translation": {
  "direction": "en_to_cn",
  "chinese_prompt": "请将下列源自本文主题的 4-5 个考研英译汉长难句（或英文段落）译成通顺、准确的汉语：",
  "english_sentences": [
    {
      "id": 1,
      "en": "Complex English sentence incorporating target words and subordinate clauses...",
      "ref_cn": "准确流畅的参考中文译文",
      "explanation": "主干切分与从句翻译技巧点拨"
    }
  ],
  "reference_translation": "完整连贯的中文参考译文。",
  "scoring_points": ["要点1：...", "要点2：...", "要点3：..."]
}`;
      }
      return `
"translation": {
  "direction": "cn_to_en",
  "chinese_prompt": "一段120-160字的${prof.short}段落汉译英题目（紧扣文章主题，鼓励使用本次目标词）。",
  "key_words": ["word1", "word2", "word3"],
  "reference_translation": "High-scoring ${prof.short} English reference translation.",
  "scoring_points": ["要点1：...", "要点2：...", "要点3：..."]
}`;
    case 'writing':
      return `
"writing": {
  "title": "Writing Topic Title",
  "prompt_cn": "${prof.writingDesc}",
  "target_words": ["word1", "word2", "word3", "word4", "word5"],
  "sample_outline": "写作思路与三段式提纲要点...",
  "reference_essay": "一篇符合${prof.short}高分标准的英文参考范文"
}`;
    case 'listening':
      return `
"listening": {
  "title": "${prof.short}听力专项练习",
  "sections": [
    {
      "title": "Section A · News Report / Long Conversation",
      "dialogue": [
        {"speaker": "W", "text": "Conversational English line 1 incorporating target words...", "cn": "中文译文1"},
        {"speaker": "M", "text": "Conversational English line 2...", "cn": "中文译文2"}
      ],
      "questions": [
        {
          "id": 1,
          "question_audio_prompt": "Question 1: What does the speaker say about...?",
          "options": {"A": "...", "B": "...", "C": "...", "D": "..."},
          "answer": "B",
          "explanation": "中文详细解析（结合听力原文原句说明）"
        }
      ]
    },
    {
      "title": "Section C · Listening Passage",
      "script": "A 120-160 word spoken English passage...",
      "script_cn": "短文对应中文参考译文",
      "questions": [
        {
          "id": 3,
          "question_audio_prompt": "Question 3: What is the main reason mentioned in the passage?",
          "options": {"A": "...", "B": "...", "C": "...", "D": "..."},
          "answer": "A",
          "explanation": "中文解析..."
        }
      ]
    }
  ]
} (生成2个听力Section共4-6道标准${prof.short}听力四选一选择题，做题时题干音频仅朗读 question_audio_prompt，页面仅展示选项)`;
    default:
      return '';
  }
}

export function buildArticlePrompt({
  words,
  windowMode,
  dateRangeLabel,
  difficulty,
  examType = 'cet4',
  targetWordCount,
  topicPreference,
  questionTypes,
  avoidTopics = [],
}) {
  const prof = getExamProfile(examType);
  const qInstructions = (questionTypes || [])
    .map((t) => buildQtypeDesc(t, examType))
    .filter(Boolean)
    .join(',\n');

  const windowLabelMap = {
    '1d': '今日所学单词（1天）',
    '3d': '近3天整合单词',
    '7d': '近7天整合单词',
    '30d': '近30天整合单词',
  };

  const avoidHint = avoidTopics.length
    ? `\n5. 题材轮换要求：系列前文已经写过「${avoidTopics.join('、')}」，本篇请务必更换一个完全不同的${prof.short}常考主题（如教育成长、生态环保、社会经济、心理健康、文化交流、科普前沿等）。`
    : '';

  return `你是${prof.role}。
请根据用户同步或抽取的「${windowLabelMap[windowMode] || windowMode}」（来源：${dateRangeLabel}）中的以下 ${words.length} 个目标英语单词，创作一篇自然、地道、逻辑严密的英文文章，并按要求生成配套${prof.short}练习题。

【必须尽量全部融入的目标单词列表（共 ${words.length} 个）】
${words.join(', ')}

【写作要求】
1. 考试体系与体裁风格：【${prof.label}】${prof.styleMap[difficulty] || prof.styleMap.standard}。
2. 篇幅约 ${targetWordCount || prof.defaultWordCount} 词左右，分为 4-6 个自然段（若包含段落匹配题，段落数请保持 5-6 段）。
3. 务必尽可能自然地用上列表中的**每一个单词**（允许正常的时态、单复数、副词等词形变化，如 -ed / -ing / -s / -ly），不要生硬堆砌。
4. 主题偏好：${topicPreference?.trim() ? topicPreference.trim() : '请根据这批单词的语义交集，自动构思一个最贴合自然的高质量主题'}。${avoidHint}
6. 为文中用到和目标列表中的重点词提供中文释义和音标注释（放入 word_glosses）。

【输出格式要求】
请严格输出合法的 JSON 对象（不要使用 markdown 代码块以外的多余说明，字符串内如出现英文双引号请用单引号或转义），结构如下：
{
  "title": "English Title",
  "subtitle_cn": "中文副标题（一句话概括主旨）",
  "topic": "主题分类（如 科技与社会）",
  "paragraphs": [
    "First paragraph English text...",
    "Second paragraph English text..."
  ],
  "translations": [
    "第一段中文翻译...",
    "第二段中文翻译..."
  ],
  "word_glosses": {
    "target_word": {
      "form_used": "文中所用形式",
      "phonetic": "/.../",
      "pos": "v./n./adj.",
      "meaning_cn": "简明中文释义",
      "note": "${prof.short}核心搭配或记忆提示"
    }
  },
  "synonyms": [
    {
      "word": "文中核心词",
      "syn": "${prof.short}高频同义替换词/短语",
      "note_cn": "考场同义替换说明"
    }
  ],
  "questions": {
${qInstructions || '    "careful_reading": null'}
  }
}`;
}

export function buildExtraQuestionsPrompt(article, questionTypes) {
  const examType = article.exam_type || 'cet4';
  const prof = getExamProfile(examType);
  const qInstructions = (questionTypes || [])
    .map((t) => buildQtypeDesc(t, examType))
    .filter(Boolean)
    .join(',\n');

  const labeledParas = (article.paragraphs || [])
    .map((p, idx) => `[${String.fromCharCode(65 + idx)}] ${p}`)
    .join('\n\n');

  return `你是${prof.role}。请基于下面这篇文章与目标单词，生成指定的${prof.short}配套题型。

【文章标题】${article.title}
【目标单词】${(article.target_words || []).join(', ')}
【文章正文】
${labeledParas}

请严格输出合法 JSON，结构如下：
{
${qInstructions}
}`;
}

export function buildMissedWordsBridgePrompt(article, missedWords) {
  const tail = (article.paragraphs || []).slice(-2).join('\n\n');
  return `你是一位英文主编。下面这篇文章已经写好，但还有 ${missedWords.length} 个目标单词没有用到。请自然地续写 1-2 段总结或延伸段落（承接原文结尾），把以下全部遗漏单词自然融入进去，并给出中文译文与单词注释。

【文章标题】${article.title}
【原文末尾参考】
${tail}

【必须全部使用的遗漏单词（共 ${missedWords.length} 个）】
${missedWords.join(', ')}

请严格输出合法 JSON：
{
  "paragraphs": ["新增英文段落1...", "（如有）新增英文段落2..."],
  "translations": ["对应中文翻译1...", "对应中文翻译2..."],
  "word_glosses": {
    "word": {
      "form_used": "文中所用形式",
      "phonetic": "/.../",
      "pos": "v./n./adj.",
      "meaning_cn": "简明中文释义",
      "note": "四级核心搭配或记忆提示"
    }
  }
}`;
}

function cleanJsonCandidate(str) {
  return str
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/,\s*([}\]])/g, '$1')
    .trim();
}

export function extractJsonFromText(rawText) {
  const trimmed = (rawText || '').trim();
  if (!trimmed) throw new Error('模型返回内容为空');

  try {
    return JSON.parse(trimmed);
  } catch {
    const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch) {
      const inner = fenceMatch[1].trim();
      try {
        return JSON.parse(inner);
      } catch {
        try {
          return JSON.parse(cleanJsonCandidate(inner));
        } catch {
          // continue to brace search
        }
      }
    }
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const candidate = trimmed.slice(firstBrace, lastBrace + 1);
      try {
        return JSON.parse(candidate);
      } catch {
        return JSON.parse(cleanJsonCandidate(candidate));
      }
    }
    throw new Error('无法从 AI 响应中解析出合法 JSON');
  }
}

export async function callLLM({ baseUrl, apiKey, model, messages, temperature = 0.7 }) {
  if (!baseUrl || !baseUrl.trim()) throw new Error('请先在设置中配置 AI API Base URL');
  if (!apiKey && !baseUrl.includes('localhost') && !baseUrl.includes('127.0.0.1')) {
    throw new Error('请先在设置中填写 AI API Key，或使用「免 Key 提示词模式」');
  }
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  const endpoint = cleanBase.endsWith('/chat/completions')
    ? cleanBase
    : `${cleanBase}/chat/completions`;

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey && apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`;

  const res = await httpRequest({
    url: endpoint,
    method: 'POST',
    headers,
    timeoutMs: 120000,
    body: {
      model: model || 'deepseek-chat',
      messages,
      temperature,
    },
  });

  if (!res.ok) {
    throw new Error(`AI 接口请求失败 (${res.status}): ${res.text.slice(0, 220)}`);
  }

  const json = JSON.parse(res.text);
  const content = json?.choices?.[0]?.message?.content;
  if (!content) throw new Error('AI 接口未返回有效文本内容');
  return content;
}

export async function callLLMStream({ baseUrl, apiKey, model, messages, temperature = 0.7, onProgress }) {
  if (!baseUrl || !baseUrl.trim()) throw new Error('请先在设置中配置 AI API Base URL');
  if (!apiKey && !baseUrl.includes('localhost') && !baseUrl.includes('127.0.0.1')) {
    throw new Error('请先在设置中填写 AI API Key，或使用「免 Key 提示词模式」');
  }
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  const endpoint = cleanBase.endsWith('/chat/completions')
    ? cleanBase
    : `${cleanBase}/chat/completions`;

  const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
  if (apiKey && apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`;

  let accumulated = '';
  try {
    await httpStreamLines({
      url: endpoint,
      method: 'POST',
      headers,
      timeoutMs: 120000,
      body: {
        model: model || 'deepseek-chat',
        messages,
        temperature,
        stream: true,
      },
      onLine: (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) return;
        const dataStr = trimmed.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') return;
        try {
          const parsed = JSON.parse(dataStr);
          const delta = parsed?.choices?.[0]?.delta?.content;
          if (delta) {
            accumulated += delta;
            if (onProgress) onProgress(accumulated);
          }
        } catch {
          // ignore partial/non-json lines
        }
      },
    });
    if (accumulated.trim()) return accumulated;
  } catch (err) {
    const msg = err?.message || '';
    if (/\b(401|402|403|404)\b/.test(msg)) {
      throw err;
    }
    // Fallback to standard non-streaming call only if streaming endpoint/protocol unsupported
  }

  return callLLM({ baseUrl, apiKey, model, messages, temperature });
}

export async function extractOrRepairJson(rawText, settings, onStatus) {
  try {
    return extractJsonFromText(rawText);
  } catch {
    if (onStatus) onStatus('正在自动修复 AI 输出格式...');
    const repaired = await callLLM({
      baseUrl: settings.llmBaseUrl,
      apiKey: settings.llmApiKey,
      model: settings.llmModel,
      temperature: 0,
      messages: [
        {
          role: 'system',
          content: 'You are a JSON repair tool. Return ONLY valid, parseable JSON with no commentary.',
        },
        {
          role: 'user',
          content: `Fix any syntax errors in the following text so it is strictly valid JSON:\n\n${rawText.slice(0, 14000)}`,
        },
      ],
    });
    return extractJsonFromText(repaired);
  }
}

export async function lookupWordWithLLM(settings, word, contextSentence = '') {
  const prompt = `请像「墨墨背单词」词典详情页一样精炼地解析英语单词 "${word}"${contextSentence ? `（当前阅读语境：${contextSentence}）` : ''}。
严格输出合法 JSON（例句只需 1-2 条，简洁精准，不要过多）：
{
  "phonetic": "[/.../]",
  "phonetic_us": "[/.../]",
  "phonetic_uk": "[/.../]",
  "pos": "adv./v./n./adj.",
  "meaning_cn": "adv. ① 似乎，看似 ② 表面上",
  "examples": [
    {
      "en": "简短地道的英文例句（优先结合语境或真题风格，突出当前单词）",
      "cn": "准确自然的中文翻译",
      "source": "语境例句 / 四级精选"
    }
  ],
  "mnemonic_type": "辨析",
  "mnemonic": "同源/形近辨析或词根助记（2-4行，如：seem v. 似乎\\nseemly adj. 得体的\\nseemingly adv. 看似，表面上）",
  "forms": "时态或词形变化（若无变化则填：此单词无变形形态）",
  "note": "一句话搭配或考点提醒"
}`;
  const raw = await callLLM({
    baseUrl: settings.llmBaseUrl,
    apiKey: settings.llmApiKey,
    model: settings.llmModel,
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.2,
  });
  return extractJsonFromText(raw);
}

export async function analyzeParagraphWithLLM(settings, paragraphText, examType = 'cet4') {
  const prof = getExamProfile(examType);
  const prompt = `你是一位${prof.short}英语精读老师。请对下面这段英文做简洁明了的${prof.short}精读句法拆解：
1. 挑出 1-2 个最值得注意的${prof.short}长难句，用中文拆解主谓宾与从句结构；
2. 总结本段 2-3 个高频${prof.short}固定搭配或考点表达。

【英文段落】
${paragraphText}

请用清晰简洁的中文分点输出（纯文本，不要输出 JSON）。`;

  return callLLM({
    baseUrl: settings.llmBaseUrl,
    apiKey: settings.llmApiKey,
    model: settings.llmModel,
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.3,
  });
}

export async function gradeTranslationWithLLM(
  settings,
  { chinesePrompt, englishSource, referenceTranslation, userTranslation, targetWords, direction = 'cn_to_en', examType = 'cet4' }
) {
  const prof = getExamProfile(examType);
  const maxScore = prof.transScoreMax || 15;
  const prompt =
    direction === 'en_to_cn'
      ? `你是一位${prof.short}英译汉阅卷专家。请对以下${prof.short}英译汉作答进行批改点评（满分${maxScore}分）。

【英文原题】${englishSource || chinesePrompt}
【参考译文】${referenceTranslation}
【考生中文作答】${userTranslation}

请严格返回 JSON：
{
  "score": ${Math.round(maxScore * 0.8)},
  "max_score": ${maxScore},
  "comment": "总体评价（是否准确切分从句、信达雅程度）...",
  "highlights": ["翻译准确的亮点..."],
  "improvements": ["漏译、错译或语序不通之处修正建议..."],
  "polished": "润色后的地道中文译文"
}`
      : `你是一位${prof.short}阅卷老师。请对以下${prof.short}段落汉译英作答进行批改点评（满分${maxScore}分）。

【中文原题】${chinesePrompt}
【参考译文】${referenceTranslation}
【建议使用的核心词】${(targetWords || []).join(', ')}
【考生作答】${userTranslation}

请严格返回 JSON：
{
  "score": ${Math.round(maxScore * 0.8)},
  "max_score": ${maxScore},
  "comment": "总体评价...",
  "highlights": ["做得好的地方..."],
  "improvements": ["语法/用词修改建议..."],
  "polished": "润色后的考生译文"
}`;

  const raw = await callLLM({
    baseUrl: settings.llmBaseUrl,
    apiKey: settings.llmApiKey,
    model: settings.llmModel,
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.4,
  });
  return extractJsonFromText(raw);
}

async function callVisionLLM(settings, promptText, imageDataUrl, temperature = 0.15) {
  const visionModel = (settings.llmVisionModel || '').trim() || settings.llmModel;
  return callLLM({
    baseUrl: settings.llmBaseUrl,
    apiKey: settings.llmApiKey,
    model: visionModel,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: promptText },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ],
      },
    ],
    temperature,
  });
}

export async function recognizeHandwrittenEssayWithLLM(settings, imageDataUrl) {
  const raw = await callVisionLLM(
    settings,
    '请准确识别图片中的英文手写或印刷作文内容，忠实转录原文（保留拼写以便批改，不要自行润色改错）。只返回识别出的英文正文纯文本，不要输出多余说明或 Markdown 标记。',
    imageDataUrl,
    0.1
  );
  return String(raw || '').replace(/^```[\s\S]*?\n|```$/g, '').trim();
}

export async function gradeWritingWithLLM(settings, { promptCn, targetWords, userEssay, examType = 'cet4' }) {
  const prof = getExamProfile(examType);
  const maxScore = prof.writingScoreMax || 15;
  const prompt = `你是一位${prof.short}阅卷老师。请对以下${prof.short}英语作文进行批改评分（满分${maxScore}分）。

【写作要求】${promptCn}
【鼓励使用的核心词】${(targetWords || []).join(', ')}
【考生作文】
${userEssay}

请严格返回合法 JSON：
{
  "score": ${Math.round(maxScore * 0.8)},
  "max_score": ${maxScore},
  "used_targets": ["成功用到的核心词..."],
  "comment": "总体点评（切题度、结构逻辑、句式与词汇亮点）",
  "suggestions": ["具体句子语法修正或高分表达替换建议..."],
  "polished": "润色升级后的参考范文"
}`;

  const raw = await callLLM({
    baseUrl: settings.llmBaseUrl,
    apiKey: settings.llmApiKey,
    model: settings.llmModel,
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.4,
  });
  return extractJsonFromText(raw);
}

export async function extractVocabFromImageWithLLM(settings, imageDataUrl) {
  const raw = await callVisionLLM(
    settings,
    `请识别图片（英文试卷、教材段落、真题或笔记本）中值得大学英语四六级积累的核心英语单词或高频短语（最多 35 个，忽略 the/is/and/in/of 等最基础虚词）。
严格输出合法 JSON：
{
  "words": [
    { "word": "resilient", "meaning_cn": "adj. 有弹性的；适应力强的" }
  ]
}`,
    imageDataUrl,
    0.2
  );
  const parsed = extractJsonFromText(raw);
  return Array.isArray(parsed?.words) ? parsed.words : [];
}

export async function extractSynonymsFromArticleWithLLM(settings, article) {
  const prof = getExamProfile(article.exam_type || 'cet4');
  const prompt = `你是一位${prof.short}阅读教研专家。请从下面这篇文章和目标单词中，提炼 5-6 组${prof.short}阅读最常考的「同义替换对」。

【文章正文】
${(article.paragraphs || []).join('\n\n')}

【重点词汇】${(article.target_words || []).join(', ')}

请严格输出合法 JSON：
{
  "synonyms": [
    {
      "word": "文中使用到的核心词",
      "syn": "对应的${prof.short}常见同义替换词或表达",
      "note_cn": "一句话解释两者语境共性与考场替换思路"
    }
  ]
}`;
  const raw = await callLLM({
    baseUrl: settings.llmBaseUrl,
    apiKey: settings.llmApiKey,
    model: settings.llmModel,
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.3,
  });
  const parsed = extractJsonFromText(raw);
  return Array.isArray(parsed?.synonyms) ? parsed.synonyms : [];
}
