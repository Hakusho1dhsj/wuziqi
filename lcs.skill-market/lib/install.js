'use strict';

const http = require('./http');
const host = require('./host');
const zip = require('./zip');
const src = require('./sources');

const SKILLS_ROOT = '~/.aicode/skills';
const MAX_FILE_BYTES = 512 * 1024;

const BINARY_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'pdf', 'zip', 'gz', 'tar', 'tgz',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'mp3', 'mp4', 'wav', 'ogg', 'webm', 'wasm',
  'bin', 'exe', 'so', 'dylib', 'pyc', 'class', 'jar'
]);

function isBinary(path, buf) {
  const ext = String(path || '').split('.').pop().toLowerCase();
  if (BINARY_EXT.has(ext)) return true;
  const limit = Math.min(buf.length, 1024);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

async function ensureDir(dir, seen) {
  if (seen.has(dir)) return;
  seen.add(dir);
  try {
    await host.call('host.fs.mkdir', { path: dir });
  } catch (error) {
    /* 目录已存在时宿主可能报错，忽略 */
  }
}

async function writeSkill(entries, opts) {
  const md = entries.find((e) => e.path.toUpperCase() === 'SKILL.MD') || entries.find((e) => /(^|\/)SKILL\.md$/i.test(e.path));
  if (!md) throw new Error('压缩包里没有 SKILL.md');
  const fm = src.parseFrontmatter(md.data.toString('utf8'));
  const dirName = src.pickDirName(fm.name, opts.fallbackName);
  const root = SKILLS_ROOT + '/' + dirName;

  let replaced = false;
  try {
    const stat = await host.call('host.fs.stat', { path: root });
    if (stat && stat.exists) {
      await host.call('host.fs.delete', { path: root });
      replaced = true;
    }
  } catch (error) {
    /* 不存在或无法查询时继续新建 */
  }

  const seenDirs = new Set();
  await ensureDir(root, seenDirs);

  let files = 0;
  const skipped = [];
  for (const entry of entries) {
    const rel = entry.path;
    if (!rel || rel.startsWith('/') || rel.includes('..')) continue;
    const full = root + '/' + rel;
    const slash = full.lastIndexOf('/');
    await ensureDir(full.slice(0, slash), seenDirs);
    if (entry.data.length > MAX_FILE_BYTES) {
      skipped.push(rel);
      continue;
    }
    try {
      if (isBinary(rel, entry.data)) {
        await host.call('host.fs.writeBinary', { path: full, base64: entry.data.toString('base64') });
      } else {
        await host.call('host.fs.write', { path: full, content: entry.data.toString('utf8') });
      }
      files++;
    } catch (error) {
      skipped.push(rel);
    }
  }

  return {
    ok: true,
    name: fm.name || dirName,
    dirName,
    dir: root,
    files,
    skipped,
    replaced,
    source: opts.source,
    id: opts.id
  };
}

async function installFromGithub(repo, opts) {
  let path = opts.path ? String(opts.path).replace(/^\/+|\/+$/g, '') : '';
  if (!path) {
    const paths = await src.githubTree(repo);
    const md = src.matchSkillPath(paths, opts.skillId);
    if (!md) throw new Error('仓库里没有找到匹配的技能: ' + (opts.skillId || repo));
    path = src.dirOfSkillMd(md);
  }
  const buf = await src.downloadRepoZip(repo);
  const entries = src.stripZipRoot(zip.unzip(buf));
  const prefix = path ? path + '/' : '';
  const sub = [];
  for (const entry of entries) {
    if (prefix && !entry.path.startsWith(prefix)) continue;
    sub.push({ path: prefix ? entry.path.slice(prefix.length) : entry.path, data: entry.data });
  }
  if (!sub.some((e) => e.path.toUpperCase() === 'SKILL.MD')) {
    throw new Error('仓库的 ' + (path || '根目录') + ' 里没有 SKILL.md');
  }
  return writeSkill(sub, {
    source: opts.source,
    id: opts.id,
    fallbackName: path ? path.split('/').pop() : repo.split('/').pop()
  });
}

async function install(args) {
  const source = src.normSource(args && args.source);
  const id = String((args && args.id) || '').trim();
  if (!id) throw new Error('缺少 id');

  if (source === 'skillhub') {
    const res = await http.getBuffer('https://api.skillhub.cn/api/v1/download?slug=' + encodeURIComponent(id), { timeout: 60000 });
    return writeSkill(src.toSkillRoot(zip.unzip(res.buffer)), { source, id, fallbackName: id });
  }

  if (source === 'claudeskills') {
    const res = await http.getBuffer('https://claudeskills.club/api/skills/' + encodeURIComponent(id) + '/download', { timeout: 60000 });
    return writeSkill(src.toSkillRoot(zip.unzip(res.buffer)), { source, id, fallbackName: id });
  }

  if (source === 'skillssh') {
    const parsed = src.parseSkillsShId(id);
    return installFromGithub(parsed.repo, { skillId: parsed.skillId, source, id });
  }

  if (source === 'github') {
    if (args && args.path) {
      return installFromGithub(id, { path: String(args.path), source, id });
    }
    const paths = await src.githubTree(id);
    const candidates = src.candidatesOf(paths);
    if (!candidates.length) throw new Error('该仓库没有找到 SKILL.md');
    if (candidates.length === 1) {
      return installFromGithub(id, { path: candidates[0].path, source, id });
    }
    return { ok: false, needPath: true, candidates: candidates.slice(0, 100) };
  }

  throw new Error('未知来源: ' + source);
}

module.exports = { install, writeSkill, SKILLS_ROOT };
