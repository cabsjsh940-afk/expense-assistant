/**
 * 独立版只保留一个业务视图：报销助手。
 * 权限键沿用 assistant.*，与后端 requirePermission 保持一致。
 */
export type ViewId = 'assistant';

export interface ViewConfig {
  id: ViewId;
  label: string;
  /** 命中任意一个权限即可见；空数组表示登录即可见 */
  permissionKeys: string[];
}

export const viewRegistry: ViewConfig[] = [
  { id: 'assistant', label: '报销助手', permissionKeys: ['assistant.view'] },
];

export const getViewConfig = (id: ViewId): ViewConfig | undefined =>
  viewRegistry.find((view) => view.id === id);

export const getAllowedViews = (permissionKeys: string[], isSuperAdmin: boolean): ViewConfig[] => {
  if (isSuperAdmin) { return viewRegistry; }
  const perms = permissionKeys || [];
  return viewRegistry.filter((view) =>
    view.permissionKeys.length === 0 || view.permissionKeys.some((key) => perms.includes(key)),
  );
};

export const getInitialView = (): ViewId => 'assistant';
