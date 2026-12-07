export interface CurrentUser {
  id: number;
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  isSuperAdmin: boolean;
  permissionKeys: string[];
}
