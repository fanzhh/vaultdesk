# VaultDesk 内存优化与大索引重构记录（2026-12-17）

## 背景与现象

在约 2.3 万篇 Markdown 笔记、近 60 万向量分块（`dim = 1024`，`data/vector-data.bin` 约 2.69 GiB）的规模下，Node 进程常驻物理内存（macOS `Physical footprint`）长期维持在 **~999 MB**，历史峰值达 **3.2 GB**，同时伴随两类运行异常：

1. Vault 目录内任意文件变动都会触发日志刷屏（`N 个文件无变化，跳过重复嵌入`）与短时内存尖峰；
2. 当 `data/vector-data.bin` 超过 2 GiB 后，即使已配置并运行 Qdrant，启动时的后台对账同步仍报错：`本地向量文件 2.68 GiB，超过 Node 可安全加载范围；请启动 Qdrant`。

---

## 根因定位

通过 `vmmap -summary` 与源码排查，定位到四处叠加问题：

1. **339 MB `data/vector-meta.json` 全量常驻 V8 堆（~628 MB）**
   - 旧实现将所有文件的元数据与全部 59.68 万个分块的**完整正文 `text`** 一并保存在单个 `data/vector-meta.json` 中；
   - `loadVectorMeta()` 使用 `JSON.parse(fs.readFileSync(...))` 解析后永久挂在全局 `vectorStore.meta` 上，UTF-16 字符串与对象头在 V8 老生代中膨胀至约 628 MB。
2. **目录监听无变更时仍执行全量 `JSON.stringify` 落盘（3.2 GB 峰值 + ~280 MB `Malloc Large` 残留）**
   - `fs.watch(..., { recursive: true })` 触发增量任务 `runIndexJob({ mode: 'incremental' })` 时，即便 `changed.length === 0`，末尾仍无条件调用 `persistVectorProgress` → `saveVectorMeta`；
   - 每次全量 `JSON.stringify(meta)` 都会瞬时分配 ~339 MB 字符串与 ~339 MB UTF-8 `Buffer`，将进程物理内存峰值推高到 3.2 GB，并在 macOS 压缩内存中留下大量未回收页。
3. **`qdrantSyncJob()` 与 `compactVectorData()` 误调全量内存缓存 `ensureVectorCache()`**
   - `qdrantSyncJob()` 原本依赖 `ensureVectorCache()`（内部调用 `fs.readFileSync(VECTOR_DATA_FILE)`），一旦 `vector-data.bin >= 2 GiB` 即命中 Node 单 `Buffer` 上限而直接退出，导致大索引无法完成 Qdrant 增量补齐或全量对账。
4. **启动阶段 `walk(ROOT)` 的 V8 `SlicedString` 父串滞留**
   - 扫描全部 `.md` 提取标题与标签时，`fs.readFileSync(abs, 'utf8').slice(0, 8000)` 及正则匹配子串在 V8 中会生成指向整篇原文字符串的 `SlicedString`，导致笔记正文片段被 `notes[]` 间接常驻引用。

---

## 改造方案

### 1. 元数据与分块正文迁入内置 SQLite（`node:sqlite`）
- 使用 Node.js 22.5+ 内置 `node:sqlite`（`DatabaseSync`，零第三方依赖）将 `data/vector-meta.json` 替换为 `data/vector-meta.sqlite`（WAL 模式，`PRAGMA cache_size = -8000` 限制页缓存约 8 MiB）：
  - `meta_kv`：保存索引头信息（`vaultRoot`、`roots`、`provider`、`model`、`dim`、`totalChunks`、`nextPid`、`updatedAt`）；
  - `vector_files(rel PRIMARY KEY, mtime, size, chunk_count)`：用于增量扫描快速比对；
  - `vector_chunks(pid PRIMARY KEY, rel, o, l, line, heading, text)` + `(rel)`、`(rel, o)` 索引：用于 Qdrant 命中后按主键 `pid` 毫秒级单行回查分块正文。
- `loadVectorMeta()` 仅在内存保留 `< 1 KB` 的轻量头对象；若检测到旧版 `data/vector-meta.json` 且 SQLite 为空，自动一次性事务迁移并归档旧文件。

### 2. 增量监听零变更短路与事务级局部写入
- `runIndexJob` 在 `inherited && changed.length === 0` 时立即返回，不再触发任何磁盘写入或序列化；
- 有文件新增/修改/删除时，`persistVectorProgress` 仅在单个 `BEGIN IMMEDIATE ... COMMIT` 事务内更新变更文件对应的 `vector_files` 与 `vector_chunks` 行，并将落盘批次从 2000 文件收敛至 100 文件以限制内存峰值。

### 3. 按文件描述符流式读取 `vector-data.bin`（突破 2 GiB 限制）
- `qdrantSyncJob()` 与 `compactVectorData()` 改为通过 `fs.openSync` + 固定大小单向量缓冲区 `Buffer.allocUnsafe(dim * 4)` + `fs.readSync(fd, buf, 0, rowBytes, o * 4)` 按偏移流式读取，按 `pid` 游标每 256 点分页对账推送 Qdrant，同步全程额外内存 `< 5 MiB`。
- `ensureVectorCache()` 内存常驻阈值收紧至 `512 MiB`（仅服务未启用 Qdrant 的小型索引）。

### 4. 启动扫描消除整文件读取与 `SlicedString` 引用
- `walk(ROOT)` 改为复用固定 `8 KiB` `Buffer`（`fs.openSync` + `fs.readSync`）读取文件头部，并通过 `Buffer.from(s, 'utf8').toString('utf8')` 剥离 V8 子串对父缓冲区的引用。

---

## 实测效果对比（23,062 文件 / 596,820 分块 / 2.69 GiB 向量库）

| 指标 | 优化前 | 优化后 | 变化 |
| :--- | :---: | :---: | :---: |
| **常驻物理内存（`Physical footprint`）** | 998.6 MB | **123.8 MB** | **-874.8 MB（-87.6%）** |
| **峰值物理内存（含全量 Qdrant 同步）** | 3.2 GB | **315.5 MB** | **-90.1%** |
| **常驻 RSS** | ~54 MB（+944 MB 压缩页） | **35.5 MB** | 压缩页清零 |
| **Qdrant 全量对账（596,820 点）** | `>2 GiB` 报错中断 | **596,820 / 596,820 同步成功** | 恢复正常 |
| **目录无变更事件开销** | 每次重写 339 MB JSON | **0 写入 / 0 序列化** | 消除尖峰 |
