-- 基础表：用户与会话
-- 独立版只保留报销助手需要的登录体系，不包含多模块权限目录。
CREATE SCHEMA IF NOT EXISTS sys;

CREATE TABLE IF NOT EXISTS sys.app_user (
  id              BIGSERIAL PRIMARY KEY,
  username        TEXT UNIQUE NOT NULL,
  display_name    TEXT NOT NULL,
  password_hash   TEXT NOT NULL,
  role            TEXT NOT NULL DEFAULT 'member',
  permission_keys TEXT[] NOT NULL DEFAULT '{}',
  status          TEXT NOT NULL DEFAULT 'active',
  last_login_at   TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'app_user_status_check'
  ) THEN
    ALTER TABLE sys.app_user
      ADD CONSTRAINT app_user_status_check CHECK (status IN ('active', 'disabled'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sys_app_user_status ON sys.app_user (status);

CREATE TABLE IF NOT EXISTS sys.session (
  token      TEXT PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES sys.app_user(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sys_session_expires_at ON sys.session (expires_at);
