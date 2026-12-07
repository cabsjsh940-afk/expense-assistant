/**
 * 报销助手 · 统一文件生成
 *
 * 产物结构：
 *   1. 《费用报销单据首页》由系统按当次费用类别**动态生成**，放第 1 页
 *   2. 之后按首页「票据明细与编号索引」的顺序排列原件
 *      （上传包里没有索引表时退回按编号排序）
 *   3. 住宿发票之后紧跟它对应的水单/行程单
 *   4. 没匹配到宿主发票的附件放在文件末尾
 *
 * 首页为什么必须动态生成：
 * 报销单里的费用类别每次都不一样（这次可能只有交通+住宿，下次多了餐饮），
 * 首页的类别行、张数、小计、占比、备注都得跟着当次文件走。
 * 所以这里先按票据归出实际发生的类别集合，再据此排版：
 * 空类别整行不出现，备注区没有异常时整块省略，绝不套用固定模板。
 *
 * 上传包里自带的旧首页一律丢弃（不是覆盖、不是并列）：
 * 那张是上一次做的扫描件，金额与类别可能与本次票据对不上，
 * 两份首页并存会让财务无所适从。它的「票据明细与编号索引」仍被读取，
 * 仅用于决定原件的装订顺序。
 *
 * 为什么不给每页压页脚标记：
 * 编号、类别、金额这些信息在首页索引里已经能对上；灰条会压住票面内容，
 * 尤其是贴边的二维码与印章，财务打印存档时反而碍事。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument as PDFLib } from 'pdf-lib';
import PDFDocument from 'pdfkit';
import { extractPdfText } from './invoiceText.js';
import { convertDocxToPdf } from './docxToPdf.js';

/** 首页排版用的中文字体（标准 14 字体不含 CJK 字形） */
const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'fonts');
const CJK_FONT_PATH = path.join(FONT_DIR, 'NotoSansSC-Regular.otf');
const CJK_FONT_BOLD_PATH = path.join(FONT_DIR, 'NotoSansSC-Bold.otf');

/** 模板首页的标题，用于在打包件里定位那一页 */
const SUMMARY_TITLE = /费用报销单据首页/;
/** 只有「票据原件合并 / 汇总」这类打包件里才可能有模板首页，按文件名先筛一遍 */
const BUNDLE_FILE_NAME = /合并|汇总|原件/;

/** 编号口径与模板一致：1 交通、2 市内、3 住宿、4 餐费、5 其他 */
const NUMBER_GROUPS = [
  { key: 'intercity', index: 1, label: '交通' },
  { key: 'local', index: 2, label: '市内' },
  { key: 'hotel', index: 3, label: '住宿' },
  { key: 'meal', index: 4, label: '餐费' },
  { key: 'other', index: 5, label: '其他' },
];

/** 把系统四大类拆成模板的五个编号组 */
function groupKeyOf(invoice) {
  if (invoice.category === 'transport') {
    return ['flight', 'train', 'ship'].includes(invoice.subCategory) ? 'intercity' : 'local';
  }
  if (invoice.category === 'hotel') { return 'hotel'; }
  if (invoice.category === 'meal') { return 'meal'; }
  return 'other';
}

/** 给每张发票分配模板编号（1-1、2-3、3-1…），只在排序时使用 */
function assignCodes(invoices) {
  const map = new Map();
  for (const group of NUMBER_GROUPS) {
    const items = invoices
      .filter((invoice) => groupKeyOf(invoice) === group.key)
      .sort((a, b) => a.seqNo - b.seqNo);
    items.forEach((invoice, index) => map.set(invoice.id, `${group.index}-${index + 1}`));
  }
  return map;
}

/** 按编号排序：先比组号，再比组内序号 */
function sortByCode(invoices, codeMap) {
  return [...invoices].sort((a, b) => {
    const codeA = String(codeMap.get(a.id) || '9-999').split('-').map(Number);
    const codeB = String(codeMap.get(b.id) || '9-999').split('-').map(Number);
    return (codeA[0] - codeB[0]) || (codeA[1] - codeB[1]);
  });
}

// ---------------------------------------------------------------
// 首页「票据明细与编号索引」解析与排序
//   首页索引是财务认的最终顺序（如 1-1 北京→上海、1-2 上海→深圳），
//   而系统内的编号只是按上传先后排的，两者常常不一致。
//   所以导出的拼接顺序以首页索引为准，索引行与发票一对一匹配。
// ---------------------------------------------------------------

/** 索引小标题，定位表格起点 */
const INDEX_HEADER = /票据明细与编号索引/;
/** 索引行：`1-1 交通费 01-05 北京→上海 G1 二等座 100.00 —` */
const INDEX_CODE = /^(\d{1,2})\s*[-－–—]\s*(\d{1,2})\s+(.+)$/;
/** 金额列：千分位 + 两位小数 */
const MONEY_TOKEN = /^\d[\d,]*\.\d{2}$/;
/** 索引里的组号与模板编号分组一致：1 交通、2 市内、3 住宿、4 餐费、5 其他 */
const INDEX_GROUP_KEYS = { 1: 'intercity', 2: 'local', 3: 'hotel', 4: 'meal', 5: 'other' };

/** 把一行索引拆成结构化字段；不是索引行就返回 null */
export function parseIndexRow(line) {
  const match = String(line || '').trim().match(INDEX_CODE);
  if (!match) { return null; }

  const tokens = match[3].split(/\s+/).filter(Boolean);
  // 金额列从右往左找，附件列在金额右边（「—」「水单」「行程单」等）
  let amountIndex = -1;
  for (let i = tokens.length - 1; i >= 2; i -= 1) {
    if (MONEY_TOKEN.test(tokens[i])) { amountIndex = i; break; }
  }
  if (amountIndex < 3) { return null; }

  const categoryLabel = tokens[0];
  const dateText = tokens[1];
  if (!/^\d{1,2}-\d{1,2}/.test(dateText)) { return null; }

  const amount = Number(tokens[amountIndex].replace(/,/g, ''));
  if (!Number.isFinite(amount) || amount <= 0) { return null; }

  return {
    code: `${Number(match[1])}-${Number(match[2])}`,
    groupNo: Number(match[1]),
    groupKey: INDEX_GROUP_KEYS[Number(match[1])] || 'other',
    categoryLabel,
    dateText,
    content: tokens.slice(2, amountIndex).join(' '),
    amount,
    attachment: tokens.slice(amountIndex + 1).join(' '),
  };
}

/** 从若干页文本里收集索引行：从「票据明细与编号索引」之后开始，遇到非索引行即结束 */
export function parseIndexRows(pages) {
  const rows = [];
  let started = false;
  for (const lines of pages || []) {
    for (const line of lines || []) {
      const text = String(line || '').trim();
      if (!text) { continue; }
      if (!started) {
        if (INDEX_HEADER.test(text)) { started = true; }
        continue;
      }
      if (/^编号\s+类别/.test(text)) { continue; }
      const row = parseIndexRow(text);
      if (!row) {
        // 索引表结束后这一页剩下的都是别的栏目，停止
        if (rows.length > 0) { return rows; }
        continue;
      }
      rows.push(row);
    }
  }
  return rows;
}

/** 站名归一化：「北京南站」→「北京」，用于比对索引里的「北京→上海」 */
function normalizePlace(name) {
  return String(name || '')
    .replace(/\s/g, '')
    .replace(/站$/, '')
    .replace(/[东南西北]$/, '');
}

function placeMatches(a, b) {
  const left = normalizePlace(a);
  const right = normalizePlace(b);
  if (!left || !right) { return false; }
  return left === right || left.includes(right) || right.includes(left);
}

/** 从索引内容里取「出发地→到达地」，取不到返回 null */
function routeFromContent(content) {
  const token = String(content || '')
    .split(/\s+/)
    .find((part) => /[→]|->|—>/.test(part) && !MONEY_TOKEN.test(part));
  if (!token) { return null; }
  const parts = token.split(/→|->|—>/).map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) { return null; }
  return { from: parts[0], to: parts[parts.length - 1] };
}

/** 索引日期（01-05 / 01-05~01-06）与发票日期的天数差，取不到返回 null */
function indexDateGap(dateText, invoice) {
  const match = String(dateText || '').match(/(\d{1,2})-(\d{1,2})/);
  const iso = invoice.invoiceDate || invoice.stayFrom || invoice.stayTo;
  if (!match || !iso) { return null; }
  const base = new Date(String(iso).slice(0, 10));
  if (Number.isNaN(base.getTime())) { return null; }
  const sameYear = new Date(base.getFullYear(), Number(match[1]) - 1, Number(match[2]));
  const baseDay = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  return Math.abs(Math.round((sameYear - baseDay) / 86400000));
}

/**
 * 索引行与一张发票的匹配得分；返回 null 表示明确不是同一张。
 *
 * 金额是硬门槛：首页金额与票面金额同为财务口径，通常分毫不差。
 * 但如果首页是上一版做的、个别行金额有微调（本单打车费差 2.54），
 * 放宽到 5 元以内仍可配对，靠日期与文字确认。
 * 组别（交通/打车/住宿/餐费）不同直接判否，避免跨类误配。
 */
export function scoreIndexRow(row, invoice) {
  if (groupKeyOf(invoice) !== row.groupKey) { return null; }

  const amount = Number(invoice.amount || 0);
  const diff = Math.abs(amount - row.amount);
  if (diff > Math.max(5, row.amount * 0.05)) { return null; }
  let score = diff < 0.02 ? 100 : (diff <= 5 ? 25 : 5);

  // 日期：首页记的是发生日，票面记的是开票日，通常差几天，只作辅助
  const gap = indexDateGap(row.dateText, invoice);
  if (gap === 0) { score += 10; }
  else if (gap !== null && gap <= 3) { score += 6; }
  else if (gap !== null && gap <= 10) { score += 2; }

  // 站名方向：同向加分，反向扣分（377 元的两张高铁票就靠这个区分）
  const route = routeFromContent(row.content);
  if (route && invoice.routeFrom && invoice.routeTo) {
    const sameDirection = placeMatches(route.from, invoice.routeFrom)
      && placeMatches(route.to, invoice.routeTo);
    const reversed = placeMatches(route.from, invoice.routeTo)
      && placeMatches(route.to, invoice.routeFrom);
    if (sameDirection) { score += 60; }
    else if (reversed) { score -= 40; }
    else if (placeMatches(route.from, invoice.routeFrom) || placeMatches(route.to, invoice.routeTo)) { score += 8; }
  }

  // 酒店名、商户名、票面文字：命中越多越可信
  const haystack = [
    invoice.seller, invoice.itemName, invoice.fileName,
    invoice.routeFrom, invoice.routeTo,
  ].join(' ').replace(/\s/g, '');
  let hits = 0;
  for (const token of String(row.content || '').split(/\s+/)) {
    if (token.length < 2 || /^\d+晚$/.test(token) || token === route?.from || token === route?.to) { continue; }
    if (haystack.includes(token.replace(/\s/g, ''))) { hits += 1; }
  }
  score += Math.min(hits * 12, 30);

  return score;
}

/**
 * 按首页索引给发票排序。
 *
 * 用得分从高到低贪心配对：每行索引最多认领一张票，每张票最多被一行认领。
 * 得分 <= 0 说明只是金额凑巧接近、没有其他证据，宁可留空交人工确认。
 *
 * @returns {{ ordered: object[], missing: object[], extra: object[] }}
 *   ordered 索引顺序在前、未出现在索引中的票按编号追加在后
 *   missing 索引里有、系统里没找到对应发票的行
 *   extra  系统里有、索引里没有的发票
 */
export function orderBillsByIndex(bills, rows) {
  const candidates = [];
  for (const row of rows) {
    for (const invoice of bills) {
      const score = scoreIndexRow(row, invoice);
      if (score === null || score <= 0) { continue; }
      candidates.push({ row, invoice, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.row.code.localeCompare(b.row.code));

  const usedRows = new Set();
  const usedInvoices = new Set();
  const byRowCode = new Map();
  for (const item of candidates) {
    if (usedRows.has(item.row.code) || usedInvoices.has(item.invoice.id)) { continue; }
    usedRows.add(item.row.code);
    usedInvoices.add(item.invoice.id);
    byRowCode.set(item.row.code, item.invoice);
  }

  // 严格按索引表从上到下的顺序输出，而不是按得分顺序
  const ordered = [];
  const assignment = [];
  for (const row of rows) {
    const invoice = byRowCode.get(row.code);
    if (!invoice) { continue; }
    ordered.push(invoice);
    assignment.push({ row, invoice });
  }

  const missing = rows.filter((row) => !usedRows.has(row.code));
  const extra = bills.filter((invoice) => !usedInvoices.has(invoice.id));
  return { ordered: [...ordered, ...extra], assignment, missing, extra };
}

// ---------------------------------------------------------------
// 《费用报销单据首页》：按当次费用类别动态排版
// ---------------------------------------------------------------

/** 费用类别口径：打车虽是交通的子类，但报销单里单列一节，这里也拆开 */
const TYPE_ORDER = [
  { key: 'transport', label: '交通' },
  { key: 'taxi', label: '打车' },
  { key: 'hotel', label: '住宿' },
  { key: 'meal', label: '餐饮' },
  { key: 'other', label: '其他' },
];

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const PAGE_MARGIN = 40;
const CONTENT_W = PAGE_W - PAGE_MARGIN * 2;
/**
 * 版式基准：疏朗优先。
 * 首页现在只有「抬头 + 两张表」三段，没有大写金额、备注、签字栏这些尾块，
 * 省下来的纵向空间全部让给行距——行高 20pt 对 9pt 字号是 2.2 倍行距，
 * 打印出来文字上下都有呼吸空间，不会压到表格线。
 * 21 张票以内仍能收在一页（再多就续页，续页重复表头）。
 */
const ROW_H = 20;
const HEAD_H = 22;
const CELL_FONT = 9;
const INK = '#1f2937';
const MUTED = '#6b7280';
const RULE = '#cbd5e1';
const HEAD_FILL = '#f1f5f9';

/** 哪一类费用；未知类别一律落到「其他」，新类别加进 TYPE_ORDER 即可自动生效 */
export function expenseTypeKey(invoice) {
  if (invoice.category === 'transport') {
    return invoice.subCategory === 'taxi' ? 'taxi' : 'transport';
  }
  if (invoice.category === 'hotel' || invoice.category === 'meal') { return invoice.category; }
  return 'other';
}

/** 金额转「分」后求和，整数运算，避免浮点误差让首页合计与明细差一分钱 */
function toCents(value) {
  return Math.round(Number(value || 0) * 100);
}

function moneyText(cents) {
  return (cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * 人民币大写换算。
 *
 * 首页已经不印「合计人民币（大写）」了（合计数字在两张表的末行），
 * 这个函数保留是为了别处按需复用（审批摘要、邮件正文这类正文场景），
 * 换算逻辑单测过的边界：10005 → 壹万零伍元整、0.05 → 零元零伍分。
 */
export function rmbUpper(value) {
  const total = toCents(value);
  if (total === 0) { return '零元整'; }
  const D = '零壹贰叁肆伍陆柒捌玖';
  const U = ['拾', '佰', '仟'];
  const SECTION = ['', '万', '亿', '万亿'];
  const yuan = Math.floor(total / 100);
  const jiao = Math.floor((total % 100) / 10);
  const fen = total % 10;

  let text = '';
  if (yuan > 0) {
    const digits = String(yuan).split('').map(Number);
    let out = '';
    let pendingZero = false;
    for (let i = 0; i < digits.length; i += 1) {
      const digit = digits[i];
      const pos = digits.length - 1 - i;
      if (digit === 0) {
        if (out) { pendingZero = true; }
      } else {
        if (pendingZero) { out += '零'; pendingZero = false; }
        out += D[digit] + (pos % 4 === 0 ? '' : U[(pos % 4) - 1]);
      }
      if (pos % 4 === 0 && pos > 0) {
        const section = digits.slice(Math.max(0, i - 3), i + 1);
        if (section.some((item) => item !== 0)) { out += SECTION[pos / 4]; }
        pendingZero = false;
      }
    }
    text += `${out}元`;
  } else {
    text += '零元';
  }

  if (jiao === 0 && fen === 0) { return `${text}整`; }
  if (jiao === 0) { return `${text}零${D[fen]}分`; }
  if (fen === 0) { return `${text}${D[jiao]}角整`; }
  return `${text}${D[jiao]}角${D[fen]}分`;
}

/** 按实际票据汇总各类别：只保留本次出现的类别，空类别不占行 */
export function buildTypeStats(bills) {
  const types = TYPE_ORDER.map((type) => {
    const list = bills.filter((invoice) => expenseTypeKey(invoice) === type.key);
    return {
      ...type,
      count: list.length,
      cents: list.reduce((sum, invoice) => sum + toCents(invoice.amount), 0),
    };
  }).filter((type) => type.count > 0);
  const totalCents = bills.reduce((sum, invoice) => sum + toCents(invoice.amount), 0);
  return { types, totalCents };
}

/** 文字超宽就截断加省略号，表格行一律单行，不会把表格撑变形 */
function fitText(doc, text, maxWidth) {
  const raw = String(text || '');
  if (!raw || doc.widthOfString(raw) <= maxWidth) { return raw; }
  let out = raw;
  while (out.length > 1 && doc.widthOfString(`${out}…`) > maxWidth) { out = out.slice(0, -1); }
  return `${out}…`;
}

/** 行程段统一成 `[{ from, to }]`，两端都空的丢掉 */
function cleanLegs(legs) {
  if (!Array.isArray(legs)) { return []; }
  return legs
    .map((leg) => ({ from: String(leg?.from || '').trim(), to: String(leg?.to || '').trim() }))
    .filter((leg) => leg.from || leg.to);
}

/**
 * 打车票的行程段：发票自己抽到的优先，其次找它挂着的行程单，最后退回老字段。
 *
 * 打车发票票面本来就印「出发地/到达地」，多数情况下第一路就命中；
 * 行程单是补充——有些平台发票只写城市，起终点只有行程明细里才有。
 */
function collectTaxiLegs(invoice, attachments) {
  const own = cleanLegs(invoice.tripLegs);
  // 多段只能来自 tripLegs（route_from/route_to 只放得下一段），先认它
  if (own.length > 1) { return own; }
  // 单段以 route_from/route_to 为准：这两个字段可经改单接口人工修正，
  // 人改过就该盖过解析结果
  if (invoice.routeFrom || invoice.routeTo) {
    return [{ from: invoice.routeFrom, to: invoice.routeTo }];
  }
  if (own.length === 1) { return own; }
  const attached = (attachments || []).flatMap((item) => cleanLegs(item.tripLegs));
  if (attached.length > 0) { return attached; }
  // 老数据没有 tripLegs，只有单段的 route_from/route_to
  return (attachments || [])
    .filter((item) => item.routeFrom || item.routeTo)
    .map((item) => ({ from: item.routeFrom, to: item.routeTo }));
}

/** 摘要里单个地名的长度上限（字）：两段加连字符不超过 25 字，正好落在摘要列内 */
const PLACE_MAX = 12;

/**
 * 地名收短：先去掉括号里的补充说明（门店/园区名），仍然过长才截断。
 *
 * 为什么要收：摘要列宽固定，打车起终点动辄 40 字，不收就会把终点整段挤掉——
 * 只看到「起点…」比看到「起点-终点」更没有用。
 */
function shortPlace(text) {
  const raw = String(text || '').replace(/[（(][^）)]*[）)]/g, '').trim();
  if (!raw) { return ''; }
  if (raw.length <= PLACE_MAX) { return raw; }
  return `${raw.slice(0, PLACE_MAX - 1)}…`;
}

/** 单段写「起点-终点」；缺一端时保留连字符，让财务一眼看出是哪一侧没识别到 */
function legText(leg) {
  return `${shortPlace(leg.from) || '未识别'}-${shortPlace(leg.to) || '未识别'}`;
}

/**
 * 打车摘要：直接写本次行程的「起点-终点」，不再沿用「平台名 + 项目名」那套。
 *
 * 覆盖场景：
 *   · 单段（绝大多数打车票）        → 起点-终点
 *   · 多段（一张票含多笔行程）      → 起点-终点；起点-终点（最多 3 段，再多写「等 N 段」）
 *   · 往返是两个方向的两张票        → 各自按自己的段写，不存在合并
 *   · 缺一端                        → 起点-未识别 / 未识别-终点
 *   · 两端都缺（扫描件、无文字层）  → 退回平台/项目名，首页不留空
 */
export function taxiDigest(invoice, attachments) {
  // 打包件（票据原件合并）里塞着整批票据的全部行程，直接拼 8 段毫无意义，
  // 摘要退回平台名；这类文件在装订时也只保留它自己那一页
  if (BUNDLE_FILE_NAME.test(invoice.fileName || '')) {
    return invoice.seller || invoice.itemName || '';
  }
  const legs = collectTaxiLegs(invoice, attachments);
  if (legs.length === 0) { return invoice.seller || invoice.itemName || ''; }
  const texts = legs.map(legText);
  if (texts.length <= 3) { return texts.join('；'); }
  return `${texts.slice(0, 2).join('；')}；等 ${texts.length} 段`;
}

/** 明细行的「摘要」：按类别给最有用的一条信息，而不是罗列全部字段 */
export function billDigest(invoice, attachments) {
  const key = expenseTypeKey(invoice);
  const route = invoice.routeFrom && invoice.routeTo ? `${invoice.routeFrom}→${invoice.routeTo}` : '';
  const seller = invoice.seller || '';
  const item = invoice.itemName || '';
  if (key === 'taxi') { return taxiDigest(invoice, attachments); }
  if (key === 'transport') { return [route, item || seller].filter(Boolean).join(' '); }
  if (key === 'hotel') {
    const nights = invoice.nights ? `${invoice.nights}晚` : '';
    return [seller || item, nights].filter(Boolean).join(' ');
  }
  return seller || item;
}

/** 日期只留 MM-DD，首页上够用且省宽度 */
function shortDate(invoice) {
  const iso = String(invoice.invoiceDate || invoice.stayFrom || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.slice(5) : '/';
}

/** 一张票据后面的附件标注：水单、行程单都可能有多张 */
function attachmentLabel(items) {
  if (!items || items.length === 0) { return '—'; }
  const parts = [];
  if (items.some((item) => item.docKind === 'folio')) { parts.push('水单'); }
  if (items.some((item) => item.docKind === 'itinerary')) { parts.push('行程单'); }
  return parts.join('·') || '附件';
}

/**
 * 渲染《费用报销单据首页》。
 *
 * 结构（全部随当次数据变化，就这三块）：
 *   抬头六格（申请人/部门/OA 编号 + 期间/张数/制表日期）
 *   一、费用分类统计   本次 N 类，逐类张数、小计、占比，末行合计
 *   二、票据明细与编号索引 按实际装订顺序，序号即页序
 *
 * 三块之后直接结束：不写「合计人民币（大写）」（合计已在两张表的末行）、
 * 不写「备注」（异常改在导出的对话回复里讲）、也不留签字栏
 * （签字走 OA 电子审批，纸上格子永远空着）。
 *
 * @returns {Promise<{ buffer: Buffer, pageCount: number }>}
 */
export async function renderSummaryPage({
  header, title, bills, types, totalCents, attachmentsByParent, generatedAt,
}) {
  const doc = new PDFDocument({
    autoFirstPage: false,
    size: [PAGE_W, PAGE_H],
    margins: { top: PAGE_MARGIN, bottom: PAGE_MARGIN, left: PAGE_MARGIN, right: PAGE_MARGIN },
    info: { Title: '费用报销单据首页' },
  });
  doc.registerFont('sc', CJK_FONT_PATH);
  doc.registerFont('scb', CJK_FONT_BOLD_PATH);

  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  let pageCount = 0;
  let y = 0;
  const bottom = PAGE_H - PAGE_MARGIN;

  /** 换页并把游标放到顶部 */
  const newPage = () => {
    doc.addPage({ size: [PAGE_W, PAGE_H] });
    pageCount += 1;
    y = PAGE_MARGIN;
  };

  /** 标题、抬头这些只在首页出现；续页只补一行「续页」提示 */
  const titleBlock = () => {
    doc.font('scb').fontSize(22).fillColor(INK);
    const heading = '费用报销单据首页';
    doc.text(heading, PAGE_MARGIN + (CONTENT_W - doc.widthOfString(heading)) / 2, y, { lineBreak: false });
    y += 28;

    const subtitle = [
      String(title || '').trim(),
      `${types.length} 类费用`,
      `${bills.length} 张票据`,
    ].filter(Boolean).join(' · ');
    doc.font('sc').fontSize(9).fillColor(MUTED);
    doc.text(subtitle, PAGE_MARGIN + (CONTENT_W - doc.widthOfString(subtitle)) / 2, y, { lineBreak: false });
    y += 14;
    doc.moveTo(PAGE_MARGIN, y).lineTo(PAGE_W - PAGE_MARGIN, y).lineWidth(1).strokeColor(INK).stroke();
    y += 12;
  };

  /** 续页页眉：不重复抬头，只标明这是同一份文件的第几页 */
  const continueBlock = () => {
    doc.font('scb').fontSize(10).fillColor(INK);
    doc.text('费用报销单据首页（续）', PAGE_MARGIN, y, { lineBreak: false });
    doc.font('sc').fontSize(9).fillColor(MUTED);
    doc.text(`第 ${pageCount} 页`, PAGE_W - PAGE_MARGIN - 40, y + 1, { lineBreak: false });
    y += 18;
  };

  /** 抬头四栏：两行三列，值来自会话表头，随单变化 */
  const headerBlock = () => {
    const stats = [
      ['申请人', header.applicantName || '—'],
      ['报销部门', header.department || '—'],
      ['OA 流程编号', header.oaNo || '—'],
      ['费用期间', periodText(bills)],
      ['票据张数', `${bills.length} 张`],
      ['制表日期', generatedAt],
    ];
    const cellW = CONTENT_W / 3;
    const cellH = 27;
    stats.forEach(([label, value], index) => {
      const x = PAGE_MARGIN + (index % 3) * cellW;
      const rowY = y + Math.floor(index / 3) * cellH;
      doc.rect(x, rowY, cellW, cellH).lineWidth(0.6).strokeColor(RULE).stroke();
      doc.font('sc').fontSize(8).fillColor(MUTED);
      doc.text(label, x + 8, rowY + 5, { lineBreak: false });
      doc.font('sc').fontSize(10).fillColor(INK);
      doc.text(fitText(doc, value, cellW - 16), x + 8, rowY + 14, { lineBreak: false });
    });
    y += cellH * 2 + 16;
  };

  /** 小节标题 */
  const sectionTitle = (text) => {
    doc.font('scb').fontSize(11).fillColor(INK);
    doc.text(text, PAGE_MARGIN, y, { lineBreak: false });
    y += 14;
    doc.moveTo(PAGE_MARGIN, y).lineTo(PAGE_W - PAGE_MARGIN, y).lineWidth(0.8).strokeColor(INK).stroke();
    y += 5;
  };

  /**
   * 表格：列宽固定、行高固定，超页自动换页并把表头补在续页上。
   * 列定义 { w, label, align }
   */
  const table = (columns, rows, { foot = null } = {}) => {
    const width = columns.reduce((sum, column) => sum + column.w, 0);
    const x0 = PAGE_MARGIN + (CONTENT_W - width) / 2;
    let headerColumns = columns;

    const drawRow = (cells, { bold = false, fill = null, height = ROW_H } = {}) => {
      if (y + height > bottom) {
        newPage();
        continueBlock();
        drawRow(headerColumns.map((column) => column.label), { bold: true, fill: HEAD_FILL, height: HEAD_H });
      }
      if (fill) { doc.save().rect(x0, y, width, height).fill(fill).restore(); }
      let x = x0;
      cells.forEach((cell, index) => {
        const column = headerColumns[index];
        doc.font(bold ? 'scb' : 'sc').fontSize(CELL_FONT).fillColor(INK);
        // 左右各留 8pt 内边距：文字不贴竖线，打印和缩略图里都能一眼分清格子边界
        const pad = 8;
        const text = fitText(doc, cell, column.w - pad * 2);
        const textW = doc.widthOfString(text);
        const textX = column.align === 'right'
          ? x + column.w - pad - textW
          : (column.align === 'center' ? x + (column.w - textW) / 2 : x + pad);
        doc.text(text, textX, y + (height - CELL_FONT * 1.15) / 2 + 1, { lineBreak: false });
        x += column.w;
      });
      // 边框：横线逐行画，竖线按列画，浅灰实线适合打印
      doc.moveTo(x0, y + height).lineTo(x0 + width, y + height).lineWidth(0.5).strokeColor(RULE).stroke();
      let vx = x0;
      for (const column of headerColumns) {
        doc.moveTo(vx, y).lineTo(vx, y + height).lineWidth(0.5).strokeColor(RULE).stroke();
        vx += column.w;
      }
      doc.moveTo(x0 + width, y).lineTo(x0 + width, y + height).lineWidth(0.5).strokeColor(RULE).stroke();
      y += height;
    };

    drawRow(columns.map((column) => column.label), { bold: true, fill: HEAD_FILL, height: HEAD_H });
    for (const row of rows) { drawRow(row); }
    if (foot) { drawRow(foot, { bold: true, fill: HEAD_FILL }); }
    y += 12;
  };

  newPage();
  titleBlock();
  headerBlock();

  // 一、费用分类统计：类别集合来自本次票据，只有实际发生的才成行
  sectionTitle(`一、费用分类统计（共 ${types.length} 类）`);
  const statColumns = [
    { w: 44, label: '序号', align: 'center' },
    { w: 156, label: '费用类别', align: 'left' },
    { w: 64, label: '张数', align: 'center' },
    { w: 128, label: '金额（元）', align: 'right' },
    { w: 123, label: '占比', align: 'right' },
  ];
  const statRows = types.map((type, index) => {
    const ratio = totalCents > 0 ? (type.cents / totalCents) * 100 : 0;
    return [
      String(index + 1).padStart(2, '0'),
      type.label,
      String(type.count),
      moneyText(type.cents),
      `${ratio.toFixed(1)}%`,
    ];
  });
  table(statColumns, statRows, {
    foot: ['', '合计', String(bills.length), moneyText(totalCents), '100.0%'],
  });

  // 二、票据明细与编号索引：序号就是装订顺序，跟着实际票据走
  sectionTitle(`二、票据明细与编号索引（共 ${bills.length} 项）`);
  const detailColumns = [
    { w: 34, label: '序号', align: 'center' },
    { w: 42, label: '类别', align: 'center' },
    { w: 46, label: '日期', align: 'center' },
    // 摘要列加宽：打车要放「起点-终点」两段地名，窄了终点会被截掉
    { w: 256, label: '摘要', align: 'left' },
    { w: 70, label: '金额（元）', align: 'right' },
    { w: 67, label: '附件', align: 'center' },
  ];
  const labelOf = new Map(types.map((type) => [type.key, type.label]));
  const detailRows = bills.map((invoice, index) => [
    String(index + 1),
    labelOf.get(expenseTypeKey(invoice)) || '其他',
    shortDate(invoice),
    // 打车票要用它挂着的行程单补起终点，所以附件一起传进去
    billDigest(invoice, attachmentsByParent.get(invoice.id)) || invoice.fileName || '—',
    moneyText(toCents(invoice.amount)),
    attachmentLabel(attachmentsByParent.get(invoice.id)),
  ]);
  table(detailColumns, detailRows, {
    foot: ['', '合计', '', `${bills.length} 张票据`, moneyText(totalCents), ''],
  });

  // 明细表到此为止，后面不再有任何收尾区块。
  //
  // 为什么没有「合计人民币（大写）」：统计表末行和明细表末行都已经有合计金额，
  // 再抄一遍大写只是重复；财务核账看的是那两行小写数字。
  // 为什么没有「三、备注」：异常（金额未识别、识别存疑、附件未配对、文件未装订）
  // 都在导出的对话回复里逐条说明，首页不夹带系统自己的提示。
  // 为什么没有签字栏：签字走 OA 电子审批，纸上这三格永远空着，
  // 留着只是白占版面；删掉整块，不留占位框、不留空白带，表格结束即正文结束。

  doc.end();
  return { buffer: await done, pageCount };
}

/** 制表日期按本地时区取，凌晨导出不会变成前一天 */
function todayText() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** 费用期间：取本次票据里最早到最晚的发生日，首页抬头用 */
function periodText(bills) {
  const dates = bills
    .map((invoice) => String(invoice.invoiceDate || invoice.stayFrom || '').slice(0, 10))
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
    .sort();
  if (dates.length === 0) { return '—'; }
  const first = dates[0];
  const last = dates[dates.length - 1];
  return first === last ? first : `${first} 至 ${last}`;
}

/**
 * 生成最终文件：动态首页 + 按索引顺序拼接原件。
 *
 * @param {object} options
 * @param {object[]} options.invoices 会话内的全部文档（含水单/行程单附件）
 * @param {Map<number, Buffer>} options.invoiceBinaries 原件二进制
 * @param {object} options.header 单据抬头 { applicantName, department, oaNo }
 * @param {string} options.title 会话标题，作为首页副标题
 * @returns {Promise<{ buffer: Buffer, pageCount: number, summaryPageCount: number, unmerged: string[] }>}
 */
export async function buildReimbursementPackage({
  invoices, invoiceBinaries, header = {}, title = '',
}) {
  // 水单、行程单是发票的附件：不占编号，紧跟在宿主发票后面一起装订
  const isAttachment = (invoice) => invoice.docKind === 'folio' || invoice.docKind === 'itinerary';
  const bills = invoices.filter((invoice) => !isAttachment(invoice));
  const attachments = invoices.filter((invoice) => isAttachment(invoice));
  const codeMap = assignCodes(bills);

  // 先预载全部原件：加载失败的记进 unmerged，由调用方提示，不影响其余票据成册
  const sources = new Map();
  const unmerged = [];
  /** Word 水单能被转成 PDF 的单独记一份，回复里说明「已转换」而不是「已合并」 */
  const converted = [];
  for (const invoice of invoices) {
    const binary = invoiceBinaries.get(invoice.id);
    if (!binary) {
      unmerged.push(invoice.fileName);
      continue;
    }
    try {
      sources.set(invoice.id, await PDFLib.load(binary, { ignoreEncryption: true }));
      continue;
    } catch {
      // 不是 PDF（酒店常把结账单存成 Word），先转一版再装订
    }
    if (/\.docx$/i.test(invoice.fileName)) {
      try {
        const pdf = await convertDocxToPdf(binary, { fileName: invoice.fileName });
        sources.set(invoice.id, await PDFLib.load(pdf, { ignoreEncryption: true }));
        converted.push(invoice.fileName);
        continue;
      } catch {
        // 转换失败按未合并处理，回复里会点名
      }
    }
    unmerged.push(invoice.fileName);
  }

  const merged = await PDFLib.create();

  const attachmentsByParent = new Map();
  for (const attachment of attachments) {
    if (!attachment.parentId) { continue; }
    if (!attachmentsByParent.has(attachment.parentId)) { attachmentsByParent.set(attachment.parentId, []); }
    attachmentsByParent.get(attachment.parentId).push(attachment);
  }

  /** 原样拷贝页面；indices 为 null 时拷全部（可跳过 skipIndex） */
  const appendPages = async (invoice, skipIndex = -1, indices = null) => {
    const source = sources.get(invoice.id);
    if (!source) { return; }
    const list = indices ?? source.getPageIndices().filter((index) => index !== skipIndex);
    if (list.length === 0) { return; }
    const copied = await merged.copyPages(source, list);
    for (const page of copied) { merged.addPage(page); }
  };

  /**
   * 分析打包件：找出旧版《费用报销单据首页》的页号与「它自己那张票」的页号。
   *
   * 用户上传的「票据原件合并」= 旧首页 + 全部票据的副本。这些副本各有独立文件，
   * 整包拼进成册文件会让 18 张票各出现两次（财务会当成重复报销）。
   * 所以只保留含该包自身发票号的那一页，旧首页与其余副本统统丢弃
   * （新首页由系统按本次类别重新生成，旧页留着只会两页打架）。
   * 若定位不到自身发票号（比如没号码），则退回「整包保留但跳过旧首页」，宁可多余也不丢票。
   */
  const analyzeBundle = async (invoice) => {
    if (!BUNDLE_FILE_NAME.test(invoice.fileName)) { return null; }
    const source = sources.get(invoice.id);
    const binary = invoiceBinaries.get(invoice.id);
    if (!source || !binary || source.getPageCount() < 3) { return null; }
    try {
      const { pages } = await extractPdfText(binary);
      const summaryIndex = pages.findIndex((lines) => lines.some((line) => SUMMARY_TITLE.test(line)));
      if (summaryIndex < 0) { return null; }

      const ownNo = String(invoice.invoiceNo || '');
      const ownIndex = ownNo
        ? pages.findIndex((lines, index) => index !== summaryIndex && lines.join('').includes(ownNo))
        : -1;

      return {
        summaryIndex,
        // 只留自身那张票；定位不到时保留整包、但排除旧首页
        keep: ownIndex >= 0
          ? [ownIndex]
          : source.getPageIndices().filter((index) => index !== summaryIndex),
        // 旧首页的「票据明细与编号索引」——原件装订顺序的依据
        indexRows: parseIndexRows(pages),
      };
    } catch (error) {
      // 解析失败只是拿不到旧索引，装订仍按编号走；记一笔便于排查是哪份包出问题
      console.error('[summary] 打包件解析失败：', invoice.fileName, error?.message || error);
      return null;
    }
  };

  const bundlePlans = new Map();
  let indexOwner = null;
  for (const invoice of sortByCode(bills, codeMap)) {
    const plan = await analyzeBundle(invoice);
    if (!plan) { continue; }
    bundlePlans.set(invoice.id, plan);
    // 索引只取一份：多份打包件都带旧首页时，以排在最前面的那张为准
    if (!indexOwner) { indexOwner = invoice; }
  }

  // 排序依据：旧首页索引优先；没有索引表时退回模板编号顺序
  const codeOrdered = sortByCode(bills, codeMap);
  const indexRows = indexOwner ? (bundlePlans.get(indexOwner.id)?.indexRows || []) : [];
  const indexResult = indexRows.length > 0 ? orderBillsByIndex(codeOrdered, indexRows) : null;
  const orderedBills = indexResult ? indexResult.ordered : codeOrdered;

  // 首页按本次实际发生的费用类别现生成，不套模板、不回填旧值
  const { types, totalCents } = buildTypeStats(orderedBills);
  let summaryPageCount = 0;
  // 全是附件、一张发票都没有时不出首页：没有可统计的金额，出了也是空表
  if (orderedBills.length > 0) {
    const summaryPdf = await renderSummaryPage({
      header,
      title,
      bills: orderedBills,
      types,
      totalCents,
      attachmentsByParent,
      generatedAt: todayText(),
    });
    const summarySource = await PDFLib.load(summaryPdf.buffer, { ignoreEncryption: true });
    const summaryPages = await merged.copyPages(summarySource, summarySource.getPageIndices());
    for (const page of summaryPages) { merged.addPage(page); }
    summaryPageCount = summaryPdf.pageCount;
  }

  for (const invoice of orderedBills) {
    const plan = bundlePlans.get(invoice.id);
    if (plan) {
      await appendPages(invoice, -1, plan.keep);
    } else {
      await appendPages(invoice);
    }
    for (const attachment of attachmentsByParent.get(invoice.id) || []) {
      await appendPages(attachment);
    }
  }

  // 没配上宿主发票的水单/行程单放在最后，便于人工归位
  for (const attachment of attachments.filter((item) => !item.parentId)) {
    await appendPages(attachment);
  }

  const bytes = await merged.save();
  return {
    buffer: Buffer.from(bytes),
    pageCount: merged.getPageCount(),
    /** 系统生成的首页页数（票据多时会续页，0 表示没有发票可统计） */
    summaryPageCount,
    /** 首页实际汇总出的费用类别，回复里据此说明统计口径 */
    types: types.map((type) => ({ key: type.key, label: type.label, count: type.count, amount: (type.cents / 100).toFixed(2) })),
    /** 真正合并进文件的附件张数（含 Word 转换件） */
    attachmentsMerged: attachments.filter((item) => sources.has(item.id)).length,
    /** 由 Word 就地转换成 PDF 的水单/行程单 */
    converted,
    unmerged,
    /**
     * 索引核对结果：total 索引项数、matched 已配对、missing 索引有但系统无、
     * extra 系统有但索引未列。
     * null 表示旧首页没有索引表，退回编号排序。
     */
    index: indexResult ? {
      total: indexRows.length,
      invoiceCount: bills.length,
      matched: indexRows.length - indexResult.missing.length,
      missing: indexResult.missing.map((row) => ({
        code: row.code,
        dateText: row.dateText,
        content: row.content,
        amount: row.amount,
      })),
      extra: indexResult.extra.map((invoice) => ({
        code: codeMap.get(invoice.id) || '',
        fileName: invoice.fileName,
        amount: Number(invoice.amount || 0),
      })),
    } : null,
  };
}

export function buildPackageFilename(ownerName, oaNo, dateText) {
  const who = String(ownerName || '报销').replace(/[\\/:*?"<>|\s]/g, '');
  const oa = String(oaNo || '').replace(/[\\/:*?"<>|\s]/g, '');
  const when = String(dateText || new Date().toISOString().slice(0, 10)).replace(/-/g, '');
  return oa ? `${who}-${oa}-费用报销-${when}.pdf` : `${who}-费用报销-${when}.pdf`;
}
