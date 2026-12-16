# <img src="assets/verve.png" width="40" alt=""> 见山 / Verve

开门见山，点开即见内容。自托管的 AI 内容分享服务：把 AI 生成的 Markdown、HTML、图片、PDF 等内容挂到你自己的域名上，生成一个随机长链接 `https://<你的域名>/share/<24 位随机 ID>`，并提供 MCP，让本地 Agent 生成内容后直接发布。

- **随机长链接**：24 位 base62 ID（约 143 bit 随机），无法枚举或猜测；分享页带 `noindex`、`no-referrer`。
- **渲染**：`.md` 服务端渲染（含代码高亮、表格）；`.html` 在沙箱 iframe 中完整展示（可运行脚本，但被隔离）；图片 / SVG / PDF 内联预览；代码与文本高亮显示；其他类型只提供下载。
- **MCP**：远程 HTTP MCP（`/mcp`，零安装）+ 本地 stdio MCP（可直接上传本地文件）。工具：上传、更新（链接不变）、列表、删除。
- **管理后台**：`/admin`，用 Token 登录，可拖拽上传、粘贴内容、复制链接、删除；上传时可设置有效期（预设时长或指定时间），之后也能随时修改。
- **部署**：Docker + Caddy，一条命令启动，自动申请 HTTPS 证书。数据存于 Docker 卷，无数据库。

## 快速部署（Docker + Caddy）

前提：一台有公网 IP 的服务器，已安装 Docker；域名（如 `share.example.com`）的 A 记录指向该服务器，80/443 端口开放。

```bash
git clone https://github.com/yoob52/verve.git && cd verve
cp .env.example .env
# 编辑 .env：填写 VERVE_DOMAIN，并生成 token：
#   sed -i "s/^VERVE_API_TOKEN=.*/VERVE_API_TOKEN=$(openssl rand -hex 32)/" .env
docker compose up -d --build
```

打开 `https://share.example.com/admin`，输入 `.env` 里的 `VERVE_API_TOKEN` 即可上传。

升级：`git pull && docker compose up -d --build`。数据在 `verve-data` 卷里，备份该卷即可。

### 用 Nginx 代替 Caddy

只启动应用容器（同样的沙箱加固），端口只绑定到本机 `127.0.0.1:3000`，由宿主机 Nginx 反代：

```bash
cp .env.example .env   # 填 VERVE_DOMAIN 和 VERVE_API_TOKEN
docker compose -f docker-compose.yml -f docker-compose.nginx.yml up -d --build verve
```

先申请证书（此时还不要放入 Verve 的配置，否则 Nginx 会因找不到证书文件而校验失败），再把 [`deploy/nginx.conf`](deploy/nginx.conf) 复制到 `/etc/nginx/conf.d/verve.conf`，替换域名并重载：

```bash
sudo certbot certonly --nginx -d share.example.com
sudo cp deploy/nginx.conf /etc/nginx/conf.d/verve.conf   # 然后把 share.example.com 改成你的域名
sudo nginx -t && sudo systemctl reload nginx
```

要点：转发 `Host` 和 `X-Forwarded-Proto` 头，`client_max_body_size` 至少为 `VERVE_MAX_UPLOAD_MB` 的 1.4 倍（MCP 以 base64 上传会膨胀约 37%）。用独立内容域名时，Nginx 里也要给该域名配证书并转发到同一个端口。其他反代同理。

### 配置项

| 变量 | 说明 | 默认 |
| --- | --- | --- |
| `VERVE_API_TOKEN` | 管理员 Token（上传 / 管理 / MCP / 用户管理），必填，≥16 位；多个用逗号分隔 | — |
| `VERVE_PUBLIC_URL` | 对外访问地址，用于生成分享链接（compose 中由 `VERVE_DOMAIN` 生成） | `http://localhost:3000` |
| `VERVE_CONTENT_URL` | 可选，独立的用户内容域名（compose 中由 `VERVE_CONTENT_DOMAIN` 生成） | 同 `VERVE_PUBLIC_URL` |
| `VERVE_MAX_UPLOAD_MB` | 单个文件上限 | `20` |
| `VERVE_HTML_ALLOW_SCRIPTS` | 是否允许上传的 HTML 运行 JS（始终在沙箱内） | `true` |
| `VERVE_DATA_DIR` / `PORT` | 数据目录 / 监听端口 | `/data` / `3000` |

## 多用户

管理员（`VERVE_API_TOKEN`）可以在后台「用户」面板里新建用户，把 Verve 分享给别人用：

- 用户名限 2–32 位小写字母、数字、`-`、`_`，`admin`、`api`、`share`、`mcp` 等系统路径名保留不可用。
- 新建或「重置 Token」时生成一次性显示的 Token（`vu_` 开头），服务器只在 `data/users.json` 里存 SHA-256 哈希；面板同时给出可直接复制的 MCP 配置。重置后旧 Token 立即失效。
- 用户用自己的 Token 配置 MCP（远程 `/mcp` 或本地 stdio，方式同下）或登录 `/admin`，只能看到和管理自己的分享，看不到用户面板。
- 用户的分享链接在自己的目录下：`https://share.example.com/user001/share/<id>`。这类分享**只能**通过该目录访问，`/share/<id>` 或其他用户的目录都返回 404。管理员的分享仍是 `/share/<id>`，已有链接不变。
- 管理员能看到、修改、删除所有分享（列表中标注 `@用户名`）；删除用户会同时删除他的全部分享。

## 安全与沙箱隔离

上传接口只接受持有 Token 的请求；即便如此，Verve 仍把所有上传内容视为不可信：

1. **HTML 运行在不透明源（opaque origin）沙箱里**：`/share/<id>/raw` 返回 `Content-Security-Policy: sandbox allow-scripts ...`，外层 iframe 也带 `sandbox`，且**永不包含** `allow-same-origin` / `allow-top-navigation` / `allow-forms` / `allow-popups-to-escape-sandbox`。上传页面里的脚本无法读取 Verve 的 Cookie、localStorage（管理 Token 所在处）、无法调用 API、无法把外层页面跳转到钓鱼站、无法提交表单；它打开的弹窗同样处于沙箱中。浏览器直接打开 HTML 的 raw 链接（`Sec-Fetch-Dest: document`）会被 302 到展示页，上传的 HTML 只会在沙箱 iframe 里运行，连跳转自身标签页都做不到；不发送该头的老浏览器仍受 CSP 沙箱约束。raw 响应还带 `Permissions-Policy`，禁用摄像头、麦克风、定位、剪贴板、支付、USB 等浏览器能力。上传内容只作为静态文件存储和返回，服务器端从不执行。
2. **可选的独立内容域名（最强隔离，推荐）**：设置 `VERVE_CONTENT_DOMAIN=usercontent.example.com`（同样解析到服务器）后，HTML/SVG 只从该域名提供，主域名请求会被重定向；该域名上只开放 `/share/<id>/raw` 和 `/<用户名>/share/<id>/raw`，管理后台和 API 一律 404。思路与 GitHub 的 `githubusercontent.com` 相同。
3. **Markdown 不渲染原始 HTML**：`<script>` 等标签被转义，`javascript:` 链接被丢弃；Markdown/文本/图片页面的 CSP 不允许任何脚本。
4. **类型只看扩展名**，不信任客户端的 MIME；全站 `X-Content-Type-Options: nosniff`；SVG 以沙箱 + 禁脚本方式提供，页面中用 `<img>` 展示；未知类型强制 `Content-Disposition: attachment` 下载。
5. **文件名清洗、ID 格式校验**，杜绝路径穿越；上传大小限制。
6. **容器加固**：非 root 用户运行、只读根文件系统、`cap_drop: ALL`、`no-new-privileges`、内存/进程数限制，只有数据卷可写。
7. 如果完全不需要 HTML 里的交互，设置 `VERVE_HTML_ALLOW_SCRIPTS=false` 直接禁止脚本。

## MCP：让本地 Agent 直接发布

### 方式一：远程 HTTP MCP（推荐，零安装）

地址 `https://share.example.com/mcp`，请求头 `Authorization: Bearer <token>`。工具：`upload_content`、`update_share`、`set_share_expiry`、`list_shares`、`delete_share`。Agent 把内容作为参数传入（适合 md / html / 文本）。

有效期：上传和 `update_share` 可传 `expires_in_seconds`（从现在起的秒数）或 `expires_at`（ISO 8601，如 `2027-01-31T18:00:00+08:00`），不传则上传为永久、更新时保持原有效期。`set_share_expiry` 只改有效期，不动内容和链接：三选一传 `expires_in_seconds`、`expires_at` 或 `never: true`。对 Agent 说「把这个链接延长到月底」「改成永久」即可。

Claude Code：

```bash
claude mcp add --transport http verve https://share.example.com/mcp \
  --header "Authorization: Bearer <token>"
```

Cursor（`~/.cursor/mcp.json`）等支持 HTTP MCP 的客户端：

```json
{
  "mcpServers": {
    "verve": {
      "url": "https://share.example.com/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

Codex CLI（`~/.codex/config.toml`）：

```toml
[mcp_servers.verve]
url = "https://share.example.com/mcp"
bearer_token_env_var = "VERVE_TOKEN"
```

### 方式二：本地 stdio MCP（可上传本地文件）

多一个 `upload_file` 工具，Agent 只需给出本地路径（图片、PDF 等二进制文件也可以），`update_share` 也支持从路径更新。

```bash
git clone https://github.com/yoob52/verve.git ~/verve && cd ~/verve && npm ci   # 需要 Node 20+
```

```json
{
  "mcpServers": {
    "verve": {
      "command": "node",
      "args": ["/Users/you/verve/dist/mcp-stdio.js"],
      "env": { "VERVE_URL": "https://share.example.com", "VERVE_TOKEN": "<token>" }
    }
  }
}
```

Claude Code：`claude mcp add verve -e VERVE_URL=https://share.example.com -e VERVE_TOKEN=<token> -- node ~/verve/dist/mcp-stdio.js`

然后对 Agent 说「把刚才的报告发布到 Verve」即可拿到链接。

## HTTP API

所有 `/api` 请求需要 `Authorization: Bearer <token>`（管理员 Token 或用户 Token；用户 Token 只能操作自己的分享，访问别人的分享返回 404）。

```bash
# 上传文件
curl -H "Authorization: Bearer $TOKEN" -F file=@report.md https://share.example.com/api/shares
# 上传内容（JSON）；可选 title、expires_in（秒）或 expires_at（ISO 8601）、encoding（utf8|base64）
curl -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"filename":"note.md","content":"# Hello"}' https://share.example.com/api/shares
# 修改有效期（不改内容）：expires_in 秒数 / expires_at 时间 / "never" 永久
curl -X PATCH -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"expires_at":"2027-01-31T18:00:00+08:00"}' https://share.example.com/api/shares/<id>
```

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/shares` | 上传（multipart `file` 或 JSON），返回 `{ id, url, ... }` |
| `GET` | `/api/shares?limit=&offset=` | 列表，最新在前 |
| `GET` | `/api/shares/:id` | 详情 |
| `PUT` | `/api/shares/:id` | 替换内容，链接不变；有效期不传则保持 |
| `PATCH` | `/api/shares/:id` | 只改 `title` / `expires_in` / `expires_at`（`"never"` 为永久） |
| `DELETE` | `/api/shares/:id` | 删除，链接立即失效 |
| `GET` | `/api/me` | 当前 Token 身份：`{ admin, user }` |
| `GET` | `/api/users` | 用户列表（仅管理员） |
| `POST` | `/api/users` | 新建用户 `{ "name": "user001" }`，返回一次性 `token`（仅管理员） |
| `POST` | `/api/users/:name/token` | 重置 Token，返回新 `token`（仅管理员） |
| `DELETE` | `/api/users/:name` | 删除用户及其全部分享（仅管理员） |

公开路由：`/share/:id`、`/<用户名>/share/:id`（展示页），后接 `/raw` 为原始内容，`/healthz`。

## 本地开发

```bash
npm ci
VERVE_API_TOKEN=dev-token-0123456789 npm run dev   # http://localhost:3000
npm test
```

## License

MIT
