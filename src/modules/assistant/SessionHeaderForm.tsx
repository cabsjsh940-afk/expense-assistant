import React, { useEffect, useRef, useState } from 'react';
import { FileSignature } from 'lucide-react';
import type { AssistantSession, SessionHeader } from '../../shared/api/assistant-api';

interface SessionHeaderFormProps {
  session: AssistantSession;
  canEdit: boolean;
  /** 每次自增表示「把光标带回第一个空字段」，由导出校验触发 */
  focusTick: number;
  onSave: (header: SessionHeader) => Promise<void>;
}

const FIELDS: Array<{ key: keyof SessionHeader; label: string; placeholder: string; width: string }> = [
  { key: 'applicantName', label: '申请人', placeholder: '报销人姓名', width: 'sm:col-span-3' },
  { key: 'department', label: '报销部门', placeholder: '如 医学事务部', width: 'sm:col-span-3' },
  { key: 'oaNo', label: 'OA 流程编号', placeholder: '如 YGFY-20261100089', width: 'sm:col-span-4' },
];

/**
 * 单据抬头：导出的《费用报销单据首页》顶部要落申请人、报销部门、OA 流程编号，
 * 系统里没有这些数据来源，所以由使用者填写；三项齐全才允许导出。
 * 首页其余内容（费用类别、张数、金额）都由系统按当次票据现算，不在这里填；
 * 首页不印备注，也不印大写金额。
 */
export function SessionHeaderForm({ session, canEdit, focusTick, onSave }: SessionHeaderFormProps) {
  const [values, setValues] = useState<SessionHeader>({
    applicantName: session.applicantName || '',
    department: session.department || '',
    oaNo: session.oaNo || '',
  });
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  // 切换会话时把表单切到该会话已保存的值
  useEffect(() => {
    setValues({
      applicantName: session.applicantName || '',
      department: session.department || '',
      oaNo: session.oaNo || '',
    });
  }, [session.id, session.applicantName, session.department, session.oaNo]);

  // 导出被拦下 / 点「去填写」时，滚到卡片并把光标带到第一个没填的字段
  useEffect(() => {
    if (focusTick === 0) { return; }
    const firstEmpty = FIELDS.find((field) => !String(values[field.key] || '').trim());
    const target = firstEmpty ? inputRefs.current[firstEmpty.key] : null;
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.focus({ preventScroll: true });
    } else {
      document.getElementById('receipt-header')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    // 只在外部触发时定位一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTick]);

  const commit = async (key: keyof SessionHeader) => {
    const next = String(values[key] || '').trim();
    const current = String(session[key] || '').trim();
    if (next === current) { return; }
    setSavingKey(key);
    try {
      await onSave({ [key]: next });
    } finally {
      setSavingKey(null);
    }
  };

  const missing = FIELDS.filter((field) => !String(values[field.key] || '').trim());
  const incomplete = missing.length > 0;

  return (
    <div
      id="receipt-header"
      className={`scroll-mt-4 rounded-2xl border bg-white px-4 py-3 shadow-sm transition ${
        incomplete ? 'border-amber-300 ring-1 ring-amber-100' : 'border-slate-200'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className={`flex h-7 w-7 items-center justify-center rounded-lg ${incomplete ? 'bg-amber-100 text-amber-600' : 'bg-slate-100 text-slate-500'}`}>
            <FileSignature size={14} />
          </span>
          <span className="text-[13px] font-semibold text-slate-800">单据抬头</span>
          <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">汇总单首页</span>
          <span className="hidden text-[11px] text-slate-400 sm:inline">申请人与部门按实际填写，三项齐全才能导出</span>
        </div>
        <span className={`text-[11px] ${incomplete ? 'font-medium text-amber-700' : 'text-emerald-600'}`}>
          {incomplete ? `还差 ${missing.map((field) => field.label).join('、')}` : '三项已填齐，可以导出'}
        </span>
      </div>

      <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-10">
        {FIELDS.map((field) => {
          const empty = !String(values[field.key] || '').trim();
          return (
            <label key={field.key} className={`flex flex-col gap-1 ${field.width}`}>
              <span className="text-[11px] text-slate-500">
                {field.label}
                <span className="ml-0.5 text-rose-500">*</span>
              </span>
              <input
                ref={(node) => { inputRefs.current[field.key] = node; }}
                type="text"
                value={values[field.key] || ''}
                disabled={!canEdit || savingKey === field.key}
                placeholder={field.placeholder}
                aria-label={field.label}
                onChange={(event) => setValues((prev) => ({ ...prev, [field.key]: event.target.value }))}
                onBlur={() => { void commit(field.key); }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') { event.currentTarget.blur(); }
                }}
                className={`h-9 w-full rounded-lg border bg-white px-2.5 text-[13px] text-slate-800 outline-none transition placeholder:text-slate-300 hover:border-slate-300 focus:ring-2 disabled:bg-slate-50 disabled:opacity-60 ${
                  empty
                    ? 'border-amber-200 focus:border-amber-400 focus:ring-amber-100'
                    : 'border-slate-200 focus:border-blue-400 focus:ring-blue-100'
                }`}
              />
            </label>
          );
        })}
      </div>
    </div>
  );
}

export default SessionHeaderForm;
