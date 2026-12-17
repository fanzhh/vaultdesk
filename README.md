# VaultDesk

[English](#english) | [中文](#中文)

## 中文

VaultDesk 是一个本地优先的 Markdown 知识库 Web 工作台，适合用来浏览、编辑和检索 Obsidian 风格的本地 vault。它提供笔记浏览、每日笔记、待办管理、RSS 聚合和基于知识库的问答能力。

这个项目面向个人本机使用。默认只监听 `127.0.0.1`，不会主动暴露到局域网。

### 功能特性

- 浏览 Markdown 笔记和每日笔记。
- 在指定目录中新建、编辑 Markdown 笔记。
- 管理一个可配置的 Markdown 待办文件。
- 工作日历：以月视图 + 当日议程查看外部日程（只读）。数据由一个可选的本地同步命令导入，缓存在 `data/calendar-events.json`（已 gitignore）；仓库内不含任何个人日程或数据源地址。日程也会以「当日日程」「近期日程」的形式出现在每日日记与事项清单页。
- 聚合 RSS 源（可在设置中自定义），记录已读状态，并把稍后读条目写入 vault；应用内「📥 稍后读」入口可回看、标记读完或移除。
- 结合内置关键词检索与可选的语义向量检索，通过 LM Studio、Ollama、DeepSeek 或自定义 OpenAI 兼容服务对知识库进行问答。
- 可选：接入 LLM Wiki 桌面应用的本地 API，作为知识问答的补充知识源——问答素材并入 Wiki 项目的检索命中（🌐 标记），来源在阅读器中只读打开，不会写入 vault。在设置「知识检索」中填入服务地址（默认 `http://127.0.0.1:19828`）即可启用，访问令牌保存于本机 `.env`。
- 文件夹导入：把外部文件夹（含子文件夹）中的文档转换为 Markdown 导入 vault，支持 doc/docx/wps/xls/xlsx/pptx/pdf/txt/csv/md（经本机装有 firecrawl-anydoc 的 Python 环境，自动探测）；可添加多个导入源并定时监控，新增或编辑的文件自动增量导入。
- 可选：选择 vault 内一个或多个目录与本机嵌入模型（Ollama / LM Studio / 自定义服务）建立向量索引，实现语义搜索；目录内容变化会被监控并自动增量向量化。索引任务可随时停止、进度自动保存并可断点续传，个别文件嵌入失败会被跳过而不影响整体。
- 界面支持中文 / English 双语言：侧栏底部 🌐 下拉切换，默认跟随浏览器语言，选择保存在本地；新增语言只需在 `public/app.js` 中增加一个词条表。
- 适配桌面和 iPad/平板竖屏使用。

### 运行要求

- Node.js 22.5 或更新版本（使用内置 `node:sqlite` 存储向量元数据）。
- 一个本地 Markdown/Obsidian 兼容 vault。
- 可选：知识问答已内置关键词检索，开箱即用。如想替换为自备脚本（如 `kb-search.py`，需 Python 3），通过 `KB_SEARCH_SCRIPT` 指定绝对路径即可，脚本缺失或出错时自动回退内置实现。
- 可选：LM Studio、Ollama、`DEEPSEEK_API_KEY` 或任意 OpenAI 兼容的自定义模型服务，用于大模型问答。

### 快速开始

```bash
cp .env.example .env
npm start
```

启动前先编辑 `.env`：

```bash
OBSIDIAN_VAULT_ROOT=/absolute/path/to/your/vault
HOST=127.0.0.1
PORT=4177
```

也可以启动后在网页的「设置」页面填写这些配置；保存后会写入 `.env`，重启服务后生效——设置页右上角提供「重启服务」按钮（提示条上也有「立即重启」），点击即可自动重启并恢复页面。每日笔记模板也在「设置」页面编辑（保存到应用自己的 `data/daily-template.md`）；也可以配置 vault 内的模板文件（如 Obsidian 的 `00_META/templates/daily_note_template.md`），配置后优先使用，支持 `{{date:YYYY-MM-DD}}` 格式占位符。

然后打开：

```text
http://localhost:4177
```

### 配置项

服务启动时会自动读取 `.env`。支持的配置如下：

| 变量 | 说明 |
| --- | --- |
| `OBSIDIAN_VAULT_ROOT` | Markdown vault 的绝对路径。默认是 `~/markdown-vault`。 |
| `HOST` | 服务监听地址。默认 `127.0.0.1`。只有在可信局域网中才建议使用 `0.0.0.0`。 |
| `PORT` | 服务端口。默认 `4177`。 |
| `LMSTUDIO_BASE_URL` | LM Studio 的 OpenAI 兼容接口地址，是知识问答与语义索引的本地模型来源之一；只用 Ollama 或 DeepSeek 时可忽略。 |
| `DEFAULT_LLM_MODEL` | 可选，知识问答的默认模型 id（含本机与自定义服务模型）。留空时自动选择（LM Studio 优先）。在设置页修改后立即生效，无需重启。 |
| `DEEPSEEK_API_KEY` | 配置后启用 DeepSeek 云端模型。不要提交到 Git。 |
| `KB_SEARCH_SCRIPT` | 可选。自定义关键词检索脚本的绝对路径，用于替换内置检索；留空使用内置实现，脚本缺失或出错时自动回退。 |
| `VAULT_INBOX_PATH` | 可选，待办文件路径。默认是 `Inbox.md`。 |
| `VAULT_DAILY_PATH_PATTERN` | 可选，每日笔记路径模板。默认是 `Daily/{YYYY}-{MM}-{DD}.md`。 |
| `VAULT_RSS_READ_LATER_PATH` | 可选，RSS 稍后读保存文件。默认是 `read-later.md`。 |
| `VAULT_CHAT_SAVE_PATH_PATTERN` | 可选，问答保存路径模板。默认是 `answers/{YYYY}-{MM}-{DD}-answer-{slug}.md`。 |
| `CALENDAR_SYNC_CMD` | 可选。日历同步命令（在服务器本地执行，向 stdout 输出 JSON）。留空则只读 `data/calendar-events.json` 缓存，不执行任何外部命令。 |
| `CALENDAR_SOURCE_NAME` | 可选。日历页显示的数据源名称，默认留空（显示「本地缓存」）。 |
| `CALENDAR_STALE_MINUTES` | 可选，默认 `30`。缓存超过该分钟数时，打开日历会在后台自动同步一次；设 `0` 表示不自动同步。 |
| `CALENDAR_SYNC_TIMEOUT_MS` | 可选，默认 `120000`。同步命令的超时时间（毫秒）。 |
| `CALENDAR_KEEP_PAST_DAYS` / `CALENDAR_KEEP_FUTURE_DAYS` | 可选，默认 `120` / `400`。缓存保留的过去/未来天数，超出范围的事件在同步时被丢弃。 |

### 模型服务

Ollama 与 LM Studio 是内置的本地模型服务：设置页「AI 大模型」标签可一键获取两者已下载的模型列表（Ollama 固定连接本机 11434，LM Studio 使用 `LMSTUDIO_BASE_URL`）。

也可以在「AI 大模型」标签添加任意 OpenAI 兼容的自定义模型服务（DeepSeek 官方、第三方中转、vLLM 等）：填写名称、服务地址、API Key 与模型名称，并可一键测试连通性。保存后其模型会出现在问答模型下拉与「知识检索」的嵌入服务中。自定义服务保存在 `data/llm-providers.json`（本地文件，不进 Git），API Key 不会回显，留空保存表示保持不变。

「默认模型」决定知识问答打开时使用的模型，可从下拉建议中选择（含自定义服务模型），也可在问答页随时临时切换；所选服务离线时自动回退到其它可用模型。

### 安全说明

VaultDesk 不是多用户 Web 应用。它包含能写入本地 vault 的接口：

- `POST /api/note`
- `POST /api/task`
- `POST /api/chat/save`
- `POST /api/feed/save`
- `POST /api/feeds/add`
- `POST /api/calendar/sync`（执行你在 `.env` 里配置的 `CALENDAR_SYNC_CMD`，不接受请求体传入命令）

除非你明确知道风险，否则请保持 `HOST=127.0.0.1`。如果需要在局域网中访问，建议只在可信网络使用，或者放在带认证的反向代理之后。

以下运行期数据默认不会进入 Git：

- `logs/`
- `data/feed-read.json`
- `data/feeds-cache.json`
- `data/feeds.json`（自定义 RSS 源）
- `data/llm-providers.json`（自定义模型服务）
- `data/vector-meta.sqlite` 与 `data/vector-data.bin`（向量索引；旧版 `data/vector-meta.json` 首次启动自动迁移）
- `data/calendar-events.json`（外部日程缓存，含你的个人日程）
- `.env`（含 `CALENDAR_SYNC_CMD` 等私有配置）
- Python 缓存文件

### RSS 源

RSS 源支持两层配置，优先级从高到低：

1. **自定义源**：在应用「设置 → 📡 资讯聚合」中编辑，保存到 `data/feeds.json`（本地运行状态，已 gitignore）。每行一个源，格式 `名称 | URL | 每源条数`，名称和条数可省略；清空保存即恢复内置默认。
2. **内置默认源**：仓库根目录的 `feeds.json`，仅在无自定义源时生效。

「资讯聚合」页的"添加源"输入框同样写入自定义源列表。点文章卡上的「📥 稍后读」会把 `- [ ] 读：标题（来源）链接 #reading` 追加到 vault 的稍后读文件（默认 `read-later.md`），侧栏「📥 稍后读」入口回读同一文件，支持打开原文、标记读完（`- [x]`）和移除；在 Obsidian 中手工改动也会同步反映到应用里。

已读状态和抓取缓存保存在 `data/` 下，这些文件属于本地运行状态，不应提交到仓库。

如果内置 RSS 抓取能力不够，可以替换为 Miniflux 等专门的 RSS 服务，同时保留现有前端和稍后读写入逻辑。

### 向量化语义搜索

在「设置 → 向量化语义搜索」中：

1. 选择 vault 内要向量化的目录（留空表示整个 vault）；
2. 选择嵌入服务（Ollama、LM Studio 或已保存的自定义服务）与已安装的 embedding 模型（如 `qwen3-embedding`、`bge-m3`、`nomic-embed-text`）；
3. 点击「开始向量化」。任务在后台执行，可随时停止。

索引完成后，「知识问答」会自动把语义检索结果与关键词检索合并；目录内 `.md/.txt` 文件的新增、修改、删除会被监控并按单文件 SQLite 事务增量向量化（无文件变化时不触发落盘）。元数据与分块正文存储在 `data/vector-meta.sqlite`，向量按 float32 存储在 `data/vector-data.bin`；大型知识库（如数十万分块、`vector-data.bin > 2 GiB`）可在 `.env` 中配置 `QDRANT_URL`（如 `http://127.0.0.1:6333`）启用 Qdrant HNSW 检索与流式后台对账同步，使 Node 常驻内存保持在约 100 MB 量级。更换模型或目录后需要重建索引。索引数据保存在应用 `data/` 目录，不会写入 vault。

### 工作日历（外部日程导入）

日历视图是只读的：VaultDesk 不写回任何外部系统。它只做两件事——读取本地缓存、按需执行你配置的同步命令。

1. 准备一个能输出 JSON 的命令（可以是脚本、`curl`、数据库客户端……），向 stdout 打印：

```json
{
  "source": "你的数据源名称",
  "events": [
    { "id": "唯一 id", "title": "事项标题", "start": "2026-11-19T09:00:00+08:00", "end": "2026-11-19T10:00:00+08:00", "allDay": false, "type": "可选分类" }
  ]
}
```

   也可以直接输出事件数组（不需要 `source` 字段）。`start` / `end` 支持任意 ISO 8601 时间（带时区），只写 `YYYY-MM-DD` 时按全天事件处理。

2. 在 `.env` 里指定这个命令：

```bash
CALENDAR_SYNC_CMD="/absolute/path/to/your-calendar-export.sh"
CALENDAR_SOURCE_NAME="my-calendar"
```

3. 重启服务，侧栏「🗓 工作日历」即可看到日程；页面右上角的「🔄 同步」会立刻重新执行一次命令。

设计上刻意把**代码**和**数据**分开：仓库里只有通用的导入逻辑，你的接口地址、账号、日程内容全部留在 `.env` 和你自己的脚本里，日程缓存在 `data/calendar-events.json`（已 gitignore）。这样即使 fork 或提交代码，也不会把个人日程带出去。未配置 `CALENDAR_SYNC_CMD` 时，日历只显示已有缓存，不会执行任何命令。

### 开发

维护与阶段性工作记录见 [docs/worklog-2026-08-27.md](docs/worklog-2026-08-27.md) 与 [docs/memory-optimization-2026-12-17.md](docs/memory-optimization-2026-12-17.md)。

运行语法检查：

```bash
npm run check
```

启动服务：

```bash
npm start
```

如果需要在平板或手机上通过局域网访问：

```bash
HOST=0.0.0.0 npm start
```

然后在设备浏览器中打开：

```text
http://<你的电脑局域网 IP>:4177
```

### 许可证

MIT

## English

VaultDesk is a local-first web workbench for an Obsidian-style Markdown vault. It can browse notes, edit Markdown files, manage inbox tasks, read RSS feeds, and answer questions against a local knowledge base.

The app is designed for personal use on a trusted machine. By default, it only listens on `127.0.0.1`.

### Features

- Browse Markdown notes and daily notes from a vault.
- Create and update Markdown notes in configured folders.
- Manage tasks from a configurable Markdown task file.
- Read RSS feeds (customizable in Settings), track read state, and save read-later items to the vault; an in-app "Read Later" entry lets you revisit, finish, or remove saved items.
- Ask questions against the vault using built-in keyword retrieval plus optional semantic search, with LM Studio, Ollama, DeepSeek, or any OpenAI-compatible custom provider as the model backend.
- Optional: connect the LLM Wiki desktop app's local API as an extra knowledge source for Q&A — retrieval hits from the Wiki project are merged into the answer references (marked 🌐) and open read-only in the reader, never written to the vault. Fill in the URL in Settings → Knowledge Retrieval (default `http://127.0.0.1:19828`); the access token stays in the local `.env`.
- Folder import: convert documents in external folders (including subfolders) to Markdown and import them into the vault — doc/docx/wps/xls/xlsx/pptx/pdf/txt/csv/md via a local Python environment with firecrawl-anydoc (auto-detected). Add multiple sources and watch them on a schedule; new or edited files are imported incrementally.
- Optional: build a vector index over one or more vault folders with a local embedding model (Ollama / LM Studio / custom provider) for semantic search; file changes are watched and indexed incrementally. Index jobs can be stopped at any time — progress is saved automatically and the job resumes where it left off; individual files that fail to embed are skipped without aborting the run.
- The UI speaks Chinese and English: switch via the 🌐 selector at the bottom of the sidebar, defaults to your browser language, and the choice is remembered locally. Adding a language only takes one more dictionary in `public/app.js`.
- Responsive layout for desktop and tablet use.

### Requirements

- Node.js 22.5 or newer (uses built-in `node:sqlite` for vector index metadata).
- A local Markdown/Obsidian-compatible vault.
- Optional: chat ships with built-in keyword retrieval and works out of the box. To swap in your own script (e.g. `kb-search.py`, requires Python 3), point `KB_SEARCH_SCRIPT` at it; if the script is missing or fails, the built-in search takes over automatically.
- Optional: LM Studio, Ollama, `DEEPSEEK_API_KEY`, or any OpenAI-compatible custom provider for chat.

### Quick Start

```bash
cp .env.example .env
npm start
```

Edit `.env` before starting:

```bash
OBSIDIAN_VAULT_ROOT=/absolute/path/to/your/vault
HOST=127.0.0.1
PORT=4177
```

You can also use the in-app Settings page to write these values to `.env`; restart the server after saving — the Settings page has a "Restart server" button (plus "Restart now" on the pending-changes notice) that restarts the app and recovers the page automatically. The daily note template is edited there too and saved to the app-owned `data/daily-template.md`; you can also point it at a template file inside the vault (e.g. an Obsidian `daily_note_template.md`), which then takes precedence and supports `{{date:YYYY-MM-DD}}` style placeholders.

Open:

```text
http://localhost:4177
```

### Configuration

The server reads `.env` automatically. Supported variables:

| Variable | Purpose |
| --- | --- |
| `OBSIDIAN_VAULT_ROOT` | Absolute path to the Markdown vault. Defaults to `~/markdown-vault`. |
| `HOST` | Bind address. Defaults to `127.0.0.1`. Use `0.0.0.0` only on a trusted LAN. |
| `PORT` | Server port. Defaults to `4177`. |
| `LMSTUDIO_BASE_URL` | OpenAI-compatible LM Studio endpoint; one of the local model sources for chat and semantic indexing. Ignore it if you only use Ollama or DeepSeek. |
| `DEFAULT_LLM_MODEL` | Optional default chat model id (local or custom provider models). When empty the app picks one automatically (LM Studio first). Changing it in Settings takes effect immediately, no restart needed. |
| `DEEPSEEK_API_KEY` | Enables DeepSeek cloud models. Do not commit this value. |
| `KB_SEARCH_SCRIPT` | Optional absolute path to a custom keyword retrieval script that replaces the built-in one. Leave empty to use the built-in search; the app falls back to it if the script is missing or fails. |
| `VAULT_INBOX_PATH` | Optional task file path. Defaults to `Inbox.md`. |
| `VAULT_DAILY_PATH_PATTERN` | Optional daily note path pattern. Defaults to `Daily/{YYYY}-{MM}-{DD}.md`. |
| `VAULT_RSS_READ_LATER_PATH` | Optional RSS read-later file path. Defaults to `read-later.md`. |
| `VAULT_CHAT_SAVE_PATH_PATTERN` | Optional saved-answer path pattern. Defaults to `answers/{YYYY}-{MM}-{DD}-answer-{slug}.md`. |

### Model Providers

Ollama and LM Studio are the built-in local providers: the "AI 大模型" tab in Settings can list the models each one has downloaded (Ollama is always probed at local port 11434; LM Studio uses `LMSTUDIO_BASE_URL`).

You can also add any OpenAI-compatible provider (DeepSeek API, third-party relays, vLLM, etc.) in that tab: enter a name, base URL, API key, and model names, then test the connection with one click. Saved models appear in the chat model picker and in the embedding provider list under "知识检索". Custom providers are stored in `data/llm-providers.json` (a local file, not committed); API keys are never echoed back — leaving the field blank on save keeps the stored key.

The "默认模型" setting decides which model Knowledge Chat uses when opened. Pick one from the suggestions (including custom provider models) or switch models on the fly in the chat page; if the chosen service is offline, the app falls back to another available model.

### Security Notes

VaultDesk is not a multi-user web app. It has endpoints that can write to the configured vault:

- `POST /api/note`
- `POST /api/task`
- `POST /api/chat/save`
- `POST /api/feed/save`
- `POST /api/feeds/add`

Keep `HOST=127.0.0.1` unless you understand the risk. If you expose it on a LAN, only do so on a trusted network or put it behind a reverse proxy with authentication.

Runtime data is intentionally ignored by Git:

- `logs/`
- `data/feed-read.json`
- `data/feeds-cache.json`
- `data/feeds.json` (custom RSS feeds)
- `data/llm-providers.json` (custom model providers)
- `data/vector-meta.sqlite` and `data/vector-data.bin` (vector index; legacy `data/vector-meta.json` is migrated automatically)
- `.env`
- Python cache files

### RSS Feeds

Feeds support two layers of configuration, highest priority first:

1. **Custom feeds**: edit them in the app under "Settings → 📡 资讯聚合". They are saved to `data/feeds.json` (local runtime state, gitignored). One feed per line in the form `Name | URL | max items`; name and count are optional. Clear the list and save to restore the built-in defaults.
2. **Built-in defaults**: the repo-level `feeds.json`, used only when no custom feeds exist.

The "add feed" input on the Feeds page writes to the same custom list. The "📥 Read Later" button on an article card appends `- [ ] 读：title (source) link #reading` to the vault read-later file (default `read-later.md`); the "📥 Read Later" sidebar entry reads the same file back, so you can open the article, mark it done (`- [x]`), or remove it — manual edits made in Obsidian show up in the app too.

Read state and cached feed items live under `data/` and should not be committed.

If you outgrow the built-in RSS fetcher, consider replacing the fetch layer with Miniflux while keeping the frontend and read-later bridge.

### Semantic Search (Vectorization)

In "Settings → 向量化语义搜索":

1. Pick a folder inside the vault to index (leave empty for the whole vault);
2. Pick an embedding service (Ollama, LM Studio, or a saved custom provider) and an installed embedding model, e.g. `qwen3-embedding`, `bge-m3`, or `nomic-embed-text`;
3. Click "开始向量化". Indexing runs in the background and can be stopped at any time.

Once indexed, "知识问答" automatically merges semantic retrieval with keyword retrieval. New, modified, or deleted `.md/.txt` files inside the watched folder are re-indexed incrementally via per-file SQLite transactions (no-op watch events skip disk writes). Chunk metadata lives in `data/vector-meta.sqlite` and float32 vectors in `data/vector-data.bin`; for large vaults (`vector-data.bin > 2 GiB`), set `QDRANT_URL` (e.g. `http://127.0.0.1:6333`) in `.env` to enable Qdrant HNSW search with streaming background reconciliation while keeping Node memory around ~100 MB. Changing the model or folder requires rebuilding the index. Index data lives in the app's `data/` directory and is never written into the vault.

### Calendar (External Schedule Import)

The calendar view is read-only — VaultDesk never writes back to an external system. It only reads a local cache and optionally runs a sync command you configure.

Point `CALENDAR_SYNC_CMD` at any command that prints JSON to stdout:

```json
{ "source": "my-calendar", "events": [ { "id": "1", "title": "Standup", "start": "2026-11-19T09:00:00+08:00", "end": "2026-11-19T09:15:00+08:00" } ] }
```

A bare array of events also works. `start`/`end` accept any ISO 8601 timestamp with an offset; a date-only string (`YYYY-MM-DD`) becomes an all-day event. Then set `CALENDAR_SOURCE_NAME` (label shown in the UI) and restart. Events are cached in `data/calendar-events.json`, which is gitignored.

Code and data are deliberately separated: the repository only ships the generic import logic, while your endpoint, credentials, and schedule stay in `.env` and your own script — nothing personal ends up in a fork or a commit. With no `CALENDAR_SYNC_CMD` configured, the view is a plain read-only cache.

### Development

Maintenance notes and work logs live in [docs/worklog-2026-08-27.md](docs/worklog-2026-08-27.md) and [docs/memory-optimization-2026-12-17.md](docs/memory-optimization-2026-12-17.md).

Run syntax checks:

```bash
npm run check
```

Start the app:

```bash
npm start
```

For LAN testing from a tablet or phone:

```bash
HOST=0.0.0.0 npm start
```

Then open:

```text
http://<your-computer-lan-ip>:4177
```

### License

MIT
