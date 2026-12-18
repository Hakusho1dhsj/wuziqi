'use strict';

const zlib = require('zlib');

function findEOCD(buf) {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) return i;
  }
  return -1;
}

function cleanPath(raw) {
  let name = String(raw || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (name.startsWith('/')) throw new Error('压缩包含绝对路径条目: ' + name);
  const parts = [];
  for (const seg of name.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') throw new Error('压缩包含非法路径条目: ' + name);
    parts.push(seg);
  }
  if (!parts.length) return '';
  return parts.join('/');
}

function unzip(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const eocd = findEOCD(buf);
  if (eocd < 0) throw new Error('不是有效的 ZIP 文件');
  const total = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff) throw new Error('不支持 ZIP64 格式');
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < total; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('ZIP 中央目录损坏');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (compSize === 0xffffffff || uncompSize === 0xffffffff) throw new Error('不支持 ZIP64 格式');
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('ZIP 本地文件头损坏: ' + name);
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const raw = buf.slice(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error('不支持的 ZIP 压缩方式: ' + method);
    const path = cleanPath(name);
    if (!path) continue;
    entries.push({ path, data });
  }
  return entries;
}

module.exports = { unzip, cleanPath };
