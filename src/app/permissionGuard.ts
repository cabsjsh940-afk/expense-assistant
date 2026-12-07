import { useCallback } from 'react';
import { useAuth } from '../../auth/AuthContext';
import { viewRegistry, type ViewConfig } from './viewRegistry';

export interface PermissionGuardResult {
  hasPermission: (keys?: string[]) => boolean;
  isViewAllowed: (viewId: string) => boolean;
  getAllowedViews: () => ViewConfig[];
}

export const usePermissionGuard = (): PermissionGuardResult => {
  const { currentUser } = useAuth();

  const hasPermission = useCallback((keys: string[] = []): boolean => {
    if (!currentUser) {return false;}
    if (currentUser.isSuperAdmin) {return true;}
    if (keys.length === 0) {return true;}
    const perms = currentUser.permissionKeys || [];
    return keys.some((key) => perms.includes(key));
  }, [currentUser]);

  const isViewAllowed = useCallback((viewId: string): boolean => {
    const view = viewRegistry.find((item) => item.id === viewId);
    if (!view) {return false;}
    return hasPermission(view.permissionKeys);
  }, [hasPermission]);

  const getAllowedViews = useCallback((): ViewConfig[] => {
    if (!currentUser) {return [];}
    if (currentUser.isSuperAdmin) {return viewRegistry;}
    return viewRegistry.filter((view) => isViewAllowed(view.id));
  }, [currentUser, isViewAllowed]);

  return { hasPermission, isViewAllowed, getAllowedViews };
};

export const getFallbackView = (permissionKeys: string[], isSuperAdmin: boolean): string => {
  if (isSuperAdmin) {return 'assistant';}
  const perms = permissionKeys || [];
  const allowed = viewRegistry.filter((view) =>
    view.permissionKeys.length === 0 || view.permissionKeys.some((key) => perms.includes(key)),
  );
  return allowed[0]?.id || 'assistant';
};
