import React, { useEffect, useId, useState } from 'react';
import { Trash2, AlertTriangle, X, CheckCircle } from 'lucide-react';
import { PrimaryButton, SecondaryButton } from './FormControls';

interface DeleteConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title?: string;
  targetName?: string;
  targetLabel?: string;
  description?: React.ReactNode;
  impactText?: React.ReactNode;
  confirmText?: string;
  cancelText?: string;
  confirmDisabled?: boolean;
  tone?: 'danger' | 'default';
  /** 标题左侧图标；默认按 tone 取垃圾桶 / 警告三角 */
  icon?: React.ReactNode;
  /** 确认中按钮文案；默认「删除中... / 处理中...」 */
  loadingText?: string;
  /** 成功页标题与说明；默认「操作成功 / 已完成删除」 */
  successTitle?: string;
  successText?: string;
  /** 标题下的一行副标题；默认「请确认本次删除操作后再继续。」 */
  subtitle?: string;
}

const DeleteConfirmDialog: React.FC<DeleteConfirmDialogProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title = '确认删除',
  targetName,
  targetLabel = '该内容',
  description,
  impactText = '删除后不可恢复。',
  confirmText = '确认删除',
  cancelText = '取消',
  confirmDisabled = false,
  tone = 'danger',
  icon,
  loadingText,
  successTitle = '操作成功',
  successText,
  subtitle,
}) => {
  const [error, setError] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const titleId = useId();

  // 每次打开都重置上一次的删除结果：组件常驻挂载，若残留 success=true，
  // 下一次点「删除」会直接展示「操作成功」而不进入二次确认（删除也不会执行）。
  useEffect(() => {
    if (!isOpen) {return;}
    setError('');
    setSuccess(false);
    setLoading(false);
  }, [isOpen]);

  /**
   * 关闭统一走这里：请求还在飞的时候不允许关。
   * 否则用户 Esc 关掉弹窗后请求才成功，页面既没提示也没刷新，看起来像「点了没反应」。
   */
  const handleClose = () => {
    if (loading) {return;}
    onClose();
  };

  // Esc 关闭：确认弹窗属于最高层级，键盘用户不该只能用鼠标。
  // 必须用捕获阶段并在命中时 stopPropagation——抽屉也监听 window 的 Esc，
  // 否则一次 Esc 会把「弹窗 + 抽屉」一起关掉。
  useEffect(() => {
    if (!isOpen) {return undefined;}
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {return;}
      event.stopPropagation();
      if (!loading) {onClose();}
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, loading, onClose]);

  const isDanger = tone === 'danger';
  const Icon = isDanger ? Trash2 : AlertTriangle;
  const iconBg = isDanger
    ? 'bg-rose-50 text-rose-600'
    : 'bg-blue-50 text-blue-600';
  const messageBg = isDanger
    ? 'border-rose-100 bg-rose-50/70'
    : 'border-blue-100 bg-blue-50/70';
  const confirmClass = isDanger
    ? 'bg-rose-600 hover:bg-rose-700'
    : 'bg-blue-600 hover:bg-blue-700';
  const defaultSubtitle = isDanger
    ? '请确认本次删除操作后再继续。'
    : '请确认本次操作后再继续。';

  const defaultDescription = targetName
    ? <>确定要删除{targetLabel} <span className="font-bold text-slate-800">{targetName}</span> 吗？</>
    : <>确定要删除{targetLabel}吗？</>;

  const handleConfirm = async () => {
    setError('');
    setSuccess(false);
    setLoading(true);
    try {
      await onConfirm();
      setSuccess(true);
    } catch (err: any) {
      setError(err?.message || '操作失败');
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) {return null;}

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-slate-900/45 backdrop-blur-sm"
        onClick={success ? handleClose : undefined}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative z-[80] w-full max-w-md rounded-[24px] border border-slate-200 bg-white shadow-[0_24px_80px_rgba(15,23,42,0.18)]"
      >
        {success ? (
          <div className="flex flex-col items-center gap-3 px-6 py-8">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
              <CheckCircle size={28} />
            </div>
            <h3 id={titleId} className="text-lg font-black text-slate-800">{successTitle}</h3>
            <p className="text-xs text-slate-500">{successText || `已完成${isDanger ? '删除' : '操作'}`}</p>
            <PrimaryButton onClick={handleClose} className="mt-2" autoFocus>
              确定
            </PrimaryButton>
          </div>
        ) : (
          <>
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:gap-4 sm:px-6 sm:py-5">
              <div className="flex items-center gap-3 min-w-0">
                <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${iconBg}`}>
                  {icon || <Icon size={18} />}
                </div>
                <div className="min-w-0">
                  <h3 id={titleId} className="truncate text-base font-black text-slate-800">{title}</h3>
                  <p className="mt-0.5 text-xs text-slate-500">{subtitle || defaultSubtitle}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleClose}
                disabled={loading}
                aria-label="关闭"
                className="rounded-xl p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 disabled:opacity-40"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-4 px-4 py-5 sm:px-6">
              <div className={`rounded-2xl border px-4 py-4 ${messageBg}`}>
                <p className="text-sm leading-6 text-slate-700">
                  {description || defaultDescription}
                </p>
                {impactText ? (
                  <p className="mt-2 text-xs leading-5 text-slate-500">{impactText}</p>
                ) : null}
              </div>
              {error && (
                <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3">
                  <p className="text-xs leading-5 text-rose-600">{error}</p>
                </div>
              )}
            </div>

            <div className="flex flex-wrap justify-end gap-3 border-t border-slate-100 px-4 py-4 sm:px-6">
              <SecondaryButton onClick={handleClose} disabled={loading} autoFocus>
                {cancelText}
              </SecondaryButton>
              <PrimaryButton
                onClick={handleConfirm}
                disabled={confirmDisabled || loading}
                className={confirmClass}
              >
                {loading ? (loadingText || (isDanger ? '删除中...' : '处理中...')) : confirmText}
              </PrimaryButton>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default DeleteConfirmDialog;
