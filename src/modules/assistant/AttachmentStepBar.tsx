import { FolderDown, Loader2, Tags } from 'lucide-react';

interface AttachmentStepBarProps {
  /** 全部文件数（发票 + 水单 + 行程单） */
  documentCount: number;
  invoiceCount: number;
  folioCount: number;
  canEdit: boolean;
  zipping: boolean;
  onOpenNaming: () => void;
  onDownloadZip: () => void;
}

/**
 * 流程条：把「先改名、再核对、最后出 PDF」三步摆明。
 * 第一步的入口（重命名 / 打包下载）放在这里，第二、三步沿用页面下方现有操作，
 * 这样新增的命名步骤不会打断原来的报销整理动线。
 */
export function AttachmentStepBar({
  documentCount, invoiceCount, folioCount, canEdit, zipping, onOpenNaming, onDownloadZip,
}: AttachmentStepBarProps) {
  const hasFiles = documentCount > 0;

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-600 ring-1 ring-indigo-100">
          STEP 1
        </span>
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 text-xs font-semibold text-slate-800">
            附件重命名
            <span className="text-[10px] font-normal text-slate-400">第 1 步 / 共 3 步 · 重命名 → 核对明细 → 生成报销 PDF</span>
          </p>
          <p className="mt-0.5 text-[11px] leading-5 text-slate-400">
            {hasFiles
              ? `共 ${documentCount} 个文件（${invoiceCount} 张发票${folioCount > 0 ? ` + ${folioCount} 张附件` : ''}），统一文件名后再整理`
              : '上传附件后可批量改名，再一键打包下载原件'}
          </p>
        </div>
      </div>

      <div className="flex w-full items-center gap-2 sm:w-auto sm:shrink-0">
        <button
          type="button"
          onClick={onDownloadZip}
          disabled={!hasFiles || zipping}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none"
          title="按当前文件名打包全部附件，下载到本地"
        >
          {zipping ? <Loader2 size={14} className="animate-spin" /> : <FolderDown size={14} />}
          {zipping ? '打包中…' : '打包下载'}
        </button>
        <button
          type="button"
          onClick={onOpenNaming}
          disabled={!canEdit || !hasFiles}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none"
          title={canEdit ? '预览并应用规范文件名' : '当前账号没有编辑权限'}
        >
          <Tags size={14} />
          重命名附件
        </button>
      </div>
    </div>
  );
}

export default AttachmentStepBar;
