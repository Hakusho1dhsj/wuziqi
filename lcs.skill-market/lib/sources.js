'use strict';

const http = require('./http');
const host = require('./host');
const zip = require('./zip');

const SOURCES = ['skillhub', 'claudeskills', 'skillssh', 'github'];
const GITHUB_MIRRORS = ['https://gh-proxy.com/', 'https://gh-proxy.org/'];

const cache = new Map();

function cacheGet(key, ttlMs) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > ttlMs) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value) {
  cache.set(key, { at: Date.now(), value });
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function normSource(value) {
  const s = String(value || '').trim().toLowerCase();
  if (s === 'claudeskills.club' || s === 'claude-skills' || s === 'claudeskillsclub') return 'claudeskills';
  if (s === 'skills.sh' || s === 'skillsh') return 'skillssh';
  if (s === 'skillhub.cn' || s === 'tencent-skillhub') return 'skillhub';
  if (s === 'gh') return 'github';
  return s;
}

function sanitizeName(raw) {
  let s = String(raw || '').trim().toLowerCase();
  s = s.replace(/[^a-z0-9._-]+/g, '-').replace(/^[-._]+|[-._]+$/g, '').replace(/-{2,}/g, '-');
  return s.slice(0, 64);
}

function pickDirName(fmName, fallback) {
  return sanitizeName(fmName) || sanitizeName(fallback) || 'skill';
}

function parseFrontmatter(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const m = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/.exec(src);
  if (!m) return {};
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const mm = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!mm) continue;
    let v = mm[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    fm[mm[1]] = v;
  }
  return fm;
}

function interleave(groups) {
  const out = [];
  let i = 0;
  while (true) {
    let added = false;
    for (const group of groups) {
      if (i < group.length) {
        out.push(group[i]);
        added = true;
      }
    }
    if (!added) break;
    i++;
  }
  return out;
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/* ---------------- GitHub 通道 ---------------- */

let tokenLoaded = false;
let tokenValue = '';

async function githubToken() {
  if (tokenLoaded) return tokenValue;
  tokenLoaded = true;
  try {
    const res = await host.call('host.secrets.get', { key: 'github_token' }, { timeout: 5000 });
    if (res && typeof res === 'object' && res.value) tokenValue = String(res.value).trim();
    else if (typeof res === 'string') tokenValue = res.trim();
  } catch (error) {
    tokenValue = '';
  }
  return tokenValue;
}

async function githubApi(url, options) {
  const token = await githubToken();
  const headers = { Accept: 'application/vnd.github+json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  let firstError = null;
  try {
    const res = await http.request(url, { headers, timeout: (options && options.timeout) || 15000 });
    if (res.status >= 200 && res.status < 300) return JSON.parse(res.text);
    firstError = http.statusError(res, 'GitHub API');
    if (res.status === 401) {
      throw new Error('GitHub Token 无效或已过期 (401)，请在技能市场设置里更新或清空');
    }
    if (!(res.status === 403 || res.status === 429 || res.status >= 500)) throw firstError;
  } catch (error) {
    if (error && /GitHub Token 无效/.test(error.message || '')) throw error;
    firstError = firstError || error;
  }
  for (const mirror of GITHUB_MIRRORS) {
    try {
      const res = await http.request(mirror + url, {
        headers: { Accept: headers.Accept },
        timeout: 20000
      });
      if (res.status >= 200 && res.status < 300) return JSON.parse(res.text);
    } catch (error) {
      /* 试下一个镜像 */
    }
  }
  throw firstError || new Error('GitHub API 暂不可用');
}

async function githubTree(repo) {
  const key = 'tree:' + repo.toLowerCase();
  const hit = cacheGet(key, 10 * 60 * 1000);
  if (hit) return hit;
  const data = await githubApi('https://api.github.com/repos/' + repo + '/git/trees/HEAD?recursive=1');
  if (!data || !Array.isArray(data.tree)) throw new Error('仓库不存在或无法读取: ' + repo);
  const paths = data.tree.map((item) => item.path).filter(Boolean);
  cacheSet(key, paths);
  return paths;
}

function skillMdPaths(paths) {
  return paths.filter((p) => /(^|\/)SKILL\.md$/i.test(p));
}

function dirOfSkillMd(path) {
  return path.replace(/\/?SKILL\.md$/i, '');
}

function matchSkillPath(paths, skillId) {
  const target = String(skillId || '').toLowerCase();
  const all = skillMdPaths(paths);
  if (!all.length) return '';
  if (target) {
    const exact = all.filter((p) => dirOfSkillMd(p).split('/').pop().toLowerCase() === target);
    if (exact.length) return exact.sort((a, b) => a.length - b.length)[0];
    const loose = all.filter((p) => p.toLowerCase().includes(target));
    if (loose.length) return loose.sort((a, b) => a.length - b.length)[0];
  }
  return '';
}

function candidatesOf(paths) {
  return skillMdPaths(paths).map((p) => {
    const dir = dirOfSkillMd(p);
    const name = dir.split('/').pop() || dir;
    return { path: dir, name };
  });
}

async function githubFileContent(repo, path) {
  try {
    const data = await githubApi('https://api.github.com/repos/' + repo + '/contents/' + path.split('/').map(encodeURIComponent).join('/'));
    if (data && data.content) {
      return Buffer.from(String(data.content).replace(/\n/g, ''), 'base64').toString('utf8');
    }
  } catch (error) {
    /* 走 zip 兜底 */
  }
  const buf = await downloadRepoZip(repo);
  const entries = zip.unzip(buf);
  const rooted = stripZipRoot(entries);
  const hit = rooted.find((e) => e.path.toLowerCase() === path.toLowerCase());
  return hit ? hit.data.toString('utf8') : '';
}

async function downloadRepoZip(repo) {
  const url = 'https://codeload.github.com/' + repo + '/zip/HEAD';
  let lastError = null;
  try {
    const res = await http.request(url, { timeout: 60000 });
    if (res.status >= 200 && res.status < 300) return res.buffer;
    lastError = http.statusError(res, 'codeload');
  } catch (error) {
    lastError = error;
  }
  for (const mirror of GITHUB_MIRRORS) {
    try {
      const res = await http.request(mirror + url, { timeout: 90000 });
      if (res.status >= 200 && res.status < 300) return res.buffer;
    } catch (error) {
      /* 试下一个镜像 */
    }
  }
  throw lastError || new Error('无法下载仓库压缩包: ' + repo);
}

function stripZipRoot(entries) {
  if (!entries.length) return entries;
  const first = entries[0].path.split('/')[0];
  const allUnder = entries.every((e) => e.path.startsWith(first + '/'));
  if (!allUnder) return entries;
  return entries.map((e) => ({ path: e.path.slice(first.length + 1), data: e.data }));
}

/* ---------------- 各站搜索 ---------------- */

async function skillhubSearch(query, limit, page) {
  const params = new URLSearchParams();
  params.set('page', String(page));
  params.set('pageSize', String(limit));
  params.set('sortBy', 'downloads');
  params.set('order', 'desc');
  if (query) params.set('keyword', query);
  const data = await http.getJson('https://api.skillhub.cn/api/skills?' + params.toString());
  if (data.code !== 0) throw new Error(data.message || 'SkillHub 返回错误');
  const list = (data.data && data.data.skills) || [];
  const total = num(data.data && data.data.total);
  return {
    hasMore: page * limit < total,
    items: list.map((s) => {
      const ns = s.namespace || {};
      const handle = ns.handle || ns.displayName || '';
      return {
        source: 'skillhub',
        id: s.slug,
        name: s.name || s.slug,
        desc: s.description_zh || s.description || '',
        author: s.ownerName || handle || '',
        downloads: num(s.downloads),
        installs: num(s.installs),
        stars: num(s.stars),
        badge: s.labels && s.labels.requires_api_key === 'true' ? '需 API Key' : '',
        url: handle
          ? 'https://skillhub.cn/skills/' + encodeURIComponent(handle) + '/' + encodeURIComponent(s.slug)
          : 'https://skillhub.cn/',
        version: s.version || ''
      };
    })
  };
}

async function claudeskillsSearch(query, limit, page) {
  const params = new URLSearchParams();
  params.set('page', String(page));
  params.set('limit', String(limit));
  params.set('sortBy', 'stars');
  if (query) params.set('search', query);
  const data = await http.getJson('https://claudeskills.club/api/skills?' + params.toString());
  if (!data.success) throw new Error((data.error && data.error.message) || 'ClaudeSkills 返回错误');
  const list = (data.data && data.data.items) || [];
  const pagination = (data.data && data.data.pagination) || {};
  return {
    hasMore: !!pagination.hasMore,
    items: list.map((s) => ({
      source: 'claudeskills',
      id: s.slug,
      name: s.title || s.name || s.slug,
      desc: s.descriptionCn || s.description || '',
      author: s.author || s.githubSource || '',
      stars: num(s.stars),
      downloads: num(s.downloads),
      badge: s.trustGrade ? '可信度 ' + s.trustGrade : '',
      url: 'https://claudeskills.club/zh/skills/' + encodeURIComponent(s.slug),
      version: ''
    }))
  };
}

async function skillsshSearch(query, limit, page) {
  // 空查询时用 agent 比 skill 命中多；该 API 忽略 page 参数，翻页由 limit 上限承担
  const q = query && query.length >= 2 ? query : 'agent';
  const data = await http.getJson('https://skills.sh/api/search?q=' + encodeURIComponent(q) + '&limit=' + limit);
  if (data.error) throw new Error(data.error);
  const list = data.skills || [];
  return {
    hasMore: false,
    items: list.map((s) => ({
      source: 'skillssh',
      id: s.id,
      name: s.name || s.skillId || s.id,
      desc: '',
      author: s.source || '',
      installs: num(s.installs),
      badge: '',
      url: 'https://skills.sh/' + String(s.id || '').split('/').map(encodeURIComponent).join('/'),
      version: ''
    }))
  };
}

async function githubSearch(query, limit, page) {
  const q = query ? query + ' skill' : 'topic:claude-skills';
  const url = 'https://api.github.com/search/repositories?q=' + encodeURIComponent(q) + '&sort=stars&order=desc&per_page=' + limit + '&page=' + page;
  const data = await githubApi(url);
  if (data && data.message && !data.items) throw new Error(data.message);
  const list = (data && data.items) || [];
  const total = num(data && data.total_count);
  return {
    hasMore: page * limit < Math.min(total, 1000),
    items: list.map((r) => ({
      source: 'github',
      id: r.full_name,
      name: r.full_name,
      desc: r.description || '',
      author: (r.owner && r.owner.login) || '',
      stars: num(r.stargazers_count),
      badge: '仓库',
      url: r.html_url || 'https://github.com/' + r.full_name,
      version: ''
    }))
  };
}

const ADAPTERS = {
  skillhub: { search: skillhubSearch },
  claudeskills: { search: claudeskillsSearch },
  skillssh: { search: skillsshSearch },
  github: { search: githubSearch }
};

async function search(args) {
  const query = String((args && args.query) || '').trim();
  const rawSource = normSource((args && args.source) || 'all');
  const limit = Math.max(1, Math.min(100, parseInt(args && args.limit, 10) || 12));
  const page = Math.max(1, parseInt(args && args.page, 10) || 1);
  const selected = rawSource === 'all' || !SOURCES.includes(rawSource) ? SOURCES : [rawSource];
  const settled = await Promise.all(selected.map(async (name) => {
    try {
      const res = await ADAPTERS[name].search(query, limit, page);
      return { name, items: res.items.slice(0, limit), hasMore: !!res.hasMore };
    } catch (error) {
      return { name, items: [], hasMore: false, error: String((error && error.message) || error).slice(0, 300) };
    }
  }));
  return {
    query,
    page,
    items: interleave(settled.map((s) => s.items)),
    errors: settled.filter((s) => s.error).map((s) => ({ source: s.name, message: s.error })),
    hasMore: settled.some((s) => s.hasMore)
  };
}

/* ---------------- 详情 ---------------- */

async function skillhubDetail(slug) {
  const data = await http.getJson('https://api.skillhub.cn/api/v1/skills/' + encodeURIComponent(slug));
  const s = data.skill || {};
  const stats = s.stats || {};
  let files = [];
  try {
    const f = await http.getJson('https://api.skillhub.cn/api/v1/skills/' + encodeURIComponent(slug) + '/files');
    files = (f.files || []).map((x) => x.path);
  } catch (error) {
    files = [];
  }
  let content = '';
  try {
    const res = await http.getBuffer('https://api.skillhub.cn/api/v1/skills/' + encodeURIComponent(slug) + '/file?path=SKILL.md');
    content = res.text;
  } catch (error) {
    content = '';
  }
  const ns = data.namespace || {};
  return {
    skill: {
      source: 'skillhub',
      id: slug,
      name: s.displayName || slug,
      desc: s.summary_zh || s.summary || '',
      author: (data.owner && (data.owner.displayName || data.owner.handle)) || '',
      downloads: num(stats.downloads),
      installs: num(stats.installs),
      stars: num(stats.stars),
      version: (data.latestVersion && data.latestVersion.version) || '',
      category: s.category || '',
      badge: s.labels && s.labels.requires_api_key === 'true' ? '需 API Key' : '',
      url: ns.handle
        ? 'https://skillhub.cn/skills/' + encodeURIComponent(ns.handle) + '/' + encodeURIComponent(slug)
        : 'https://skillhub.cn/'
    },
    content,
    files
  };
}

function toSkillRoot(entries) {
  let list = stripZipRoot(entries);
  if (list.some((e) => e.path.toUpperCase() === 'SKILL.MD')) return list;
  const hit = list.find((e) => /(^|\/)SKILL\.md$/i.test(e.path));
  if (!hit) throw new Error('压缩包里没有 SKILL.md');
  const dir = dirOfSkillMd(hit.path);
  if (!dir) return list;
  return list
    .filter((e) => e.path.startsWith(dir + '/'))
    .map((e) => ({ path: e.path.slice(dir.length + 1), data: e.data }));
}

async function claudeskillsDetail(slug) {
  const data = await http.getJson('https://claudeskills.club/api/skills/' + encodeURIComponent(slug));
  const s = data.data || {};
  let content = '';
  let files = [];
  try {
    const res = await http.getBuffer('https://claudeskills.club/api/skills/' + encodeURIComponent(slug) + '/download', { timeout: 40000 });
    const rooted = toSkillRoot(zip.unzip(res.buffer));
    files = rooted.map((e) => e.path);
    const md = rooted.find((e) => e.path.toUpperCase() === 'SKILL.MD');
    if (md) content = md.data.toString('utf8');
  } catch (error) {
    content = '';
  }
  return {
    skill: {
      source: 'claudeskills',
      id: slug,
      name: s.title || s.name || slug,
      desc: s.descriptionCn || s.description || '',
      author: s.author || s.githubSource || '',
      stars: num(s.stars),
      downloads: num(s.downloads),
      badge: s.trustGrade ? '可信度 ' + s.trustGrade : '',
      url: 'https://claudeskills.club/zh/skills/' + encodeURIComponent(slug),
      githubUrl: s.githubUrl || ''
    },
    content,
    files
  };
}

function parseSkillsShId(id) {
  const parts = String(id || '').split('/').filter(Boolean);
  if (parts.length < 3) throw new Error('skills.sh 技能 id 形如 owner/repo/skill');
  return { repo: parts.slice(0, -1).join('/'), skillId: parts[parts.length - 1] };
}

async function skillsshDetail(id) {
  const { repo, skillId } = parseSkillsShId(id);
  let desc = '';
  try {
    const page = await http.request('https://skills.sh/' + String(id).split('/').map(encodeURIComponent).join('/'), { timeout: 20000 });
    if (page.status >= 200 && page.status < 300) {
      const m = /<meta[^>]+name="description"[^>]+content="([^"]*)"/i.exec(page.text);
      if (m) desc = decodeEntities(m[1]);
    }
  } catch (error) {
    desc = '';
  }
  let content = '';
  let files = [];
  let path = '';
  try {
    const paths = await githubTree(repo);
    const md = matchSkillPath(paths, skillId);
    if (md) {
      path = dirOfSkillMd(md);
      files = paths.filter((p) => p.startsWith(path + '/')).slice(0, 200);
      content = await githubFileContent(repo, md);
    }
  } catch (error) {
    content = '';
  }
  return {
    skill: {
      source: 'skillssh',
      id,
      name: skillId,
      desc,
      author: repo,
      url: 'https://skills.sh/' + String(id).split('/').map(encodeURIComponent).join('/')
    },
    content,
    files,
    path
  };
}

async function githubRepoMeta(repo) {
  const key = 'repo:' + repo.toLowerCase();
  const hit = cacheGet(key, 10 * 60 * 1000);
  if (hit) return hit;
  let meta = null;
  try {
    meta = await githubApi('https://api.github.com/repos/' + repo);
  } catch (error) {
    meta = null;
  }
  if (meta) cacheSet(key, meta);
  return meta;
}

async function githubDetail(repo, path) {
  const paths = await githubTree(repo);
  const candidates = candidatesOf(paths).slice(0, 100);
  let content = '';
  let files = [];
  const cleanPath = String(path || '').replace(/^\/+|\/+$/g, '');
  if (cleanPath) {
    const mdPath = (cleanPath ? cleanPath + '/' : '') + 'SKILL.md';
    const found = paths.find((p) => p.toLowerCase() === mdPath.toLowerCase());
    if (!found) throw new Error('仓库里没有该技能: ' + cleanPath);
    files = paths.filter((p) => p.startsWith(cleanPath + '/')).slice(0, 200);
    content = await githubFileContent(repo, found);
  }
  const meta = await githubRepoMeta(repo);
  return {
    skill: {
      source: 'github',
      id: repo,
      name: repo,
      desc: (meta && meta.description) || '',
      author: repo.split('/')[0],
      stars: meta ? num(meta.stargazers_count) : undefined,
      url: (meta && meta.html_url) || ('https://github.com/' + repo)
    },
    content,
    files,
    candidates
  };
}

async function detail(args) {
  const source = normSource(args && args.source);
  const id = String((args && args.id) || '').trim();
  if (!id) throw new Error('缺少 id');
  if (source === 'skillhub') return skillhubDetail(id);
  if (source === 'claudeskills') return claudeskillsDetail(id);
  if (source === 'skillssh') return skillsshDetail(id);
  if (source === 'github') return githubDetail(id, args && args.path);
  throw new Error('未知来源: ' + source);
}

module.exports = {
  SOURCES,
  search,
  detail,
  normSource,
  sanitizeName,
  pickDirName,
  parseFrontmatter,
  parseSkillsShId,
  githubTree,
  skillMdPaths,
  matchSkillPath,
  candidatesOf,
  dirOfSkillMd,
  downloadRepoZip,
  stripZipRoot,
  toSkillRoot,
  githubFileContent
};
