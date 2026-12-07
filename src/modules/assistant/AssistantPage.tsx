import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, MessageSquareText, Sparkles, UploadCloud } from 'lucide-react';
import { PageIntro, PageToolbar } from '../../../components/PageToolbar';
import DeleteConfirmDialog from '../../../components/DeleteConfirmDialog';
import { usePermissionGuard } from '../../app/permissionGuard';
import {
  archiveSession,
  createSession,
  deleteInvoice as deleteInvoiceApi,
  downloadAttachmentPackage,
  downloadDocument,
  exportPackage,
  fetchSession,
  invoiceFileUrl,
  listSessions,
  patchInvoice,
  removeSession,
  renameSession,
  restoreSession,
  sendMessage,
  updateSessionHeader,
  uploadInvoices,
  type AssistantDocument,
  type AssistantInvoice,
  type AssistantSession,
  type AssistantState,
  type InvoicePatch,
  type SessionHeader,
  type UploadResponse,
} from '../../shared/api/assistant-api';
import type { NotifyFn } from './constants';
import { formatMoney } from './constants';
import { UPLOAD_BATCH_SIZE, collectDropFiles, splitUploadFiles } from './uploadFiles';
import SummaryBar from './SummaryBar';
import SessionHeaderForm from './SessionHeaderForm';
import SessionSwitcher from './SessionSwitcher';
import ArchivedSessionBanner from './ArchivedSessionBanner';
import DocumentPreviewDialog from './DocumentPreviewDialog';
import InvoiceTable from './InvoiceTable';
import ChatPanel from './ChatPanel';
import AttachmentStepBar from './AttachmentStepBar';
import AttachmentNamingDialog from './AttachmentNamingDialog';
import SessionRenameDialog from './SessionRenameDialog';

type Toast = { type: 'success' | 'error'; message: string };

/** 整单删除的确认弹窗要展示的内容快照：删成功后会话会切走，不能实时读 state */
type DeleteSessionSnapshot = {
  session: AssistantSession;
  invoiceCount: number;
  documentCount: number;
  folioCount: number;
  totalAmount: string;
};

/** 新报销整理的默认标题：带日期，方便在历史列表里辨认是哪一单 */
function defaultSessionTitle(): string {
  const now = new Date();
  return `${now.getMonth() + 1}月${now.getDate()}日 报销整理`;
}

const EMPTY_STATE: AssistantState = {
  session: {
    id: 0,
    title: '',
    status: 'open',
    applicantName: '',
    department: '',
    oaNo: '',
    archivedAt: null,
    createdAt: null,
    updatedAt: null,
  },
  messages: [],
  invoices: [],
  travels: [],
  documents: [],
  summary: {
    count: 0,
    totalAmount: '0.00',
    documentCount: 0,
    folioCount: 0,
    unpairedFolio: 0,
    needsReview: 0,
    missingAmount: 0,
    expired: 0,
    byCategory: [],
    byTravel: [],
  },
};

const AssistantPage: React.FC = () => {
  const { hasPermission } = usePermissionGuard();
  const canEdit = hasPermission(['assistant.edit']);
  const canExport = hasPermission(['assistant.export']);

  const [state, setState] = useState<AssistantState>(EMPTY_STATE);
  const [sessions, setSessions] = useState<AssistantSession[]>([]);
  const [archivedSessions, setArchivedSessions] = useState<AssistantSession[]>([]);
  const [booting, setBooting] = useState(true);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [busyInvoiceId, setBusyInvoiceId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AssistantInvoice | null>(null);
  /** 归档确认弹窗；archiveOpenNew 决定归档后是否顺带开启新的报销整理 */
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveOpenNew, setArchiveOpenNew] = useState(true);
  const [archiving, setArchiving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  /** 整单删除：开关 + 目标快照（删成功后会话会切走，弹窗文案不能跟着变空）+ 进行中标记 */
  const [deleteSessionOpen, setDeleteSessionOpen] = useState(false);
  const [deleteSessionTarget, setDeleteSessionTarget] = useState<DeleteSessionSnapshot | null>(null);
  const [deletingSession, setDeletingSession] = useState(false);
  /** 预览中的汇总文件：fresh 表示刚生成，关闭后仍可在「预览上次文件」里再看 */
  const [preview, setPreview] = useState<{ document: AssistantDocument; fresh: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [headerFocusTick, setHeaderFocusTick] = useState(0);
  /** 报销整理第 1 步：附件重命名面板 */
  const [namingOpen, setNamingOpen] = useState(false);
  const [zipping, setZipping] = useState(false);
  /** 手动改名单：默认标题只带日期，同日多单会重名 */
  const [renameTarget, setRenameTarget] = useState<AssistantSession | null>(null);
  /** 窄屏对话浮层：桌面端对话常驻右侧，这个开关只在 <lg 生效 */
  const [chatOpen, setChatOpen] = useState(false);
  const dragDepth = useRef(0);

  const notify = useCallback<NotifyFn>((type, message) => {
    setToast({ type: type === 'info' ? 'success' : type, message });
  }, []);

  useEffect(() => {
    if (!toast) { return; }
    const timer = window.setTimeout(() => setToast(null), 2800);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const refreshSessions = useCallback(async () => {
    try {
      const [active, archived] = await Promise.all([
        listSessions('active'),
        listSessions('archived'),
      ]);
      setSessions(active);
      setArchivedSessions(archived);
    } catch {
      // 会话列表失败不阻塞主流程
    }
  }, []);

  const openSession = useCallback(async (sessionId: number) => {
    setBooting(true);
    try {
      const next = await fetchSession(sessionId);
      setState(next);
      setPreview(null);
      setNamingOpen(false);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '会话加载失败');
    } finally {
      setBooting(false);
    }
  }, [notify]);

  /** 首次进入：有进行中的会话就打开最新的，没有就建一个 */
  const boot = useCallback(async () => {
    setBooting(true);
    try {
      const list = await listSessions('active');
      if (list.length > 0) {
        const next = await fetchSession(list[0].id);
        setState(next);
      } else if (canEdit) {
        const created = await createSession(defaultSessionTitle());
        setState(created);
      }
      await refreshSessions();
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '初始化失败');
    } finally {
      setBooting(false);
    }
  }, [canEdit, notify, refreshSessions]);

  useEffect(() => {
    void boot();
    // 只在首次挂载时初始化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sessionId = state.session.id;

  const handleCreateSession = useCallback(async () => {
    if (!canEdit) { return; }
    setBooting(true);
    try {
      const created = await createSession(defaultSessionTitle());
      setState(created);
      setPreview(null);
      setNamingOpen(false);
      await refreshSessions();
      notify('success', '已开启新的报销整理');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '新建报销整理失败');
    } finally {
      setBooting(false);
    }
  }, [canEdit, notify, refreshSessions]);

  /**
   * 手动改名：只写 title 字段，不动票据、文件名与已生成的 PDF。
   * 失败时把异常抛回弹窗，由弹窗就地显示原因，而不是静默 toast。
   */
  const handleRenameSession = useCallback(async (title: string) => {
    if (!canEdit || !renameTarget) { return; }
    const updated = await renameSession(renameTarget.id, title);
    if (updated.id === sessionId) {
      setState((prev) => ({ ...prev, session: { ...prev.session, title: updated.title } }));
    }
    const patchTitle = (item: AssistantSession) => (
      item.id === updated.id ? { ...item, title: updated.title } : item
    );
    setSessions((prev) => prev.map(patchTitle));
    setArchivedSessions((prev) => prev.map(patchTitle));
    notify('success', `已重命名为《${updated.title}》`);
    await refreshSessions();
  }, [canEdit, notify, refreshSessions, renameTarget, sessionId]);

  /**
   * 归档本次报销（可一并开启新的报销整理）。
   * 出错时把异常抛回确认弹窗，由弹窗就地显示原因，而不是静默 toast。
   */
  const handleArchiveConfirm = useCallback(async () => {
    if (!canEdit || sessionId === 0) { return; }
    setArchiving(true);
    try {
      const result = await archiveSession(sessionId, {
        openNew: archiveOpenNew,
        title: archiveOpenNew ? defaultSessionTitle() : undefined,
      });
      if (result.state) {
        // 归档即收尾：切到新会话，右侧对话与表格一起换成空白单
        setState(result.state);
        setPreview(null);
      } else {
        setState((prev) => ({ ...prev, session: result.archived }));
      }
      await refreshSessions();
    } finally {
      setArchiving(false);
    }
  }, [archiveOpenNew, canEdit, refreshSessions, sessionId]);

  /** 归档会话放回进行中：仍是同一个会话，数据不动 */
  const handleRestore = useCallback(async () => {
    if (!canEdit || sessionId === 0) { return; }
    setRestoring(true);
    try {
      const next = await restoreSession(sessionId);
      setState(next);
      await refreshSessions();
      notify('success', '已恢复为进行中，可以接着整理');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '恢复失败');
    } finally {
      setRestoring(false);
    }
  }, [canEdit, notify, refreshSessions, sessionId]);

  /**
   * 打开整单删除的二次确认。
   * 这里先给当前会话拍个快照：删除成功后页面会切到别的单，
   * 若弹窗直接读 state.session，标题和金额会在确认的一瞬间变成下一单的内容。
   */
  const openDeleteSession = useCallback(() => {
    if (!canEdit || state.session.id === 0) { return; }
    setDeleteSessionTarget({
      session: state.session,
      invoiceCount: state.summary.count,
      documentCount: state.summary.documentCount,
      folioCount: state.summary.folioCount,
      totalAmount: state.summary.totalAmount,
    });
    setDeleteSessionOpen(true);
  }, [canEdit, state.session, state.summary]);

  /**
   * 整单删除：删除 → 刷新列表 → 落到下一单（没有就新建一张空白单）。
   * 删除失败时把异常抛回弹窗就地显示，页面数据保持原样。
   */
  const handleDeleteSessionConfirm = useCallback(async () => {
    const target = deleteSessionTarget;
    if (!canEdit || !target || target.session.id === 0) { return; }
    const title = target.session.title || `报销整理 ${target.session.id}`;
    setDeletingSession(true);
    try {
      try {
        await removeSession(target.session.id);
      } catch (error) {
        // 删除没成功：交给弹窗展示原因，列表与当前会话都不动
        throw error instanceof Error ? error : new Error('删除失败，请稍后重试');
      }

      setPreview(null);

      // 删除已生效，后续只是收尾：刷新失败也不能反过来报「删除失败」
      try {
        const [active, archived] = await Promise.all([
          listSessions('active'),
          listSessions('archived'),
        ]);
        setSessions(active);
        setArchivedSessions(archived);

        const next = active.find((item) => item.id !== target.session.id);
        if (next) {
          setState(await fetchSession(next.id));
          notify('success', `已删除《${title}》，已切换到《${next.title || `报销整理 ${next.id}`}》`);
        } else if (canEdit) {
          setState(await createSession(defaultSessionTitle()));
          notify('success', `已删除《${title}》，已新建一张空白单`);
        } else {
          setState(EMPTY_STATE);
          notify('success', `已删除《${title}》`);
        }
      } catch {
        setState(EMPTY_STATE);
        await refreshSessions();
        notify('success', `已删除《${title}》，列表刷新失败请手动刷新`);
      }
    } finally {
      setDeletingSession(false);
    }
  }, [canEdit, deleteSessionTarget, notify, refreshSessions]);

  /**
   * 上传发票：PDF 与 Word（.doc / .docx）都收，文件夹上传展开后的文件也走这里。
   *
   * 后端单次最多 20 个文件，文件多的文件夹按批顺序提交，
   * 以最后一次返回的会话状态为准，识别结果按批次累加。
   */
  const handleUpload = useCallback(async (files: File[]) => {
    if (!canEdit || sessionId === 0) { return; }
    const { supported, skipped, oversized } = splitUploadFiles(files);
    if (supported.length === 0) {
      if (oversized.length > 0) {
        notify('error', `${oversized.length} 个文件超过 15MB，请压缩后再上传`);
      } else {
        notify('error', '请上传 PDF 或 Word（.doc、.docx）格式的发票');
      }
      return;
    }
    setUploading(true);
    let latest: UploadResponse | null = null;
    let added = 0;
    let duplicated = 0;
    let failed = 0;
    /** 水单/行程单不算发票张数，但要单独报出来，否则「传了 20 个只识别 16 张」会被当成丢件 */
    let attached = 0;
    /** 服务端整批报错的批次：文件没进库，必须逐批记账并继续后面的批次 */
    const rejections: { names: string[]; reason: string }[] = [];
    try {
      for (let start = 0; start < supported.length; start += UPLOAD_BATCH_SIZE) {
        const batch = supported.slice(start, start + UPLOAD_BATCH_SIZE);
        try {
          const result = await uploadInvoices(sessionId, batch);
          latest = result;
          for (const item of result.results) {
            if (item.failed) {
              failed += 1;
            } else if (item.duplicate) {
              duplicated += 1;
            } else if (item.invoiceId) {
              if (item.docKind === 'folio' || item.docKind === 'itinerary') {
                attached += 1;
              } else {
                added += 1;
              }
            }
          }
        } catch (error) {
          // 单批失败不能中断循环：否则后面的文件一个都不会上传（用户只看到一句「服务不可用」）
          rejections.push({
            names: batch.map((file) => file.name),
            reason: error instanceof Error ? error.message : '上传失败',
          });
        }
      }

      const parts = [`已识别 ${added} 张发票`];
      if (attached > 0) { parts.push(`另附 ${attached} 个水单/行程单`); }
      if (duplicated > 0) { parts.push(`${duplicated} 张重复跳过`); }
      if (failed > 0) { parts.push(`${failed} 张失败`); }
      if (oversized.length > 0) { parts.push(`${oversized.length} 个超过 15MB 已跳过`); }
      if (skipped.length > 0) { parts.push(`${skipped.length} 个文件格式不支持已跳过`); }
      if (rejections.length > 0) {
        const names = rejections.flatMap((item) => item.names);
        const listed = names.slice(0, 3).join('、');
        const more = names.length > 3 ? ` 等 ${names.length} 个` : '';
        parts.push(`${names.length} 个未上传（${rejections[0].reason}）：${listed}${more}，请重试`);
      }
      const hasNewFiles = added + attached > 0;
      if (hasNewFiles) { parts.push('已打开「附件重命名」，核对文件名后再整理'); }
      notify(rejections.length > 0 ? 'error' : (added > 0 ? 'success' : 'error'), parts.join('，'));
      // 上传完成即进入第 1 步：先看命名方案，确认后改名、打包，再往下核对明细
      if (hasNewFiles) { setNamingOpen(true); }
      await refreshSessions();
      // 被拒的批次可能「文件其实已入库但响应失败」，以服务端数据为准刷一次
      if (rejections.length > 0) {
        try {
          setState(await fetchSession(sessionId));
        } catch {
          // 刷新失败不覆盖上面的失败提示
        }
      }
    } finally {
      if (latest) { setState(latest); }
      setUploading(false);
    }
  }, [canEdit, fetchSession, notify, refreshSessions, sessionId]);

  const handleSend = useCallback(async (content: string) => {
    if (!canEdit || sessionId === 0) { return; }
    setSending(true);
    try {
      const result = await sendMessage(sessionId, content);
      setState(result);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '发送失败');
    } finally {
      setSending(false);
    }
  }, [canEdit, notify, sessionId]);

  const handlePatch = useCallback(async (invoice: AssistantInvoice, patch: InvoicePatch) => {
    if (!canEdit || sessionId === 0) { return; }
    setBusyInvoiceId(invoice.id);
    try {
      const result = await patchInvoice(sessionId, invoice.id, patch);
      setState((prev) => ({ ...prev, invoices: result.invoices, summary: result.summary }));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '更新失败');
    } finally {
      setBusyInvoiceId(null);
    }
  }, [canEdit, notify, sessionId]);

  const handleDeleteInvoice = useCallback(async () => {
    const target = deleteTarget;
    if (!canEdit || !target) { return; }
    setBusyInvoiceId(target.id);
    try {
      try {
        await deleteInvoiceApi(sessionId, target.id);
      } catch (error) {
        // 删除没成功：错误抛回弹窗就地展示，表格与合计都不动
        notify('error', error instanceof Error ? error.message : '删除失败');
        throw error instanceof Error ? error : new Error('删除失败');
      }
      notify('success', `第 ${target.seqNo} 张已删除，序号已重排`);
      // 删除已生效，刷新失败不能反过来说「删除失败」
      try {
        setState(await fetchSession(sessionId));
      } catch {
        notify('error', '发票已删除，但列表刷新失败，请手动刷新');
      }
    } finally {
      setBusyInvoiceId(null);
    }
  }, [canEdit, deleteTarget, notify, sessionId]);

  const handleSaveHeader = useCallback(async (header: SessionHeader) => {
    if (!canEdit || sessionId === 0) { return; }
    try {
      const saved = await updateSessionHeader(sessionId, header);
      setState((prev) => ({ ...prev, session: { ...prev.session, ...saved } }));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '抬头保存失败');
    }
  }, [canEdit, notify, sessionId]);

  const headerMissing = useMemo(() => {
    const fields: Array<[string, string]> = [
      ['申请人', state.session.applicantName || ''],
      ['报销部门', state.session.department || ''],
      ['OA 流程编号', state.session.oaNo || ''],
    ];
    return fields.filter(([, value]) => !String(value).trim()).map(([label]) => label);
  }, [state.session.applicantName, state.session.department, state.session.oaNo]);

  /** 把视线带到抬头表单：自增 tick 后由表单自己滚动并聚焦第一个空项 */
  const focusHeader = useCallback(() => {
    setHeaderFocusTick((tick) => tick + 1);
  }, []);

  const handleExport = useCallback(async () => {
    if (!canExport || sessionId === 0) { return; }
    // 模板首页要求抬头三栏齐全，缺一项就先把光标带回表单
    if (headerMissing.length > 0) {
      notify('error', `请先填写单据抬头：${headerMissing.join('、')}`);
      focusHeader();
      return;
    }
    setExporting(true);
    try {
      const result = await exportPackage(sessionId);
      setState(result);
      // 生成后先预览，确认无误再在预览窗口里点下载
      setPreview({ document: result.document, fresh: true });
      notify('success', `已生成 ${result.document.pageCount} 页，预览确认后可下载`);
      await refreshSessions();
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '导出失败');
    } finally {
      setExporting(false);
    }
  }, [canExport, focusHeader, headerMissing, notify, refreshSessions, sessionId]);

  /** 打开某个已生成文件的预览（不重新生成） */
  const handlePreviewDocument = useCallback((document: AssistantDocument) => {
    setPreview({ document, fresh: false });
  }, []);

  const handleConfirmDownload = useCallback(async (document: AssistantDocument) => {
    setDownloadingId(document.id);
    try {
      await downloadDocument(document.id, document.fileName);
      notify('success', '已开始下载');
      setPreview(null);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '下载失败');
    } finally {
      setDownloadingId(null);
    }
  }, [notify]);

  const handlePreview = useCallback((invoice: AssistantInvoice) => {
    window.open(invoiceFileUrl(sessionId, invoice.id), '_blank', 'noopener');
  }, [sessionId]);

  /** 打包下载：ZIP 内文件名取库里的 file_name，与页面展示一致 */
  const handleDownloadAttachments = useCallback(async () => {
    if (sessionId === 0 || state.invoices.length === 0) { return; }
    setZipping(true);
    try {
      await downloadAttachmentPackage(sessionId);
      notify('success', `已开始打包下载 ${state.invoices.length} 个附件`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '打包下载失败');
    } finally {
      setZipping(false);
    }
  }, [notify, sessionId, state.invoices.length]);

  /** 重命名应用成功后，用返回的整份状态替换：表格里的文件名与合计一起更新 */
  const handleNamingApplied = useCallback((next: AssistantState) => {
    setState(next);
  }, []);

  // 拖拽上传：整块工作区都能接住文件
  const onDragEnter = (event: React.DragEvent) => {
    event.preventDefault();
    if (!canEdit) { return; }
    dragDepth.current += 1;
    setDragging(true);
  };
  const onDragLeave = (event: React.DragEvent) => {
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) { setDragging(false); }
  };
  const onDrop = async (event: React.DragEvent) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    // 拖入的可能是文件夹：webkitGetAsEntry 必须同步取，展开动作才是异步的
    const files = await collectDropFiles(event.dataTransfer);
    if (files.length > 0) { await handleUpload(files); }
  };

  const pendingCount = useMemo(
    () => state.invoices.filter((invoice) => invoice.status === 'needs_review').length,
    [state.invoices],
  );

  return (
    <div className="flex h-full min-h-0 bg-[#f8fafc]">
      <div
        className="relative flex min-w-0 flex-1 flex-col overflow-y-auto p-3 pb-8 sm:p-4 lg:overflow-hidden lg:p-6"
        onDragEnter={onDragEnter}
        onDragOver={(event) => {
          event.preventDefault();
          if (canEdit) { event.dataTransfer.dropEffect = 'copy'; }
        }}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <PageToolbar
          className="flex-col items-stretch gap-3 lg:flex-row lg:flex-wrap lg:items-center lg:gap-4"
          intro={(
            <div className="min-w-0 flex-1 lg:min-w-[260px]">
              <PageIntro
                title="报销助手"
                description={(
                  <>
                    <span className="sm:hidden">上传发票，自动识别金额、日期与类别，汇总成可直接报销的 PDF。</span>
                    <span className="hidden sm:inline">
                      把这次出差的发票（PDF 或 Word）一次性发给我，也可以直接拖入整个文件夹，自动识别金额、日期、商家与费用类别，汇总成可直接报销的 PDF。处理完一单就归档，再开下一单。
                    </span>
                  </>
                )}
                icon={(
                  <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-50 text-blue-600 sm:h-9 sm:w-9">
                    <MessageSquareText size={18} />
                  </span>
                )}
              />
            </div>
          )}
          actions={(
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:items-start lg:shrink-0">
              <SessionSwitcher
                session={state.session.id === 0 ? null : state.session}
                activeSessions={sessions}
                archivedSessions={archivedSessions}
                canEdit={canEdit}
                busy={archiving || restoring || booting || deletingSession}
                onSwitch={openSession}
                onCreate={handleCreateSession}
                onArchive={() => { setArchiveOpenNew(true); setArchiveOpen(true); }}
                onRename={setRenameTarget}
                onDelete={openDeleteSession}
              />
              <button
                type="button"
                onClick={() => setChatOpen(true)}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2.5 text-xs font-semibold text-blue-700 shadow-sm transition active:bg-blue-100 lg:hidden"
              >
                <MessageSquareText size={15} />
                打开对话 / 上传发票
                {state.messages.length > 0 && (
                  <span className="rounded-full bg-blue-600 px-1.5 py-0.5 text-[10px] text-white">
                    {state.messages.length}
                  </span>
                )}
              </button>
            </div>
          )}
        />

        <div className="mt-3 flex flex-col gap-2.5 sm:mt-4 sm:gap-3">
          {state.session.archivedAt && (
            <ArchivedSessionBanner
              session={state.session}
              canEdit={canEdit}
              busy={restoring}
              onRestore={handleRestore}
              onCreate={handleCreateSession}
            />
          )}

          <SessionHeaderForm
            session={state.session}
            canEdit={canEdit}
            focusTick={headerFocusTick}
            onSave={handleSaveHeader}
          />

          <AttachmentStepBar
            documentCount={state.summary.documentCount || state.invoices.length}
            invoiceCount={state.summary.count}
            folioCount={state.summary.folioCount}
            canEdit={canEdit}
            zipping={zipping}
            onOpenNaming={() => setNamingOpen(true)}
            onDownloadZip={handleDownloadAttachments}
          />

          <SummaryBar
            summary={state.summary}
            invoices={state.invoices}
            documents={state.documents}
            exporting={exporting}
            downloadingId={downloadingId}
            headerMissing={headerMissing}
            onExport={handleExport}
            onFillHeader={focusHeader}
            onPreviewDocument={handlePreviewDocument}
          />

          {state.summary.unpairedFolio > 0 && (
            <div className="flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-2.5 text-[12px] text-amber-800">
              <Sparkles size={14} className="mt-0.5 shrink-0" />
              <span>
                有 {state.summary.unpairedFolio} 张水单/行程单没找到对应的发票（表格里灰底带「待配对」的行）。
                附件不计入合计，请核对是否有发票漏传。
              </span>
            </div>
          )}

          {pendingCount > 0 && (
            <div className="flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50/70 px-4 py-2.5 text-[12px] text-rose-700">
              <Sparkles size={14} className="mt-0.5 shrink-0" />
              <span>
                有 {pendingCount} 张发票待确认（表格里带红色提示的行）。可以逐条补录，也可以直接对助手说
                「第 2 张改成住宿」或「确认」。
              </span>
            </div>
          )}
        </div>

        <div className="mt-3 flex flex-col lg:min-h-0 lg:flex-1">
          {booting ? (
            <div className="flex flex-1 items-center justify-center rounded-2xl border border-slate-200 bg-white py-16 text-sm text-slate-400">
              正在加载会话…
            </div>
          ) : (
            <InvoiceTable
              invoices={state.invoices}
              busyInvoiceId={busyInvoiceId}
              canEdit={canEdit}
              onPatch={handlePatch}
              onDelete={setDeleteTarget}
              onPreview={handlePreview}
            />
          )}
        </div>

        {dragging && (
          <div className="pointer-events-none absolute inset-4 z-20 flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-blue-400 bg-blue-50/80 backdrop-blur-sm">
            <UploadCloud size={36} className="text-blue-500" />
            <p className="mt-2 text-sm font-medium text-blue-700">松开即可上传发票（PDF / Word，支持文件夹）</p>
            <p className="mt-1 text-xs text-blue-500">支持一次拖入多个文件或整个文件夹，单个不超过 15MB</p>
          </div>
        )}

        {toast && (
          <div
            className={`fixed bottom-24 left-1/2 z-30 w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 rounded-xl px-4 py-2 text-center text-xs font-medium shadow-lg lg:absolute lg:bottom-6 lg:w-auto lg:max-w-none ${
              toast.type === 'success' ? 'bg-slate-900 text-white' : 'bg-rose-600 text-white'
            }`}
          >
            {toast.message}
          </div>
        )}
      </div>

      <ChatPanel
        session={state.session.id === 0 ? null : state.session}
        messages={state.messages}
        sending={sending}
        uploading={uploading}
        onSend={handleSend}
        onUpload={handleUpload}
        mobileOpen={chatOpen}
        onMobileClose={() => setChatOpen(false)}
      />

      <DocumentPreviewDialog
        document={preview ? preview.document : null}
        fresh={preview ? preview.fresh : false}
        downloading={preview !== null && downloadingId === preview.document.id}
        onClose={() => setPreview(null)}
        onConfirmDownload={handleConfirmDownload}
      />

      <AttachmentNamingDialog
        open={namingOpen && sessionId !== 0}
        sessionId={sessionId}
        canEdit={canEdit}
        onClose={() => setNamingOpen(false)}
        onApplied={handleNamingApplied}
        notify={notify}
      />

      <SessionRenameDialog
        session={renameTarget}
        onClose={() => setRenameTarget(null)}
        onSubmit={handleRenameSession}
      />

      <DeleteConfirmDialog
        isOpen={deleteSessionOpen}
        onClose={() => {
          if (deletingSession) { return; }
          setDeleteSessionOpen(false);
          setDeleteSessionTarget(null);
        }}
        onConfirm={handleDeleteSessionConfirm}
        tone="danger"
        title="删除本次报销"
        subtitle="整单删除不可撤销，请确认后再继续。"
        description={(
          <>
            《{deleteSessionTarget?.session.title || '本次报销'}》会从
            <span className="font-bold text-slate-800">进行中</span>和
            <span className="font-bold text-slate-800">历史归档</span>
            里彻底移除，发票原件、对话记录和已生成的汇总 PDF 一并删除。
          </>
        )}
        impactText={(
          <span className="block space-y-1">
            <span className="block">
              本次共 {deleteSessionTarget?.documentCount ?? 0} 个文件（
              {deleteSessionTarget?.invoiceCount ?? 0} 张发票
              {deleteSessionTarget && deleteSessionTarget.folioCount > 0
                ? `、${deleteSessionTarget.folioCount} 张水单/行程单`
                : ''}
              ），合计 {formatMoney(deleteSessionTarget?.totalAmount ?? '0')}。
            </span>
            <span className="block font-medium text-rose-600">
              删除后这些数据无法找回，若只是想收拾列表，请改用「归档本次」。
            </span>
          </span>
        )}
        confirmText="确认删除"
        cancelText="保留这次报销"
        loadingText="删除中…"
        confirmDisabled={deletingSession || !deleteSessionTarget || deleteSessionTarget.session.id === 0}
        successTitle="已删除本次报销"
        successText="列表已刷新，可继续处理其他报销"
      />

      <DeleteConfirmDialog
        isOpen={archiveOpen}
        onClose={() => { if (!archiving) { setArchiveOpen(false); } }}
        onConfirm={handleArchiveConfirm}
        tone="default"
        icon={<Archive size={18} />}
        title="归档本次报销"
        subtitle="归档不会删除任何数据，之后随时可以恢复或继续编辑。"
        description={(
          <>
            《{state.session.title || '本次报销'}》会从「进行中」收进
            <span className="font-bold text-slate-800">历史归档</span>
            。归档不是冻结：发票、原件和已生成的 PDF 都保留，之后打开仍可继续编辑，也能随时恢复为进行中。
          </>
        )}
        impactText={(
          <div className="space-y-2">
            <p>
              本次共 {state.summary.count} 张发票，合计 {formatMoney(state.summary.totalAmount)}。
            </p>
            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
              <input
                type="checkbox"
                checked={archiveOpenNew}
                onChange={(event) => setArchiveOpenNew(event.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 cursor-pointer accent-blue-600"
              />
              <span className="min-w-0">
                <span className="block text-[12px] font-semibold text-slate-700">归档后立即开启新的报销整理</span>
                <span className="block text-[11px] leading-5 text-slate-400">
                  沿用本单的申请人与报销部门，OA 流程编号需要重新填写
                </span>
              </span>
            </label>
          </div>
        )}
        confirmText="归档本次"
        cancelText="再想想"
        confirmDisabled={archiving || state.session.id === 0}
        loadingText="归档中..."
        successTitle="已归档"
        successText={archiveOpenNew ? '已开启新的报销整理' : '本次报销已收进历史归档'}
      />

      <DeleteConfirmDialog
        isOpen={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDeleteInvoice}
        title="删除这张发票"
        targetName={deleteTarget ? `第 ${deleteTarget.seqNo} 张 · ${deleteTarget.seller || deleteTarget.fileName}` : ''}
        targetLabel="该发票"
        description="删除后会把发票从本次汇总里移除，后续序号自动重排。"
        impactText="原件会一并删除，需要时只能重新上传识别。"
        confirmText="确认删除"
        loadingText="删除中…"
        successTitle="发票已删除"
        successText="汇总金额与序号已更新"
      />

      {!canEdit && !booting && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(56px+env(safe-area-inset-bottom)+14px)] z-30 flex justify-center px-4 lg:bottom-6">
          <span className="rounded-full bg-slate-900/90 px-4 py-1.5 text-center text-[11px] text-white">
            当前账号只有查看权限，上传与修改需要 assistant.edit
          </span>
        </div>
      )}
    </div>
  );
};

export default AssistantPage;
