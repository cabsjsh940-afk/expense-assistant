/**
 * 对话指令理解与回复生成（离线，无大模型）
 *
 * 设计原则：
 * 1. 先定意图（改 / 删 / 确认 / 查询 / 帮助），再定位目标（第几张、哪一类、哪个商家），
 *    最后抽取值（类别、归属、金额、日期、备注）——任何一步拿不准都回问，不猜着改；
 * 2. 数字抽取前先剔除日期与金额，否则「2 号改成 128.50」里的 128 会被当成序号；
 * 3. 回复文案带上真实的张数与金额，让用户能从对话里直接核对结果。
 */
import { CATEGORY_LABELS, SUB_CATEGORY_LABELS } from './invoiceParse.js';

const CN_DIGITS = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

const CATEGORY_WORDS = [
  { category: 'meal', subCategory: 'meal', words: ['餐饮', '吃饭', '餐费', '外卖', '工作餐', '招待'] },
  { category: 'hotel', subCategory: 'hotel', words: ['住宿', '酒店', '房费', '客房', '宾馆'] },
  { category: 'transport', subCategory: '', words: ['交通', '打车', '车费', '机票', '火车', '差旅'] },
  { category: 'other', subCategory: 'other', words: ['其他', '其它', '杂费'] },
];

const TRANSPORT_SUB_WORDS = [
  { sub: 'flight', words: ['机票', '飞机', '航空'] },
  { sub: 'train', words: ['火车', '高铁', '动车', '铁路'] },
  { sub: 'taxi', words: ['打车', '出租', '滴滴', '市内'] },
  { sub: 'ship', words: ['轮船', '船票'] },
];

const BRAND_WORDS = [
  '饿了么', '美团', '滴滴', '如家', '汉庭', '亚朵', '全季', '华住', '锦江', '维也纳',
  '东航', '国航', '南航', '海航', '川航', '铁路', '12306', '强生', '大众', '曹操', 'T3',
];

/** 全角数字/标点归一，避免用户输入法造成的匹配失败 */
function normalize(text) {
  return String(text || '')
    .replace(/[\uFF10-\uFF19]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xFEE0))
    .replace(/[\uFF01-\uFF5E]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xFEE0))
    .replace(/\u3000/g, ' ')
    .trim();
}

function toNumber(token) {
  if (/^\d+$/.test(token)) { return Number(token); }
  if (token.length === 1 && token in CN_DIGITS) { return CN_DIGITS[token]; }
  if (token === '十') { return 10; }
  return null;
}

/** 剔除日期、金额等噪声，只留下可能是序号的数字 */
function stripNoise(text) {
  return text
    .replace(/\d{4}\s*[-/年.]\s*\d{1,2}\s*[-/月.]\s*\d{1,2}\s*日?/g, ' ')
    .replace(/\d{1,2}\s*月\s*\d{1,2}\s*日/g, ' ')
    .replace(/[¥￥]\s*\d+(?:\.\d+)?/g, ' ')
    .replace(/\d+(?:\.\d+)?\s*(?:元|块|圆)/g, ' ')
    .replace(/\d+\.\d+/g, ' ');
}

function extractSeqNumbers(text) {
  const cleaned = stripNoise(text);
  const numbers = new Set();

  // 区间：1-3、1到3、1~3
  const rangeRegex = /(\d{1,2}|[一二两三四五六七八九十])\s*(?:-|~|到|至)\s*(\d{1,2}|[一二两三四五六七八九十])/g;
  let range = rangeRegex.exec(cleaned);
  while (range) {
    const from = toNumber(range[1]);
    const to = toNumber(range[2]);
    if (from && to && to >= from && to - from <= 50) {
      for (let value = from; value <= to; value += 1) { numbers.add(value); }
    }
    range = rangeRegex.exec(cleaned);
  }

  // 带量词或「第」前缀的序号
  const explicitRegex = /(?:第\s*)?(\d{1,2}|[一二两三四五六七八九十])\s*(?:号|张|个|条|笔)/g;
  let explicit = explicitRegex.exec(cleaned);
  while (explicit) {
    const value = toNumber(explicit[1]);
    if (value) { numbers.add(value); }
    explicit = explicitRegex.exec(cleaned);
  }

  const bareRegex = /第\s*(\d{1,2}|[一二两三四五六七八九十])/g;
  let bare = bareRegex.exec(cleaned);
  while (bare) {
    const value = toNumber(bare[1]);
    if (value) { numbers.add(value); }
    bare = bareRegex.exec(cleaned);
  }

  return [...numbers].sort((a, b) => a - b);
}

function detectCategory(text) {
  for (const group of CATEGORY_WORDS) {
    const hit = group.words.find((word) => text.includes(word));
    if (hit) {
      let subCategory = group.subCategory;
      if (group.category === 'transport') {
        const subHit = TRANSPORT_SUB_WORDS.find((item) => item.words.some((word) => text.includes(word)));
        subCategory = subHit ? subHit.sub : 'taxi';
      }
      return { category: group.category, subCategory, word: hit };
    }
  }
  return null;
}

/** 按「第几张 / 哪一类 / 哪个商家 / 全部」定位目标发票 */
function resolveTargets(text, invoices, options = {}) {
  if (invoices.length === 0) { return { targets: [], reason: 'empty' }; }

  if (/(全部|所有|都|每张|这批|这些)/.test(text) && !/第/.test(text)) {
    return { targets: invoices.map((invoice) => invoice), reason: 'all' };
  }

  const seqNumbers = extractSeqNumbers(text);
  if (seqNumbers.length > 0) {
    const matched = invoices.filter((invoice) => seqNumbers.includes(invoice.seqNo));
    if (matched.length > 0) { return { targets: matched, reason: 'seq' }; }
    return { targets: [], reason: 'seq_missing', attempted: seqNumbers };
  }

  if (options.allowCategory !== false) {
    const category = detectCategory(text);
    if (category) {
      const matched = invoices.filter((invoice) => invoice.category === category.category);
      if (matched.length > 0) { return { targets: matched, reason: 'category', category }; }
    }
  }

  const brandHits = BRAND_WORDS.filter((word) => text.includes(word));
  if (brandHits.length > 0) {
    const matched = invoices.filter((invoice) => brandHits.some(
      (word) => invoice.seller.includes(word) || invoice.itemName.includes(word),
    ));
    if (matched.length > 0) { return { targets: matched, reason: 'brand', brands: brandHits }; }
  }

  // 销售方名称整体出现在句子里
  const sellerHit = invoices.filter((invoice) => invoice.seller && text.includes(invoice.seller));
  if (sellerHit.length > 0) { return { targets: sellerHit, reason: 'seller' }; }

  return { targets: [], reason: 'none' };
}

function extractTravelChange(text, travels) {
  if (/(不用|不需要|取消|去掉|清除|不计入|不)(归属|关联|算到|挂到)|不归属|不关联|没有出差/.test(text)) {
    return { matched: true, travelId: null, label: '不归属出差' };
  }
  if (!/(出差|行程|归到|算到|归属|记到)/.test(text) || travels.length === 0) { return { matched: false }; }

  const indexMatch = text.match(/第\s*(\d{1,2})\s*(?:趟|次|个出差)/);
  if (indexMatch) {
    const travel = travels[Number(indexMatch[1]) - 1];
    if (travel) { return { matched: true, travelId: travel.id, label: travel.label }; }
  }

  const byCity = travels.find((travel) => travel.destinationCity && text.includes(travel.destinationCity));
  if (byCity) { return { matched: true, travelId: byCity.id, label: byCity.label }; }

  return { matched: false };
}

function extractChanges(text, travels) {
  const changes = {};

  const travelChange = extractTravelChange(text, travels);
  if (travelChange.matched) { changes.travelId = travelChange.travelId; changes.travelLabel = travelChange.label; }

  const category = detectCategory(text);
  const hasCategoryVerb = /(改成|改为|改回|改到|换成|变成|改称|算作|算是|归为|设为|设置为|调整为|应该是|记到|归类|算入|当作)/.test(text);
  if (category && (hasCategoryVerb || /^(餐饮|住宿|交通|其他)/.test(text))) {
    changes.category = category.category;
    changes.subCategory = category.subCategory;
    changes.categoryLabel = CATEGORY_LABELS[category.category];
  }

  const amountMatch = text.match(/(?:金额|价税合计|总额)\D{0,6}(\d+(?:\.\d{1,2})?)/)
    || text.match(/(?:改成|改为)\s*(\d+\.\d{1,2})/)
    || text.match(/(\d+(?:\.\d{1,2})?)\s*元/);
  if (amountMatch) {
    const value = Number(amountMatch[1]);
    if (Number.isFinite(value) && value > 0) { changes.amount = value.toFixed(2); }
  }

  const dateMatch = text.match(/(?:日期|开票日期)\D{0,6}(\d{4})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})/)
    || text.match(/(\d{4})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})\s*日?/)
    || text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (dateMatch) {
    const pad = (value) => String(value).padStart(2, '0');
    if (dateMatch.length === 4) {
      changes.invoiceDate = `${dateMatch[1]}-${pad(dateMatch[2])}-${pad(dateMatch[3])}`;
    } else {
      const year = new Date().getFullYear();
      changes.invoiceDate = `${year}-${pad(dateMatch[1])}-${pad(dateMatch[2])}`;
    }
  }

  const noteMatch = text.match(/备注\s*[:：]?\s*(.{1,60})$/);
  if (noteMatch) { changes.note = noteMatch[1].trim(); }

  return changes;
}

/**
 * 解析一句话。
 *
 * @param {string} rawText 用户输入
 * @param {{ invoices: Array, travels: Array }} context
 * @returns {{ intent: string, targets?: Array, changes?: Object, reply?: string }}
 */
export function interpretMessage(rawText, context) {
  const text = normalize(rawText);
  const invoices = context.invoices || [];
  const travels = context.travels || [];

  if (!text) { return { intent: 'empty', reply: '我没听清，能再说一次吗？' }; }

  if (/^(帮助|help|你能做什么|怎么用|使用说明|\?|？)$/i.test(text)) {
    return { intent: 'help', reply: helpText() };
  }

  if (/(撤销|回退|撤回上一步|反悔)/.test(text)) {
    return {
      intent: 'unsupported',
      reply: '暂不支持撤销。你直接再说一次要改成的结果即可，我会按最后一次的说法覆盖。',
    };
  }

  if (/(待确认|还有哪些|有没有问题|哪些要确认|需要确认)/.test(text)) {
    return { intent: 'query', mode: 'review', reply: '' };
  }

  if (/(多少钱|合计|总共|总额|汇总|统计|几张|多少张|明细|清单)/.test(text)) {
    return { intent: 'query', mode: 'summary', reply: '' };
  }

  if (/^(确认|全部确认|都确认|都对|没问题|可以了|就这样|ok|OK|好)/.test(text) || /确认(全部|所有|这批)/.test(text)) {
    const target = resolveTargets(text, invoices);
    const targets = target.targets.length > 0 ? target.targets : invoices;
    return { intent: 'confirm', targets };
  }

  const isDelete = /(删除|删掉|去掉|移除|不要了|剔除|作废)/.test(text);
  const isUpdate = /(改成|改为|改回|改到|换成|变成|改称|算作|算是|归为|设为|设置为|调整为|应该是|记到|归类|算入|当作|备注|金额|日期|归属|关联|算到|挂到)/.test(text);

  if (isDelete) {
    const target = resolveTargets(text, invoices);
    if (target.targets.length === 0) { return { intent: 'need_target', reply: missingTargetText(target, invoices) }; }
    return { intent: 'delete', targets: target.targets };
  }

  if (isUpdate) {
    const target = resolveTargets(text, invoices);
    if (target.targets.length === 0) { return { intent: 'need_target', reply: missingTargetText(target, invoices) }; }
    const changes = extractChanges(text, travels);
    if (Object.keys(changes).length === 0) {
      return {
        intent: 'need_change',
        reply: '我认出你要改哪几张了，但没听出改成什么。可以说「第 2 张改成住宿」「都归到上海出差」或「第 3 张金额是 128.50」。',
      };
    }
    return { intent: 'update', targets: target.targets, changes };
  }

  const target = resolveTargets(text, invoices);
  if (target.targets.length > 0) {
    return { intent: 'focus', targets: target.targets };
  }

  return {
    intent: 'unknown',
    reply: '这句我没抓到可执行的动作。你可以试试：「第 2 张算住宿」「滴滴那两张归到上海出差」「删掉第 4 张」「总共多少钱」「确认」。',
  };
}

function missingTargetText(target, invoices) {
  if (invoices.length === 0) { return '会话里还没有发票，先把 PDF 或 Word 发给我吧。'; }
  if (target.reason === 'seq_missing') {
    return `没有第 ${(target.attempted || []).join('、')} 张，目前一共 ${invoices.length} 张。`;
  }
  return `要改哪一张？可以用序号（第 2 张）或商家（滴滴那两张），目前共 ${invoices.length} 张。`;
}

// ---------------------------------------------------------------
// 回复文案
// ---------------------------------------------------------------

export function helpText() {
  return [
    '把本次出差的发票（PDF 或 Word，.doc / .docx）一次发给我，整文件夹一起发也行，我会逐张识别并归类，然后汇总成一份可以直接报销的文件。',
    '酒店结账单（水单）也一起发，我会自动挂到对应的住宿发票下面，不单独计入合计。',
    '',
    '可以直接对我说：',
    '· 第 2 张改成住宿 —— 改费用类别',
    '· 滴滴那两张归到上海出差 —— 改行程归属',
    '· 第 3 张金额是 128.50 —— 改金额',
    '· 删掉第 4 张 —— 移除发票',
    '· 确认 —— 把待确认的标为已确认',
    '· 总共多少钱 / 还有哪些待确认 —— 查询',
    '',
    '这一单交出去之后，用页面右上角的「归档本次并新建」收尾：',
    '当前这一单会收进「历史报销」，归档后仍可打开继续编辑，也能随时恢复为进行中。',
  ].join('\n');
}

export function greetingText(travels) {
  const base = [
    '我是报销助手。把这次出差的发票（PDF 或 Word；饿了么、美团、酒店、机票、打车都行）一次性发给我，',
    '我会逐张识别金额、日期、商家和费用类别，识别不准的会单独标出来让你确认。',
  ];
  if (travels.length > 0) {
    base.push('');
    base.push(`我看到你有 ${travels.length} 条出差申请，发票会自动按开票日期归到对应行程：`);
    for (const travel of travels.slice(0, 5)) { base.push(`· ${travel.label}`); }
  }
  base.push('');
  base.push('全部确认后说一声「导出」，我就生成汇总清单 + 原件合并的 PDF。');
  return base.join('\n');
}

function money(value) {
  return `¥${Number(value || 0).toFixed(2)}`;
}

export function buildUploadReply(results, summary) {
  const lines = [];
  const isAttachment = (item) => item.docKind === 'folio' || item.docKind === 'itinerary';
  const ok = results.filter((item) => item.status === 'parsed' && !isAttachment(item));
  const review = results.filter((item) => item.status === 'needs_review' && !isAttachment(item));
  const duplicates = results.filter((item) => item.duplicate);
  const failed = results.filter((item) => item.failed);
  // 水单与行程单都是附件，都要提一句「会跟宿主发票成组」
  const attachments = results.filter((item) => item.docKind && isAttachment(item));

  lines.push(`收到 ${results.length} 个文件，处理结果如下：`);

  for (const item of results) {
    if (item.failed) {
      lines.push(`· 第 ${item.seqNo} 张 · ${item.fileName}：解析失败（${item.failed}），请确认文件是否加密或损坏`);
      continue;
    }
    if (item.duplicate) {
      lines.push(`· ${item.fileName}：这张之前已经上传过（第 ${item.duplicate.seqNo} 张），已跳过`);
      continue;
    }
    if (item.docKind === 'folio') {
      const target = item.attachedToSeq
        ? `已挂到第 ${item.attachedToSeq} 张住宿发票下面，不单独计入合计`
        : '没找到对应的住宿发票，先标成待配对';
      const stay = item.nights ? `，${item.nights} 晚` : '';
      lines.push(`· ${item.fileName}：识别为酒店结账单（水单）${stay}，${target}`);
      continue;
    }
    if (item.docKind === 'itinerary') {
      const target = item.attachedToSeq
        ? `已挂到第 ${item.attachedToSeq} 张打车发票下面，不单独计入合计`
        : '没找到对应的打车发票，先标成待配对';
      lines.push(`· ${item.fileName}：识别为打车行程单，${target}`);
      continue;
    }
    const parts = [
      `第 ${item.seqNo} 张`,
      item.categoryLabel,
      item.invoiceDate || '日期缺失',
      money(item.amount),
      item.seller || '商家未识别',
    ];
    lines.push(`· ${parts.join(' · ')}`);
    if (item.issues.length > 0) {
      lines.push(`   ⚠ ${item.issues.map((issue) => issue.label).join('；')}`);
    }
  }

  lines.push('');
  const bits = [`共 ${summary.count} 张发票，合计 ${money(summary.totalAmount)}`];
  if (summary.folioCount > 0) { bits.push(`另附 ${summary.folioCount} 张水单/行程单`); }
  if (review.length > 0) {
    bits.push(`${review.length} 张需要你确认`);
  } else if (ok.length > 0) {
    bits.push('全部识别完整');
  }
  if (duplicates.length > 0) { bits.push(`${duplicates.length} 张重复已跳过`); }
  if (failed.length > 0) { bits.push(`${failed.length} 张失败`); }
  lines.push(bits.join('，') + '。');

  if (summary.unpairedFolio > 0) {
    lines.push('');
    lines.push(`有 ${summary.unpairedFolio} 张水单没匹配上住宿发票，请确认是不是住宿发票还没传上来。`);
  }

  if (review.length > 0) {
    lines.push('');
    lines.push('需要确认的是：');
    for (const item of review) {
      const reason = item.issues.length > 0 ? item.issues[0].label : '置信度偏低';
      lines.push(`· 第 ${item.seqNo} 张 ${item.fileName}：${reason}`);
    }
    lines.push('');
    lines.push('你可以直接告诉我「第 2 张改成住宿」，或补齐缺失的信息。');
  }

  if (attachments.length > 0) {
    lines.push('');
    lines.push('水单/行程单会与对应发票合成一组，导出时紧跟在发票后面。');
  }
  return lines.join('\n');
}

export function buildUpdateReply(updated, changes) {
  const parts = [];
  if (changes.categoryLabel) {
    const sub = changes.subCategory && SUB_CATEGORY_LABELS[changes.subCategory];
    parts.push(`类别改为「${changes.categoryLabel}${sub && sub !== changes.categoryLabel ? `·${sub}` : ''}」`);
  }
  if ('travelId' in changes) { parts.push(`行程归属改为「${changes.travelLabel || '不归属出差'}」`); }
  if (changes.amount) { parts.push(`金额改为 ${money(changes.amount)}`); }
  if (changes.invoiceDate) { parts.push(`开票日期改为 ${changes.invoiceDate}`); }
  if (changes.note) { parts.push(`备注改为「${changes.note}」`); }

  const who = updated.length === 1
    ? `第 ${updated[0].seqNo} 张`
    : `${updated.map((invoice) => `第 ${invoice.seqNo} 张`).join('、')}`;
  return `${who}已更新：${parts.join('，')}。汇总已在右侧重算。`;
}

export function buildDeleteReply(deleted, remaining) {
  const who = deleted.map((invoice) => `第 ${invoice.seqNo} 张（${invoice.fileName}）`).join('、');
  const left = remaining.length === 0 ? '现在会话里没有发票了。' : `还剩 ${remaining.length} 张。`;
  return `已删除 ${who}，${left}剩余发票序号已重排。`;
}

export function buildConfirmReply(confirmed, remaining) {
  const count = confirmed.length;
  if (remaining.length === 0) {
    return `已确认 ${count} 张，全部发票都已核对完毕。随时说「导出」，我生成汇总 + 原件的 PDF。`;
  }
  return `已确认 ${count} 张，还有 ${remaining.length} 张待确认（第 ${remaining.map((invoice) => invoice.seqNo).join('、')} 张）。`;
}

export function buildSummaryReply(summary, invoices, mode) {
  if (invoices.length === 0) { return '会话里还没有发票。'; }
  const lines = [];

  if (mode === 'review') {
    const review = invoices.filter((invoice) => invoice.status === 'needs_review');
    if (review.length === 0) {
      return `没有待确认的发票了，${invoices.length} 张都已核对完毕。`;
    }
    lines.push(`还有 ${review.length} 张待确认：`);
    for (const invoice of review) {
      const reasons = invoice.issues.length > 0
        ? invoice.issues.map((issue) => issue.label).join('；')
        : '置信度偏低';
      lines.push(`· 第 ${invoice.seqNo} 张 ${invoice.itemName || invoice.seller || invoice.fileName}：${reasons}`);
    }
    return lines.join('\n');
  }

  lines.push(`目前共 ${summary.count} 张，合计 ${money(summary.totalAmount)}。`);
  if (summary.byCategory.length > 0) {
    lines.push('');
    for (const group of summary.byCategory) {
      lines.push(`· ${group.label} ${group.count} 张，${money(group.amount)}`);
    }
  }
  if (summary.byTravel.length > 0) {
    lines.push('');
    lines.push('按行程：');
    for (const group of summary.byTravel) {
      lines.push(`· ${group.label} ${group.count} 张，${money(group.amount)}`);
    }
  }
  if (summary.needsReview > 0) {
    lines.push('');
    lines.push(`其中 ${summary.needsReview} 张待确认，说「还有哪些待确认」可以逐个看。`);
  }
  if (summary.expired > 0) {
    lines.push(`有 ${summary.expired} 张开票超过 90 天，报销时可能需要特批。`);
  }
  return lines.join('\n');
}

export function buildFocusReply(invoices) {
  if (invoices.length === 0) { return '会话里还没有发票。'; }
  const lines = invoices.map((invoice) => (
    `· 第 ${invoice.seqNo} 张 · ${CATEGORY_LABELS[invoice.category] || '其他'} · ${money(invoice.amount)} · ${invoice.invoiceDate || '日期缺失'} · ${invoice.seller || '商家未识别'}`
  ));
  return [`这 ${invoices.length} 张的情况：`, ...lines].join('\n');
}

export function buildExportReply(document, summary, extra = {}) {
  const folioCount = Number(extra.attachmentsMerged ?? (summary ? summary.folioCount : 0));
  const originals = summary ? summary.count : document.invoiceCount;
  const summaryPages = Number(extra.summaryPageCount || 0);
  const unmerged = Array.isArray(extra.unmerged) ? extra.unmerged.filter(Boolean) : [];
  const index = extra.index || null;
  const converted = Array.isArray(extra.converted) ? extra.converted.filter(Boolean) : [];

  const types = Array.isArray(extra.types) ? extra.types.filter((type) => type && type.count > 0) : [];

  const parts = [`${originals} 张发票`];
  if (folioCount > 0) { parts.push(`${folioCount} 张水单/行程单`); }
  if (summaryPages > 0) { parts.push(`${summaryPages} 页单据首页`); }

  const orderText = index && index.total > 0 ? '按首页索引顺序' : '按编号顺序';
  const lines = [
    `已生成统一报销文件：${document.fileName}`,
    `共 ${document.pageCount} 页（${parts.join(' + ')}，${orderText}拼接），合计 ${money(document.totalAmount)}。`,
  ];

  // 首页是现算的：先把这次识别出的类别念一遍，申请人一眼能看出统计口径
  if (summaryPages > 0 && types.length > 0) {
    const detail = types.map((type) => `${type.label} ${type.count} 张 ${money(type.amount)}`).join('、');
    const first = summaryPages > 1 ? `前 ${summaryPages} 页` : '第 1 页';
    lines.push(`${first}是《费用报销单据首页》，按本次实际发生的 ${types.length} 类费用生成：${detail}。未出现的类别不列、旧首页已丢弃。`);
  }

  if (index && index.total > 0) {
    lines.push(summaryPages > 0
      ? '首页之后严格按「票据明细与编号索引」的顺序排列，住宿发票后面紧跟对应的水单/行程单。'
      : '文件严格按「票据明细与编号索引」的顺序排列，住宿发票后面紧跟对应的水单/行程单。');
  } else {
    lines.push(summaryPages > 0
      ? '首页之后按编号顺序拼接发票与水单原件，住宿发票后面紧跟对应的水单。'
      : '文件按编号顺序拼接发票与水单原件，住宿发票后面紧跟对应的水单。');
  }

  // 索引与发票的核对结果：数量、缺项、多余项都要说清，不能静默顺延
  if (index && index.total > 0) {
    const missing = Array.isArray(index.missing) ? index.missing : [];
    const extraBills = Array.isArray(index.extra) ? index.extra : [];
    if (missing.length === 0 && extraBills.length === 0) {
      lines.push(`索引 ${index.total} 项与 ${index.invoiceCount} 张发票已一一对应。`);
    } else {
      if (missing.length > 0) {
        lines.push(`注意：首页索引有 ${index.total} 项、发票只有 ${index.invoiceCount} 张，以下 ${missing.length} 项没找到对应发票，对应位置已留空、后面的票据顺延：`);
        for (const row of missing.slice(0, 10)) {
          lines.push(`· ${row.code} ${row.dateText} ${row.content} ¥${Number(row.amount).toFixed(2)}`);
        }
        if (missing.length > 10) { lines.push(`· 其余 ${missing.length - 10} 项略`); }
      }
      if (extraBills.length > 0) {
        lines.push(`注意：有 ${extraBills.length} 张发票不在首页索引里，已排在索引项之后，请核对是否需补进首页：`);
        for (const invoice of extraBills.slice(0, 10)) {
          lines.push(`· ${invoice.fileName} ¥${Number(invoice.amount).toFixed(2)}`);
        }
        if (extraBills.length > 10) { lines.push(`· 其余 ${extraBills.length - 10} 张略`); }
      }
    }
  }

  if (converted.length > 0) {
    lines.push(`有 ${converted.length} 个 Word 水单已转换并并入 PDF（页脚注明为转换件）：${converted.join('、')}；原件请随报销单留存。`);
  }

  if (summary && summary.unpairedFolio > 0) {
    lines.push(`注意：还有 ${summary.unpairedFolio} 张水单没匹配到住宿发票，已放在文件末尾。`);
  }
  if (unmerged.length > 0) {
    lines.push(`注意：${unmerged.length} 个文件没能合并进 PDF（Word 水单需要先转成 PDF）：${unmerged.join('、')}。`);
  }
  lines.push('预览窗口已打开，逐页核对无误后点「确认无误，下载 PDF」即可保存。');
  return lines.join('\n');
}

export function buildEmptyExportReply() {
  return '还没有发票可以导出，先把 PDF 或 Word 发票发给我吧。';
}

/**
 * 归档回复。
 * 明确说清三件事，避免用户以为「归档 = 删除 / 冻结」：
 * 1. 数据去哪了（历史归档）；2. 还能不能改（能）；3. 下一单开在哪。
 */
export function buildArchiveReply(archivedSession, summary, nextSession) {
  const title = archivedSession.title || '本次报销';
  const lines = [`《${title}》已归档。`];

  if (summary && summary.count > 0) {
    lines.push(`本次共 ${summary.count} 张发票，合计 ${money(summary.totalAmount)}${summary.folioCount > 0 ? `（另有 ${summary.folioCount} 张水单作附件）` : ''}。`);
  } else {
    lines.push('本次还没有发票，已原样收进历史记录。');
  }

  lines.push('原件和已生成的汇总文件都保留着，在「历史报销」里点开还能继续改、继续导出。');
  lines.push('想放回进行中，打开这一条点「恢复为进行中」即可。');

  if (nextSession) {
    lines.push('');
    lines.push(`已为你开启新的报销整理《${nextSession.title || '新的报销整理'}》。`);
    if (nextSession.applicantName || nextSession.department) {
      lines.push('申请人与报销部门沿用了上一单，OA 流程编号需要重新填写。');
    }
  }

  return lines.join('\n');
}

export function buildRestoreReply(session) {
  return `《${session.title || '本次报销'}》已恢复为进行中，可以接着上传和修改了。`;
}
