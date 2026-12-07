/**
 * 附件重命名（对齐已安装的 invoice-naming 技能规范 v3.0）
 *
 * 规范格式：
 *   类别序-类别_日期_地点_类别_金额元_票据类型.扩展名
 * 例：3-住宿_260105-260106_北京_住宿_200.00元_发票.pdf
 *
 * 这个模块只做「算名字」，不落库：
 *   planAttachmentNames() 给出每张单据的现名、建议名、状态与原因，
 *   路由层 preview 直接返回、apply 时把 status=rename 的写回 file_name。
 *
 * 三条与业务强绑定的约定：
 * 1. 已经合规的名字不再改写——用户/历史处理过的人工修正（住宿起止日、
 *    打车业务日）比解析字段更可靠，重命名只做「补前缀 / 修金额 / 改结构」。
 * 2. 水单、行程单跟随宿主发票的日期、地点、金额，保证同笔业务除末段外完全同名，
 *    这样按名称升序时「发票 → 水单 → 行程单」天然相邻（规范第 6 节）。
 * 3. 合并件（票据原件合并 / 费用报销首页）保留原名，否则会影响与 OA 对单。
 */

import path from 'node:path';

// ---------------------------------------------------------------- 规范常量

const KIND_ORDER = {
  高铁: 1,
  火车: 1,
  机票: 1,
  打车: 2,
  住宿: 3,
  餐饮: 4,
  配送: 4,
};

const ORDER_PREFIX = { 1: '交通', 2: '打车', 3: '住宿', 4: '餐饮' };

const DOC_TYPES = { invoice: '发票', folio: '水单', itinerary: '行程单' };

const TRANSPORT_KINDS = new Set(['高铁', '火车', '机票']);

const ALLOWED_EXT = new Set(['.pdf', '.doc', '.docx']);

/** 规范里的正则口径，与技能脚本 invoice_name.py 保持一致 */
const NAME_RE = /^(?:(\d)-([^_]+)_)?(\d{6}(?:-\d{6})?)_([^_]+)_([^_]+)_(\d+(?:\.\d{1,2})?)元_(发票|行程单|水单)$/;

/** 汇总/合并件不参与改名（规范硬性禁止项第 8 条） */
const BUNDLE_NAME = /合并|汇总|票据原件|费用报销|报销单|单据首页/;

/** 字段内禁止出现的字符：下划线是段分隔符，空格与全角标点会破坏目录排序 */
const FORBIDDEN_CHARS = /[\s_()（）[\]【】,，、;；:：!！'"“”‘’￥$#@&*+|\\/?<>~`]/g;

/**
 * 城市清单：用来从「示例酒店管理有限公司」这类商户全称里认出城市。
 * 取最后一个命中，因为分支机构名通常把所在地写在末尾
 * （示例连锁酒店…北京朝阳分店 → 北京，而不是总部所在的上海）。
 */
const CITY_TEXT = `
北京 上海 天津 重庆
广州 深圳 珠海 汕头 佛山 韶关 湛江 肇庆 江门 茂名 惠州 梅州 汕尾 河源 阳江 清远 东莞 中山 潮州 揭阳 云浮
杭州 宁波 温州 嘉兴 湖州 绍兴 金华 衢州 舟山 台州 丽水
南京 无锡 徐州 常州 苏州 南通 连云港 淮安 盐城 扬州 镇江 泰州 宿迁
合肥 芜湖 蚌埠 淮南 马鞍山 淮北 铜陵 安庆 黄山 滁州 阜阳 宿州 六安 亳州 池州 宣城
福州 厦门 莆田 三明 泉州 漳州 南平 龙岩 宁德
南昌 景德镇 萍乡 九江 新余 鹰潭 赣州 吉安 宜春 抚州 上饶
济南 青岛 淄博 枣庄 东营 烟台 潍坊 济宁 泰安 威海 日照 临沂 德州 聊城 滨州 菏泽
郑州 开封 洛阳 平顶山 安阳 鹤壁 新乡 焦作 濮阳 许昌 漯河 三门峡 南阳 商丘 信阳 周口 驻马店
武汉 黄石 十堰 宜昌 襄阳 鄂州 荆门 孝感 荆州 黄冈 咸宁 随州
长沙 株洲 湘潭 衡阳 邵阳 岳阳 常德 张家界 益阳 郴州 永州 怀化 娄底
南宁 柳州 桂林 梧州 北海 防城港 钦州 贵港 玉林 百色 贺州 河池 来宾 崇左
海口 三亚 儋州
成都 自贡 攀枝花 泸州 德阳 绵阳 广元 遂宁 内江 乐山 南充 眉山 宜宾 广安 达州 雅安 巴中 资阳
贵阳 六盘水 遵义 安顺 毕节 铜仁
昆明 曲靖 玉溪 保山 昭通 丽江 普洱 临沧
拉萨 日喀则 昌都 林芝
西安 铜川 宝鸡 咸阳 渭南 延安 汉中 榆林 安康 商洛
兰州 嘉峪关 金昌 白银 天水 武威 张掖 平凉 酒泉 庆阳 定西 陇南
西宁 海东
银川 石嘴山 吴忠 固原 中卫
乌鲁木齐 克拉玛依 吐鲁番 哈密
呼和浩特 包头 乌海 赤峰 通辽 鄂尔多斯 呼伦贝尔 巴彦淖尔 乌兰察布
沈阳 大连 鞍山 抚顺 本溪 丹东 锦州 营口 阜新 辽阳 盘锦 铁岭 朝阳 葫芦岛
长春 吉林 四平 辽源 通化 白山 松原 白城
哈尔滨 齐齐哈尔 鸡西 鹤岗 双鸭山 大庆 伊春 佳木斯 七台河 牡丹江 黑河 绥化
太原 大同 阳泉 长治 晋城 朔州 晋中 运城 忻州 临汾 吕梁
石家庄 唐山 秦皇岛 邯郸 邢台 保定 张家口 承德 沧州 廊坊 衡水
义乌 昆山 常熟 张家港 江阴 宜兴 慈溪 余姚 诸暨 温岭 瑞安 乐清 桐乡 海宁 晋江 石狮 福清 南安
龙口 招远 蓬莱 荣成 文登 胶州 即墨 寿光 诸城 邹城 滕州 新泰 肥城 丹阳 扬中 句容 高邮 仪征
泰兴 靖江 如皋 海门 启东 溧阳 金坛 邳州 新沂 东台 兴化 宁国 广德 永康 东阳 临海 玉环 嵊州
平湖 嘉善 德清 长兴 安吉 象山 宁海 奉化
`;

const CITIES = [...new Set(CITY_TEXT.split(/\s+/).filter(Boolean))]
  .sort((a, b) => b.length - a.length || a.localeCompare(b, 'zh-CN'));

/**
 * 英文城市名 → 中文。
 *
 * 外资/境外酒店的水单只有英文抬头（Example Hotel Beijing），
 * 中文城市清单一个都命中不了，最后只能落到「本批城市」兜底。
 * 规范要求文件名里的地点必须是中文，所以这里补一层对照表：
 * 只认完整单词，宁缺毋滥——认不出来时交给用户填的「本批城市」，不瞎猜。
 */
const EN_CITY_TEXT = `
Beijing 北京 Shanghai 上海 Tianjin 天津 Chongqing 重庆
Guangzhou 广州 Shenzhen 深圳 Zhuhai 珠海 Shantou 汕头 Foshan 佛山 Shaoguan 韶关 Zhanjiang 湛江
Zhaoqing 肇庆 Jiangmen 江门 Maoming 茂名 Huizhou 惠州 Meizhou 梅州 Shanwei 汕尾 Heyuan 河源
Yangjiang 阳江 Qingyuan 清远 Dongguan 东莞 Zhongshan 中山 Chaozhou 潮州 Jieyang 揭阳 Yunfu 云浮
Hangzhou 杭州 Ningbo 宁波 Wenzhou 温州 Jiaxing 嘉兴 Huzhou 湖州 Shaoxing 绍兴 Jinhua 金华
Quzhou 衢州 Zhoushan 舟山 Taizhou 台州 Lishui 丽水
Nanjing 南京 Wuxi 无锡 Xuzhou 徐州 Changzhou 常州 Suzhou 苏州 Nantong 南通 Lianyungang 连云港
Huaian 淮安 Yancheng 盐城 Yangzhou 扬州 Zhenjiang 镇江 Suqian 宿迁
Hefei 合肥 Wuhu 芜湖 Bengbu 蚌埠 Huainan 淮南 Maanshan 马鞍山 Anqing 安庆 Huangshan 黄山
Chuzhou 滁州 Fuyang 阜阳 Luan 六安 Bozhou 亳州 Chizhou 池州 Xuancheng 宣城
Fuzhou 福州 Xiamen 厦门 Putian 莆田 Sanming 三明 Quanzhou 泉州 Zhangzhou 漳州 Nanping 南平
Longyan 龙岩 Ningde 宁德
Nanchang 南昌 Jingdezhen 景德镇 Pingxiang 萍乡 Jiujiang 九江 Xinyu 新余 Yingtan 鹰潭
Ganzhou 赣州 Jian 吉安 Yichun 宜春 Shangrao 上饶
Jinan 济南 Qingdao 青岛 Zibo 淄博 Zaozhuang 枣庄 Dongying 东营 Yantai 烟台 Weifang 潍坊
Jining 济宁 Taian 泰安 Weihai 威海 Rizhao 日照 Linyi 临沂 Dezhou 德州 Liaocheng 聊城
Binzhou 滨州 Heze 菏泽
Zhengzhou 郑州 Kaifeng 开封 Luoyang 洛阳 Pingdingshan 平顶山 Anyang 安阳 Xinxiang 新乡
Jiaozuo 焦作 Xuchang 许昌 Luohe 漯河 Sanmenxia 三门峡 Nanyang 南阳 Shangqiu 商丘
Xinyang 信阳 Zhoukou 周口 Zhumadian 驻马店
Wuhan 武汉 Huangshi 黄石 Shiyan 十堰 Yichang 宜昌 Xiangyang 襄阳 Ezhou 鄂州 Jingmen 荆门
Xiaogan 孝感 Jingzhou 荆州 Huanggang 黄冈 Xianning 咸宁 Suizhou 随州
Changsha 长沙 Zhuzhou 株洲 Xiangtan 湘潭 Hengyang 衡阳 Shaoyang 邵阳 Yueyang 岳阳
Changde 常德 Zhangjiajie 张家界 Yiyang 益阳 Chenzhou 郴州 Yongzhou 永州 Huaihua 怀化
Loudi 娄底
Nanning 南宁 Liuzhou 柳州 Guilin 桂林 Wuzhou 梧州 Beihai 北海 Fangchenggang 防城港
Qinzhou 钦州 Guigang 贵港 Yulin 玉林 Baise 百色 Hezhou 贺州 Hechi 河池 Laibin 来宾
Chongzuo 崇左
Haikou 海口 Sanya 三亚 Danzhou 儋州
Chengdu 成都 Zigong 自贡 Panzhihua 攀枝花 Luzhou 泸州 Deyang 德阳 Mianyang 绵阳
Guangyuan 广元 Suining 遂宁 Neijiang 内江 Leshan 乐山 Nanchong 南充 Meishan 眉山
Yibin 宜宾 GuangAn 广安 Dazhou 达州 Yaan 雅安 Bazhong 巴中 Ziyang 资阳
Guiyang 贵阳 Liupanshui 六盘水 Zunyi 遵义 Anshun 安顺 Bijie 毕节 Tongren 铜仁
Kunming 昆明 Qujing 曲靖 Yuxi 玉溪 Baoshan 保山 Zhaotong 昭通 Lijiang 丽江 PuEr 普洱
Lincang 临沧
Lhasa 拉萨 Shigatse 日喀则 Qamdo 昌都 Nyingchi 林芝
Xian 西安 Tongchuan 铜川 Baoji 宝鸡 Xianyang 咸阳 Weinan 渭南 Yanan 延安
Hanzhong 汉中 Ankang 安康 Shangluo 商洛
Lanzhou 兰州 Jiayuguan 嘉峪关 Jinchang 金昌 Baiyin 白银 Tianshui 天水 Wuwei 武威
Zhangye 张掖 Pingliang 平凉 Jiuquan 酒泉 Qingyang 庆阳 Dingxi 定西 Longnan 陇南
Xining 西宁 Haidong 海东
Yinchuan 银川 Shizuishan 石嘴山 Wuzhong 吴忠 Guyuan 固原 Zhongwei 中卫
Urumqi 乌鲁木齐 Karamay 克拉玛依 Turpan 吐鲁番 Hami 哈密
Hohhot 呼和浩特 Baotou 包头 Wuhai 乌海 Chifeng 赤峰 Tongliao 通辽 Ordos 鄂尔多斯
Hulunbuir 呼伦贝尔 Bayannur 巴彦淖尔 Ulanqab 乌兰察布
Shenyang 沈阳 Dalian 大连 Anshan 鞍山 Fushun 抚顺 Benxi 本溪 Dandong 丹东 Jinzhou 锦州
Yingkou 营口 Fuxin 阜新 Liaoyang 辽阳 Panjin 盘锦 Tieling 铁岭 Chaoyang 朝阳 Huludao 葫芦岛
Changchun 长春 Jilin 吉林 Siping 四平 Liaoyuan 辽源 Tonghua 通化 Baishan 白山 Songyuan 松原
Baicheng 白城
Harbin 哈尔滨 Qiqihar 齐齐哈尔 Jixi 鸡西 Hegang 鹤岗 Shuangyashan 双鸭山 Daqing 大庆
Jiamusi 佳木斯 Qitaihe 七台河 Mudanjiang 牡丹江 Heihe 黑河 Suihua 绥化
Taiyuan 太原 Datong 大同 Yangquan 阳泉 Changzhi 长治 Jincheng 晋城 Shuozhou 朔州
Jinzhong 晋中 Yuncheng 运城 Xinzhou 忻州 Linfen 临汾 Lvliang 吕梁
Shijiazhuang 石家庄 Tangshan 唐山 Qinhuangdao 秦皇岛 Handan 邯郸 Xingtai 邢台 Baoding 保定
Zhangjiakou 张家口 Chengde 承德 Cangzhou 沧州 Langfang 廊坊 Hengshui 衡水
Yiwu 义乌 Kunshan 昆山 Changshu 常熟 Zhangjiagang 张家港 Jiangyin 江阴 Yixing 宜兴
Cixi 慈溪 Yuyao 余姚 Zhuji 诸暨 Wenling 温岭 Ruian 瑞安 Yueqing 乐清 Tongxiang 桐乡
Haining 海宁 Jinjiang 晋江 Shishi 石狮 Fuqing 福清 Nanan 南安
`;

const EN_CITIES = new Map();
for (const line of EN_CITY_TEXT.split('\n')) {
  const tokens = line.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const name = tokens[i].toUpperCase();
    // 同一拼写只保留第一次出现的（Taizhou 这类重名城市只认第一个，宁可交给人工）
    if (!EN_CITIES.has(name)) { EN_CITIES.set(name, tokens[i + 1]); }
  }
}

/** 从英文串里找城市名：按单词逐个对照，取第一个命中（店名把城市放在品牌之后） */
function englishCity(text) {
  const words = String(text || '').match(/[A-Za-z][A-Za-z'’-]{1,}/g);
  if (!words) { return ''; }
  for (const word of words) {
    const key = word.replace(/['’]/g, '').toUpperCase();
    const city = EN_CITIES.get(key);
    if (city) { return city; }
  }
  return '';
}

// ---------------------------------------------------------------- 基础工具

function splitExt(fileName) {
  const ext = path.extname(String(fileName || ''));
  return { stem: String(fileName || '').slice(0, String(fileName || '').length - ext.length), ext };
}

/** 解析已合规的文件名（不含扩展名），不合规返回 null */
export function parseCompliantName(fileName) {
  const { stem, ext } = splitExt(fileName);
  const match = NAME_RE.exec(stem);
  if (!match) { return null; }
  return {
    order: match[1] ? Number(match[1]) : null,
    prefix: match[2] || '',
    date: match[3],
    place: match[4],
    kind: match[5],
    amount: match[6],
    docType: match[7],
    ext: ext.toLowerCase(),
  };
}

/** 去掉行政后缀与禁用字符，只留可入文件名的部分 */
function tidyPlace(value) {
  return String(value || '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(FORBIDDEN_CHARS, '')
    .replace(/(?:市|省|特别行政区)$/, '')
    .slice(0, 24);
}

function isIsoDate(value) {
  const text = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) { return false; }
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

function isoOf(value) {
  const text = String(value || '');
  return isIsoDate(text.slice(0, 10)) ? text.slice(0, 10) : '';
}

/** 2026-01-05 → 260105 */
function ymd(iso) {
  if (!isIsoDate(iso)) { return ''; }
  const [year, month, day] = iso.split('-');
  return `${year.slice(2)}${month}${day}`;
}

function addDays(iso, days) {
  if (!isIsoDate(iso) || !Number.isFinite(days)) { return ''; }
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function daysBetween(a, b) {
  if (!isIsoDate(a) || !isIsoDate(b)) { return Number.POSITIVE_INFINITY; }
  return Math.abs((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
}

/** 住宿段：同日只写一天，跨日写「入住-离店」 */
function rangeText(from, to) {
  if (!from) { return ''; }
  if (!to || to === from) { return ymd(from); }
  return `${ymd(from)}-${ymd(to)}`;
}

// ---------------------------------------------------------------- 城市识别

function tidyCity(raw) {
  const city = String(raw || '')
    .replace(/^[省自区]+/, '')
    .replace(/(?:市|省|区|县|特别行政区)$/, '');
  return /^[\u4e00-\u9fa5]{2,4}$/.test(city) ? city : '';
}

/**
 * 从任意文本里取城市：
 * 1) 显式「XX市」（先剥掉开头的省名，避免把「广东省深圳」整段当成城市）；
 * 2) 城市清单命中，取最后一个（分支机构名把所在地写在末尾）；
 * 3) 站名兜底：「曲阜东站」→ 曲阜。
 */
export function cityFrom(text) {
  const raw = String(text || '').trim();
  if (!raw) { return ''; }
  const body = raw.replace(/^[\u4e00-\u9fa5]{2,7}?(?:省|自治区|特别行政区)/, '');

  let explicit = '';
  let explicitIndex = -1;
  const re = /([\u4e00-\u9fa5]{2,3})市/g;
  let match;
  while ((match = re.exec(body)) !== null) {
    const city = tidyCity(match[1]);
    if (city) {
      explicit = city;
      explicitIndex = match.index;
    }
  }

  let dict = '';
  let dictIndex = -1;
  for (const city of CITIES) {
    const index = body.lastIndexOf(city);
    if (index > dictIndex) {
      dict = city;
      dictIndex = index;
    }
  }

  const best = dictIndex >= explicitIndex ? dict : explicit;
  if (best) { return best; }
  // 中文一个都没命中时才查英文对照表：外资酒店水单只写英文抬头
  const byStation = stationCity(body);
  if (byStation) { return byStation; }
  return englishCity(body);
}

function stationCity(text) {
  const raw = String(text || '').replace(/[（(][^）)]*[）)]/g, '').trim();
  if (!/站$/.test(raw)) { return ''; }
  const city = tidyCity(
    raw.replace(/站$/, '').replace(/[东南西北]$/, '').replace(/^.*?(?:省|自治区)/, ''),
  );
  return city;
}

// ---------------------------------------------------------------- 字段推导

function isAttachment(invoice) {
  return invoice.docKind === 'folio' || invoice.docKind === 'itinerary';
}

/** 票面/类别 → 规范里的 5 个类别之一 */
function deriveKind(invoice) {
  if (invoice.docKind === 'folio') { return '住宿'; }
  if (invoice.docKind === 'itinerary') { return '打车'; }

  if (invoice.category === 'hotel') { return '住宿'; }
  if (invoice.category === 'meal') {
    const text = `${invoice.itemName || ''}${invoice.seller || ''}`;
    return /配送|快递|跑腿|同城|闪送/.test(text) ? '配送' : '餐饮';
  }
  if (invoice.category === 'transport') {
    if (invoice.subCategory === 'taxi') { return '打车'; }
    if (invoice.subCategory === 'flight') { return '机票'; }
    if (invoice.subCategory === 'train') {
      const text = `${invoice.itemName || ''}${invoice.seller || ''}${invoice.fileName || ''}`;
      if (/(?:^|[^A-Z])[GDC]\d{1,4}|高铁|动车|城际/.test(text)) { return '高铁'; }
      if (/火车|普快|特快|直达|快速|^[KTZ]\d{1,4}/.test(text)) { return '火车'; }
      // 电子客票默认按高铁写，符合多数差旅场景；只影响类别段，组别仍是 1-交通
      return '高铁';
    }
    return ''; // 轮船等不在规范类别内
  }
  return '';
}

/** 同组类别可沿用旧名里的写法（高铁/火车/机票 同属 1-交通，不强行改写） */
function sameGroup(a, b) {
  return Boolean(KIND_ORDER[a]) && KIND_ORDER[a] === KIND_ORDER[b];
}

/**
 * 打车业务日：滴滴/高德常事后批量开票，多张票开票日相同，
 * 只有票面上的乘车日能区分。取票面里最早且不晚于开票日的日期
 * （一票多行程时即首个乘车日，符合规范第 5 条）。
 */
function businessDate(rawText, invoiceDate) {
  const text = String(rawText || '');
  const base = isoOf(invoiceDate);
  const found = [];
  const re = /(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const iso = `${match[1]}-${String(match[2]).padStart(2, '0')}-${String(match[3]).padStart(2, '0')}`;
    if (isIsoDate(iso)) { found.push(iso); }
  }
  if (found.length === 0) { return base; }
  const earliest = found.sort()[0];
  if (!base) { return earliest; }
  const gap = (Date.parse(`${base}T00:00:00Z`) - Date.parse(`${earliest}T00:00:00Z`)) / 86400000;
  // 只在合理区间内采信：跨年太久或晚于开票日的日期多半是别的字段
  return gap >= 0 && gap <= 45 ? earliest : base;
}

/** 住宿起止日：自身字段 → 挂着的水单 → 宿主发票 → 用晚数倒推 */
function stayRange(invoice, parent, children) {
  const sources = [invoice, ...(children || []), parent].filter(Boolean);
  for (const item of sources) {
    const from = isoOf(item.stayFrom);
    const to = isoOf(item.stayTo);
    if (from && to) { return rangeText(from, to); }
  }
  for (const item of sources) {
    const from = isoOf(item.stayFrom);
    if (from && Number(item.nights) > 0) { return rangeText(from, addDays(from, Number(item.nights))); }
  }
  for (const item of sources) {
    const to = isoOf(item.invoiceDate);
    if (to && Number(item.nights) > 0) { return rangeText(addDays(to, -Number(item.nights)), to); }
  }
  return '';
}

/**
 * 计算一条单据的可命名字段。
 * parent / parentFields 只对水单、行程单有意义：同一笔业务要与宿主发票同名。
 */
function resolveFields(invoice, context) {
  const { parent, parentFields, children, travel, rawText, fallbackCity } = context;
  const parsed = parseCompliantName(invoice.fileName);
  /** problems 阻断改名；notes 只是提醒（例如住宿缺入住日，按开票日兜底） */
  const problems = [];
  const notes = [];

  // ---- 类别 --------------------------------------------------
  const derived = deriveKind(invoice);
  let kind = '';
  if (parsed && parsed.kind && sameGroup(parsed.kind, derived)) {
    kind = parsed.kind;
  } else if (derived) {
    kind = derived;
  } else if (parsed && KIND_ORDER[parsed.kind]) {
    kind = parsed.kind;
  } else {
    problems.push('费用类别不在命名规范内（交通/打车/住宿/餐饮）');
  }

  // ---- 金额 --------------------------------------------------
  // 已经合规的旧名优先沿用其金额：可能是人工核对过的口径，
  // 贸然用解析值覆盖会把核对过的结果改错（价税合计与合计不一致时尤其明显）。
  const parsedAmount = parsed && Number(parsed.amount) > 0 && KIND_ORDER[parsed.kind]
    ? Number(parsed.amount)
    : null;
  let amount = null;
  if (parsedAmount !== null) {
    amount = parsedAmount;
  } else if (isAttachment(invoice) && parentFields && parentFields.amount !== null) {
    // 水单/行程单与发票是同一笔业务：沿用发票金额，保证「除末段外完全同名」
    amount = parentFields.amount;
  } else if (invoice.amount !== null && invoice.amount !== undefined && invoice.amount !== '') {
    amount = Number(invoice.amount);
  }
  if (amount === null || !Number.isFinite(amount) || amount < 0) {
    amount = null;
    problems.push('金额未识别');
  }

  // ---- 日期 --------------------------------------------------
  let date = '';
  const stay = kind === '住宿' ? stayRange(invoice, parent, children) : '';
  if (kind === '住宿') {
    date = stay || (parsed ? parsed.date : '');
    // 水单自己常只抽到入住日/开票日，跟着宿主发票写，两张票才同名
    if (!date && isAttachment(invoice) && parentFields) { date = parentFields.date; }
    if (!date) {
      const issued = isoOf(invoice.invoiceDate) || (parent ? isoOf(parent.invoiceDate) : '');
      date = ymd(issued);
      if (date) { notes.push('缺入住/离店日期，按开票日命名，建议补登水单'); }
    }
  } else {
    date = parsed ? parsed.date : '';
    if (!date && isAttachment(invoice) && parentFields) { date = parentFields.date; }
    if (!date) {
      const issued = isoOf(invoice.invoiceDate)
        || (parent ? isoOf(parent.invoiceDate) : '');
      // 打车与铁路票常事后批量开票：票面里的乘车日才是业务日
      const byBusiness = invoice.category === 'transport' || invoice.docKind === 'itinerary'
        ? businessDate(rawText, issued)
        : issued;
      date = ymd(byBusiness);
    }
  }
  if (!date) { problems.push('日期未识别'); }

  // ---- 地点 --------------------------------------------------
  let place = '';
  if (TRANSPORT_KINDS.has(kind)) {
    const from = cityFrom(invoice.routeFrom);
    const to = cityFrom(invoice.routeTo);
    if (from && to) {
      place = `${from}→${to}`;
    } else if (parsed && parsed.place.includes('→')) {
      place = tidyPlace(parsed.place);
    }
    if (!place) { problems.push('交通票未识别到出发/到达城市'); }
  } else {
    // 已合规的旧名里的地点优先（人工核过），其余按「票面 → 平台 → 出差单」推导
    if (parsed && parsed.place && !parsed.place.includes('→')) {
      place = tidyPlace(parsed.place);
    }
    if (!place && kind === '打车') {
      // 打车只写城市：行程起终点最可靠；发票自己没写时看挂着的行程单
      place = cityFrom(invoice.routeFrom) || cityFrom(invoice.routeTo);
      if (!place) {
        place = (children || [])
          .map((child) => cityFrom(child.routeFrom) || cityFrom(child.routeTo))
          .find(Boolean) || '';
      }
      if (!place && isAttachment(invoice) && parentFields) { place = parentFields.place; }
    }
    if (!place) { place = cityFrom(invoice.seller) || cityFrom(invoice.itemName); }
    if (!place && travel) { place = tidyPlace(travel.destinationCity); }
    if (!place && isAttachment(invoice) && parentFields) { place = parentFields.place; }
    // 附件正文常带酒店地址（中英皆可），店名认不出城市时从这里兜一层
    if (!place && isAttachment(invoice)) { place = cityFrom(rawText); }
    if (!place) { place = fallbackCity; }
    if (!place) {
      problems.push(kind === '打车' ? '未识别到打车城市（可填写本批城市）' : '未识别到城市（可填写本批城市）');
    }
  }

  return {
    kind,
    date,
    place,
    amount,
    docType: DOC_TYPES[invoice.docKind] || '发票',
    problems,
    notes,
  };
}

/** 生成最终文件名 */
function composeName(fields, ext) {
  const order = KIND_ORDER[fields.kind];
  return `${order}-${ORDER_PREFIX[order]}_${fields.date}_${fields.place}_${fields.kind}_${fields.amount.toFixed(2)}元_${fields.docType}${ext}`;
}

/** 说明这次改了什么，给用户一个可核对的理由 */
function describeChange(parsed, fields, ext) {
  if (!parsed) { return '按票面信息生成规范名'; }
  const reasons = [];
  const order = KIND_ORDER[fields.kind];
  if (parsed.order === null) {
    reasons.push('补齐类别序前缀');
  } else if (parsed.order !== order || parsed.prefix !== ORDER_PREFIX[order]) {
    reasons.push('修正类别序前缀');
  }
  if (parsed.kind !== fields.kind) { reasons.push(`类别 ${parsed.kind}→${fields.kind}`); }
  if (Math.abs(Number(parsed.amount) - fields.amount) > 0.001) {
    reasons.push(`金额 ${Number(parsed.amount).toFixed(2)}→${fields.amount.toFixed(2)}`);
  }
  if (parsed.date !== fields.date) { reasons.push(`日期 ${parsed.date}→${fields.date}`); }
  if (parsed.place !== fields.place) { reasons.push(`地点 ${parsed.place}→${fields.place}`); }
  if (parsed.docType !== fields.docType) { reasons.push(`票据类型 ${parsed.docType}→${fields.docType}`); }
  if (parsed.ext !== ext) { reasons.push(`扩展名 ${parsed.ext}→${ext}`); }
  return reasons.join('，') || '统一字段顺序';
}

function labelOf(invoice, fields) {
  if (fields && fields.kind) { return `${fields.kind}${fields.docType}`; }
  if (invoice.docKind === 'folio') { return '住宿水单'; }
  if (invoice.docKind === 'itinerary') { return '打车行程单'; }
  return '待归类票据';
}

/**
 * 生成重命名方案。
 *
 * @param {Array} invoices 会话内全部单据（含水单/行程单）
 * @param {Object} options { travels, rawTexts, fallbackCity }
 * @returns {{ results: Array, counts: Object }}
 */
export function planAttachmentNames(invoices, options = {}) {
  const travelById = new Map((options.travels || []).map((travel) => [travel.id, travel]));
  const rawTexts = options.rawTexts instanceof Map ? options.rawTexts : new Map();
  const fallbackCity = tidyPlace(options.fallbackCity || '');
  const byId = new Map(invoices.map((invoice) => [invoice.id, invoice]));

  const childrenByParent = new Map();
  for (const invoice of invoices) {
    if (!invoice.parentId) { continue; }
    if (!childrenByParent.has(invoice.parentId)) { childrenByParent.set(invoice.parentId, []); }
    childrenByParent.get(invoice.parentId).push(invoice);
  }

  // 先算发票，再算附件：附件要借宿主的字段
  const ordered = [
    ...invoices.filter((invoice) => !isAttachment(invoice)),
    ...invoices.filter((invoice) => isAttachment(invoice)),
  ];

  const fieldsById = new Map();
  for (const invoice of ordered) {
    const parent = invoice.parentId ? byId.get(invoice.parentId) : null;
    const fields = resolveFields(invoice, {
      parent: isAttachment(invoice) ? parent : null,
      parentFields: isAttachment(invoice) && parent ? fieldsById.get(parent.id) : null,
      children: childrenByParent.get(invoice.id) || [],
      travel: invoice.travelId ? travelById.get(invoice.travelId) : null,
      rawText: rawTexts.get(invoice.id) || '',
      fallbackCity,
    });
    fieldsById.set(invoice.id, fields);
  }

  const results = invoices.map((invoice) => {
    const fileName = String(invoice.fileName || '');
    const fields = fieldsById.get(invoice.id);
    const ext = path.extname(fileName).toLowerCase();
    const base = {
      id: invoice.id,
      seqNo: invoice.seqNo,
      docKind: invoice.docKind,
      fileName,
      newName: '',
      status: 'unchanged',
      reason: '',
      label: labelOf(invoice, fields),
      kind: fields.kind || '',
      date: fields.date || '',
      place: fields.place || '',
      amount: fields.amount,
    };

    if (BUNDLE_NAME.test(fileName)) {
      return { ...base, newName: fileName, status: 'skipped', reason: '汇总/合并件按规范保留原名' };
    }
    if (!ALLOWED_EXT.has(ext)) {
      return { ...base, status: 'blocked', reason: `扩展名 ${ext || '（无）'} 不在规范内（仅 PDF / Word）` };
    }
    if (fields.problems.length > 0) {
      return { ...base, status: 'blocked', reason: fields.problems.join('；') };
    }

    const newName = composeName(fields, ext);
    const noteText = fields.notes.length ? fields.notes.join('；') : '';
    if (newName === fileName) {
      return {
        ...base,
        newName,
        status: 'unchanged',
        reason: noteText ? `已符合规范；${noteText}` : '已符合规范',
      };
    }
    return {
      ...base,
      newName,
      status: 'rename',
      reason: [describeChange(parseCompliantName(fileName), fields, ext), noteText].filter(Boolean).join('；'),
    };
  });

  // ---- 重名检查：规范要求「已存在则跳过并报告，不覆盖」----
  const renameEntries = results.filter((entry) => entry.status === 'rename');
  const byTarget = new Map();
  for (const entry of renameEntries) {
    if (!byTarget.has(entry.newName)) { byTarget.set(entry.newName, []); }
    byTarget.get(entry.newName).push(entry);
  }
  for (const group of byTarget.values()) {
    if (group.length < 2) { continue; }
    for (const entry of group) {
      const others = group.filter((item) => item.id !== entry.id).map((item) => `第 ${item.seqNo} 张`);
      entry.status = 'conflict';
      entry.reason = `与${others.join('、')}生成同名，请先区分（可能重复上传）`;
    }
  }

  // 目标名撞上本单另一份保留原名的文件，也不能覆盖
  const stableNames = new Set(
    results.filter((entry) => entry.status !== 'rename').map((entry) => entry.fileName),
  );
  for (const entry of renameEntries) {
    if (entry.status !== 'rename') { continue; }
    if (stableNames.has(entry.newName)) {
      entry.status = 'conflict';
      entry.reason = '目标名称已被本单另一份文件占用';
    }
  }

  results.sort((a, b) => a.seqNo - b.seqNo);

  const counts = results.reduce((acc, entry) => {
    acc[entry.status] += 1;
    acc.total += 1;
    return acc;
  }, { total: 0, rename: 0, unchanged: 0, blocked: 0, conflict: 0, skipped: 0 });

  return { results, counts };
}
