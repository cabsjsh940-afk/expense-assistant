/**
 * 发票文档文本抽取（PDF / Word）
 *
 * 上层只要拿到「按行组织的纯文本」，字段抽取仍由 invoiceParse 的正则引擎负责，
 * 所以这里只做一件事：把不同容器里的文字还原成行。
 *
 * - PDF：交给 pdfjs（见 invoiceText.js）
 * - .docx：本质是 zip，取 word/document.xml 后按段落标签换行、去标签、还原实体
 * - .doc：Word 97-2003 的 OLE 复合文档，先定位 WordDocument 流，再按文本区做启发式解码
 *
 * 不引入新依赖：Node 自带 zlib 足以解 zip，复合文档结构按 CFB 规范手写读取。
 */

import zlib from 'node:zlib';
import { extractPdfText } from './invoiceText.js';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** Word 正文的 zip 内部路径 */
const DOCX_DOCUMENT_PATH = 'word/document.xml';

/** 文档正文最少要有这么多「像文字」的字符，否则按解析失败处理，绝不假装识别成功 */
const MIN_MEANINGFUL_CHARS = 20;

// ---------------------------------------------------------------
// zip（docx）
// ---------------------------------------------------------------

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;

function findEndOfCentralDirectory(buffer) {
  const stop = Math.max(0, buffer.length - 66 * 1024);
  for (let offset = buffer.length - 22; offset >= stop; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) { return offset; }
  }
  return -1;
}

/** 从 zip 里读出一个条目的内容；找不到返回 null */
function readZipEntry(buffer, targetName) {
  const eocd = findEndOfCentralDirectory(buffer);
  if (eocd < 0) { return null; }

  const total = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const target = targetName.toLowerCase();

  for (let index = 0; index < total; index += 1) {
    if (offset + 46 > buffer.length) { return null; }
    if (buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) { return null; }

    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);

    if (name.toLowerCase() === target) {
      if (localOffset + 30 > buffer.length) { return null; }
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const data = buffer.subarray(dataStart, dataStart + compressedSize);
      if (method === 0) { return data; }
      if (method === 8) { return zlib.inflateRawSync(data); }
      return null;
    }

    offset += 46 + nameLength + extraLength + commentLength;
  }

  return null;
}

const XML_ENTITIES = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
};

function decodeXmlEntities(text) {
  return text.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (match, entity) => {
    if (entity in XML_ENTITIES) { return XML_ENTITIES[entity]; }
    const code = entity[1] === 'x' || entity[1] === 'X'
      ? Number.parseInt(entity.slice(2), 16)
      : Number.parseInt(entity.slice(1), 10);
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) { return match; }
    try { return String.fromCodePoint(code); } catch { return match; }
  });
}

/** word/document.xml → 文本行 */
function docxXmlToLines(xml) {
  const withBreaks = xml
    .replace(/<w:tab\b[^>]*\/?>/gi, ' ')
    .replace(/<w:br\b[^>]*\/?>/gi, '\n')
    .replace(/<w:cr\b[^>]*\/?>/gi, '\n')
    .replace(/<\/w:p>/gi, '\n');

  const plain = decodeXmlEntities(withBreaks.replace(/<[^>]*>/g, ''));

  return plain
    .split('\n')
    .map((line) => line.replace(/[\u00a0\u3000\t]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '');
}

function extractDocxText(buffer) {
  const xml = readZipEntry(buffer, DOCX_DOCUMENT_PATH);
  if (!xml || xml.length === 0) {
    throw new Error('不是有效的 Word 文档：缺少正文');
  }
  const xmlText = xml.toString('utf8');
  const lines = docxXmlToLines(xmlText);
  if (countMeaningful(lines.join('')) < MIN_MEANINGFUL_CHARS) {
    throw new Error('Word 文档没有可识别的文字');
  }
  const pageBreaks = (xmlText.match(/<w:br\b[^>]*w:type="page"/gi) || []).length
    + (xmlText.match(/<w:lastRenderedPageBreak\b/gi) || []).length;
  return { lines, pageCount: Math.max(1, pageBreaks + 1) };
}

// ---------------------------------------------------------------
// OLE 复合文档（doc）
// ---------------------------------------------------------------

const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const END_OF_CHAIN = -2;
const FREE_SECTOR = -1;

function hasCfbSignature(buffer) {
  return buffer.length >= 512 && CFB_SIGNATURE.every((byte, index) => buffer[index] === byte);
}

function isTextCode(code) {
  if (code >= 0x20 && code <= 0x7e) { return true; }
  if (code === 0x09 || code === 0x0b || code === 0x0c) { return true; }
  if (code === 0x2018 || code === 0x2019 || code === 0x201c || code === 0x201d) { return true; }
  if (code === 0x2026 || code === 0x2013 || code === 0x2014) { return true; }
  if (code >= 0x00a0 && code <= 0x02ff) { return true; }
  if (code >= 0x3000 && code <= 0x303f) { return true; }
  if (code >= 0x4e00 && code <= 0x9fff) { return true; }
  if (code >= 0xff01 && code <= 0xffef) { return true; }
  return false;
}

function isBreakCode(code) {
  return code === 0x0d || code === 0x0a;
}

function countMeaningful(text) {
  const matches = text.match(/[\u4e00-\u9fff0-9A-Za-z]/g);
  return matches ? matches.length : 0;
}

/**
 * Word 97+ 的正文并不是一整段连续 UTF-16，而是由 piece table 指向的若干片段，
 * 中间夹着格式表、图片等二进制数据。这里按可读字符连续段扫描，再把过短的碎片丢掉。
 */
function scanUtf16Runs(buffer, parity) {
  const parts = [];
  let run = '';
  const flush = () => {
    if (run.length >= 4) { parts.push(run); }
    run = '';
  };

  for (let index = parity; index + 1 < buffer.length; index += 2) {
    const code = buffer.readUInt16LE(index);
    if (isTextCode(code)) {
      run += String.fromCharCode(code);
    } else if (isBreakCode(code)) {
      run += '\n';
    } else {
      flush();
    }
  }
  flush();
  return parts;
}

function decodeSingleByte(chunk) {
  try {
    return new TextDecoder('gbk', { fatal: false }).decode(chunk);
  } catch {
    return chunk.toString('latin1');
  }
}

/** 老文档有时是 8 位编码（英文 CP1252 / 中文 GBK），按可读字节连续段解码 */
function scanSingleByteRuns(buffer) {
  const parts = [];
  let start = -1;

  const flush = (end) => {
    if (start >= 0 && end - start >= 8) {
      const text = decodeSingleByte(buffer.subarray(start, end)).replace(/[\u0000-\u001f]/g, ' ');
      parts.push(text);
    }
    start = -1;
  };

  for (let index = 0; index < buffer.length; index += 1) {
    const byte = buffer[index];
    const readable = (byte >= 0x20 && byte <= 0x7e)
      || byte === 0x09 || byte === 0x0b || byte === 0x0c
      || (byte >= 0x81 && byte <= 0xfe);
    if (readable) {
      if (start < 0) { start = index; }
    } else if (byte === 0x0d || byte === 0x0a) {
      flush(index);
      parts.push('\n');
    } else {
      flush(index);
    }
  }
  flush(buffer.length);

  return parts.join('').split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/**
 * 读取 CFB 里的 WordDocument 流。
 *
 * FAT / miniFAT / 目录项都按 [MS-CFB] 的结构走，只取需要的部分：
 * 目录 → WordDocument 条目 → 扇区链拼接。任何一步不合规就返回 null，交给上层报错。
 */
function readWordDocumentStream(buffer) {
  if (!hasCfbSignature(buffer)) { return null; }

  const sectorSize = 1 << buffer.readUInt16LE(30);
  const miniSectorSize = 1 << buffer.readUInt16LE(32);
  const fatSectorCount = buffer.readUInt32LE(44);
  const firstDirSector = buffer.readInt32LE(48);
  const miniStreamCutoff = buffer.readUInt32LE(56);
  const firstMiniFatSector = buffer.readInt32LE(60);
  const firstDifatSector = buffer.readInt32LE(68);
  const difatSectorCount = buffer.readUInt32LE(72);
  if (sectorSize < 128 || sectorSize > 65536) { return null; }

  const sectorOffset = (sector) => (sector + 1) * sectorSize;

  // 1) FAT 扇区号：先读头部 109 项，再顺着 DIFAT 链继续
  const fatSectorIds = [];
  for (let index = 0; index < 109 && fatSectorIds.length < fatSectorCount; index += 1) {
    const id = buffer.readInt32LE(76 + index * 4);
    if (id >= 0) { fatSectorIds.push(id); }
  }
  let difat = firstDifatSector;
  for (let guard = 0; guard < difatSectorCount && difat > FREE_SECTOR; guard += 1) {
    const base = sectorOffset(difat);
    if (base + sectorSize > buffer.length) { break; }
    const perSector = sectorSize / 4 - 1;
    for (let index = 0; index < perSector && fatSectorIds.length < fatSectorCount; index += 1) {
      const id = buffer.readInt32LE(base + index * 4);
      if (id >= 0) { fatSectorIds.push(id); }
    }
    difat = buffer.readInt32LE(base + sectorSize - 4);
  }

  const fat = [];
  for (const id of fatSectorIds) {
    const base = sectorOffset(id);
    if (base + sectorSize > buffer.length) { continue; }
    for (let index = 0; index < sectorSize / 4; index += 1) {
      fat.push(buffer.readInt32LE(base + index * 4));
    }
  }
  if (fat.length === 0) { return null; }

  const nextSector = (sector) => {
    const value = fat[sector];
    return Number.isInteger(value) ? value : END_OF_CHAIN;
  };

  const readFatChain = (start, size) => {
    const chunks = [];
    let sector = start;
    let remaining = size;
    // 链本身可能有环（损坏文件），用文件总扇区数兜住上限，避免死循环
    const maxSectors = Math.floor(buffer.length / sectorSize) + 1;
    const guardLimit = Math.min(Math.ceil(size / sectorSize) + 16, maxSectors);
    for (let guard = 0; sector >= 0 && remaining > 0 && guard < guardLimit; guard += 1) {
      const base = sectorOffset(sector);
      if (base >= buffer.length) { break; }
      const chunk = buffer.subarray(base, Math.min(base + sectorSize, base + remaining, buffer.length));
      if (chunk.length === 0) { break; }
      chunks.push(chunk);
      remaining -= chunk.length;
      sector = nextSector(sector);
    }
    return Buffer.concat(chunks);
  };

  // 2) 目录项
  const directory = readFatChain(firstDirSector, Number.MAX_SAFE_INTEGER);
  const entries = [];
  for (let offset = 0; offset + 128 <= directory.length; offset += 128) {
    const nameLength = directory.readUInt16LE(offset + 64);
    const type = directory[offset + 66];
    if (type === 0 || nameLength < 2) { continue; }
    const name = directory.toString('utf16le', offset, offset + nameLength - 2);
    const startSector = directory.readInt32LE(offset + 116);
    const size = directory.readUInt32LE(offset + 120);
    entries.push({ name, type, startSector, size });
  }

  const root = entries.find((entry) => entry.type === 5) || null;
  const word = entries.find((entry) => entry.name.toLowerCase() === 'worddocument');
  if (!word || word.size === 0) { return null; }

  // 3) 小于 4096 字节的流放在 mini stream 里，扇区是 64 字节的迷你扇区
  if (word.size < miniStreamCutoff && root) {
    const miniFat = [];
    let sector = firstMiniFatSector;
    for (let guard = 0; sector >= 0 && guard < 100000; guard += 1) {
      const base = sectorOffset(sector);
      if (base + sectorSize > buffer.length) { break; }
      for (let index = 0; index < sectorSize / 4; index += 1) {
        miniFat.push(buffer.readInt32LE(base + index * 4));
      }
      sector = nextSector(sector);
    }
    const container = readFatChain(root.startSector, root.size);
    if (container.length > 0) {
      const chunks = [];
      let miniSector = word.startSector;
      let remaining = word.size;
      for (let guard = 0; miniSector >= 0 && remaining > 0 && guard < 100000; guard += 1) {
        const base = miniSector * miniSectorSize;
        if (base >= container.length) { break; }
        const chunk = container.subarray(base, Math.min(base + miniSectorSize, container.length, base + remaining));
        if (chunk.length === 0) { break; }
        chunks.push(chunk);
        remaining -= chunk.length;
        const next = miniFat[miniSector];
        miniSector = Number.isInteger(next) ? next : END_OF_CHAIN;
      }
      if (chunks.length > 0) { return Buffer.concat(chunks); }
    }
    // mini stream 缺失或损坏（部分非微软工具生成的文件会这样）时退回普通扇区链
  }

  return readFatChain(word.startSector, word.size);
}

function extractDocText(buffer) {
  const stream = readWordDocumentStream(buffer);
  if (!stream || stream.length === 0) {
    throw new Error('不是有效的 Word 文档');
  }

  // Word 6/95 的 FIB 里直接给了正文区间（fcMin / fcMac），可以精确切
  let body = stream;
  if (stream.length > 32 && stream.readUInt16LE(0) === 0xa5ec) {
    const fcMin = stream.readUInt32LE(0x18);
    const fcMac = stream.readUInt32LE(0x1c);
    if (fcMin >= 0x200 && fcMac > fcMin && fcMac <= stream.length) {
      body = stream.subarray(fcMin, fcMac);
    }
  }

  const utf16Lines = [
    ...scanUtf16Runs(body, 0),
    ...scanUtf16Runs(body, 1),
  ].join('\n').split('\n');

  const singleByteLines = scanSingleByteRuns(body);

  const utf16Text = utf16Lines.join('\n');
  const singleByteText = singleByteLines.join('\n');
  const chosen = countMeaningful(utf16Text) >= countMeaningful(singleByteText) ? utf16Text : singleByteText;

  const lines = chosen
    .split('\n')
    .map((line) => line.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((line) => line.length >= 2);

  if (countMeaningful(lines.join('')) < MIN_MEANINGFUL_CHARS) {
    throw new Error('旧版 Word 文档没有可识别的文字');
  }

  return { lines, pageCount: 1 };
}

// ---------------------------------------------------------------
// 对外接口
// ---------------------------------------------------------------

/**
 * 按文件类型抽取文本，返回结构与 extractPdfText 一致。
 *
 * @param {{ buffer: Buffer|Uint8Array, kind?: 'pdf'|'doc'|'docx', mimeType?: string }} file
 * @returns {Promise<{ pageCount: number, pages: string[][], text: string, charCount: number }>}
 */
export async function extractDocumentText(file) {
  const buffer = Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.from(file.buffer);
  const kind = file.kind
    || (file.mimeType === DOCX_MIME ? 'docx' : (file.mimeType === 'application/msword' ? 'doc' : 'pdf'));

  if (kind === 'pdf') {
    return extractPdfText(buffer);
  }

  const extracted = kind === 'docx' ? extractDocxText(buffer) : extractDocText(buffer);
  const pages = [extracted.lines];
  const text = extracted.lines.join('\n');
  return {
    pageCount: extracted.pageCount,
    pages,
    text,
    charCount: text.length,
  };
}

/** 解析失败时给用户看的原因：不同格式的补救办法不一样 */
export function extractFailureMessage(file, error) {
  if (file && file.kind === 'doc') {
    return '旧版 Word（.doc）解析失败，请另存为 .docx 或 PDF 后重试';
  }
  if (file && file.kind === 'docx') {
    return error && error.message
      ? `Word 文档解析失败：${error.message}`
      : 'Word 文档解析失败，可能已加密或损坏';
  }
  return 'PDF 无法解析，可能已加密或损坏';
}
