import React from 'react';

const LABEL_CLASS = 'text-xs font-black text-slate-500 uppercase';
const CONTROL_CLASS = 'w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-sm mt-1.5 outline-none focus:border-blue-500 focus:bg-white transition-all';
const PRIMARY_BUTTON_CLASS = 'px-4 py-2 bg-blue-600 text-white text-sm font-bold rounded-xl hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center gap-2';
const SECONDARY_BUTTON_CLASS = 'inline-flex items-center justify-center gap-2 whitespace-nowrap px-4 py-2 text-sm font-bold text-slate-600 hover:bg-slate-50 rounded-xl transition-colors';
const ERROR_ALERT_CLASS = 'text-sm text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2';

interface LabelProps {
  children: React.ReactNode;
  required?: boolean;
}

export const FormLabel: React.FC<LabelProps> = ({ children, required = false }) => (
  <label className={LABEL_CLASS}>
    {required && <span className="mr-1 text-rose-500">*</span>}
    {children}
  </label>
);

interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  mono?: boolean;
  invalid?: boolean;
}

export const FormInput: React.FC<InputProps> = ({ mono = false, invalid = false, className = '', ...props }) => (
  <input
    {...props}
    className={`${CONTROL_CLASS} ${mono ? 'font-mono ' : ''}${invalid ? 'border-rose-300 focus:border-rose-500' : ''} ${className}`.trim()}
  />
);

interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  mono?: boolean;
  invalid?: boolean;
}

/** 文本域：默认支持用户拖动右下角调整高度（仅纵向，避免撑破布局） */
export const FormTextarea: React.FC<TextareaProps> = ({ mono = false, invalid = false, className = '', ...props }) => (
  <textarea
    {...props}
    className={`${CONTROL_CLASS} resize-y min-h-[88px] ${mono ? 'font-mono ' : ''}${invalid ? 'border-rose-300 focus:border-rose-500' : ''} ${className}`.trim()}
  />
);

interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  invalid?: boolean;
}

export const FormSelect: React.FC<SelectProps> = ({ invalid = false, className = '', children, ...props }) => (
  <select
    {...props}
    className={`${CONTROL_CLASS} ${invalid ? 'border-rose-300 focus:border-rose-500' : ''} ${className}`.trim()}
  >
    {children}
  </select>
);

export const PrimaryButton: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement>> = ({ className = '', children, ...props }) => (
  <button {...props} className={`${PRIMARY_BUTTON_CLASS} ${className}`.trim()}>
    {children}
  </button>
);

export const SecondaryButton: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement>> = ({ className = '', children, ...props }) => (
  <button {...props} className={`${SECONDARY_BUTTON_CLASS} ${className}`.trim()}>
    {children}
  </button>
);

export const InlineError: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className={ERROR_ALERT_CLASS}>{children}</div>
);

export const FormField: React.FC<{
  label: React.ReactNode;
  required?: boolean;
  hint?: React.ReactNode;
  action?: React.ReactNode;
  error?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}> = ({ label, required = false, hint, action, error, children, className = '' }) => (
  <div className={`space-y-1.5 ${className}`.trim()}>
    <div className="flex items-center justify-between gap-3">
      <FormLabel required={required}>{label}</FormLabel>
      <div className="flex items-center gap-2">
        {hint ? <div className="text-[11px] text-slate-400">{hint}</div> : null}
        {action}
      </div>
    </div>
    {children}
    {error ? <div className="text-xs text-rose-500 font-medium flex items-center gap-1">{error}</div> : null}
  </div>
);
