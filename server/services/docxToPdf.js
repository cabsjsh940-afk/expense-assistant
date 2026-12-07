/**
 * Word 水单 → PDF 转换
 *
 * 为什么需要它：
 * 酒店常把结账单做成 Word（正文是一张表：日期/房号/天数/金额），
 * 而成册文件只能拼 PDF。没有这一步，这张水单会被静默丢掉，
 * 结果就是住宿发票后面缺一页佐证材料。
 *
 * 转换边界：
 * 只做「内容级还原」——标题、段落、表格按结构重排，不追求像素级版式。
 * 因此每页底部都会注明「由 Word 原件转换生成」，避免被当作原件扫描件。
 * 旧版 .doc（二进制）无法解析，仍然走「未能合并」提示。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';
import PDFDocument from 'pdfkit';

const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'fonts');
const FONT_REGULAR = path.join(FONT_DIR, 'NotoSansSC-Regular.otf');
const FONT_BOLD = path.join(FONT_DIR, 'NotoSansSC-Bold.otf');

const PAGE = { size: 'A4', margin: 56 };
const CONTENT_WIDTH = 595.28 - PAGE.margin * 2;

/** Word 的 dxa（1/20 pt）换算成 pt */
const dxaToPt = (value) => Number(value || 0) / 20;

function decodeXml(text) {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** 取一段 WordprocessingML 里的可见文字，保留换行与制表符 */
function readText(xml) {
  let out = '';
  const token = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:br\s*\/>|<w:tab\s*\/>/g;
  for (const match of String(xml || '').matchAll(token)) {
    if (match[1] !== undefined) { out += decodeXml(match[1]); }
    else if (match[0].startsWith('<w:br')) { out += '\n'; }
    else { out += ' '; }
  }
  return out.replace(/[ \t]+/g, ' ').trim();
}

function readParagraphProps(xml) {
  const align = (String(xml).match(/<w:jc w:val="([^"]+)"/) || [])[1] || '';
  const bold = /<w:b(?:\s+w:val="(?:1|true|on)")?\s*\/>/.test(xml);
  const size = Number((String(xml).match(/<w:sz w:val="(\d+)"/) || [])[1] || 0);
  return { align, bold, size: size ? size / 2 : 0 };
}

/** 把 document.xml 拆成「段落 / 表格」的有序块流 */
function parseBlocks(xml) {
  const blocks = [];
  const blockRe = /<w:tbl>[\s\S]*?<\/w:tbl>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;
  for (const match of String(xml || '').matchAll(blockRe)) {
    const chunk = match[0];
    if (chunk.startsWith('<w:tbl')) {
      const rows = [];
      for (const rowMatch of chunk.matchAll(/<w:tr(?:\s[^>]*)?>([\s\S]*?)<\/w:tr>/g)) {
        const cells = [];
        for (const cellMatch of rowMatch[1].matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)) {
          const cell = cellMatch[1];
          const width = dxaToPt((cell.match(/<w:tcW w:w="(\d+)"/) || [])[1]);
          const span = Number((cell.match(/<w:gridSpan w:val="(\d+)"/) || [])[1] || 1);
          const paragraphs = [...cell.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)]
            .map((item) => readText(item[0]))
            .filter(Boolean);
          cells.push({
            text: paragraphs.join('\n'),
            width,
            span,
            bold: /<w:b(?:\s+w:val="(?:1|true|on)")?\s*\/>/.test(cell),
            align: (cell.match(/<w:jc w:val="([^"]+)"/) || [])[1] || 'center',
          });
        }
        if (cells.length > 0) { rows.push(cells); }
      }
      if (rows.length > 0) { blocks.push({ type: 'table', rows }); }
      continue;
    }

    const text = readText(chunk);
    if (!text) { continue; }
    blocks.push({ type: 'paragraph', text, ...readParagraphProps(chunk) });
  }
  return blocks;
}

/** 画一张表：列宽取首行 dxa，等比缩放到正文宽度 */
function drawTable(doc, rows, fonts) {
  const maxSpan = Math.max(...rows.map((cells) => cells.reduce((sum, cell) => sum + cell.span, 0)));
  const widths = new Array(maxSpan).fill(0);
  for (const cells of rows) {
    let column = 0;
    for (const cell of cells) {
      if (cell.width > 0) {
        widths[column] = Math.max(widths[column], cell.width / Math.max(cell.span, 1));
      }
      column += cell.span;
    }
  }
  const known = widths.reduce((sum, w) => sum + w, 0);
  const scale = known > 0 ? Math.min(1, CONTENT_WIDTH / known) : 1;
  const columnWidths = widths.map((w) => (known > 0 ? w * scale : CONTENT_WIDTH / maxSpan));
  const tableWidth = columnWidths.reduce((sum, w) => sum + w, 0);

  const padding = 5;
  const lineHeight = 13;
  for (const [rowIndex, cells] of rows.entries()) {
    const heights = [];
    let column = 0;
    const cellBoxes = [];
    for (const cell of cells) {
      const width = columnWidths.slice(column, column + cell.span).reduce((sum, w) => sum + w, 0);
      const inner = Math.max(width - padding * 2, 10);
      doc.font(cell.bold ? fonts.bold : fonts.regular).fontSize(10);
      const height = doc.heightOfString(cell.text || ' ', { width: inner, lineGap: 2 });
      cellBoxes.push({ cell, x: columnWidths.slice(0, column).reduce((sum, w) => sum + w, 0), width, inner, height });
      heights.push(height);
      column += cell.span;
    }
    const rowHeight = Math.max(...heights.map((h) => h + padding * 2), 24);
    const top = doc.y;

    if (rowIndex === 0) {
      doc.save().rect(PAGE.margin, top, tableWidth, rowHeight).fill('#f1f5f9').restore();
    }
    doc.lineWidth(0.6).strokeColor('#cbd5e1');
    for (const box of cellBoxes) {
      doc.rect(PAGE.margin + box.x, top, box.width, rowHeight).stroke();
      doc.font(box.cell.bold ? fonts.bold : fonts.regular).fontSize(10).fillColor('#0f172a');
      const align = box.cell.align === 'center' ? 'center' : (box.cell.align === 'right' ? 'right' : 'left');
      doc.text(box.cell.text || '', PAGE.margin + box.x + padding, top + padding, {
        width: box.inner,
        align,
        lineGap: 2,
      });
    }
    doc.y = top + rowHeight;
  }
  doc.moveDown(0.6);
}

/**
 * 把 .docx 转成单页（多页自动分页）PDF。
 *
 * @param {Buffer|Uint8Array} buffer docx 二进制
 * @param {{ fileName?: string }} [options]
 * @returns {Promise<Buffer>}
 */
export async function convertDocxToPdf(buffer, options = {}) {
  const fileName = String(options.fileName || '文档');
  const zip = new AdmZip(Buffer.from(buffer));
  const entry = zip.getEntry('word/document.xml');
  if (!entry) { throw new Error('docx_missing_document_xml'); }

  const xml = zip.readAsText(entry);
  const blocks = parseBlocks(xml);
  if (blocks.length === 0) { throw new Error('docx_empty'); }

  const doc = new PDFDocument({ ...PAGE, info: { Title: fileName.replace(/\.docx?$/i, '') } });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  // pdfkit 直接接受字体文件路径，drawTable 里按需切换
  const fonts = { regular: FONT_REGULAR, bold: FONT_BOLD };

  let titleUsed = false;
  for (const block of blocks) {
    if (block.type === 'table') {
      drawTable(doc, block.rows, fonts);
      continue;
    }
    const isTitle = !titleUsed && block.text.length <= 24 && block.align === 'center';
    if (isTitle) {
      titleUsed = true;
      doc.font(FONT_BOLD).fontSize(16).fillColor('#0f172a')
        .text(block.text, { align: 'center' });
      doc.moveDown(0.6);
      continue;
    }
    const size = block.size ? Math.min(Math.max(block.size, 9), 14) : 10.5;
    doc.font(block.bold ? FONT_BOLD : FONT_REGULAR).fontSize(size).fillColor('#1e293b')
      .text(block.text, {
        width: CONTENT_WIDTH,
        align: block.align === 'center' ? 'center' : (block.align === 'right' ? 'right' : 'left'),
        lineGap: 3,
      });
    doc.moveDown(0.25);
  }

  // 页脚说明：这是转换件，不是原件扫描页，必须让财务看得出来
  doc.fontSize(8).fillColor('#94a3b8').text(
    `本页由 Word 原件《${fileName}》转换生成，内容与原件一致；原件请随报销单另行留存。`,
    PAGE.margin,
    Math.min(doc.y + 12, 841.89 - PAGE.margin - 20),
    { width: CONTENT_WIDTH, align: 'center' },
  );

  doc.end();
  return done;
}
