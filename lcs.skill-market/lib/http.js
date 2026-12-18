'use strict';

const http = require('http');
const https = require('https');

const DEFAULT_HEADERS = {
  'User-Agent': 'AiCode-SkillMarket/1.0 (+https://github.com/jieapi/AiCode)',
  'Accept': '*/*'
};

function requestViaFetch(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout);
  const headers = Object.assign({}, DEFAULT_HEADERS, options.headers || {});
  return fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body,
    redirect: 'follow',
    signal: controller.signal
  }).then(async (res) => {
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, url: res.url || url, buffer: buf, text: buf.toString('utf8'), headers: res.headers };
  }).finally(() => clearTimeout(timer));
}

function requestViaNode(urlString, options, redirects) {
  const hops = redirects || 0;
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(urlString);
    } catch (error) {
      reject(new Error('无效的 URL: ' + urlString));
      return;
    }
    const mod = target.protocol === 'http:' ? http : https;
    const headers = Object.assign({}, DEFAULT_HEADERS, options.headers || {});
    const req = mod.request(target, { method: options.method || 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location && hops < 5) {
          const next = new URL(res.headers.location, target).toString();
          requestViaNode(next, options, hops + 1).then(resolve, reject);
          return;
        }
        const buf = Buffer.concat(chunks);
        resolve({ status, url: urlString, buffer: buf, text: buf.toString('utf8'), headers: res.headers });
      });
    });
    req.setTimeout(options.timeout, () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function request(url, options) {
  const opts = {
    method: (options && options.method) || 'GET',
    headers: (options && options.headers) || {},
    body: options && options.body,
    timeout: (options && options.timeout) || 20000
  };
  if (typeof fetch === 'function') return requestViaFetch(url, opts);
  return requestViaNode(url, opts, 0);
}

function statusError(res, label) {
  const snippet = String(res.text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const err = new Error((label || 'HTTP') + ' ' + res.status + (snippet ? ': ' + snippet : ''));
  err.status = res.status;
  return err;
}

async function getBuffer(url, options) {
  const res = await request(url, options);
  if (res.status < 200 || res.status >= 300) throw statusError(res, options && options.label);
  return res;
}

async function getJson(url, options) {
  const res = await getBuffer(url, options);
  try {
    return JSON.parse(res.text);
  } catch (error) {
    throw new Error('响应不是合法 JSON: ' + url.slice(0, 120));
  }
}

module.exports = { request, getBuffer, getJson, statusError };
