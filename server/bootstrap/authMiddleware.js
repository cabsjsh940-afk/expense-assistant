/** 登录态与功能权限中间件：路由工厂注入，便于测试替换 */
export function createRequireAuth() {
  return function requireAuth(req, res, next) {
    if (!req.authUser) {
      return res.status(401).json({ error: 'unauthorized', message: '请先登录' });
    }
    return next();
  };
}

export function createRequirePermission(hasPermission) {
  return function requirePermission(permissionKey) {
    return (req, res, next) => {
      if (!req.authUser) {
        return res.status(401).json({ error: 'unauthorized', message: '请先登录' });
      }
      if (!hasPermission(req.authUser, permissionKey)) {
        return res.status(403).json({ error: 'forbidden', message: '当前账号无权限执行该操作' });
      }
      return next();
    };
  };
}

/** 仅超级管理员可执行：用于用户管理与权限分配等提权操作 */
export function createRequireSuperAdmin() {
  return function requireSuperAdmin(req, res, next) {
    if (!req.authUser) {
      return res.status(401).json({ error: 'unauthorized', message: '请先登录' });
    }
    if (req.authUser.role !== 'admin') {
      return res.status(403).json({ error: 'forbidden', message: '仅超级管理员可执行该操作' });
    }
    return next();
  };
}
