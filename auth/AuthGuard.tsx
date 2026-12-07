import React from 'react';
import { useAuth } from './AuthContext';
import LoginPage from '../src/modules/login/LoginPage';

export const LoadingScreen: React.FC = () => (
  <div className="flex h-[100dvh] items-center justify-center bg-[#f8fafc]">
    <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-500 border-t-transparent" />
  </div>
);

/** 登录守卫：未登录直接渲染登录页，登录后渲染业务内容 */
export const AuthGuard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {return <LoadingScreen />;}
  if (!isAuthenticated) {return <LoginPage />;}
  return <>{children}</>;
};
