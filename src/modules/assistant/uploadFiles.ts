/**
 * 上传文件的类型判定与文件夹遍历
 *
 * 支持范围：PDF 发票 + Word 文档（.doc / .docx）。
 * 判定以扩展名为准：Word 的 MIME 在不同系统/浏览器里五花八门（甚至为空），
 * 只看 type 会把合法的 .docx 误判成不支持。
 */

export type UploadFileKind = 'pdf' | 'doc' | 'docx';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const DOC_MIME = 'application/msword';
export const PDF_MIME = 'application/pdf';

/** 文件选择框的 accept：扩展名 + MIME 双保险，部分系统只认其中一套 */
export const UPLOAD_ACCEPT = `.pdf,.doc,.docx,${PDF_MIME},${DOC_MIME},${DOCX_MIME}`;

/** 单次请求的文件数上限，与后端 multer 的 MAX_FILES 保持一致；超出则分批 POST */
export const UPLOAD_BATCH_SIZE = 20;

/** 单文件大小上限，与后端 multer 的 MAX_BYTES 一致；超限的预先挑出来，免得拖垮整批上传 */
export const UPLOAD_MAX_BYTES = 15 * 1024 * 1024;

/** 一次上传（含整个文件夹）最多处理的文件数，防止误选巨型目录把浏览器拖死 */
export const UPLOAD_MAX_FILES = 200;

const EXTENSION_KIND: Record<string, UploadFileKind> = {
  pdf: 'pdf',
  doc: 'doc',
  docx: 'docx',
};

/** 系统与 Word 产生的临时文件，不属于用户的发票，直接忽略 */
function isJunkName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === '.ds_store'
    || lower === 'thumbs.db'
    || lower.startsWith('~$')
    || lower.startsWith('._');
}

function extensionOf(name: string): string {
  const index = name.lastIndexOf('.');
  return index < 0 ? '' : name.slice(index + 1).toLowerCase();
}

/** 判定单个文件是否受支持；不支持返回 null */
export function uploadKindOf(file: { name: string; type?: string }): UploadFileKind | null {
  const byExtension = EXTENSION_KIND[extensionOf(file.name || '')];
  if (byExtension) { return byExtension; }
  const type = (file.type || '').toLowerCase();
  if (type === PDF_MIME) { return 'pdf'; }
  if (type === DOCX_MIME) { return 'docx'; }
  if (type === DOC_MIME) { return 'doc'; }
  return null;
}

export function isSupportedUploadFile(file: { name: string; type?: string }): boolean {
  return uploadKindOf(file) !== null && !isJunkName(file.name || '');
}

/** 拆成「可上传」「格式不支持」「超过单文件上限」三组，顺序保持不变 */
export function splitUploadFiles(files: File[]): {
  supported: File[];
  skipped: File[];
  oversized: File[];
} {
  const supported: File[] = [];
  const skipped: File[] = [];
  const oversized: File[] = [];
  for (const file of files) {
    if (!isSupportedUploadFile(file)) {
      skipped.push(file);
    } else if (file.size > UPLOAD_MAX_BYTES) {
      oversized.push(file);
    } else {
      supported.push(file);
    }
  }
  return { supported, skipped, oversized };
}

function readFileEntry(entry: FileSystemFileEntry): Promise<File | null> {
  return new Promise((resolve) => {
    entry.file(
      (file) => resolve(file),
      () => resolve(null),
    );
  });
}

function readDirectoryBatch(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve) => {
    reader.readEntries(
      (entries) => resolve(Array.from(entries)),
      () => resolve([]),
    );
  });
}

async function walkEntry(entry: FileSystemEntry, collected: File[]): Promise<void> {
  if (collected.length >= UPLOAD_MAX_FILES) { return; }
  if (isJunkName(entry.name)) { return; }

  if (entry.isFile) {
    const file = await readFileEntry(entry as FileSystemFileEntry);
    if (file) { collected.push(file); }
    return;
  }

  if (!entry.isDirectory) { return; }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  // readEntries 每次只返回一批（Chrome 上限 100 条），必须循环读到空为止
  for (;;) {
    const batch = await readDirectoryBatch(reader);
    if (batch.length === 0) { break; }
    for (const child of batch) {
      await walkEntry(child, collected);
      if (collected.length >= UPLOAD_MAX_FILES) { return; }
    }
  }
}

/**
 * 从一次拖拽里取出所有文件。
 *
 * 拖入文件夹时 dataTransfer.files 里只有「目录」而且读不出内容，
 * 必须走 webkitGetAsEntry 递归展开；不支持该 API 的浏览器退回 files。
 */
export async function collectDropFiles(dataTransfer: DataTransfer): Promise<File[]> {
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const entries: FileSystemEntry[] = [];
  for (const item of items) {
    if (item.kind !== 'file') { continue; }
    const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
    if (entry) { entries.push(entry); }
  }

  if (entries.length === 0) {
    return Array.from(dataTransfer.files || []);
  }

  const collected: File[] = [];
  for (const entry of entries) {
    await walkEntry(entry, collected);
    if (collected.length >= UPLOAD_MAX_FILES) { break; }
  }
  return collected;
}

/** 输入框（含 folder 选择）拿到的 FileList → 数组，顺手按上限截断 */
export function filesFromInput(input: HTMLInputElement | null): File[] {
  if (!input || !input.files) { return []; }
  return Array.from(input.files).slice(0, UPLOAD_MAX_FILES);
}
