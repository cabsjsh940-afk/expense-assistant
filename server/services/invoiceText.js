/**
 * PDF 文本提取
 *
 * 目标：把「电子发票 PDF」里的文字按视觉行还原成纯文本，供上层用正则抽字段。
 *
 * 为什么不自己解析 PDF：
 * PDF 的文本藏在压缩的内容流里，字符还要经过字体 CID → Unicode 的 ToUnicode 映射，
 * 中文发票几乎都是子集化 TrueType + CMap，手写解析极容易在个别文件上翻车。
 * pdfjs-dist 的 legacy 构建在 Node 里可离线跑，只取 getTextContent()，不需要 canvas。
 *
 * 注意：扫描件（纯图 PDF）没有文本层，这里会返回空串，上层按「无法识别」处理。
 */

import { createRequire } from 'node:module';
import path from 'node:path';

let pdfjsPromise = null;

function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs');
  }
  return pdfjsPromise;
}

/**
 * pdfjs 的附加数据目录（cmaps / standard_fonts）。
 *
 * 关键点：国内电子发票（铁路电子客票、数电票）的中文字体常用
 * 「UniGB-UCS2-H」这类预定义 CMap，字符不是靠内嵌 ToUnicode 还原的，
 * 必须由 pdfjs 加载 cmaps/*.bcmap 才能把 CID 映射成汉字。
 * 不传这个路径时不会报错，只会静默丢掉全部中文——一页票面最后只剩一个「￥」，
 * 于是发票号码、开票日期、销售方全都抽不到，单据被误判成「无文字层扫描件」。
 */
let cMapUrlCache;
function resolvePdfAssetDir(subdir) {
  if (cMapUrlCache?.[subdir]) { return cMapUrlCache[subdir]; }
  try {
    const require = createRequire(import.meta.url);
    const pkg = require.resolve('pdfjs-dist/package.json');
    const dir = path.join(path.dirname(pkg), subdir) + path.sep;
    cMapUrlCache = { ...(cMapUrlCache || {}), [subdir]: dir };
    return dir;
  } catch {
    // 找不到就退回默认行为（只影响 CJK 预定义 CMap 的 PDF，不阻断整体解析）
    return undefined;
  }
}

/** 同一视觉行的 Y 坐标容差（pt）：发票里同一行的文字常有几个小数点的抖动 */
const LINE_TOLERANCE = 3;

/** 相邻片段间距超过该值才补空格，避免把中文逐字拆开 */
const SPACE_GAP = 2.5;

function itemY(item) {
  return item.transform?.[5] ?? 0;
}

function itemX(item) {
  return item.transform?.[4] ?? 0;
}

/**
 * pdfjs 的 textContent 转成带坐标的片段。
 *
 * 抽行程起终点时必须保留坐标：打车票/行程单的「出发地」「到达地」是表格列，
 * 地名一长就折成好几行，纯文本把它们和相邻列交错在一起（甚至会抽出「到达地」这种表头词），
 * 只有按列切片才能拼回完整地名。
 */
function toFragments(items) {
  return items
    .filter((item) => typeof item.str === 'string' && item.str.trim() !== '')
    .map((item) => ({
      text: item.str,
      x: itemX(item),
      y: itemY(item),
      width: typeof item.width === 'number' ? item.width : 0,
      height: typeof item.height === 'number' ? Math.abs(item.height) : 0,
    }));
}

/**
 * 把一页的 textContent 还原成文本行。
 *
 * pdfjs 返回的是无序片段（还带空白片段），需要按基线聚行、行内按 x 排序。
 */
function buildLines(fragments) {
  if (fragments.length === 0) { return []; }

  const rows = [];
  for (const fragment of fragments) {
    const row = rows.find((candidate) => Math.abs(candidate.y - fragment.y) <= LINE_TOLERANCE);
    if (row) {
      row.items.push(fragment);
    } else {
      rows.push({ y: fragment.y, height: fragment.height, items: [fragment] });
    }
  }

  rows.sort((a, b) => b.y - a.y);

  return rows.map((row) => {
    row.items.sort((a, b) => a.x - b.x);
    let line = '';
    let cursor = null;
    for (const item of row.items) {
      if (cursor !== null && item.x - cursor > SPACE_GAP) { line += ' '; }
      line += item.text;
      cursor = item.x + (item.width || 0);
    }
    return line.replace(/\s+/g, ' ').trim();
  }).filter((line) => line !== '');
}

/**
 * 找出一页里满足条件的文本片段及其坐标（PDF 用户坐标系，原点左下）。
 *
 * 仅用于在拼接时定位「需要更正的标注」，不参与字段抽取。
 *
 * @param {Buffer|Uint8Array} buffer
 * @param {number} pageNumber 1 起
 * @param {(text: string) => boolean} matcher
 * @returns {Promise<Array<{ text: string, x: number, y: number, width: number, height: number }>>}
 */
export async function findTextRuns(buffer, pageNumber, matcher) {
  const pdfjs = await loadPdfjs();
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    cMapUrl: resolvePdfAssetDir('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: resolvePdfAssetDir('standard_fonts'),
    isEvalSupported: false,
    useSystemFonts: false,
    useWorkerFetch: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const pdf = await loadingTask.promise;
  try {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    return content.items
      .filter((item) => typeof item.str === 'string' && item.str.trim() && matcher(item.str))
      .map((item) => ({
        text: item.str,
        x: itemX(item),
        y: itemY(item),
        width: typeof item.width === 'number' ? item.width : 0,
        height: Math.abs(item.height || 0),
      }));
  } finally {
    await pdf.destroy();
  }
}

/**
 * 提取整份 PDF 的文本。
 *
 * @param {Buffer|Uint8Array} buffer PDF 二进制
 * @param {{ maxPages?: number }} [options]
 * @returns {Promise<{
 *   pageCount: number, pages: string[][], text: string, charCount: number,
 *   fragmentPages: Array<Array<{ text: string, x: number, y: number, width: number, height: number }>>,
 * }>}
 */
export async function extractPdfText(buffer, options = {}) {
  const maxPages = Number.isInteger(options.maxPages) ? options.maxPages : 20;
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(buffer);

  const loadingTask = pdfjs.getDocument({
    data,
    // 中文字体多为预定义 CMap（UniGB-UCS2-H 等），不加载 cmaps 会整页丢字
    cMapUrl: resolvePdfAssetDir('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: resolvePdfAssetDir('standard_fonts'),
    // 关掉一切联网/求值行为，纯离线解析
    isEvalSupported: false,
    useSystemFonts: false,
    useWorkerFetch: false,
    disableFontFace: true,
    verbosity: 0,
  });

  const pdf = await loadingTask.promise;
  const pages = [];
  const fragmentPages = [];
  try {
    const total = Math.min(pdf.numPages, maxPages);
    for (let index = 1; index <= total; index += 1) {
      const page = await pdf.getPage(index);
      const content = await page.getTextContent();
      const fragments = toFragments(content.items);
      fragmentPages.push(fragments);
      pages.push(buildLines(fragments));
      page.cleanup();
    }
    return {
      pageCount: pdf.numPages,
      pages,
      // 带坐标的原始片段：表格型文档（打车票、行程单）按列抽字段时用，行文本做不到
      fragmentPages,
      text: pages.map((lines) => lines.join('\n')).join('\n'),
      charCount: pages.reduce((sum, lines) => sum + lines.join('').length, 0),
    };
  } finally {
    await pdf.destroy();
  }
}
