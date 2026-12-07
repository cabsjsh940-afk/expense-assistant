import crypto from 'node:crypto';
import path from 'node:path';
import multer from 'multer';

/**
 * 报销助手 · 多文件上传中间件
 *
 * 收 PDF 发票与 Word 文档（.doc / .docx），一次最多 20 个、单个 15MB。
 * 内存存储 → 直接写 BYTEA：容器只持久化 pg_data 卷，落盘会丢文件。
 *
 * 类型判定不信任扩展名也不信任浏览器给的 mimetype（Word 的 MIME 经常为空或不标准），
 * 统一按文件头字节定性：%PDF / ZIP 容器（docx）/ OLE 复合文档（doc）。
 */

const MAX_BYTES = 15 * 1024 * 1024;
const MAX_FILES = 20;
const MAX_FILENAME_LENGTH = 180;

const PDF_MIME = 'application/pdf';
const DOC_MIME = 'application/msword';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** 扩展名 → 允许的文件类型；只用来做白名单，最终类型由文件头决定 */
const ALLOWED_EXTENSIONS = new Set(['.pdf', '.doc', '.docx']);

const KIND_MIME = {
  pdf: PDF_MIME,
  doc: DOC_MIME,
  docx: DOCX_MIME,
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: MAX_FILES, fields: 8, fieldSize: 1024 },
  fileFilter: (req, file, callback) => {
    const ext = path.extname(String(file.originalname || '')).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      const error = new Error('只支持 PDF 或 Word（.doc、.docx）发票，请转换格式后再上传');
      error.status = 415;
      error.code = 'unsupported_media_type';
      return callback(error);
    }
    return callback(null, true);
  },
});

function startsWith(buffer, bytes) {
  if (!buffer || buffer.length < bytes.length) { return false; }
  return bytes.every((byte, index) => buffer[index] === byte);
}

/**
 * 按文件头判定类型。
 * docx 本质是 zip（PK\x03\x04），doc 是 OLE 复合文档（D0CF11E0…）。
 */
function detectKind(buffer) {
  if (startsWith(buffer, [0x25, 0x50, 0x44, 0x46])) { return 'pdf'; }
  if (startsWith(buffer, [0x50, 0x4b, 0x03, 0x04]) || startsWith(buffer, [0x50, 0x4b, 0x05, 0x06])) {
    return 'docx';
  }
  if (startsWith(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) { return 'doc'; }
  return null;
}

const KIND_LABELS = { pdf: 'PDF', doc: 'Word', docx: 'Word' };

/** busboy 按 latin1 解码文件名，中文会乱码，这里按 UTF-8 重解 */
function decodeFilename(raw) {
  const text = String(raw || '');
  if (!/[\u0080-\u00ff]/.test(text)) { return text; }
  const decoded = Buffer.from(text, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? text : decoded;
}

function sanitizeFilename(original, fallbackExt) {
  const base = path.basename(decodeFilename(original));
  const cleaned = base.replace(/[\u0000-\u001f\u007f/\\"]/g, '_').trim() || `invoice${fallbackExt}`;
  return cleaned.length > MAX_FILENAME_LENGTH ? cleaned.slice(-MAX_FILENAME_LENGTH) : cleaned;
}

export function assistantUpload(req, res, next) {
  upload.array('files', MAX_FILES)(req, res, (error) => {
    if (error) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        error.status = 413;
        error.code = 'payload_too_large';
        error.message = '单个发票文件不能超过 15MB';
      } else if (error.code === 'LIMIT_FILE_COUNT') {
        error.status = 400;
        error.code = 'too_many_files';
        error.message = `一次最多上传 ${MAX_FILES} 个文件`;
      } else if (!error.status) {
        error.status = 400;
        error.code = 'invalid_file';
      }
      return next(error);
    }

    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length === 0) {
      const missing = new Error('请选择要上传的 PDF 或 Word 发票');
      missing.status = 400;
      missing.code = 'invalid_params';
      return next(missing);
    }

    const prepared = [];
    for (const file of files) {
      const kind = detectKind(file.buffer);
      if (!kind) {
        const invalid = new Error(`文件「${sanitizeFilename(file.originalname, '.pdf')}」不是有效的 PDF 或 Word 文档`);
        invalid.status = 415;
        invalid.code = 'unsupported_media_type';
        return next(invalid);
      }
      const fallbackExt = kind === 'pdf' ? '.pdf' : `.${kind}`;
      prepared.push({
        filename: sanitizeFilename(file.originalname, fallbackExt),
        // 以文件头为准：扩展名叫 .doc 但内容其实是 docx 时，仍按 docx 解析与展示
        kind,
        mimeType: KIND_MIME[kind],
        byteSize: file.buffer.length,
        sha256: crypto.createHash('sha256').update(file.buffer).digest('hex'),
        buffer: file.buffer,
      });
    }

    req.assistantFiles = prepared;
    return next();
  });
}

export const UPLOAD_LIMITS = { maxBytes: MAX_BYTES, maxFiles: MAX_FILES, kinds: Object.keys(KIND_LABELS) };
