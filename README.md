# 报销助手（Expense Assistant）

一个面向真实报销场景的全栈项目：把一次出差的发票（PDF / Word）批量拖进来，自动识别金额、日期、商家与费用类别，整理附件、批量重命名，最后生成一份可直接提交的报销 PDF。

> 不是演示用的 CRUD，而是把「发票解析 → 附件配对 → 人工确认 → 动态首页 → 合并导出」整条链路跑通。

---

## 功能亮点

- **发票自动识别**：解析发票号、开票日期、金额、税额、销售方、购买方、项目名称与费用类别；支持电子发票、火车票、打车票、酒店水单、行程单，以及英文/双语酒店账单。
- **附件自动归位**：水单挂到住宿发票、行程单挂到打车发票，按「文件名同源 + 金额 + 机构名 + 日期」打分，只有唯一最优才自动配对，避免猜错。
- **对话式修改**：不依赖大模型。服务端把「把第 3 张改成住宿」「删除第 2 张」「汇总一下」等指令解析成确定性动作，执行后把结构化结果和自然语言回执一起写回对话。
- **附件批量重命名**：按 `类别序-类别_日期_地点_类别_金额元_票据类型` 规范改名，先预览再应用，重名与缺信息会被挡下。
- **动态报销首页**：首页不是固定模板，而是按本次识别出的费用类型动态生成统计页（张数 / 小计 / 占比 / 总计），明细索引与合计严格一致。
- **一键合并导出**：系统生成首页 + 按装订顺序合并全部原件；Word 自动转 PDF；导出前强校验申请人、报销部门、OA 流程编号。
- **归档与恢复**：进行中 / 历史归档两个列表；归档不是冻结，之后仍可继续编辑、重新导出或恢复为进行中。
- **登录与数据隔离**：账号密码登录，会话 Cookie；发票、会话、导出文件均按用户隔离，权限键 `assistant.view / assistant.edit / assistant.export` 在后端强校验。

## 技术栈

| 层 | 技术 |
| --- | --- |
| 前端 | React 19、TypeScript、Vite、Tailwind CSS、lucide-react |
| 后端 | Node.js 22+、Express、Multer、pdfjs-dist、pdf-lib、pdfkit |
| 数据库 | PostgreSQL 16（原件以 BYTEA 入库，裸 SQL，无 ORM） |
| 部署 | Docker Compose（postgres + app + nginx 前端），健康检查与迁移自动执行 |
| 质量 | `tsc --noEmit`、Vite 构建、Node 语法检查、3 组自检脚本 |

## 架构

```mermaid
flowchart LR
  U[浏览器 React SPA] -->|静态资源| N[Nginx]
  N -->|/api 反向代理| E[Express]
  E --> A[assistantRoutes]
  A --> P[documentText / invoiceParse / invoiceText]
  A --> C[assistantChat 规则解析]
  A --> R[assistantReportPdf 首页 + 合并]
  A --> S[assistantStore]
  S --> DB[(PostgreSQL)]
  R --> F[NotoSansSC 字体]
```

核心链路：

```mermaid
sequenceDiagram
  participant U as 用户
  participant F as 前端
  participant B as 后端
  participant D as PostgreSQL
  U->>F: 拖入发票 PDF / Word
  F->>B: POST /api/assistant/sessions/:id/invoices
  B->>B: 文本抽取 + 规则解析
  B->>D: 原件 BYTEA + 识别结果
  B->>B: 水单 / 行程单配对
  B-->>F: 会话状态 + 对话回执
  U->>F: 对话修改 / 确认
  F->>B: POST /api/assistant/sessions/:id/messages
  B->>D: 更新票据
  U->>F: 导出报销文件
  F->>B: POST /api/assistant/sessions/:id/export
  B->>B: 动态首页 + 合并原件
  B-->>F: PDF 下载
```

## 目录结构

```text
.
├── src/
│   ├── app/                       应用外壳：登录态、权限、懒加载
│   ├── modules/assistant/         报销助手页面与全部交互组件
│   ├── modules/login/             登录页
│   └── shared/api/                前端 API 客户端
├── auth/                          登录上下文与守卫
├── components/                    通用 UI：按钮、表单、确认弹窗、错误边界
├── server/
│   ├── server.js                  服务入口：中间件 + 路由装配
│   ├── routes/                    auth / assistant / health
│   ├── services/
│   │   ├── invoiceParse.js        发票规则解析（含英文/双语）
│   │   ├── documentText.js        PDF / Word 文本抽取
│   │   ├── attachmentNaming.js    附件命名规范
│   │   ├── assistantChat.js       对话指令解析与文案
│   │   ├── assistantReportPdf.js  动态首页 + 合并导出
│   │   └── assistantStore.js      数据访问
│   ├── migrations/                幂等 SQL + 执行器
│   ├── bootstrap/                 环境变量、鉴权、上传中间件
│   ├── scripts/                   迁移与自检脚本
│   └── assets/fonts/              导出 PDF 使用的中文字体
├── Dockerfile                     后端镜像
├── Dockerfile.frontend            前端构建 + Nginx 镜像
├── docker-compose.yml             一键启动
└── nginx.conf                     静态资源与 /api 反向代理
```

## 快速开始

```bash
# 1. 准备环境变量
cp .env.example .env
# 修改 POSTGRES_PASSWORD、SUPER_ADMIN_PASSWORD

# 2. 构建并启动
docker compose up -d --build

# 3. 打开
open http://127.0.0.1:3001
```

默认管理员来自 `.env` 的 `SUPER_ADMIN_USERNAME` / `SUPER_ADMIN_PASSWORD`，首次启动自动创建。

```bash
# 健康检查
curl -sS http://127.0.0.1:3001/health/live
curl -sS http://127.0.0.1:3001/health/ready

# 查看日志
docker compose logs -f app
```

### 本地开发

```bash
# 前端热更新（/api 代理到 127.0.0.1:3000）
npm ci
npm run dev

# 后端本地运行（需 PostgreSQL）
cd server
npm ci
npm start
```

## 使用流程

1. 新建一次报销整理，填写申请人、报销部门、OA 流程编号。
2. 把本次发票拖进右侧对话区，支持一次 20 个、单个 15MB。
3. 系统自动识别并生成待确认项；在右侧表格里就地改类别、金额、日期、销售方。
4. 先做「附件重命名」预览与批量应用，再一键打包下载原件核对。
5. 确认无误后导出报销 PDF：系统首页 + 全部票据按顺序合并。
6. 处理完归档，系统可沿用申请人与部门直接开启下一单。

## API 一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/auth/login` | 登录 |
| POST | `/api/auth/logout` | 退出 |
| GET | `/api/auth/me` | 当前用户 |
| GET | `/api/assistant/sessions?scope=active\|archived\|all` | 会话列表 |
| POST | `/api/assistant/sessions` | 新建报销整理 |
| POST | `/api/assistant/sessions/:id/invoices` | 批量上传发票 |
| POST | `/api/assistant/sessions/:id/messages` | 对话式修改 / 查询 |
| PATCH | `/api/assistant/sessions/:id/invoices/:invoiceId` | 就地编辑票据 |
| POST | `/api/assistant/sessions/:id/attachments/rename` | 附件重命名（预览 / 应用） |
| GET | `/api/assistant/sessions/:id/attachments/package` | 打包下载原件 ZIP |
| POST | `/api/assistant/sessions/:id/export` | 生成报销 PDF |
| POST | `/api/assistant/sessions/:id/archive` | 归档并可选开新单 |
| POST | `/api/assistant/sessions/:id/restore` | 恢复为进行中 |

完整字段与返回类型见 [src/shared/api/assistant-api.ts](./src/shared/api/assistant-api.ts) 与 [server/routes/assistantRoutes.js](./server/routes/assistantRoutes.js)。

## 关键设计取舍

- **对话不接大模型**：报销指令是有限动作集合，用规则解析比模型更可控、可测试、零调用成本；真正需要智能的是票据解析，那部分用规则 + 版面坐标完成。
- **附件不计入合计**：水单和行程单只是凭证附件，混进发票会虚增张数与均价，所以用 `doc_kind` 区分，只统计正常发票。
- **首页动态生成**：费用类型集合来自本次识别结果，空类型不输出；合计与明细逐条对齐，差一分钱都算错。
- **原件入 PostgreSQL**：容器只持久化数据库卷，文件落盘会在重建时丢失；列表查询严格不 `SELECT content`，原件只在下载时单独取。
- **迁移幂等**：所有 SQL 可重复执行，执行器记录 checksum，已执行文件变化会报告 drift。
- **权限在后端**：前端只控制可见性，`assistant.edit / assistant.export` 在路由层强校验，管理员账号跳过校验。

## 质量自检

```bash
# 前端类型检查
npm run typecheck

# 前端生产构建
npm run build

# 后端语法检查
cd server && npm run check:syntax

# 后端自检：摘要 13 例、对话文案 16 个分支、命名/解析 7 例
cd server && npm run check
```

## 已知边界

- 当前只接收 PDF / Word，不处理拍照图片（无 OCR）；手机拍照场景需要先转 PDF。
- 单机 Docker 部署，未接入对象存储与多租户；面试演示可直接本地启动。
- 票据解析覆盖常见电子发票、火车票、打车票、酒店水单与行程单；特殊版式会落到「待确认」，由人工补全。
- 独立版未内置「出差申请」管理；出差单数据用于把票据归到某次行程，可按需接入自己的 OA/差旅数据源。

## 常见问题

**端口冲突？**
修改 `.env` 中的 `HTTP_HOST_PORT`（前端）、`APP_HOST_PORT`（后端宿主机端口）或 `POSTGRES_HOST_PORT`（数据库）。

**改了后端代码不生效？**
`server/` 是打进镜像的，需要 `docker compose up -d --build app` 重建；只 `restart` 不会更新代码。

**登录后掉线？**
生产环境 Cookie 带 `Secure`，必须通过 HTTPS 访问；本地 HTTP 会自动降级，无需额外配置。

## License

仅用于个人学习与面试展示。
