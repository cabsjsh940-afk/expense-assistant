-- 报销助手核心表
--
-- 设计要点：
-- 1. 会话（asst_session）承载一整次「上传 → 识别 → 整理 → 导出」的上下文；
-- 2. 消息（asst_message）保存对话流水，payload 存结构化指令结果供前端渲染；
-- 3. 发票（asst_invoice）保存原件 BYTEA 与识别结果，issues 存待确认原因；
-- 4. 导出文档（asst_document）缓存生成的合并 PDF，避免重复生成；
-- 5. 水单 / 行程单作为附件（doc_kind），通过 parent_id 挂到宿主发票；
-- 6. 全部语句幂等，可重复执行。

CREATE SCHEMA IF NOT EXISTS biz;

-- ---------------------------------------------------------------
-- 1. 出差单：用于把票据归到某次出差（按开票日期匹配）
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS biz.exp_travel (
  id                  BIGSERIAL PRIMARY KEY,
  owner_id            BIGINT NOT NULL REFERENCES sys.app_user(id) ON DELETE CASCADE,
  destination_city    TEXT NOT NULL DEFAULT '',
  depart_at           TIMESTAMP NOT NULL,
  return_at           TIMESTAMP NOT NULL,
  purpose             TEXT NOT NULL DEFAULT '',
  status              TEXT NOT NULL DEFAULT 'draft',
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exp_travel_period_chk CHECK (return_at >= depart_at),
  CONSTRAINT exp_travel_status_chk CHECK (status IN ('draft', 'confirmed', 'closed'))
);

CREATE INDEX IF NOT EXISTS idx_biz_exp_travel_owner
  ON biz.exp_travel (owner_id, depart_at DESC);

-- ---------------------------------------------------------------
-- 2. 会话
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS biz.asst_session (
  id             BIGSERIAL PRIMARY KEY,
  owner_id       BIGINT NOT NULL REFERENCES sys.app_user(id) ON DELETE CASCADE,
  title          TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL DEFAULT 'open',
  applicant_name TEXT NOT NULL DEFAULT '',
  department     TEXT NOT NULL DEFAULT '',
  oa_no          TEXT NOT NULL DEFAULT '',
  archived_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT asst_session_status_chk
    CHECK (status IN ('open', 'exported', 'archived'))
);

CREATE INDEX IF NOT EXISTS idx_biz_asst_session_owner
  ON biz.asst_session (owner_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_biz_asst_session_archived
  ON biz.asst_session (owner_id, archived_at, updated_at DESC);

-- ---------------------------------------------------------------
-- 3. 对话消息
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS biz.asst_message (
  id         BIGSERIAL PRIMARY KEY,
  session_id BIGINT NOT NULL REFERENCES biz.asst_session(id) ON DELETE CASCADE,
  role       TEXT NOT NULL,
  content    TEXT NOT NULL DEFAULT '',
  payload    JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT asst_message_role_chk
    CHECK (role IN ('user', 'assistant', 'system'))
);

CREATE INDEX IF NOT EXISTS idx_biz_asst_message_session
  ON biz.asst_message (session_id, id);

-- ---------------------------------------------------------------
-- 4. 发票 / 附件
--    doc_kind: invoice 正常发票 / folio 酒店水单 / itinerary 行程单
--    seq_no 是会话内展示序号（1 起），删除后由服务层重排
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS biz.asst_invoice (
  id           BIGSERIAL PRIMARY KEY,
  session_id   BIGINT NOT NULL REFERENCES biz.asst_session(id) ON DELETE CASCADE,
  seq_no       INTEGER NOT NULL DEFAULT 1,
  file_name    TEXT NOT NULL DEFAULT '',
  mime_type    TEXT NOT NULL DEFAULT 'application/pdf',
  byte_size    INTEGER NOT NULL DEFAULT 0,
  page_count   INTEGER NOT NULL DEFAULT 0,
  sha256       TEXT NOT NULL DEFAULT '',
  content      BYTEA NOT NULL,
  invoice_no   TEXT NOT NULL DEFAULT '',
  invoice_date DATE,
  amount       NUMERIC(14,2),
  tax_amount   NUMERIC(14,2),
  seller       TEXT NOT NULL DEFAULT '',
  buyer        TEXT NOT NULL DEFAULT '',
  item_name    TEXT NOT NULL DEFAULT '',
  raw_text     TEXT NOT NULL DEFAULT '',
  category     TEXT NOT NULL DEFAULT 'other',
  sub_category TEXT NOT NULL DEFAULT 'other',
  travel_id    BIGINT REFERENCES biz.exp_travel(id) ON DELETE SET NULL,
  confidence   NUMERIC(4,2) NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'needs_review',
  issues       JSONB NOT NULL DEFAULT '[]'::jsonb,
  note         TEXT NOT NULL DEFAULT '',
  doc_kind     TEXT NOT NULL DEFAULT 'invoice',
  parent_id    BIGINT REFERENCES biz.asst_invoice(id) ON DELETE SET NULL,
  nights       INTEGER,
  stay_from    DATE,
  stay_to      DATE,
  route_from   TEXT NOT NULL DEFAULT '',
  route_to     TEXT NOT NULL DEFAULT '',
  trip_legs    JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT asst_invoice_category_chk
    CHECK (category IN ('transport', 'hotel', 'meal', 'other')),
  CONSTRAINT asst_invoice_status_chk
    CHECK (status IN ('parsed', 'needs_review', 'confirmed')),
  CONSTRAINT asst_invoice_confidence_chk
    CHECK (confidence >= 0 AND confidence <= 1),
  CONSTRAINT asst_invoice_doc_kind_chk
    CHECK (doc_kind IN ('invoice', 'folio', 'itinerary')),
  CONSTRAINT asst_invoice_nights_chk
    CHECK (nights IS NULL OR nights >= 0),
  CONSTRAINT asst_invoice_trip_legs_chk
    CHECK (jsonb_typeof(trip_legs) = 'array')
);

CREATE INDEX IF NOT EXISTS idx_biz_asst_invoice_session
  ON biz.asst_invoice (session_id, seq_no);

CREATE INDEX IF NOT EXISTS idx_biz_asst_invoice_parent
  ON biz.asst_invoice (session_id, parent_id);

-- 同一会话内同一发票号只允许出现一次；空号（无法识别）不参与唯一约束
CREATE UNIQUE INDEX IF NOT EXISTS uq_biz_asst_invoice_no
  ON biz.asst_invoice (session_id, invoice_no)
  WHERE invoice_no <> '';

-- ---------------------------------------------------------------
-- 5. 导出的合并文档
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS biz.asst_document (
  id            BIGSERIAL PRIMARY KEY,
  session_id    BIGINT NOT NULL REFERENCES biz.asst_session(id) ON DELETE CASCADE,
  file_name     TEXT NOT NULL DEFAULT '',
  byte_size     INTEGER NOT NULL DEFAULT 0,
  page_count    INTEGER NOT NULL DEFAULT 0,
  invoice_count INTEGER NOT NULL DEFAULT 0,
  total_amount  NUMERIC(14,2) NOT NULL DEFAULT 0,
  content       BYTEA NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_biz_asst_document_session
  ON biz.asst_document (session_id, id DESC);
