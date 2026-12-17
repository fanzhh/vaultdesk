// X 书签回顾模块：抓取 x.com/i/history（ego-browser）、本地 Ollama 分析、JSON 文件存储
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP = path.dirname(MODULE_DIR);
const DATA_FILE = path.join(APP, "data", "bookmarks.json");

const OLLAMA_URL = process.env.BOOKMARK_OLLAMA_URL || "http://localhost:11434";
const OLLAMA_MODEL = process.env.BOOKMARK_OLLAMA_MODEL || "qwen3.5:9b";

/* ---------------- store: data/bookmarks.json ---------------- */

const store = { posts: [], meta: {} };
let saveTimer = null;

function loadStore() {
  try {
    const raw = JSON.parse(readFileSync(DATA_FILE, "utf8"));
    if (Array.isArray(raw.posts)) {
      store.posts = raw.posts.map((p) => ({ ...p, tags: Array.isArray(p.tags) ? p.tags : [] }));
    }
    if (raw.meta && typeof raw.meta === "object") store.meta = raw.meta;
  } catch {
    store.posts = [];
  }
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 500);
}

async function flushSave() {
  const tmp = DATA_FILE + ".tmp";
  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
  await fs.writeFile(tmp, JSON.stringify(store, null, 1));
  await fs.rename(tmp, DATA_FILE);
}

const postById = (id) => store.posts.find((p) => p.id === id) || null;

function touch(p) {
  p.updated_at = new Date().toISOString();
  scheduleSave();
}

/* ---------------- ego-browser: scrape & unbookmark ---------------- */

// launchd 环境 PATH 不含 ~/.local/bin，回退到绝对路径
function resolveEgoBin() {
  const abs = path.join(os.homedir(), ".local", "bin", "ego-browser");
  return existsSync(abs) ? abs : "ego-browser";
}
const EGO_BIN = resolveEgoBin();

// 三个坑：1) CLI 读 stdin，不立即 end 会永久阻塞；2) 大 stdout 被截断，结果经临时文件回传；3) 300s 上限
async function runEgo(script, resultFile) {
  await new Promise((resolve, reject) => {
    const child = spawn(EGO_BIN, ["nodejs", "-e", script], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const killer = setTimeout(() => child.kill(), 300_000);
    child.stdin.end();
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("exit", (code) => {
      clearTimeout(killer);
      fs.access(resultFile).then(() => resolve(), () =>
        reject(new Error(`ego-browser exited ${code}: ${(err || out).slice(-500)}`)),
      );
    });
    child.on("error", (e) => {
      clearTimeout(killer);
      reject(e);
    });
  });
  const text = await fs.readFile(resultFile, "utf8");
  await fs.rm(resultFile, { force: true });
  return JSON.parse(text);
}

function newResultFile() {
  return path.join(os.tmpdir(), `vaultdesk-bookmarks-${randomUUID()}.json`);
}

const WRITE_RESULT = (file) => `const writeResult = async (obj) => { const fs = await import("node:fs/promises"); await fs.writeFile(${JSON.stringify(file)}, JSON.stringify(obj)); };`;

const FIND_BUTTON_JS = `(args) => {
  const articles = [...document.querySelectorAll('article[data-testid="tweet"]')];
  const article = articles.find((a) => a.querySelector('a[href*="/status/' + args.id + '"]'));
  if (!article) return { found: false, domCount: articles.length };
  if (args.action === "check") {
    return { found: true, domCount: articles.length,
      stillBookmarked: !!article.querySelector('button[data-testid="removeBookmark"]') };
  }
  const btn = article.querySelector('button[data-testid="removeBookmark"]')
    || article.querySelector('button[data-testid="unbookmark"]')
    || [...article.querySelectorAll('div[role="group"] button')].find((b) =>
        (b.getAttribute("aria-label") || "").match(/remove bookmark|^bookmarked$/i));
  if (!btn) return { found: true, noButton: true, domCount: articles.length };
  btn.scrollIntoView({ block: "center" });
  btn.click();
  return { found: true, clicked: true, domCount: articles.length };
}`;

async function scrapeBookmarks({ maxPosts = 300 } = {}) {
  const resultFile = newResultFile();
  const script = `
${WRITE_RESULT(resultFile)}
const MAX = ${maxPosts};
const task = await taskSpace("bookmark-sync");
const page = task.page("p1");
await page.goto("https://x.com/i/history");
await page.waitForTimeout(3500);
const url = await page.url();
if (url.includes("/login") || url.includes("jf/onboarding")) {
  await writeResult({ needLogin: true, url });
} else {
  const collected = new Map();
  let staleRounds = 0;
  let lastCount = -1;
  for (let round = 0; round < 80 && collected.size < MAX; round++) {
    await page.evaluate(() => {
      // 长帖在时间线只渲染预览，先原位展开全部 "Show more"（幂等，展开后按钮消失）
      document.querySelectorAll('[data-testid="tweet-text-show-more-link"]').forEach((el) => el.click());
    });
    await page.waitForTimeout(600);
    const posts = await page.evaluate(() => {
      return [...document.querySelectorAll('article[data-testid="tweet"]')].map((el) => {
        const link = el.querySelector('a[href*="/status/"]');
        const href = link ? link.getAttribute("href") : "";
        const m = href.match(/\\/status\\/(\\d+)/);
        return {
          id: m ? m[1] : "",
          text: el.querySelector('[data-testid="tweetText"]')?.innerText?.trim() || "",
          author: el.querySelector('[data-testid="User-Name"] span')?.innerText?.trim() || "",
          handle: el.querySelector('[data-testid="User-Name"] a')?.getAttribute("href")?.slice(1) || "",
          posted_at: el.querySelector("time")?.getAttribute("datetime") || "",
        };
      }).filter((p) => p.id && p.text);
    });
    let added = 0;
    for (const p of posts) {
      if (!collected.has(p.id)) { collected.set(p.id, p); added++; }
    }
    if (collected.size >= MAX) break;
    const domCount = posts.length;
    if (added === 0 && domCount === lastCount) staleRounds++;
    else staleRounds = 0;
    lastCount = domCount;
    if (staleRounds >= 4) break;
    await page.evaluate(() => window.scrollBy(0, window.innerHeight * 0.9));
    await page.waitForTimeout(1500);
  }
  await writeResult({ needLogin: false, posts: [...collected.values()].slice(0, MAX) });
}
await task.finish({ keep: [] });
`;
  return runEgo(script, resultFile);
}

async function unbookmarkOnX(postId) {
  const resultFile = newResultFile();
  const script = `
${WRITE_RESULT(resultFile)}
const task = await taskSpace("bookmark-sync");
const page = task.page("p1");
await page.goto("https://x.com/i/history");
await page.waitForTimeout(3000);
const url = await page.url();
let out;
if (url.includes("/login") || url.includes("jf/onboarding")) {
  out = { ok: false, needLogin: true };
} else {
  const finder = ${FIND_BUTTON_JS};
  const args = { id: ${JSON.stringify(postId)}, action: "click" };
  out = { ok: false, clicked: false, needLogin: false };
  let staleRounds = 0;
  let lastCount = -1;
  for (let round = 0; round < 80; round++) {
    const state = await page.evaluate(finder, args);
    if (state.clicked) {
      await page.waitForTimeout(2000);
      const after = await page.evaluate(finder, { id: args.id, action: "check" });
      out = { ok: !after.found || !after.stillBookmarked, clicked: true, needLogin: false };
      break;
    }
    if (state.noButton) { out = { ok: false, noButton: true }; break; }
    if (state.domCount === lastCount) staleRounds++; else staleRounds = 0;
    lastCount = state.domCount;
    if (staleRounds >= 4) break;
    await page.evaluate(() => window.scrollBy(0, window.innerHeight * 0.9));
    await page.waitForTimeout(1500);
  }
}
await writeResult(out);
await task.finish({ keep: [] });
`;
  return runEgo(script, resultFile);
}

/* ---------------- Ollama analysis ---------------- */

const SYSTEM_PROMPT = `你是书签整理助手。给定一条 X(Twitter) 帖子，输出 JSON（只输出 JSON，不要其他文字）：
{"summary": "不超过40字的中文一句话总结", "category": "类别", "tags": ["标签1","标签2","标签3"]}
规则：
- category 优先从已有类别中选择语义相同的；确实没有贴切类别时才新建（2-4字的中文短词，如：工具、文章、电影、AI、设计、新闻、教程、观点）。
- tags 给 3-5 个具体关键词（技术名、产品名、主题等），中文帖子用中文标签，英文专有名词保留原文。
- summary 抓核心信息，不要复述全文。`;

async function chat(messages, temperature) {
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      messages,
      stream: false,
      format: "json",
      think: false,
      options: { temperature },
    }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
  const data = await res.json();
  return data.message?.content || "";
}

function parseOutput(raw) {
  const obj = JSON.parse(raw);
  if (typeof obj.summary !== "string" || typeof obj.category !== "string") {
    throw new Error("LLM output missing fields");
  }
  const tags = Array.isArray(obj.tags)
    ? obj.tags.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim()).slice(0, 6)
    : [];
  return { summary: obj.summary.trim(), category: obj.category.replace(/\s+/g, "").trim(), tags };
}

async function analyzePost(post) {
  const categories = [...new Set(store.posts.map((p) => p.category).filter((c) => c && c !== post.category))];
  const user = `已有类别：${categories.join("、") || "（暂无）"}\n\n帖子作者：${post.author || ""} (@${post.handle || ""})\n帖子内容：\n${(post.text || "").slice(0, 2000)}`;
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await chat(
        [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: user },
        ],
        attempt === 0 ? 0.3 : 0.1,
      );
      return parseOutput(raw);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

const pendingIds = () => store.posts.filter((p) => p.analysis_state === "pending").map((p) => p.id);

// 串行分析队列；Ollama 连续连接失败时停队列，保留剩余 pending（避免服务未启动时全量误标 failed）
let analyzing = false;
function startAnalysisLoop() {
  if (analyzing) return;
  analyzing = true;
  (async () => {
    let consecutiveConnectErrors = 0;
    while (true) {
      const [id] = pendingIds();
      if (!id) break;
      const post = postById(id);
      if (!post) continue;
      try {
        const result = await analyzePost(post);
        post.summary = result.summary;
        post.category = result.category;
        post.tags = result.tags;
        post.analysis_state = "done";
        consecutiveConnectErrors = 0;
      } catch (err) {
        if (err instanceof TypeError || /fetch failed|ECONNREFUSED|AbortError|TimeoutError/i.test(String(err?.cause?.code || err))) {
          consecutiveConnectErrors++;
          if (consecutiveConnectErrors >= 2) {
            post.analysis_state = "failed";
            break;
          }
          continue;
        }
        post.analysis_state = "failed";
        consecutiveConnectErrors = 0;
      }
      touch(post);
    }
    analyzing = false;
  })();
}

/* ---------------- sync job（内存状态，仿 vectorStore 模式） ---------------- */

let bmJob = { phase: "idle", scraped: 0, newPosts: 0, updatedPosts: 0, total: 0, analyzed: 0, error: null };
const jobRunning = () => bmJob.phase === "scraping" || bmJob.phase === "analyzing";

async function runSync() {
  bmJob = { phase: "scraping", scraped: 0, newPosts: 0, updatedPosts: 0, total: 0, analyzed: 0, error: null };
  try {
    const result = await scrapeBookmarks();
    if (result.needLogin) {
      bmJob.phase = "error";
      bmJob.error = "NEED_LOGIN";
      return;
    }
    bmJob.scraped = result.posts.length;
    let fresh = 0;
    let refreshed = 0;
    for (const p of result.posts) {
      const existing = postById(p.id);
      if (existing) {
        // 长帖旧数据曾被截断，抓到更长的文本即回填（不重跑分析）
        if (p.text.length > (existing.text || "").length) {
          existing.text = p.text;
          existing.updated_at = new Date().toISOString();
          refreshed++;
        }
        continue;
      }
      store.posts.push({
        id: p.id,
        url: `https://x.com${p.handle ? "/" + p.handle : ""}/status/${p.id}`,
        text: p.text,
        author: p.author,
        handle: p.handle,
        posted_at: p.posted_at,
        bookmarked_at: new Date().toISOString(),
        status: "new",
        summary: "",
        category: "",
        tags: [],
        starred: 0,
        note: "",
        analysis_state: "pending",
        updated_at: new Date().toISOString(),
      });
      fresh++;
    }
    bmJob.newPosts = fresh;
    bmJob.updatedPosts = refreshed;
    if (fresh > 0 || refreshed > 0) scheduleSave();
    bmJob.total = pendingIds().length;
    if (bmJob.total > 0) {
      bmJob.phase = "analyzing";
      startAnalysisLoopTracked();
    } else {
      bmJob.phase = "done";
    }
  } catch (err) {
    bmJob.phase = "error";
    bmJob.error = String(err?.message || err);
  } finally {
    store.meta.lastSyncAt = new Date().toISOString();
    scheduleSave();
  }
}

function startAnalysisLoopTracked() {
  const job = bmJob;
  startAnalysisLoop();
  const timer = setInterval(() => {
    if (job !== bmJob) { clearInterval(timer); return; }
    const remaining = pendingIds().length;
    job.analyzed = Math.max(0, job.total - remaining);
    if (remaining === 0) {
      job.phase = "done";
      clearInterval(timer);
    } else if (!analyzing) {
      job.phase = "error";
      job.error = "OLLAMA_UNREACHABLE";
      clearInterval(timer);
    }
  }, 2000);
}

/* ---------------- vault bridge & env ---------------- */

// server.js 启动时注入，复用其路径守卫与内存索引刷新
let vault = null;
export function setVaultBridge(deps) {
  vault = deps;
}

function envValue(key) {
  if (process.env[key]) return process.env[key];
  try {
    const txt = readFileSync(path.join(APP, ".env"), "utf8");
    for (const line of txt.split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && m[1] === key) return m[2].replace(/^["']|["']$/g, "");
    }
  } catch { /* .env 缺失时走默认值 */ }
  return "";
}

// launchd 的 PATH 不含 homebrew，与 ego-browser 同样的绝对路径回退
function resolvePassBin() {
  const dirs = (process.env.PATH || "").split(path.delimiter);
  for (const dir of dirs) {
    const p = path.join(dir, "pass");
    if (existsSync(p)) return p;
  }
  const fallback = "/opt/homebrew/bin/pass";
  return existsSync(fallback) ? fallback : null;
}
const PASS_BIN = resolvePassBin();

function passSecret(entry) {
  if (!PASS_BIN) return Promise.reject(new Error("未找到 pass 命令"));
  return new Promise((resolve, reject) => {
    // launchd 的 PATH 不含 homebrew，pass 内部调用的 gpg 会找不到而挂起 → 补上 pass 所在目录
    const child = spawn(PASS_BIN, ["show", entry], {
      env: { ...process.env, PATH: `${path.dirname(PASS_BIN)}:${process.env.PATH || ""}` },
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("pass 读取超时")); }, 10_000);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      const first = out.split("\n")[0].trim();
      if (code === 0 && first) resolve(first);
      else reject(new Error(`pass show ${entry} 失败: ${err.slice(0, 120)}`));
    });
  });
}

/* ---------------- 保存到知识库 ---------------- */

const yamlStr = (s) => JSON.stringify(String(s ?? "").replace(/\n/g, " ").trim());

function vaultSlug(s) {
  return String(s || "").slice(0, 24).replace(/[^\w\u4e00-\u9fff]+/g, "-").replace(/^-+|-+$/g, "") || "post";
}

function vaultStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function saveToVault(post) {
  const summary = post.summary || (post.text || "").slice(0, 40);
  const rel = `02_RESOURCES/x-bookmarks/x-bookmark-${vaultStamp()}-${vaultSlug(summary)}.md`;
  const lines = [
    "---",
    `title: ${yamlStr(summary)}`,
    `source: ${yamlStr(post.url || `https://x.com/i/status/${post.id}`)}`,
    `author: ${yamlStr(post.author || "")}`,
    `handle: ${yamlStr(post.handle || "")}`,
    `posted_at: ${yamlStr(post.posted_at || "")}`,
    `category: ${yamlStr(post.category || "")}`,
    `tags: ${JSON.stringify(post.tags || [])}`,
    "type: x-bookmark",
    `created_at: ${yamlStr(new Date().toISOString())}`,
    "---",
    "",
    `# ${summary}`,
    "",
    post.text || "",
    "",
  ];
  if (post.note) lines.push("## 笔记", "", post.note, "");
  const content = lines.join("\n");
  if (vault) {
    vault.writeMarkdown(rel, content);
    vault.updateNoteInMemory(rel, { title: summary });
  } else {
    const root = envValue("OBSIDIAN_VAULT_ROOT") || path.join(os.homedir(), "markdown-vault");
    const abs = path.resolve(root, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, "utf8");
  }
  post.vault_path = rel;
  touch(post);
  return rel;
}

/* ---------------- 零依赖 SMTP（隐式 TLS） ---------------- */

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const b64Fold = (s) => b64(s).match(/.{1,76}/g).join("\r\n ");

function smtpSend({ host, port, user, pass, from, to, subject, body, attach }) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host });
    socket.setTimeout(30_000);
    let buf = "";
    let step = 0;
    const steps = [
      { expect: "220", send: null },
      { expect: "250", send: "EHLO vaultdesk" },
      { expect: "334", send: "AUTH LOGIN" },
      { expect: "334", send: b64(user) },
      { expect: "235", send: b64(pass) },
      { expect: "250", send: `MAIL FROM:<${from}>` },
      { expect: "25", send: `RCPT TO:<${to}>` },
      { expect: "354", send: "DATA" },
      { expect: "250", send: null }, // 消息体在 step 7 成功后单独发出
    ];
    const fail = (err) => {
      cleanup();
      socket.destroy();
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const cleanup = () => {
      socket.setTimeout(0);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };
    const onError = (e) => fail(e);
    const onClose = () => fail(new Error(`SMTP 连接中断（步骤 ${step}）`));
    const onData = (chunk) => {
      buf += chunk.toString("utf8");
      // 多行响应：最后一行形如 "250-..." 继续等待，"250 ..." 结束
      const lines = buf.split("\r\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const m = line.match(/^(\d{3})([ -])(.*)$/);
        if (!m) continue;
        const done = m[2] === " ";
        if (!done) continue;
        buf = lines.slice(i + 1).join("\r\n");
        handleReply(m[1], m[3]);
        return;
      }
    };
    const handleReply = (code, text) => {
      if (step === 9) {
        // 消息体已发出，等待最终 250
        return code.startsWith("250") ? finishQuit() : fail(new Error(`SMTP 发送失败: ${code} ${text}`));
      }
      const cur = steps[step];
      if (!cur) return;
      if (!code.startsWith(cur.expect)) return fail(new Error(`SMTP 失败: ${code} ${text}`));
      step++;
      advance();
    };
    const advance = () => {
      if (step === 8) {
        // steps[7]（DATA 后的 250）之前需要先发送消息体
        const headers = [
          `From: =?UTF-8?B?${b64Fold(from.split("@")[0])}?= <${from}>`,
          `To: ${to}`,
          `Subject: =?UTF-8?B?${b64Fold(subject)}?=`,
          `Date: ${new Date().toUTCString()}`,
          `Message-ID: <${randomUUID()}@vaultdesk>`,
          "MIME-Version: 1.0",
        ];
        const b64Lines = (s) => b64(s).match(/.{1,76}/g);
        let msg;
        if (attach) {
          const boundary = `----VdBm${randomUUID().replace(/-/g, "")}`;
          msg = [
            ...headers,
            `Content-Type: multipart/mixed; boundary="${boundary}"`,
            "",
            `--${boundary}`,
            "Content-Type: text/plain; charset=utf-8",
            "Content-Transfer-Encoding: base64",
            "",
            ...b64Lines(body),
            `--${boundary}`,
            `Content-Type: text/plain; name="${attach.filename}"`,
            "Content-Transfer-Encoding: base64",
            `Content-Disposition: attachment; filename="${attach.filename}"`,
            "",
            ...b64Lines(attach.text),
            `--${boundary}--`,
            ".",
          ].join("\r\n");
        } else {
          msg = [
            ...headers,
            "Content-Type: text/plain; charset=utf-8",
            "Content-Transfer-Encoding: base64",
            "",
            ...b64Lines(body).map((l) => (l.startsWith(".") ? "." + l : l)),
            ".",
          ].join("\r\n");
        }
        socket.write(msg + "\r\n");
        step = 9;
        return;
      }
      if (step >= steps.length) return finishQuit();
      const next = steps[step];
      if (next.send !== null) socket.write(next.send + "\r\n");
    };
    const finishQuit = () => {
      socket.write("QUIT\r\n");
      cleanup();
      socket.end();
      resolve();
    };
    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("timeout", () => fail(new Error("SMTP 超时")));
    socket.on("close", onClose);
  });
}

async function sendToKindle(post) {
  const host = envValue("KINDLE_SMTP_HOST") || "smtp.qq.com";
  const port = Number(envValue("KINDLE_SMTP_PORT") || 465);
  // 发件账号与接收地址一律从 .env 读取：这是个公开仓库，不在代码里写死个人邮箱
  const user = envValue("KINDLE_SMTP_USER");
  const to = envValue("KINDLE_TO");
  if (!user || !to) {
    const err = new Error("发送 Kindle 需要先在 vaultdesk/.env 配置 KINDLE_SMTP_USER（发件邮箱）与 KINDLE_TO（Kindle 接收地址）");
    err.code = "NO_CONFIG";
    throw err;
  }
  let pass = envValue("KINDLE_SMTP_PASS");
  if (!pass) {
    try {
      pass = await passSecret("mail/qq");
    } catch (e) {
      const err = new Error(`未取得 QQ 邮箱授权码：pass show mail/qq 失败（${e.message}；也可在 vaultdesk/.env 配置 KINDLE_SMTP_PASS）`);
      err.code = "NO_CONFIG";
      throw err;
    }
  }
  const summary = post.summary || (post.text || "").slice(0, 30);
  const subject = `${summary.slice(0, 30)} - X 书签`;
  const meta = [
    `${post.author || ""}${post.handle ? ` (@${post.handle})` : ""}`,
    `${post.posted_at || ""} · ${post.url || `https://x.com/i/status/${post.id}`}`,
    post.category ? `类别：${post.category}${post.tags?.length ? ` 标签：${post.tags.join("、")}` : ""}` : "",
  ].filter((l) => l !== "").join("\n");
  // Amazon Send-to-Kindle 只认附件（E009 No Attachment），正文仅作说明
  const body = `来自 X 书签回顾。\n\n${summary}\n\n${meta}`;
  const attachText = [
    `# ${summary}`,
    "",
    meta,
    "",
    "———— 原文 ————",
    post.text || "",
    post.note ? `\n———— 笔记 ————\n${post.note}` : "",
  ].filter((l) => l !== "").join("\n");
  const filename = `x-bookmark-${vaultStamp()}.txt`;
  await smtpSend({ host, port, user, pass, from: user, to, subject, body, attach: { filename, text: attachText } });
  post.kindled_at = new Date().toISOString();
  touch(post);
}

/* ---------------- HTTP handlers ---------------- */

function sendJson(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 1_000_000) { reject(new Error("body too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function payload() {
  const categories = {};
  const tags = {};
  const counts = { new: 0, reviewed: 0, snoozed: 0, unbookmarked: 0, archived: 0, total: store.posts.length };
  for (const p of store.posts) {
    if (p.category) categories[p.category] = (categories[p.category] || 0) + 1;
    for (const t of p.tags || []) tags[t] = (tags[t] || 0) + 1;
    if (counts[p.status] !== undefined) counts[p.status]++;
  }
  return {
    posts: store.posts,
    categories: Object.entries(categories).sort((a, b) => b[1] - a[1]).map(([category, count]) => ({ category, count })),
    tags: Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([tag, count]) => ({ tag, count })),
    counts,
    job: bmJob,
  };
}

async function handleAction(body, res) {
  const { id, type, value } = body || {};
  const post = typeof id === "string" ? postById(id) : null;
  if (!post) return sendJson(res, { error: "post not found" }, 404);
  switch (type) {
    case "unbookmark": {
      let result;
      try {
        result = await unbookmarkOnX(post.id);
      } catch (err) {
        return sendJson(res, { error: `浏览器操作失败：${err?.message || err}` }, 502);
      }
      if (result.needLogin) return sendJson(res, { error: "NEED_LOGIN" }, 409);
      if (!result.ok && !result.noButton) return sendJson(res, { error: "未能在 X 页面上完成取消书签" }, 502);
      post.status = "unbookmarked";
      touch(post);
      return sendJson(res, { ok: true, post });
    }
    case "reviewed": post.status = "reviewed"; touch(post); break;
    case "new": post.status = "new"; touch(post); break;
    case "snooze": post.status = "snoozed"; touch(post); break;
    case "archive": post.status = "archived"; touch(post); break;
    case "star": post.starred = value ? 1 : 0; touch(post); break;
    case "note": post.note = typeof value === "string" ? value.slice(0, 2000) : ""; touch(post); break;
    case "category":
      post.category = typeof value === "string" ? value.replace(/\s+/g, "").slice(0, 20) : "";
      touch(post);
      break;
    case "reanalyze":
      post.analysis_state = "pending";
      post.summary = "";
      post.category = "";
      post.tags = [];
      touch(post);
      startAnalysisLoop();
      break;
    case "vault": {
      try {
        const rel = await saveToVault(post);
        return sendJson(res, { ok: true, post, path: rel });
      } catch (err) {
        return sendJson(res, { error: `保存失败：${err?.message || err}` }, 502);
      }
    }
    case "kindle": {
      try {
        await sendToKindle(post);
        return sendJson(res, { ok: true, post });
      } catch (err) {
        const status = err?.code === "NO_CONFIG" ? 400 : 502;
        return sendJson(res, { error: String(err?.message || err) }, status);
      }
    }
    default:
      return sendJson(res, { error: `unknown action: ${type}` }, 400);
  }
  return sendJson(res, { ok: true, post });
}

export async function handleBookmarksApi(url, req, res) {
  if (url.pathname === "/api/bookmarks" && req.method === "GET") {
    sendJson(res, payload());
    return true;
  }
  if (url.pathname === "/api/bookmarks/sync") {
    if (req.method === "POST") {
      if (jobRunning()) return sendJson(res, { job: bmJob }), true;
      runSync();
      return sendJson(res, { job: bmJob }), true;
    }
    if (req.method === "GET") {
      sendJson(res, { job: bmJob });
      return true;
    }
    return false;
  }
  if (url.pathname === "/api/bookmarks/action" && req.method === "POST") {
    try {
      await handleAction(await readBody(req), res);
    } catch (err) {
      sendJson(res, { error: String(err?.message || err) }, 400);
    }
    return true;
  }
  return false;
}

/* ---------------- startup ---------------- */

loadStore();
if (!existsSync(DATA_FILE)) scheduleSave();
if (pendingIds().length > 0) startAnalysisLoop();

// 自动同步：默认每 6 小时，BOOKMARK_SYNC_INTERVAL_HOURS=0 关闭
const SYNC_INTERVAL_MS = (() => {
  const h = Number(process.env.BOOKMARK_SYNC_INTERVAL_HOURS ?? 6);
  return Number.isFinite(h) && h > 0 ? h * 3_600_000 : 0;
})();

if (SYNC_INTERVAL_MS) {
  const last = Date.parse(store.meta.lastSyncAt || "") || 0;
  const firstDelay = last ? Math.max(60_000, last + SYNC_INTERVAL_MS - Date.now()) : 60_000;
  setTimeout(() => {
    const tick = () => {
      if (!jobRunning()) runSync();
    };
    tick();
    setInterval(tick, SYNC_INTERVAL_MS);
  }, firstDelay).unref?.();
}
