/**
 * 发票字段抽取与归类
 *
 * 输入是一份 PDF 还原出来的文本行，输出是结构化发票信息 + 置信度 + 待确认原因。
 *
 * 离线规则引擎，不依赖任何大模型：
 * 1. 字段用多组正则「按优先级兜底」，覆盖数电票（20 位号码）与老版增值税电子发票（8 位号码）；
 * 2. 费用类别按关键词加权打分，项目名称（*餐饮服务* 这种）权重最高，因为它是税务口径的权威信息；
 * 3. 置信度用于决定「已识别」还是「待确认」，缺关键字段必然降级，绝不假装识别成功。
 */

export const CATEGORY_LABELS = {
  transport: '交通',
  hotel: '住宿',
  meal: '餐饮',
  other: '其他',
};

export const SUB_CATEGORY_LABELS = {
  flight: '机票',
  train: '火车',
  ship: '轮船',
  taxi: '打车',
  hotel: '住宿',
  meal: '餐饮',
  other: '其他',
};

/** 识别门槛：低于该分数一律标记为待确认 */
const REVIEW_THRESHOLD = 0.75;

/** 发票时效（天）：与《个人费用报销管理制度》90 天口径一致 */
export const INVOICE_EXPIRE_DAYS = 90;

// ---------------------------------------------------------------
// 关键词表
//   项目名称命中权重最高（税务分类最准），销售方次之，全文兜底最低
// ---------------------------------------------------------------
const KEYWORDS = {
  meal: [
    '餐饮服务', '餐饮', '餐费', '餐叙', '食品', '外卖', '饿了么', '拉扎斯', '美团', '三快',
    '饭', '咖啡', '茶饮', '奶茶', '烘焙', '酒楼', '餐厅', '饭店', '食堂', '小吃', '火锅',
    '面馆', '料理', '寿司', '轻食', '沙拉',
  ],
  hotel: [
    '住宿服务', '住宿', '客房', '酒店', '宾馆', '旅馆', '民宿', '公寓', '如家', '汉庭',
    '亚朵', '全季', '桔子', '华住', '锦江', '维也纳', '希尔顿', '万豪', '洲际', '凯悦',
    '七天', '格林豪泰', '客房费', '房费',
  ],
  transport: [
    '运输服务', '旅客运输', '客运', '机票', '航空', '民航', '铁路', '火车', '高铁', '动车',
    '出租', '网约车', '滴滴', '出行', '打车', '地铁', '公交', '加油', '汽油', '柴油',
    '停车', '通行费', '过路', '船票', '轮渡', '机场', '车费', '燃油附加费',
  ],
  other: [
    '会议', '会务', '办公', '快递', '打印', '耗材', '通讯', '培训', '咨询', '服务费',
  ],
};

/**
 * 英文关键词（外资酒店、海外商户的票据只有英文）。
 *
 * 单独一档、只做小写包含匹配：中文票面里不会出现这些词，不影响既有判定；
 * 挑选时避开容易误伤的短词（train 会命中 training，故用 train ticket）。
 */
const KEYWORDS_EN = {
  meal: ['restaurant', 'cafe', 'coffee', 'dining', 'catering', 'beverage', 'buffet', 'canteen'],
  hotel: ['hotel', 'accommodation', 'lodging', 'guest room', 'room charge', 'room rate', 'resort'],
  transport: ['taxi', 'uber', 'didi', 'flight', 'airline', 'air ticket', 'railway', 'train ticket', 'parking', 'fuel', 'toll'],
  other: ['service fee', 'courier', 'printing', 'conference'],
};

/**
 * 交通子类判定
 *
 * 分强/弱两档：强特征直接定性；弱特征（机场、行程单、车费）只在项目名称与销售方
 * 都没命中时才看全文——否则「行程：静安寺-虹桥机场」这种备注会把打车判成机票。
 */
const SUB_RULES = [
  { sub: 'flight', strong: /机票|航空|民航|\bflight\b|\bairline\b|\bair ticket\b/i, weak: /机场|行程单|\bairport\b/i },
  { sub: 'train', strong: /铁路|火车|高铁|动车|12306|\brailway\b|\btrain ticket\b/i, weak: /车票/ },
  { sub: 'ship', strong: /船票|轮渡|航运|船务/, weak: /客船/ },
  { sub: 'taxi', strong: /出租|网约|滴滴|打车|地铁|公交|停车|加油|通行费|客运服务|\btaxi\b|\buber\b|\bdidi\b|\bride\b/i, weak: /出行|车费/ },
];

function resolveTransportSub(itemText, sellerText, fullText) {
  const primary = `${itemText} ${sellerText}`;

  const primaryHit = SUB_RULES.find((rule) => rule.strong.test(primary));
  if (primaryHit) { return primaryHit.sub; }

  const strongHit = SUB_RULES.find((rule) => rule.strong.test(fullText));
  if (strongHit) { return strongHit.sub; }

  const weakHit = SUB_RULES.find((rule) => rule.weak.test(fullText));
  if (weakHit) { return weakHit.sub; }

  return 'taxi';
}


function scoreCategory(text, weight) {
  const scores = { meal: 0, hotel: 0, transport: 0, other: 0 };
  const hits = { meal: [], hotel: [], transport: [], other: [] };
  // toLowerCase 不影响汉字，因此中文与英文可以用同一份小写文本匹配
  const lower = String(text || '').toLowerCase();
  for (const [category, words] of Object.entries(KEYWORDS)) {
    for (const word of words) {
      if (lower.includes(word)) {
        scores[category] += weight;
        hits[category].push(word);
      }
    }
    for (const word of KEYWORDS_EN[category] || []) {
      if (lower.includes(word)) {
        scores[category] += weight;
        hits[category].push(word);
      }
    }
  }
  return { scores, hits };
}

/**
 * 判定费用类别。
 * @param {{ itemName?: string, seller?: string, text?: string }} input
 */
export function classifyCategory(input) {
  const itemText = String(input.itemName || '');
  const sellerText = String(input.seller || '');
  const fullText = String(input.text || '');

  // 项目名称权重 3、销售方 2、全文 1：避免正文里偶然出现的「餐」把机票判成餐饮
  const itemScore = scoreCategory(itemText, 3);
  const sellerScore = scoreCategory(sellerText, 2);
  const fullScore = scoreCategory(fullText, 1);

  const totals = {};
  const matched = {};
  for (const category of Object.keys(KEYWORDS)) {
    totals[category] = itemScore.scores[category] + sellerScore.scores[category] + fullScore.scores[category];
    matched[category] = [...itemScore.hits[category], ...sellerScore.hits[category], ...fullScore.hits[category]];
  }

  const order = ['meal', 'hotel', 'transport', 'other'];
  let category = 'other';
  let best = 0;
  for (const key of order) {
    if (totals[key] > best) {
      best = totals[key];
      category = key;
    }
  }

  let subCategory = 'other';
  if (category === 'hotel') {
    subCategory = 'hotel';
  } else if (category === 'meal') {
    subCategory = 'meal';
  } else if (category === 'transport') {
    subCategory = resolveTransportSub(itemText, sellerText, fullText);
  }

  return { category, subCategory, score: best, matched: matched[category] || [] };
}

// ---------------------------------------------------------------
// 字段抽取
// ---------------------------------------------------------------

function matchPatterns(text, patterns) {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) { return match; }
  }
  return null;
}

function toIsoDate(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) { return null; }
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) { return null; }
  const pad = (value) => String(value).padStart(2, '0');
  return `${y}-${pad(m)}-${pad(d)}`;
}

function toMoney(raw) {
  const text = String(raw || '').replace(/[,，\s]/g, '');
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) { return null; }
  return value.toFixed(2);
}

// ---------------------------------------------------------------
// 英文/双语票据
//   境内外资酒店（凯悦、万豪、希尔顿等）的 guest folio 常是中英对照排版，
//   但也有一整份只有英文的；字段名、日期、金额写法全与国内发票不同，
//   只按中文正则抽取会整份落空（连「是水单」都判断不出来）。
//   这里只补「读得懂」的部分，输出仍然全部是中文，命名规则不变。
// ---------------------------------------------------------------

const EN_MONTHS = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, SEPT: 9, OCT: 10, NOV: 11, DEC: 12,
};

/** 月份既可写 NOV 也可写 NOVEMBER；`SEPT?` 兼容 4 字母缩写 */
const EN_MONTH_PATTERN = 'JAN(?:UARY)?|FEB(?:RUARY)?|MAR(?:CH)?|APR(?:IL)?|MAY|JUNE?|JULY?|AUG(?:UST)?|SEPT?(?:EMBER)?|OCT(?:OBER)?|NOV(?:EMBER)?|DEC(?:EMBER)?';

/** 英文月份缩写取前三个字母即可查表（NOVEMBER → NOV、SEPT → SEP） */
function enMonth(token) {
  const key = String(token || '').toUpperCase().replace(/\.$/, '');
  return EN_MONTHS[key] || EN_MONTHS[key.slice(0, 3)] || EN_MONTHS[key.slice(0, 4)] || null;
}

/**
 * 取英文日期。支持三种写法：
 *   09 NOV 2026 / 9-Nov-26 / NOV 09, 2026
 * 两位年份按 2000 年代处理（水单不会出现在 19xx 年）。
 */
function parseEnglishDate(text) {
  const body = String(text || '');
  if (!body) { return null; }

  const dayFirst = new RegExp(
    `\\b(\\d{1,2})\\s*[-/. ]?\\s*(${EN_MONTH_PATTERN})\\b\\.?[\\s,./-]*(\\d{2,4})\\b`,
    'i',
  );
  const monthFirst = new RegExp(
    `\\b(${EN_MONTH_PATTERN})\\b\\.?\\s*[-/. ]?\\s*(\\d{1,2})\\s*[\\s,./-]+(\\d{2,4})\\b`,
    'i',
  );

  let fullYear = null;
  let month = null;
  let day = null;

  let match = body.match(dayFirst);
  if (match) {
    day = match[1];
    month = enMonth(match[2]);
    fullYear = match[3];
  } else {
    match = body.match(monthFirst);
    if (!match) { return null; }
    month = enMonth(match[1]);
    day = match[2];
    fullYear = match[3];
  }

  if (!month) { return null; }
  const year = String(fullYear).length === 2 ? `20${fullYear}` : String(fullYear);
  return toIsoDate(year, month, day);
}

/**
 * 「标签 + 英文日期」，标签与日期之间允许夹中文对照词，
 * 例如水单上的 `China Arrival 到店日期 09 NOV 2026`。
 */
function englishDateAfter(text, labelPattern) {
  const re = new RegExp(
    `(?:${labelPattern})[^\\n\\d]{0,16}?(\\d{1,2})\\s*[-/. ]?\\s*(${EN_MONTH_PATTERN})\\b\\.?[\\s,./-]*(\\d{4})\\b`,
    'i',
  );
  const match = String(text || '').match(re);
  if (!match) { return null; }
  const month = enMonth(match[2]);
  if (!month) { return null; }
  return toIsoDate(match[3], month, match[1]);
}

const EN_ARRIVAL_LABEL = 'Arrival|Check[\\s-]?In|Checkin|到店日期|入住日期|抵店日期';
const EN_DEPARTURE_LABEL = 'Departure|Check[\\s-]?Out|Checkout|离店日期|退房日期';

function extractInvoiceNo(text) {
  const match = matchPatterns(text, [
    /发票号码\s*[:：]?\s*([0-9][0-9\s]{6,30})/,
    /发票号\s*[:：]?\s*([0-9][0-9\s]{6,30})/,
    /(?:Invoice\s*No\.?|No\.)\s*[:：]?\s*([0-9][0-9\s]{6,30})/i,
  ]);
  if (!match) { return ''; }
  const digits = match[1].replace(/\s/g, '');
  return digits.length >= 8 && digits.length <= 25 ? digits : '';
}

function extractInvoiceDate(text) {
  const match = matchPatterns(text, [
    /开票日期\s*[:：]?\s*(\d{4})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})/,
    /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/,
    /(\d{4})-(\d{2})-(\d{2})/,
  ]);
  if (match) { return toIsoDate(match[1], match[2], match[3]); }

  // 英文水单的入离店日期也是英文，金额日期各有各的标签，必须先按「账单日」取，
  // 否则会把到店日期当成开票日
  return englishDateAfter(text, 'Invoice\\s*Date|Statement\\s*Date|Billing\\s*Date|\\bDate\\b|账单日期|开票日期')
    || parseEnglishDate(text);
}

function extractAmount(text) {
  const match = matchPatterns(text, [
    /[（(]\s*小写\s*[)）]\s*[¥￥]?\s*([0-9,，]+\.\d{1,2})/,
    /价税合计[^0-9¥￥]{0,30}[¥￥]?\s*([0-9,，]+\.\d{1,2})/,
    /合计金额[^0-9]{0,12}[¥￥]?\s*([0-9,，]+\.\d{1,2})/,
    /合\s*计\s*[¥￥]\s*([0-9,，]+\.\d{1,2})/,
    // 铁路电子客票只有「票价:￥100.00」，没有价税合计那套字样
    /票\s*价\s*[:：]?\s*[¥￥]\s*([0-9,，]+\.\d{1,2})/,
    // 兜底：票面总金额常单独占一行「￥100.00」
    /^[¥￥]\s*([0-9,，]+\.\d{1,2})\s*$/m,
    // 英文水单：`Total 总额 CNY 600.00`、`Grand Total USD 1,234.00`、`Amount Due: 88.00`
    /\b(?:Grand\s*Total|Total\s*Amount|Amount\s*Due|Balance\s*Due|Total)\b[^\n]{0,24}?(?:CNY|RMB|USD|EUR|HKD|JPY|SGD|GBP|AUD|CAD|[¥￥])\s*([0-9,]+\.[0-9]{1,2})/i,
    /\b(?:Grand\s*Total|Total\s*Amount|Amount\s*Due|Balance\s*Due)\b[^\n]{0,24}?([0-9,]+\.[0-9]{2})/i,
    // 只有币种没有标签：取第一个带两位小数的金额（`CNY 600.00`）
    /(?:CNY|RMB)\s*([0-9,]+\.[0-9]{2})/i,
  ]);
  if (!match) { return null; }
  return toMoney(match[1]);
}

function extractTaxAmount(text) {
  const match = matchPatterns(text, [
    /合\s*计\s*[¥￥]?\s*[0-9,，]+\.\d{1,2}\s+[¥￥]?\s*([0-9,，]+\.\d{1,2})/,
    /税\s*额\s*[:：]?\s*[¥￥]?\s*([0-9,，]+\.\d{1,2})/,
  ]);
  if (!match) { return null; }
  return toMoney(match[1]);
}

/** 名称字段：先按「销售方/购买方」定位行，再取附近 名称：xxx */
function extractPartyByLabel(lines, label) {
  const startIndex = lines.findIndex((line) => line.includes(label));
  if (startIndex < 0) { return ''; }

  const inline = lines[startIndex].match(/名称\s*[:：]\s*([^\s:：]{2,40})/);
  if (inline) { return inline[1]; }

  for (let offset = 1; offset <= 2 && startIndex + offset < lines.length; offset += 1) {
    const candidate = lines[startIndex + offset].match(/名称\s*[:：]\s*([^\s:：]{2,40})/);
    if (candidate) { return candidate[1]; }
  }
  return '';
}

/**
 * 兜底：全文按出现顺序收集「名称：xxx」
 */
function collectPartyNames(lines) {
  const names = [];
  for (const line of lines) {
    const regex = /名称\s*[:：]\s*([^\s:：]{2,40})/g;
    let match = regex.exec(line);
    while (match) {
      if (!names.includes(match[1])) { names.push(match[1]); }
      match = regex.exec(line);
    }
  }
  return names;
}

/** 公司类主体的常见后缀，用来甄别「xx 名称：yy」里哪一段是真机构名 */
const COMPANY_SUFFIX = /(?:公司|集团|中心|酒店|饭店|餐厅|门店|分店|工厂|厂|社|所|院|部)$/;

/**
 * 两列并排的票面会把买卖方挤进同一行：
 * 「合源生物科技股份有限公司 名称：北京爱特博旅运服务有限责任公司」
 * 行首是购买方，「名称：」后面才是销售方。这种排版下「销售方」三个字
 * 还会被表格线拆成「售 方」，按标签匹配必然落空，只能按结构取。
 */
function extractSellerFromSideBySide(lines) {
  for (const line of lines) {
    const match = String(line).match(/^(.{4,40}?(?:公司|集团|中心|店|厂|社|所|院))\s*名称\s*[:：]\s*(.+)$/);
    if (!match) { continue; }
    const right = match[2].trim().split(/\s+/)[0];
    if (right.length >= 4 && right.length <= 40 && COMPANY_SUFFIX.test(right)) {
      return right;
    }
  }
  return '';
}

/**
 * 水单的酒店名通常就是顶部标题，没有「名称：」前缀。
 * 只在前几行里找带住宿场所字样的整行，避免把地址、房型误当成店名。
 *
 * 英文账单同理：第一行往往直接是酒店名（英文连锁酒店品牌 / …），
 * 中文店名靠「酒店/宾馆」，英文只能靠酒店品牌与 hotel/inn/resort 这类通名。
 */
function extractFolioHotel(lines) {
  const HINT = /酒店|宾馆|旅馆|公寓|民宿|度假村|客栈|饭店|大饭店/;
  const HINT_EN = /\b(?:hotel|inn|resort|suites?|apartment|hostel|villa|guesthouse|hyatt|hilton|marriott|sheraton|westin|intercontinental|crowne|holiday\s*inn|ibis|novotel|renaissance|radisson|kempinski|shangri[\s-]?la|pullman|sofitel|doubletree|ramada|wyndham|conrad|ritz|st\.?\s*regis|le\s*m[eé]ridien|four\s*seasons|mandarin\s*oriental|park\s*hyatt|grand\s*hyatt|hualuxe|langham|banyan\s*tree|anantara|hanting|atour|ji\s*hotel)\b/i;
  const EXCLUDE = /日期|姓名|房号|电话|地址|结账|结帐|消费|明细|房型|间夜|合计|发票/;
  const EXCLUDE_EN = /\b(?:date|tel|telephone|fax|room\s*no|page|conf|company|invoice|arrival|departure|total|balance|signature|address)\b/i;
  for (const line of lines.slice(0, 8)) {
    const raw = String(line || '');
    const text = raw.replace(/\s+/g, '');
    if (text.length < 4 || text.length > 40) { continue; }
    if (EXCLUDE.test(text)) { continue; }
    // 英文品牌名按原样匹配（去掉空格后会变成一整串，词边界失效）
    if (EXCLUDE_EN.test(raw)) { continue; }
    // 保留单空格：英文店名要靠独立的城市单词取城市，粘在一起就查不到了
    if (HINT.test(text) || HINT_EN.test(raw)) { return raw.replace(/\s+/g, ' ').trim(); }
  }
  // 纯英文账单的第一行常常是店名 + 地址混排，没有通名时退一步取首行
  const firstRaw = String(lines[0] || '');
  const first = firstRaw.replace(/\s+/g, '');
  if (first.length >= 4 && first.length <= 40 && /[A-Za-z]{3}/.test(first) && !EXCLUDE_EN.test(firstRaw)) {
    return firstRaw.replace(/\s+/g, ' ').trim();
  }
  return '';
}

function extractItemName(lines) {
  const items = [];
  for (const line of lines) {
    const match = line.match(/(\*[^*\n]{2,16}\*\s*[^\s\n]{0,24})/);
    if (match) {
      const text = match[1].replace(/\s+/g, ' ').trim();
      if (!items.includes(text)) { items.push(text); }
    }
  }
  if (items.length > 0) { return items[0]; }

  // 少数发票不带星号分类，退化为「项目名称」后紧跟的一行
  const headerIndex = lines.findIndex((line) => line.includes('项目名称') && line.length <= 20);
  if (headerIndex >= 0 && headerIndex + 1 < lines.length) {
    const next = lines[headerIndex + 1];
    if (next && !/规格型号|单位|数量|单价|金额|税率|税额/.test(next)) { return next.slice(0, 40); }
  }
  return '';
}

// ---------------------------------------------------------------
// 文档类型：发票 / 水单
//   酒店结账单（水单）不是报销凭证，是住宿发票的附件。它同样有金额和日期，
//   但抽不到发票号码，直接当发票会虚增张数、拉低均价，还会被判「待确认」。
// ---------------------------------------------------------------

/** 水单常见标题用词（中英对照；外资酒店账单常常只有英文标题） */
const FOLIO_TITLE = /结账单|结帐单|结账清单|消费明细|住宿清单|账单明细|入住登记单|房费明细|水单|明细账单|GUEST\s*FOLIO|INVOICE\s*PREVIEW|INFORMATION\s*INVOICE|STATEMENT\s*OF\s*ACCOUNT|PAYMENT\s*SLIP|PRO[\s-]?FORMA\s*INVOICE|FOLIO\s*DETAIL|BILL\s*DETAIL/i;
/** 水单特有的住宿字段 */
const FOLIO_FIELDS = /入住日期|离店日期|退房日期|抵店|间夜|房费|房价|房型|夜数|共\s*\d+\s*晚|Arrival|Departure|Check[\s-]?in|Check[\s-]?out|Room\s*No|Room\s*Rate|Nights?|Occupancy/i;
/** 税务发票专有字段：出现即认定为发票 */
const INVOICE_FIELDS = /发票号码|价税合计|征收率|税率|税\s*额|发票代码|Tax\s*Invoice|Invoice\s*No\.?\s*[:：]?\s*[0-9]|VAT\s*Invoice/i;

/**
 * 文件名里的附件特征。
 *
 * 现实里水单/行程单经常是扫描件或合并 PDF，抽不到文字层，正文判据全部失效；
 * 但文件名是人写给人看的，几乎总带「水单」「行程单」字样，这是最稳的判据。
 * 外资酒店直连下载的账单名多为 `example_folio_0000001.pdf` 这类，故补英文词。
 */
const FOLIO_NAME = /(水单|结账单|结帐单|账单明细|消费明细|住宿清单|入住登记)|folio|payment[\s_-]?slip|guest[\s_-]?folio/i;
const ITINERARY_NAME = /(行程单|行程明细|用车明细|服务明细)|itinerary|trip[\s_-]?receipt/i;
/** 打车/用车语境：只有这类行程单才是打车发票的附件 */
const TAXI_CONTEXT = /(打车|用车|出租|网约|滴滴|高德|曹操|首汽|T3|花小猪|行程起止|上车|下车)|taxi|ride[\s_-]?hailing|didi|uber|pick[\s-]?up|drop[\s-]?off/i;
/** 机票/火车票的行程单本身就是报销凭证，不能当附件 */
const TICKET_NAME = /(机票|航空|民航|电子客票|火车票|铁路|动车|高铁)|air\s*ticket|e-?ticket|rail\s*ticket/i;
const TICKET_TEXT = /航空运输电子客票|电子客票|客票号码|民航发展基金|铁路电子客票|E-?Ticket\s*(?:No|Number)|Air\s*Ticket/i;

/**
 * 从文件名与正文推断附件类型；不是附件返回 null。
 *
 * 判据：无发票号码（调用方保证）→ 文件名带水单字样即水单；
 * 文件名带行程单字样且处于打车语境才是行程单；
 * 机票/火车票行程单永远算发票。
 */
export function detectAttachmentKind({ fileName, text }) {
  const name = String(fileName || '');
  const body = String(text || '');
  if (TICKET_NAME.test(name) || TICKET_TEXT.test(body)) { return null; }
  if (FOLIO_NAME.test(name)) { return 'folio'; }
  if (ITINERARY_NAME.test(name) && TAXI_CONTEXT.test(`${name}${body}`)) { return 'itinerary'; }
  return null;
}

/**
 * 从文件名里取金额：水单/行程单常是扫描件或合并 PDF，抽不到正文，
 * 但文件名几乎总写成「260105-260106_北京_住宿_200.00元_水单.pdf」。
 * 金额同时用于展示与配对，取第一个「xx.xx 元」。
 */
export function extractAmountFromFileName(fileName) {
  const match = String(fileName || '').match(/(\d{1,7}(?:\.\d{1,2})?)\s*元/);
  if (!match) { return null; }
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0 || value >= 1000000) { return null; }
  return value.toFixed(2);
}

/** 多张票据打包成的一个文件：名称里的金额是合计，不能当单张金额 */
const BUNDLE_FILE = /(合并|汇总|合计|明细表|批量|打包|多张)/;

/**
 * 判定这份文档是发票、水单还是行程单。
 *
 * 判据优先级：有发票号码 > 文件名附件特征 > 有税务字段 > 水单标题 + 住宿字段。
 * 不能只看「发票」二字——酒店水单几乎都有「如需发票请至前台开具」的提示语。
 */
export function detectDocKind({ text, invoiceNo, amount, fileName }) {
  const fullText = String(text || '');
  if (invoiceNo) { return 'invoice'; }

  // 文件名写着「水单」「行程单」时优先采信：这类单据本来就抽不到发票号
  const named = detectAttachmentKind({ fileName, text: fullText });
  if (named) { return named; }

  if (INVOICE_FIELDS.test(fullText)) { return 'invoice'; }

  const titleHit = FOLIO_TITLE.test(fullText);
  const fieldHit = FOLIO_FIELDS.test(fullText);
  if (titleHit && fieldHit) { return 'folio'; }
  if (titleHit && amount) { return 'folio'; }
  if (fieldHit && amount && !/销售方|购买方/.test(fullText)) { return 'folio'; }
  return 'invoice';
}

/** 水单/住宿：入住与离店日期、晚数 */
function extractStay(text, invoiceDate) {
  const pick = (patterns) => {
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match) {
        const iso = toIsoDate(match[1], match[2], match[3]);
        if (iso) { return iso; }
      }
    }
    return null;
  };

  const stayFrom = pick([
    /入住日期\s*[:：]?\s*(\d{4})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})/,
    /抵店日期\s*[:：]?\s*(\d{4})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})/,
    /入\s*住\s*[:：]?\s*(\d{4})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})/,
  ]) || englishDateAfter(text, EN_ARRIVAL_LABEL);
  const stayTo = pick([
    /离店日期\s*[:：]?\s*(\d{4})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})/,
    /退房日期\s*[:：]?\s*(\d{4})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})/,
    /离\s*店\s*[:：]?\s*(\d{4})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})/,
  ]) || englishDateAfter(text, EN_DEPARTURE_LABEL);

  // 文本里明写「共 N 晚」时以它为准，否则按日期差推算；英文账单写「2 Nights」
  const explicitNights = text.match(/共\s*(\d{1,2})\s*晚|(\d{1,2})\s*晚|\b(\d{1,2})\s*Nights?\b/i);
  let nights = null;
  if (explicitNights) {
    nights = Number(explicitNights[1] || explicitNights[2] || explicitNights[3]);
  } else if (stayFrom && stayTo) {
    const diff = (Date.parse(`${stayTo}T00:00:00Z`) - Date.parse(`${stayFrom}T00:00:00Z`)) / 86400000;
    nights = Number.isFinite(diff) && diff > 0 ? Math.round(diff) : null;
  } else if (stayFrom && invoiceDate) {
    const diff = (Date.parse(`${invoiceDate}T00:00:00Z`) - Date.parse(`${stayFrom}T00:00:00Z`)) / 86400000;
    nights = Number.isFinite(diff) && diff >= 0 && diff <= 30 ? Math.round(diff) : null;
  }
  if (!Number.isFinite(nights) || nights <= 0 || nights > 60) { nights = null; }

  return { stayFrom, stayTo, nights };
}

/** 行程起终点：火车/机票的出发到达站、出租车的上下车地点 */
const ROUTE_STOPWORDS = /合计|金额|票价|税额|日期|名称|地址|电话|编号|发票|酒店|宾馆/;

/**
 * 不能当地名的表头词。
 *
 * 打车票的表头是「出行日期 出发地 到达地 等级 交通工具类型」，
 * 按字符匹配时「出发地」后面紧跟的正是「到达地」，不加黑名单就会把表头
 * 当成地名抽出来——线上真的出现过 route_from=「到达地」、route_to=「等级」。
 */
const ROUTE_VALUE_STOPWORDS = /^(?:出发地?|到达地?|起点|终点|上车地点?|下车地点?|乘车地点|城市|等级|车型|服务商|序号|里程|金额|备注|行程单|打车|出租车|时间)$/;

function cleanStop(value) {
  const text = String(value || '')
    .replace(/[:：].*$/, '')
    .replace(/\s+/g, '')
    .trim();
  if (text.length < 2 || text.length > 20) { return ''; }
  if (ROUTE_STOPWORDS.test(text)) { return ''; }
  if (ROUTE_VALUE_STOPWORDS.test(text)) { return ''; }
  return text;
}

function extractRoute(text) {
  // 1) 显式标签：出发站/到达站、上车地点/下车地点
  const fromLabel = text.match(/(?:出发站|出发地|起点站|乘车地点|上车地点|上车地)\s*[:：]?\s*([^\s,，;；、]{2,20})/);
  const toLabel = text.match(/(?:到达站|到达地|终点站|下车地点|下车地)\s*[:：]?\s*([^\s,，;；、]{2,20})/);
  let routeFrom = cleanStop(fromLabel?.[1]);
  let routeTo = cleanStop(toLabel?.[1]);
  if (routeFrom && routeTo) { return { routeFrom, routeTo }; }

  // 2) 航段式：北京 PEK → 上海 SHA / 北京—上海 / 北京 至 上海
  const segment = text.match(/([一-龥]{2,12})\s*(?:→|—|—|至|-{1,2})\s*([一-龥]{2,12})/);
  if (segment) {
    const a = cleanStop(segment[1]);
    const b = cleanStop(segment[2]);
    if (a && b) {
      return { routeFrom: routeFrom || a, routeTo: routeTo || b };
    }
  }

  // 3) 铁路票面：北京南站 G1 上海虹桥站（站名后跟车次，中间没有箭头）
  const rail = text.match(/([一-龥]{2,10}站)\s*(?:[GDCZTKY]\d{1,4})?\s*([一-龥]{2,10}站)/);
  if (rail) {
    const a = cleanStop(rail[1]);
    const b = cleanStop(rail[2]);
    if (a && b) {
      return { routeFrom: routeFrom || a, routeTo: routeTo || b };
    }
  }

  return { routeFrom, routeTo };
}

// ---------------------------------------------------------------
// 行程段（起点-终点）按表格列抽取
//
// 为什么不能只靠上面的正则：
// 打车票和行程单把地名放在表格列里，地名一长就折成 3-4 行，
// 纯文本还原后与相邻列交错（「示例机场-T2-P8停 / 车楼三层-上车点|示例 / 机场…」），
// 二次拼接既拼不回完整地名，还会把「示例路|示例花园」这种同格换行切成两半。
// 这里改用坐标：定位表头「出发地/到达地」或「起点/终点」两列，
// 按列中心把表头下方所有文字切片，再按行距把续行归到所属行程，最后按 y 拼回。
// ---------------------------------------------------------------

/** 打车票表头写「出发地/到达地」，行程单写「起点/终点」，两种都要认 */
const TRIP_FROM_LABELS = ['出发地', '起点', '上车地点', '上车地', '乘车地点'];
const TRIP_TO_LABELS = ['到达地', '终点', '下车地点', '下车地', '下车点'];

/** 一笔行程的主行：带日期、时间或金额，续行（折行的地名）都不带 */
const TRIP_ANCHOR = /\d{1,4}-\d{1,2}-\d{1,2}|\d{1,2}:\d{2}|[¥￥]?\d+\.\d{2}/;

/**
 * 续行与主行的最大纵向距离（pt）。
 * 折行的地名最多离主行 3 行（约 37pt）；再远就是价税合计、购方地址这类别的区块，
 * 归进来会把「（小写）¥」拼到终点后面。
 */
const TRIP_ROW_GAP = 45;

/** 主行上方的折行（单元格垂直居中时地名会向上溢出）并入本笔的距离上限 */
const TRIP_LEAD_GAP = 30;

function groupFragmentsIntoRows(fragments) {
  const rows = [];
  for (const fragment of fragments) {
    const row = rows.find((candidate) => Math.abs(candidate.y - fragment.y) <= 3);
    if (row) { row.items.push(fragment); } else { rows.push({ y: fragment.y, items: [fragment] }); }
  }
  rows.sort((a, b) => b.y - a.y);
  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
    row.text = row.items.map((item) => item.text).join(' ');
  }
  return rows;
}

/** 找到同时含「起点列」与「终点列」表头的行；两列表头必须从左到右排列 */
function findTripHeader(rows) {
  for (const row of rows) {
    const from = row.items.find((item) => TRIP_FROM_LABELS.includes(item.text.trim()));
    const to = row.items.find((item) => TRIP_TO_LABELS.includes(item.text.trim()));
    if (from && to && to.x > from.x) { return { row, from, to }; }
  }
  return null;
}

/**
 * 用相邻表头的中心点切列：地名的左缘常常比表头还靠左（单元格内边距），
 * 按表头左缘切会把首字切丢，按中心点切则两侧都留有余量。
 */
function columnZone(items, index) {
  const center = (item) => item.x + (item.width || 0) / 2;
  const current = center(items[index]);
  const left = index > 0 ? (center(items[index - 1]) + current) / 2 : current - 80;
  const right = index < items.length - 1 ? (center(items[index + 1]) + current) / 2 : current + 220;
  return { left, right, test: (item) => center(item) >= left && center(item) <= right };
}

/**
 * 同一列里的折行拼回完整地名。
 * 折行处 PDF 常插入竖线分隔，且前后两段往往是同一地名的重复（或「示例路|示例花园」这类
 * 同格并列），取最长的一段既去掉重复，也保住完整写法。
 */
function cleanPlace(raw) {
  const text = String(raw || '').replace(/\s+/g, '').trim();
  if (!text) { return ''; }
  const parts = text.split(/[|｜]/).map((part) => part.trim()).filter(Boolean);
  let value = parts.length > 1
    ? parts.reduce((best, part) => (part.length > best.length ? part : best))
    : (parts[0] || '');
  value = value.replace(/^[、,，;；:：.。]+|[、,，;；:：.。]+$/g, '');
  if (value.length < 2 || value.length > 40) { return ''; }
  if (ROUTE_VALUE_STOPWORDS.test(value)) { return ''; }
  if (!/[一-龥A-Za-z]/.test(value)) { return ''; }
  return value;
}

function extractLegsFromFragments(fragments) {
  if (!Array.isArray(fragments) || fragments.length === 0) { return []; }
  const rows = groupFragmentsIntoRows(fragments);
  const header = findTripHeader(rows);
  if (!header) { return []; }

  const headerItems = header.row.items.filter((item) => item.x >= 0);
  const fromIndex = headerItems.findIndex((item) => item === header.from);
  const toIndex = headerItems.findIndex((item) => item === header.to);
  if (fromIndex < 0 || toIndex < 0) { return []; }
  const fromZone = columnZone(headerItems, fromIndex);
  const toZone = columnZone(headerItems, toIndex);

  const body = rows.filter((row) => row.y < header.row.y - 1);
  // 主行优先认「带日期/时间」的行：金额行在票面里还有「价税合计」，
  // 把它当主行会把合计行下面的购方地址、备注也拉进来，凭空多出一段垃圾行程
  let anchors = body.filter((row) => /\d{1,4}-\d{1,2}-\d{1,2}|\d{1,2}:\d{2}/.test(row.text));
  if (anchors.length === 0) {
    anchors = body.filter((row) => TRIP_ANCHOR.test(row.text));
  }

  /**
   * 按纵向顺序扫描归属，而不是「找最近的锚」。
   *
   * 最近锚会出错：上一笔的折行有时离下一笔更近（表格行距大一倍时），
   * 结果上一笔的「…中心中央公园店)」被拼到下一笔的起点前面。
   * 顺序扫描只往前归：主行上方的折行先挂起，遇到主行再并入；主行下方的折行
   * 归当前这一笔，超出行距的（价税合计、购方地址）直接丢弃。
   */
  const groups = [];
  const pending = [];
  if (anchors.length === 0) {
    if (body.length > 0) { groups.push({ y: body[0].y, rows: body.slice() }); }
  } else {
    let current = null;
    for (const row of body) {
      if (anchors.includes(row)) {
        current = { y: row.y, rows: [row] };
        for (const waiting of pending.splice(0)) {
          if (Math.abs(waiting.y - row.y) <= TRIP_LEAD_GAP) { current.rows.push(waiting); }
        }
        groups.push(current);
        continue;
      }
      if (current && Math.abs(current.y - row.y) <= TRIP_ROW_GAP) {
        current.rows.push(row);
      } else {
        pending.push(row);
      }
    }
  }

  const collect = (groupRows, zone) => {
    const picked = [];
    for (const row of groupRows) {
      for (const item of row.items) { if (zone.test(item)) { picked.push(item); } }
    }
    picked.sort((a, b) => (b.y - a.y) || (a.x - b.x));
    return cleanPlace(picked.map((item) => item.text).join(''));
  };

  const legs = [];
  for (const group of groups) {
    const from = collect(group.rows, fromZone);
    const to = collect(group.rows, toZone);
    if (!from && !to) { continue; }
    legs.push({ from, to });
  }
  return legs;
}

/**
 * 从整份 PDF 的带坐标片段里抽出行程段。
 *
 * 打车票与行程单都是「一票一段」，但一张行程单也可能列多笔行程，
 * 所以返回数组、保留原始顺序，摘要再决定怎么拼。
 *
 * @param {Array<Array<{ text: string, x: number, y: number, width: number }>>} fragmentPages
 * @returns {Array<{ from: string, to: string }>}
 */
export function extractTripLegs(fragmentPages) {
  if (!Array.isArray(fragmentPages)) { return []; }
  const legs = [];
  for (const fragments of fragmentPages) {
    legs.push(...extractLegsFromFragments(fragments));
    // 一单行程单不会超过十几笔，抽到 8 段就够摘要用了，避免超大 PDF 拖慢解析
    if (legs.length >= 8) { break; }
  }
  return legs;
}


// ---------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------

/**
 * @param {{
 *   text: string, lines?: string[], fileName?: string, pageCount?: number,
 *   fragmentPages?: Array<Array<{ text: string, x: number, y: number, width: number }>>,
 * }} input
 */
export function parseInvoice(input) {
  const text = String(input.text || '');
  const fileName = String(input.fileName || '');
  const fragmentPages = Array.isArray(input.fragmentPages) ? input.fragmentPages : [];
  const lines = Array.isArray(input.lines) && input.lines.length > 0
    ? input.lines
    : text.split('\n').map((line) => line.trim()).filter(Boolean);

  const invoiceNo = extractInvoiceNo(text);
  const invoiceDate = extractInvoiceDate(text);
  let amount = extractAmount(text);
  const taxAmount = extractTaxAmount(text);

  // 扫描件、合并 PDF、Word 水单常常抽不到正文，此时文件名是唯一线索：
  // 「260105_北京→上海_高铁_100.00元_发票.pdf」里的金额与类别都比空值可靠。
  // 名称里带「合并/汇总」的是多张票据的打包件，金额不能当单张用。
  const thinText = text.replace(/\s/g, '').length < 40;
  let amountFromFileName = false;
  if (!amount && !BUNDLE_FILE.test(fileName)) {
    const fromName = extractAmountFromFileName(fileName);
    if (fromName) {
      amount = fromName;
      amountFromFileName = true;
    }
  }

  const docKind = detectDocKind({ text, invoiceNo, amount, fileName });
  const isFolio = docKind === 'folio';
  const isItinerary = docKind === 'itinerary';
  /** 水单/行程单都是附在发票后面的佐证材料，不单独构成一笔报销 */
  const isAttachment = isFolio || isItinerary;

  // 水单没有「销售方/购买方」标签，酒店名就是唯一的机构名，取标题行
  const names = collectPartyNames(lines);
  let seller = extractPartyByLabel(lines, '销售方')
    || (isFolio ? (extractFolioHotel(lines) || names[0]) : (isAttachment ? '' : names[1]))
    || '';
  // 两列排版把「销售方」标签拆散时的结构兜底
  if (!seller) { seller = extractSellerFromSideBySide(lines); }
  const buyer = extractPartyByLabel(lines, '购买方') || (isAttachment ? '' : names[0]) || '';

  // 铁路电子客票票面不印「销售方」栏（只有「中国铁路」抬头 + 税务局监制章），
  // 承运与开票主体就是中国铁路，按票种补齐，避免每张高铁票都挂一条缺销售方的红字
  const isRailTicket = /铁路电子客票/.test(text);
  if (!seller && isRailTicket) { seller = '中国铁路'; }

  const itemName = extractItemName(lines);
  // 没有文字层时拿文件名当项目名称参与分类，「高铁」「打车」这类词就在文件名里
  const nameHint = thinText ? fileName.replace(/\.[a-z0-9]{1,5}$/i, '') : '';
  const classification = classifyCategory({ itemName: itemName || nameHint, seller, text });

  // 水单没有税务字段，住宿信息只能从「入住/离店日期」里取
  const stay = isFolio ? extractStay(text, invoiceDate) : { stayFrom: null, stayTo: null, nights: null };
  // 附件（水单/行程单）的正文是表格而不是票面，正则抽出来的「起终点」多半是表头词，
  // 一律清空，等下面按列抽取再填
  const route = isAttachment ? { routeFrom: '', routeTo: '' } : extractRoute(text);

  // 打车票与行程单：按表格列抽「出发地/到达地」「起点/终点」，比正则可靠得多，
  // 抽到了就以它为准（正则在表格式版面上会把「到达地」「等级」这种表头当成地名）
  const tripLegs = extractTripLegs(fragmentPages);
  if (tripLegs.length > 0) {
    if (tripLegs[0].from) { route.routeFrom = tripLegs[0].from; }
    if (tripLegs[0].to) { route.routeTo = tripLegs[0].to; }
  }

  const issues = [];
  let confidence = 1;

  if (isAttachment) {
    // 附件只校验金额：金额是它与宿主发票配对的主键，缺了就配不上
    if (!amount) {
      confidence -= 0.6;
      issues.push({
        code: 'missing_amount',
        field: 'amount',
        label: isFolio ? '未识别到结账金额' : '未识别到行程金额',
      });
    }
    if (isFolio && !seller) {
      confidence -= 0.2;
      issues.push({ code: 'missing_seller', field: 'seller', label: '未识别到酒店名称' });
    }
  } else {
    if (!invoiceNo) {
      confidence -= 0.3;
      issues.push({ code: 'missing_invoice_no', field: 'invoiceNo', label: '未识别到发票号码' });
    }
    if (!invoiceDate) {
      confidence -= 0.25;
      issues.push({ code: 'missing_date', field: 'invoiceDate', label: '未识别到开票日期' });
    }
    if (!amount) {
      confidence -= 0.5;
      issues.push({ code: 'missing_amount', field: 'amount', label: '未识别到价税合计金额' });
    } else if (amountFromFileName) {
      // 金额是从文件名推出来的，能用但要人核一眼
      confidence -= 0.1;
      issues.push({ code: 'amount_from_name', field: 'amount', label: '金额取自文件名，请核对' });
    }
    if (!seller) {
      confidence -= 0.1;
      issues.push({ code: 'missing_seller', field: 'seller', label: '未识别到销售方名称' });
    }
    if (classification.category === 'other' && classification.score === 0) {
      confidence -= 0.15;
      issues.push({ code: 'unknown_category', field: 'category', label: '无法判断费用类别，请选择' });
    }
    if (text.replace(/\s/g, '').length < 40) {
      confidence -= 0.6;
      issues.push({
        code: 'no_text_layer',
        field: 'file',
        label: '这份 PDF 没有可提取的文字层（可能是扫描件或图片），请手动补录关键信息',
      });
    }
  }

  const score = Math.max(0, Math.min(1, Number(confidence.toFixed(2))));
  const status = score >= REVIEW_THRESHOLD && !issues.some((issue) => issue.code === 'no_text_layer')
    ? 'parsed'
    : 'needs_review';

  return {
    docKind,
    invoiceNo,
    invoiceDate,
    amount,
    taxAmount,
    seller,
    buyer,
    itemName,
    // 附件不参与关键词打分：水单归住宿、行程单归打车，最终以宿主发票为准
    category: isFolio ? 'hotel' : (isItinerary ? 'transport' : classification.category),
    subCategory: isFolio ? 'hotel' : (isItinerary ? 'taxi' : classification.subCategory),
    confidence: score,
    status,
    issues,
    nights: stay.nights,
    stayFrom: stay.stayFrom,
    stayTo: stay.stayTo,
    routeFrom: route.routeFrom,
    routeTo: route.routeTo,
    /** 行程段（起点/终点），打车票一般 1 段，行程单可能有几段；首页摘要直接用它 */
    tripLegs,
    matchedKeywords: classification.matched.slice(0, 5),
    invoiceType: isAttachment
      ? docKind
      : (invoiceNo.length >= 20 ? 'digital' : (invoiceNo ? 'legacy' : 'unknown')),
    rawText: text.slice(0, 8000),
  };
}

/** 发票是否已超过 90 天时效（按开票日期与今天比较） */
export function isInvoiceExpired(invoiceDate, today = new Date()) {
  if (!invoiceDate) { return false; }
  const issued = Date.parse(`${invoiceDate}T00:00:00Z`);
  if (!Number.isFinite(issued)) { return false; }
  const todayText = today.toISOString().slice(0, 10);
  const current = Date.parse(`${todayText}T00:00:00Z`);
  const days = Math.floor((current - issued) / 86400000);
  return days > INVOICE_EXPIRE_DAYS;
}
