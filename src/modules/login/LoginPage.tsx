import React, { useState } from 'react';
import { Lock, ReceiptText, User } from 'lucide-react';
import { useAuth } from '../../../auth/AuthContext';
import { PrimaryButton, FormInput, FormLabel } from '../../../components/FormControls';

const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!username.trim() || !password) {
      setError('请输入账号和密码');
      return;
    }
    setError('');
    setLoading(true);
    try {
      await login(username.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-[#f8fafc] px-4">
      <div className="w-full max-w-md">
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-lg shadow-blue-200">
            <ReceiptText size={26} />
          </div>
          <h1 className="mt-4 text-2xl font-black text-slate-900">报销助手</h1>
          <p className="mt-2 text-sm text-slate-500">上传发票，自动整理成可直接报销的 PDF</p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="rounded-[24px] border border-slate-100 bg-white p-8 shadow-sm"
        >
          <div className="space-y-4">
            <div className="space-y-1.5">
              <FormLabel required>账号</FormLabel>
              <div className="relative">
                <User className="absolute left-3 top-1/2 mt-[3px] h-4 w-4 -translate-y-1/2 text-slate-400" />
                <FormInput
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="请输入账号"
                  autoComplete="username"
                  className="pl-10"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <FormLabel required>密码</FormLabel>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 mt-[3px] h-4 w-4 -translate-y-1/2 text-slate-400" />
                <FormInput
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="请输入密码"
                  autoComplete="current-password"
                  className="pl-10"
                />
              </div>
            </div>

            {error ? (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-600">
                {error}
              </div>
            ) : null}

            <PrimaryButton type="submit" disabled={loading} className="w-full justify-center">
              {loading ? '登录中...' : '登录'}
            </PrimaryButton>
          </div>
        </form>

        <p className="mt-6 text-center text-xs text-slate-400">
          默认账号由部署环境变量 SUPER_ADMIN_USERNAME / SUPER_ADMIN_PASSWORD 初始化
        </p>
      </div>
    </div>
  );
};

export default LoginPage;
