'use strict';

const host = require('./host');
const src = require('./sources');

const SKILLS_ROOT = '~/.aicode/skills';

async function listInstalled() {
  const res = await host.call('host.fs.list', { path: SKILLS_ROOT });
  const entries = (res && res.entries) || [];
  const skills = [];
  for (const entry of entries) {
    if (!entry.isDir) continue;
    let name = entry.name;
    let desc = '';
    let hasSkill = false;
    try {
      const stat = await host.call('host.fs.stat', { path: SKILLS_ROOT + '/' + entry.name + '/SKILL.md' });
      if (stat && stat.exists) {
        hasSkill = true;
        const file = await host.call('host.fs.read', { path: SKILLS_ROOT + '/' + entry.name + '/SKILL.md' });
        const fm = src.parseFrontmatter((file && file.content) || '');
        if (fm.name) name = fm.name;
        if (fm.description) desc = fm.description;
      }
    } catch (error) {
      /* 读不到正文时保留目录名 */
    }
    skills.push({ dirName: entry.name, name, desc, hasSkill });
  }
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return { dir: SKILLS_ROOT, skills };
}

async function removeInstalled(args) {
  const name = String((args && args.name) || '').trim();
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..') || name.startsWith('.')) {
    throw new Error('非法的技能目录名: ' + name);
  }
  const path = SKILLS_ROOT + '/' + name;
  const stat = await host.call('host.fs.stat', { path });
  if (!stat || !stat.exists) throw new Error('没有找到已安装的技能目录: ' + name);
  await host.call('host.fs.delete', { path });
  return { ok: true, removed: name };
}

module.exports = { listInstalled, removeInstalled, SKILLS_ROOT };
