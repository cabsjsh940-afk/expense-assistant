import React from 'react';

interface PageIntroProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  className?: string;
}

export const PageIntro: React.FC<PageIntroProps> = ({ title, description, icon, className = '' }) => (
  <div className={className}>
    <h2 className="flex items-center gap-2 text-xl font-bold text-slate-900 sm:gap-3 sm:text-2xl">
      {icon}
      <span className="min-w-0">{title}</span>
    </h2>
    {description ? <p className="mt-1 text-[13px] leading-6 text-slate-500 sm:text-base">{description}</p> : null}
  </div>
);

interface PageHeaderProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  /** 标题右侧的静态信息标签，小屏隐藏 */
  meta?: React.ReactNode;
  /** 头部右侧的导航或操作区 */
  actions?: React.ReactNode;
  className?: string;
}

/** 页面顶部工具栏：左侧标题/说明，右侧操作区 */
export const PageHeader: React.FC<PageHeaderProps> = ({
  title, description, icon, meta, actions, className = '',
}) => (
  <header className={`bg-white px-4 md:px-6 py-3 md:py-4 border-b border-slate-100 flex flex-col md:flex-row md:flex-nowrap md:items-center md:justify-between gap-3 md:gap-4 shrink-0 ${className}`.trim()}>
    <div className="flex items-center gap-3 min-w-0">
      {icon ? (
        <div className="p-2 md:p-2.5 bg-blue-50 text-blue-600 rounded-xl shrink-0">{icon}</div>
      ) : null}
      <div className="min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <h1 className="text-lg md:text-xl font-black whitespace-nowrap">{title}</h1>
          {meta ? <span className="hidden lg:inline-flex shrink-0">{meta}</span> : null}
        </div>
        {description ? (
          <p className="text-slate-500 text-xs font-bold hidden sm:block whitespace-nowrap">{description}</p>
        ) : null}
      </div>
    </div>
    {actions ? <div className="flex flex-wrap items-center gap-2 min-w-0">{actions}</div> : null}
  </header>
);

interface ActionGroupProps {
  children: React.ReactNode;
  className?: string;
}

export const ActionGroup: React.FC<ActionGroupProps> = ({ children, className = '' }) => (
  <div className={`flex gap-3 ${className}`.trim()}>{children}</div>
);

interface FilterBarProps {
  children: React.ReactNode;
  className?: string;
}

export const FilterBar: React.FC<FilterBarProps> = ({ children, className = '' }) => (
  <div className={`flex flex-col md:flex-row items-stretch md:items-center gap-4 bg-white rounded-xl p-4 border border-slate-100 shadow-sm ${className}`.trim()}>
    {children}
  </div>
);

interface PageToolbarProps {
  intro?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}

export const PageToolbar: React.FC<PageToolbarProps> = ({ intro, actions, className = '' }) => (
  <div className={`flex items-center justify-between ${className}`.trim()}>
    {intro || <div />}
    {actions}
  </div>
);
