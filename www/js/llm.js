/**
 * OpenAI-compatible LLM integration: streaming, auto JSON repair,
 * missed-word bridge paragraph generation, and single-word dictionary lookup.
 */

import { httpRequest, httpStreamLines } from './api.js';

const STYLE_DESC = {
  cet4_standard: '大学英语四级（CET-4）真题风格说明文/议论文，逻辑清晰、句式地道，适合精读与做题',
  cet4_hard: '大学英语四级高分进阶长篇学术评论，包含适度复合句与精准学术表达',
  story: '生动有趣的英文叙事短篇（故事串联记忆法），情节连贯自然，便于画面感记忆单词',
};

const QTYPE_DESC = {
  careful_reading: `
"careful_reading": {
  "questions": [
    {
      "id": 1,
      "type": "细节理解 | 推理判断 | 主旨大意 | 词义猜测 | 观点态度",
      "stem": "English question stem...",
      "options": {"A": "...", "B": "...", "C": "...", "D": "..."},
      "answer": "A",
      "explanation": "中文详细解析（说明定位段落及干扰项原因）"
    }
  ]
} (生成5道标准四级仔细阅读选择题)`,
  banked_cloze: `
"banked_cloze": {
  "passage": "一篇约200-240词的独立或延伸四级短文，包含10个编号空位 ___1___ 到 ___10___，优先挖空目标单词。",
  "word_bank": [
    {"letter": "A", "word": "example", "pos": "n."},
    ... 共15个词 A-O（10个正确答案 + 5个词性各异的干扰项）
  ],
  "answers": {"1": "A", "2": "C", ... "10": "M"},
  "explanations": {"1": "此处缺动词原形，结合语境...", ...}
} (标准四级15选10选词填空)`,
  paragraph_matching: `
"paragraph_matching": {
  "statements": [
    {
      "id": 1,
      "statement": "A concise English statement paraphrasing a specific detail from one paragraph.",
      "answer": "B",
      "explanation": "对应[B]段中的原句与同义改写说明"
    }
  ]
} (生成5-6道四级长篇阅读段落信息匹配题，answer必须是正文段落字母 A/B/C/D/E...)`,
  translation: `
"translation": {
  "chinese_prompt": "一段100-140字的四级段落汉译英题目（紧扣文章主题，鼓励使用本次目标词）。",
  "key_words": ["word1", "word2", "word3"],
  "reference_translation": "High-scoring CET-4 English reference translation.",
  "scoring_points": ["要点1：...", "要点2：...", "要点3：..."]
}`,
  writing: `
"writing": {
  "title": "Writing Topic Title",
  "prompt_cn": "四级作文要求（120词左右，结合本文话题，尽量用上核心词）",
  "target_words": ["word1", "word2", "word3", "word4", "word5"],
  "sample_outline": "写作思路要点..."
}`,
};

export function buildArticlePrompt({
  words,
  windowMode,
  dateRangeLabel,
  difficulty,
  targetWordCount,
  topicPreference,
  questionTypes,
  avoidTopics = [],
}) {
  const qInstructions = (questionTypes || [])
    .filter((t) => QTYPE_DESC[t])
    .map((t) => QTYPE_DESC[t])
    .join(',\n');

  const windowLabelMap = {
    '1d': '今日所学单词（1天）',
    '3d': '近3天整合单词',
    '7d': '近7天整合单词',
    '30d': '近30天整合单词',
  };

  const avoidHint = avoidTopics.length
    ? `\n5. 题材轮换要求：系列前文已经写过「${avoidTopics.join('、')}」，本篇请务必更换一个完全不同的四级常考主题（如教育成长、生态环保、社会经济、心理健康、文化交流、科普前沿等）。`
    : '';

  return `你是一位资深的大学英语四级（CET-4）命题专家和英文主编。
请根据用户从墨墨背单词同步的「${windowLabelMap[windowMode] || windowMode}」（日期范围：${dateRangeLabel}）中的以下 ${words.length} 个目标英语单词，创作一篇自然、地道、逻辑严密的英文文章，并按要求生成配套四级练习题。

【必须尽量全部融入的目标单词列表（共 ${words.length} 个）】
${words.join(', ')}

【写作要求】
1. 文章体裁与风格：${STYLE_DESC[difficulty] || STYLE_DESC.cet4_standard}。
2. 篇幅约 ${targetWordCount} 词左右，分为 4-6 个自然段（若包含段落匹配题，段落数请保持 5-6 段）。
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
      "note": "四级核心搭配或记忆提示"
    }
  },
  "synonyms": [
    {
      "word": "文中核心词",
      "syn": "四级高频同义替换词/短语",
      "note_cn": "考场同义替换说明"
    }
  ],
  "questions": {
${qInstructions || '    "careful_reading": null'}
  }
}`;
}

export function buildExtraQuestionsPrompt(article, questionTypes) {
  const qInstructions = (questionTypes || [])
    .filter((t) => QTYPE_DESC[t])
    .map((t) => QTYPE_DESC[t])
    .join(',\n');

  const labeledParas = (article.paragraphs || [])
    .map((p, idx) => `[${String.fromCharCode(65 + idx)}] ${p}`)
    .join('\n\n');

  return `你是一位大学英语四级（CET-4）命题专家。请基于下面这篇文章与目标单词，生成指定的四级配套题型。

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

export async function analyzeParagraphWithLLM(settings, paragraphText) {
  const prompt = `你是一位大学英语四级精读老师。请对下面这段英文做简洁明了的四级精读句法拆解：
1. 挑出 1-2 个最值得注意的四级长难句，用中文拆解主谓宾与从句结构；
2. 总结本段 2-3 个高频四级固定搭配或亮点表达。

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

export async function gradeTranslationWithLLM(settings, { chinesePrompt, referenceTranslation, userTranslation, targetWords }) {
  const prompt = `你是一位大学英语四级阅卷老师。请对以下四级段落翻译作答进行批改点评（满分15分）。

【中文原题】${chinesePrompt}
【参考译文】${referenceTranslation}
【建议使用的核心词】${(targetWords || []).join(', ')}
【考生作答】${userTranslation}

请严格返回 JSON：
{
  "score": 12,
  "max_score": 15,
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

export async function gradeWritingWithLLM(settings, { promptCn, targetWords, userEssay }) {
  const prompt = `你是一位大学英语四级阅卷老师。请对以下四级英语短文写作进行批改评分（满分15分）。

【写作要求】${promptCn}
【鼓励使用的核心词】${(targetWords || []).join(', ')}
【考生作文】
${userEssay}

请严格返回合法 JSON：
{
  "score": 12,
  "max_score": 15,
  "used_targets": ["成功用到的核心词..."],
  "comment": "总体点评（切题度、结构、词汇亮点）",
  "suggestions": ["具体句子语法修正或高分表达替换建议..."],
  "polished": "润色升级后的参考范文（100-140词）"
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
  const prompt = `你是一位大学英语四级阅读教研专家。请从下面这篇文章和目标单词中，提炼 5-6 组四级阅读/段落匹配最常考的「同义替换对」。

【文章正文】
${(article.paragraphs || []).join('\n\n')}

【重点词汇】${(article.target_words || []).join(', ')}

请严格输出合法 JSON：
{
  "synonyms": [
    {
      "word": "文中使用到的核心词",
      "syn": "对应的四级常见同义替换词或表达",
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
