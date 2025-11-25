# gcli2api-node

一个专注把 Gemini CLI 请求“原样”转发到 Google 服务器的 Node.js 服务：自动调度多个账号、监控授权状态、支持 HTTP/HTTPS/SOCKS 代理，只提供最核心的 CLI→API 能力。

## 功能特点

- ✅ **自动账号调度**：每次推理静默挑选健康账号，客户端无需也不能指定额外 header。
- ✅ **健康监控**：如果遇到 401 / 403，会记录最后错误、暂停调度并在控制台内提示；支持一键恢复。
- ✅ **限额可视化**：命中 429 时解析 Google 返回的指标、限额与重置时间，界面会展示相关信息并自动跳过该账号直至恢复。
- ✅ **按账号配置 GCP 项目**：每个账号都可在控制台填写项目 ID，授权与开通过程与官方 CLI 行为一致。
- ✅ **Google 官方 OAuth 流程**：生成登录链接 → 用户回填回调 URL → 生成 token → 保存到 PostgreSQL。
- ✅ **代理隔离**：账号级别配置 HTTP/HTTPS/SOCKS 代理，OAuth 与模型调用共用，互不影响。
- ✅ **原生 API 兼容**：对外暴露 `/raw/models/*`，请求/响应与 Google AI Studio 完全一致。

## 快速开始

```bash
cd gcli2api-node
cp .env.example .env   # 修改 DATABASE_URL / PORT / LOG_LEVEL 等
npm install
npm run dev            # 或 npm run build && npm start
```

启动后访问 `http://localhost:3070/` 即可使用 Web 控制台：新增账号 → 开始授权 → 粘贴回调 URL。

## Docker 一键部署

已附带 `Dockerfile` 与 `docker-compose.yml`：

```bash
cd gcli2api-node
docker compose up --build -d
```

- `db`：`postgres:16`，库/用户/密码均为 `gcli2api`，数据存放于 `pgdata` volume。
- `app`：构建出的 Node 服务，监听 3070 端口。可在 compose 文件中修改环境变量。

## Web 控制台

控制台展示账号列表、代理配置、OAuth 流程、以及实时状态：

- **状态标签**：显示“可调度 / 待授权 / 已禁用 / 异常已暂停”等信息。
- **异常详情**：记录最后一次报错的时间和内容，帮助定位问题。
- **延迟任务跟踪**：授权、开通等长任务会在顶部遮罩显示详细进度，刷新页面也能同步。
- **代理与项目设置**：每个账号可分别设置/清除代理，并填写自己的 GCP 项目 ID。
- **OAuth**：在面板直接生成授权链接并回填回调 URL。

## API 速览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/accounts` | 列出账号（代理、token、调度状态、最后错误等） |
| `POST` | `/api/accounts` | 新增账号 `{ label, proxyUrl? }` |
| `PATCH` | `/api/accounts/:id/proxy` | 更新/清除代理 `{ proxyUrl }` |
| `PATCH` | `/api/accounts/:id/project` | 设置/清除目标 GCP 项目 `{ projectId }` |
| `PATCH` | `/api/accounts/:id/state` | 启用/禁用调度或重置健康状态 |
| `DELETE` | `/api/accounts/:id` | 删除账号及其 token |
| `POST` | `/api/accounts/:id/auth/link` | 生成 OAuth 登录链接 |
| `POST` | `/api/accounts/:id/auth/callback` | 回填 `sessionId + callbackUrl` 完成授权 |
| `POST` | `/raw/models/{model}:generateContent` | 透传 AI Studio 的 `generateContent` 请求 |
| `POST` | `/v1beta/models/{model}:generateContent` | 与官方 Google AI Studio 路径完全一致（等价于 `/raw`） |
| `POST` | `/raw/models/{model}:streamGenerateContent` | 返回 `text/event-stream`，与官方流式响应一致 |
| `POST` | `/v1beta/models/{model}:streamGenerateContent` | 官方流式入口的镜像 |
| `POST` | `/raw/models/{model}:countTokens` | 透传 `countTokens` 请求 |
| `POST` | `/v1beta/models/{model}:countTokens` | 官方 CountTokens 入口的镜像 |

默认情况下，调用 `/raw/...` 时无需提供任何额外凭证或参数，服务端会在“可用账号”中自动负载均衡。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3070` | HTTP 监听端口 |
| `DATABASE_URL` | *(必填)* | PostgreSQL 连接串 |
| `SESSION_TTL_MINUTES` | `15` | OAuth session 有效期 |
| `CLI_VERSION` | 当前 Node 版本 | 可选：若设置则用于构造 `GeminiCLI/{版本}` 的 UA |
| `GOOGLE_API_CLIENT_VERSION` | `9.15.1` | 可选：覆盖发往 Google 接口时附带的 `google-api-nodejs-client/{version}` UA 版本号 |
| `UPSTREAM_SOCKET_RETRY_ATTEMPTS` | `0` | 上游请求遇到 socket 错误时的最大重试次数（仅网络错误，非 HTTP 状态码） |
| `UPSTREAM_SOCKET_RETRY_DELAY_MS` | `100` | 每次重试前的等待毫秒数 |
| `LOG_LEVEL` | `info` | Pino/Fastify 日志级别 |
| `DNS_SERVERS` | *(未设置)* | 逗号分隔的自定义 DNS 服务器列表（例如 `1.1.1.1,8.8.8.8`），客户端将优先用这些服务器解析再走代理 |
| `ACCOUNT_LEASE_DURATION_SECONDS` | `120` | 账号租约保持的秒数，租约过期后可自动回收占用，避免长时间锁死账号。 |
| `ACCOUNT_MAX_CONCURRENT_LEASES` | `4` | 单个账号允许同时服务的最大请求数，调度器会优先挑选租约更少的账号以保证均衡。 |
| `ACCOUNT_ACQUIRE_MAX_ATTEMPTS` | `5` | 所有账号暂时繁忙时，在返回 503 前最多重试获取租约的次数。 |
| `ACCOUNT_ACQUIRE_RETRY_DELAY_MS` | `50` | 调度重试之间的等待毫秒数，防止瞬时把数据库打满。 |
| `QUOTA_COOLDOWN_WITHOUT_RESET_SECONDS` | `60` | 当 429 响应没有 RetryInfo/ResetAt 时应用的默认冷却时间（秒）。 |

## 注意事项

- 若账号首次授权后没有写入项目 ID，请确认该 Google 账号具备使用 Gemini CLI 的项目权限，再重新授权。
- 代理需以 `http://`、`https://`、`socks4://` 或 `socks5://` 开头，将同时作用于 OAuth 与推理调用。 
