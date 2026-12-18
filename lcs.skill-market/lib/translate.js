'use strict';

/**
 * 内置翻译：优先走 Bing 网页翻译接口（cn.bing.com/ttranslatev3，免密钥），
 * 失败时回退 MyMemory。长文本按行/句切块逐段翻译后拼回。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('./http');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CHUNK_SIZE = 1500;
const MAX_TEXT = 8000;
const MAX_CACHE = 500;

let session = null;
let sessionAt = 0;
const memCache = new Map();

let diskLoaded = false;
let diskCache = {};
let diskTimer = null;

function cacheFile() {
  const dir = process.env.AICODE_DATA_DIR || '';
  return dir ? path.join(dir, 'translations.json') : '';
}

function loadDisk() {
  if (diskLoaded) return diskCache;
  diskLoaded = true;
  try {
    const file = cacheFile();
    if (file && fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') diskCache = parsed;
    }
  } catch (error) {
    diskCache = {};
  }
  return diskCache;
}

function flushDisk() {
  diskTimer = null;
  const file = cacheFile();
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(diskCache), 'utf8');
  } catch (error) {
    /* 缓存写失败不影响翻译 */
  }
}

function remember(key, value) {
  if (memCache.size >= MAX_CACHE) {
    const first = memCache.keys().next().value;
    memCache.delete(first);
  }
  memCache.set(key, value);
  const disk = loadDisk();
  disk[key] = value;
  const keys = Object.keys(disk);
  if (keys.length > MAX_CACHE) delete disk[keys[0]];
  if (!diskTimer && cacheFile()) diskTimer = setTimeout(flushDisk, 600);
  if (diskTimer && typeof diskTimer.unref === 'function') diskTimer.unref();
}

function hash(text) {
  return crypto.createHash('sha1').update(text).digest('hex');
}

function hasCjk(text) {
  return /[\u4e00-\u9fff]/.test(text);
}

function looksForeign(text) {
  if (!text) return false;
  if (hasCjk(text)) return false;
  return /[A-Za-z]{3,}/.test(text);
}

/* ---------------- Bing ---------------- */

function readCookies(headers) {
  try {
    if (headers && typeof headers.getSetCookie === 'function') {
      return headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    }
    if (headers && typeof headers.get === 'function') {
      const raw = headers.get('set-cookie');
      if (raw) return raw.split(/,(?=[^;]+=)/).map((s) => s.split(';')[0]).join('; ');
    }
    if (headers && headers['set-cookie']) {
      const list = Array.isArray(headers['set-cookie']) ? headers['set-cookie'] : [headers['set-cookie']];
      return list.map((s) => String(s).split(';')[0]).join('; ');
    }
  } catch (error) {
    /* ignore */
  }
  return '';
}

async function bingSession(force) {
  if (!force && session && Date.now() - sessionAt < 30 * 60 * 1000) return session;
  const res = await http.request('https://cn.bing.com/translator', {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
    timeout: 25000
  });
  if (res.status < 200 || res.status >= 300) throw new Error('Bing 翻译页 HTTP ' + res.status);
  const html = res.text;
  const abuse = /params_AbusePreventionHelper\s*=\s*(\[[^\]]+\])/.exec(html);
  const ig = /IG:"([^"]+)"/.exec(html);
  const iid = /data-iid="([^"]+)"/.exec(html);
  if (!abuse) throw new Error('Bing 翻译页缺少防滥用参数');
  const arr = JSON.parse(abuse[1]);
  session = {
    cookie: readCookies(res.headers),
    key: String(arr[0]),
    token: arr[1],
    ig: ig ? ig[1] : '',
    iid: iid ? iid[1] : 'translator.5023'
  };
  sessionAt = Date.now();
  return session;
}

async function bingPost(s, text, to) {
  const body = new URLSearchParams({ fromLang: 'auto-detect', to, text, token: s.token, key: s.key }).toString();
  const url = 'https://cn.bing.com/ttranslatev3?isVertical=1&IG=' + encodeURIComponent(s.ig) + '&IID=' + encodeURIComponent(s.iid);
  return http.request(url, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: s.cookie,
      Referer: 'https://cn.bing.com/translator'
    },
    body,
    timeout: 40000
  });
}

async function bingTranslate(text, to) {
  let s = await bingSession(false);
  let res = await bingPost(s, text, to);
  if (res.status === 401 || res.status === 429) {
    s = await bingSession(true);
    res = await bingPost(s, text, to);
  }
  if (res.status !== 200) throw new Error('Bing 翻译 HTTP ' + res.status + ': ' + res.text.slice(0, 120));
  let data;
  try {
    data = JSON.parse(res.text);
  } catch (error) {
    throw new Error('Bing 翻译返回无法解析');
  }
  if (data && data.statusCode && data.statusCode !== 200) {
    throw new Error('Bing 翻译失败 ' + data.statusCode);
  }
  const item = Array.isArray(data) ? data[0] : data;
  if (!item || !item.translations || !item.translations[0]) throw new Error('Bing 翻译返回为空');
  return item.translations[0].text;
}

/* ---------------- MyMemory 回退 ---------------- */

function guessSourceLang(text) {
  if (/[\u3040-\u30ff]/.test(text)) return 'ja';
  if (/[\uac00-\ud7af]/.test(text)) return 'ko';
  return 'en';
}

async function mymemoryTranslate(text, to) {
  const lang = to === 'zh-Hans' || to === 'zh' ? 'zh-CN' : to;
  const source = guessSourceLang(text);
  const parts = splitLongLine(text, 440);
  const out = [];
  for (const part of parts) {
    const url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(part) + '&langpair=' + encodeURIComponent(source + '|' + lang);
    const data = await http.getJson(url, { timeout: 25000 });
    const txt = data && data.responseData && data.responseData.translatedText;
    if (!txt) throw new Error('MyMemory 翻译失败');
    out.push(String(txt));
  }
  return out.join('');
}

/* ---------------- 切块 ---------------- */

function splitLongLine(line, limit) {
  const out = [];
  let rest = line;
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    let cut = -1;
    for (const pattern of [/[.!?。！？][\s"'»”）)]*/g, /[;；:：,，]/g, /\s/g]) {
      let m;
      let last = -1;
      pattern.lastIndex = 0;
      while ((m = pattern.exec(window))) last = m.index + m[0].length;
      if (last > limit * 0.4) {
        cut = last;
        break;
      }
    }
    if (cut <= 0) cut = limit;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) out.push(rest);
  return out;
}

function splitChunks(text, limit) {
  const chunks = [];
  const lines = String(text).split('\n');
  let buf = '';
  const flush = (sep) => {
    if (buf) {
      chunks.push({ text: buf, sep });
      buf = '';
    }
  };
  for (const line of lines) {
    if (line.length > limit) {
      flush('\n');
      const pieces = splitLongLine(line, limit);
      for (let i = 0; i < pieces.length; i++) {
        chunks.push({ text: pieces[i], sep: i === pieces.length - 1 ? '\n' : '' });
      }
      continue;
    }
    const candidate = buf ? buf + '\n' + line : line;
    if (candidate.length > limit) {
      flush('\n');
      buf = line;
    } else {
      buf = candidate;
    }
  }
  flush('');
  return chunks;
}

/* ---------------- 对外接口 ---------------- */

async function translateChunk(text, to) {
  try {
    return { text: await bingTranslate(text, to), provider: 'bing' };
  } catch (error) {
    const fallback = await mymemoryTranslate(text, to);
    return { text: fallback, provider: 'mymemory' };
  }
}

function normalizeTarget(to) {
  const t = String(to || '').trim();
  if (!t) return 'zh-Hans';
  const low = t.toLowerCase();
  if (low === 'zh' || low === 'zh-cn' || low === 'zh-hans' || low === 'chinese' || low === '中文') return 'zh-Hans';
  if (low === 'zh-tw' || low === 'zh-hant') return 'zh-Hant';
  if (low === 'en' || low === 'english') return 'en';
  if (low === 'ja' || low === 'jp') return 'ja';
  if (low === 'ko') return 'ko';
  return t;
}

async function translate(text, options) {
  const source = String(text || '');
  const to = normalizeTarget(options && options.to);
  if (!source.trim()) return { translated: '', provider: 'none', cached: true, truncated: false };
  const truncated = source.length > MAX_TEXT;
  const body = truncated ? source.slice(0, MAX_TEXT) : source;

  const key = hash(to + '\u0000' + body);
  if (memCache.has(key)) return { translated: memCache.get(key), provider: 'cache', cached: true, truncated };
  const disk = loadDisk();
  if (disk[key]) {
    memCache.set(key, disk[key]);
    return { translated: disk[key], provider: 'cache', cached: true, truncated };
  }

  if (to === 'zh-Hans' && hasCjk(body)) {
    remember(key, body);
    return { translated: body, provider: 'none', cached: true, truncated };
  }

  const chunks = splitChunks(body, CHUNK_SIZE);
  let out = '';
  let provider = 'bing';
  for (const chunk of chunks) {
    if (!chunk.text.trim()) {
      out += chunk.text + chunk.sep;
      continue;
    }
    const result = await translateChunk(chunk.text, to);
    provider = result.provider;
    out += result.text + chunk.sep;
  }
  out = out.replace(/\s+$/, '');
  remember(key, out);
  return { translated: out, provider, cached: false, truncated };
}

module.exports = { translate, looksForeign, splitChunks, MAX_TEXT };
