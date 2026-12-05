/**
 * Unified HTTP + Streaming + TTS + Android Native Bridge layer.
 */

const pendingNativeCallbacks = new Map();
const pendingStreamCallbacks = new Map();
let callbackSeq = 1;

window.__onNativeHttpResponse = function (reqId, ok, status, bodyText, errorMsg) {
  const resolver = pendingNativeCallbacks.get(reqId);
  if (!resolver) return;
  pendingNativeCallbacks.delete(reqId);
  if (!ok && status === 0) {
    resolver.reject(new Error(errorMsg || '网络请求失败'));
    return;
  }
  resolver.resolve({ status, text: bodyText, ok: status >= 200 && status < 300 });
};

window.__onNativeStreamChunk = function (reqId, line) {
  const stream = pendingStreamCallbacks.get(reqId);
  if (stream && stream.onLine) stream.onLine(line);
};

window.__onNativeStreamEnd = function (reqId, ok, status, errMsg) {
  const stream = pendingStreamCallbacks.get(reqId);
  if (!stream) return;
  pendingStreamCallbacks.delete(reqId);
  if (!ok) {
    stream.reject(new Error(errMsg || `流式请求失败 (${status})`));
  } else {
    stream.resolve({ status });
  }
};

export function hasAndroidBridge() {
  return Boolean(window.AndroidBridge && typeof window.AndroidBridge.httpRequest === 'function');
}

export async function httpRequest({ url, method = 'GET', headers = {}, body = null, timeoutMs = 45000 }) {
  const payloadStr = body === null || body === undefined
    ? ''
    : (typeof body === 'string' ? body : JSON.stringify(body));

  if (hasAndroidBridge()) {
    return new Promise((resolve, reject) => {
      const reqId = `req_${callbackSeq++}`;
      const timer = setTimeout(() => {
        if (pendingNativeCallbacks.has(reqId)) {
          pendingNativeCallbacks.delete(reqId);
          reject(new Error('请求超时，请检查网络连接'));
        }
      }, timeoutMs);

      pendingNativeCallbacks.set(reqId, {
        resolve: (res) => { clearTimeout(timer); resolve(res); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });

      window.AndroidBridge.httpRequest(
        reqId,
        method,
        url,
        JSON.stringify(headers || {}),
        payloadStr
      );
    });
  }

  if (location.protocol.startsWith('http')) {
    try {
      const proxyRes = await fetch('/api/proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, method, headers, body: payloadStr }),
      });
      if (proxyRes.status !== 404) {
        const data = await proxyRes.json();
        if (data.error && !data.status) throw new Error(data.error);
        return {
          status: data.status,
          text: data.text || '',
          ok: data.status >= 200 && data.status < 300,
        };
      }
    } catch (e) {
      if (e.message && !e.message.includes('Failed to fetch')) throw e;
    }
  }

  const res = await fetch(url, {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' ? undefined : payloadStr,
  });
  const text = await res.text();
  return { status: res.status, text, ok: res.ok };
}

export async function httpStreamLines({ url, method = 'POST', headers = {}, body = null, onLine, timeoutMs = 120000 }) {
  const payloadStr = body === null || body === undefined
    ? ''
    : (typeof body === 'string' ? body : JSON.stringify(body));

  if (window.AndroidBridge && typeof window.AndroidBridge.httpStreamRequest === 'function') {
    return new Promise((resolve, reject) => {
      const reqId = `sreq_${callbackSeq++}`;
      const timer = setTimeout(() => {
        if (pendingStreamCallbacks.has(reqId)) {
          pendingStreamCallbacks.delete(reqId);
          reject(new Error('流式响应超时'));
        }
      }, timeoutMs);

      pendingStreamCallbacks.set(reqId, {
        onLine,
        resolve: (res) => { clearTimeout(timer); resolve(res); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });

      window.AndroidBridge.httpStreamRequest(
        reqId,
        method,
        url,
        JSON.stringify(headers || {}),
        payloadStr
      );
    });
  }

  const targetUrl = location.protocol.startsWith('http') ? '/api/proxy-stream' : url;
  const fetchOpts = location.protocol.startsWith('http')
    ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, method, headers, body: payloadStr }),
      }
    : { method, headers, body: payloadStr };

  const res = await fetch(targetUrl, fetchOpts);
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`流式接口错误 (${res.status}): ${errText.slice(0, 200)}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (onLine) onLine(line);
    }
  }
  if (buffer && onLine) onLine(buffer);
  return { status: res.status };
}

let activeAudio = null;
let audioQueueStopFlag = false;

function splitTextForAudio(text, maxLen = 160) {
  const sentences = String(text || '').split(/(?<=[.!?\n])\s+/);
  const chunks = [];
  let cur = '';
  for (const s of sentences) {
    const trimmed = s.trim();
    if (!trimmed) continue;
    if (cur && cur.length + trimmed.length + 1 > maxLen) {
      chunks.push(cur);
      cur = trimmed;
    } else {
      cur = cur ? `${cur} ${trimmed}` : trimmed;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function playDictVoiceQueue(text, accent = 'us', onDone = null, rate = 1.0) {
  stopDictAudio();
  audioQueueStopFlag = false;
  const typeParam = accent === 'uk' ? 1 : 2;
  const chunks = splitTextForAudio(text, 160);
  if (!chunks.length) return false;

  let idx = 0;
  const playNext = () => {
    if (audioQueueStopFlag || idx >= chunks.length) {
      activeAudio = null;
      if (!audioQueueStopFlag && onDone) onDone();
      return;
    }
    const chunk = chunks[idx++];
    const url = `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(chunk)}&type=${typeParam}`;
    const audio = new Audio(url);
    audio.playbackRate = Math.max(0.7, Math.min(1.5, Number(rate) || 1.0));
    activeAudio = audio;
    audio.onended = playNext;
    audio.onerror = playNext;
    audio.play().catch(() => {
      if (onDone) onDone();
    });
  };
  playNext();
  return true;
}

function stopDictAudio() {
  audioQueueStopFlag = true;
  if (activeAudio) {
    try {
      activeAudio.pause();
      activeAudio.src = '';
    } catch {
      // ignore
    }
    activeAudio = null;
  }
}

let nativeTtsDoneHandler = null;
window.__onTtsDone = function () {
  const fn = nativeTtsDoneHandler;
  nativeTtsDoneHandler = null;
  if (fn) fn();
};

export function speakText(text, accent = 'us', onDone = null, rate = 1.0) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  stopDictAudio();
  nativeTtsDoneHandler = null;
  const safeRate = Math.max(0.7, Math.min(1.5, Number(rate) || 1.0));

  if (window.AndroidBridge) {
    nativeTtsDoneHandler = typeof onDone === 'function' ? onDone : null;
    if (typeof window.AndroidBridge.speakWithRate === 'function') {
      const ok = Boolean(window.AndroidBridge.speakWithRate(clean, accent, safeRate));
      if (ok) return true;
    } else if (typeof window.AndroidBridge.speak === 'function') {
      const ok = Boolean(window.AndroidBridge.speak(clean, accent));
      if (ok) return true;
    }
    nativeTtsDoneHandler = null;
    return playDictVoiceQueue(clean, accent, onDone, safeRate);
  }

  if (typeof window.speechSynthesis !== 'undefined' && window.speechSynthesis.getVoices().length > 0) {
    window.speechSynthesis.cancel();
    const utt = new SpeechSynthesisUtterance(clean);
    utt.lang = accent === 'uk' ? 'en-GB' : 'en-US';
    utt.rate = safeRate;
    utt.onend = () => { if (onDone) onDone(); };
    window.speechSynthesis.speak(utt);
    return true;
  }

  return playDictVoiceQueue(clean, accent, onDone, safeRate);
}

export function setKeepScreenOn(keepOn) {
  if (window.AndroidBridge && typeof window.AndroidBridge.setKeepScreenOn === 'function') {
    window.AndroidBridge.setKeepScreenOn(Boolean(keepOn));
  }
}

let dailySyncTestHandler = null;
window.__onDailySyncTestResult = function (ok, msg) {
  if (dailySyncTestHandler) {
    const fn = dailySyncTestHandler;
    dailySyncTestHandler = null;
    fn(Boolean(ok), msg || '');
  }
};

export function testNativeDailySync(onResult = null) {
  if (window.AndroidBridge && typeof window.AndroidBridge.testDailySyncNow === 'function') {
    dailySyncTestHandler = onResult;
    window.AndroidBridge.testDailySyncNow();
    return true;
  }
  return false;
}

export function stopSpeaking() {
  nativeTtsDoneHandler = null;
  stopDictAudio();
  if (window.AndroidBridge && typeof window.AndroidBridge.stopSpeak === 'function') {
    window.AndroidBridge.stopSpeak();
  }
  if (typeof window.speechSynthesis !== 'undefined') {
    window.speechSynthesis.cancel();
  }
}

export function saveNativeSyncConfig(token, enabled, hour, minute) {
  if (window.AndroidBridge && typeof window.AndroidBridge.saveSyncConfig === 'function') {
    window.AndroidBridge.saveSyncConfig(token || '', Boolean(enabled), Number(hour), Number(minute));
  }
}

export function consumeNativeBackgroundSnapshots() {
  if (window.AndroidBridge && typeof window.AndroidBridge.consumeBackgroundSnapshots === 'function') {
    try {
      const raw = window.AndroidBridge.consumeBackgroundSnapshots();
      return JSON.parse(raw || '{}');
    } catch {
      return {};
    }
  }
  return {};
}

export function setNativeSystemBarDarkMode(isDark) {
  if (window.AndroidBridge && typeof window.AndroidBridge.setSystemBarDarkMode === 'function') {
    window.AndroidBridge.setSystemBarDarkMode(Boolean(isDark));
  }
}

export function isNativeNotificationGranted() {
  if (window.AndroidBridge && typeof window.AndroidBridge.isNotificationGranted === 'function') {
    return Boolean(window.AndroidBridge.isNotificationGranted());
  }
  return true;
}

export function openNativeNotificationSettings() {
  if (window.AndroidBridge && typeof window.AndroidBridge.openNotificationSettings === 'function') {
    window.AndroidBridge.openNotificationSettings();
    return true;
  }
  return false;
}
