// ==========================================================================
// 日历模块（外部日程导入，只读）
// --------------------------------------------------------------------------
// 设计原则：数据和代码分离。
//   - 代码（本文件）不包含任何个人日程、账号、数据源地址；
//   - 日程数据只写入 data/calendar-events.json，该文件已被 .gitignore 忽略；
//   - 数据来源通过 .env 里的 CALENDAR_SYNC_CMD 指定一个外部命令：
//       该命令向 stdout 输出 JSON（数组，或 { events: [...] }），
//       由用户自己维护（可以读自己的数据库、ICS、工作系统……），
//       因此私人接口地址/凭据不会进入仓库。
//   - 未配置 CALENDAR_SYNC_CMD 时，模块退化为只读本地缓存，不会执行任何命令。
// ==========================================================================
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';

const STATE_FILE = 'calendar-events.json';
const MAX_EVENTS = 5000;
const MAX_TITLE = 300;

let dataDir = '';
let syncPromise = null;
let lastError = '';
let lastSyncAt = 0;

export function initCalendar(dir) {
  dataDir = dir;
}

function envInt(name, fallback, min, max) {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(raw)));
}

export function calendarConfig() {
  return {
    syncCmd: String(process.env.CALENDAR_SYNC_CMD || '').trim(),
    sourceName: String(process.env.CALENDAR_SOURCE_NAME || '').trim(),
    timeoutMs: envInt('CALENDAR_SYNC_TIMEOUT_MS', 120000, 5000, 600000),
    staleMinutes: envInt('CALENDAR_STALE_MINUTES', 30, 0, 10080),
    keepPastDays: envInt('CALENDAR_KEEP_PAST_DAYS', 120, 0, 3650),
    keepFutureDays: envInt('CALENDAR_KEEP_FUTURE_DAYS', 400, 0, 3650),
  };
}

function statePath() {
  return path.join(dataDir, STATE_FILE);
}

function sendJson(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
  return true; // 供 server.js 的路由判断「已处理」，避免继续落到静态文件分支
}

// --------------------------------------------------------------------------
// 时间归一化：源数据时区各异，统一换算成服务器本地时区的「日期 + 时刻」
// --------------------------------------------------------------------------
const pad2 = (n) => String(n).padStart(2, '0');

function localDate(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function localTime(d) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function parseDateValue(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number') {
    const d = new Date(value < 1e12 ? value * 1000 : value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const text = String(value ?? '').trim();
  if (!text) return null;
  // 纯日期：按本地零点解析，避免 new Date('2026-11-19') 被当成 UTC
  const dateOnly = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function looksTimed(value) {
  return /\d{1,2}:\d{2}/.test(String(value ?? ''));
}

function normalizeEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = String(raw.title ?? raw.name ?? raw.summary ?? '').trim().replace(/\s+/g, ' ').slice(0, MAX_TITLE);
  if (!title) return null;

  const startValue = raw.start ?? raw.date ?? raw.startDate ?? raw.begin;
  const start = parseDateValue(startValue);
  if (!start) return null;

  const endValue = raw.end ?? raw.endDate ?? raw.due ?? startValue;
  let end = parseDateValue(endValue);
  if (!end || end < start) end = start;

  const explicitAllDay = raw.allDay ?? raw.allday ?? raw.all_day;
  const allDay = explicitAllDay === undefined || explicitAllDay === null
    ? !looksTimed(startValue)
    : Boolean(explicitAllDay);

  // 全天事件若结束时刻是 23:59 / 次日 00:00，按整天算
  let endDate = localDate(end);
  let endTime = allDay ? '' : localTime(end);
  if (!allDay && /^23:5\d$/.test(endTime) && localDate(start) === endDate) {
    endTime = '23:59';
  }

  return {
    id: String(raw.id ?? raw.uid ?? '').trim().slice(0, 120),
    title,
    date: localDate(start),
    time: allDay ? '' : localTime(start),
    endDate,
    endTime,
    allDay,
    type: String(raw.type ?? raw._type ?? raw.category ?? '').trim().slice(0, 40),
    note: String(raw.note ?? raw.description ?? raw.location ?? '').trim().slice(0, 500),
  };
}

function trimRange() {
  const cfg = calendarConfig();
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  from.setDate(from.getDate() - cfg.keepPastDays);
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  to.setDate(to.getDate() + cfg.keepFutureDays);
  return { from: localDate(from), to: localDate(to) };
}

function normalizeList(list) {
  const { from, to } = trimRange();
  const seen = new Set();
  const events = [];
  for (const raw of list) {
    const event = normalizeEvent(raw);
    if (!event) continue;
    const last = event.endDate > event.date ? event.endDate : event.date;
    if (last < from || event.date > to) continue;
    const key = `${event.id}|${event.date}|${event.allDay ? 'A' : event.time}|${event.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
    if (events.length >= MAX_EVENTS) break;
  }
  events.sort((a, b) => (a.date === b.date
    ? (a.allDay === b.allDay ? (a.time || '').localeCompare(b.time || '') : (a.allDay ? -1 : 1))
    : a.date.localeCompare(b.date)));
  return events;
}

// --------------------------------------------------------------------------
// 本地缓存读写
// --------------------------------------------------------------------------
export function readCalendarState() {
  if (!dataDir) return { syncedAt: '', source: '', events: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath(), 'utf8'));
    return {
      syncedAt: String(parsed.syncedAt || ''),
      source: String(parsed.source || ''),
      events: Array.isArray(parsed.events) ? parsed.events : [],
    };
  } catch {
    return { syncedAt: '', source: '', events: [] };
  }
}

function writeCalendarState(payload) {
  const target = statePath();
  fs.mkdirSync(dataDir, { recursive: true });
  const temp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(temp, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, target);
}

function parseSyncOutput(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) throw new Error('同步命令没有输出任何内容');
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // 容忍命令在前面打印日志：取第一个 JSON 数组/对象
    const start = trimmed.search(/[[{]/);
    if (start < 0) throw new Error('同步命令输出不是 JSON');
    parsed = JSON.parse(trimmed.slice(start));
  }
  if (Array.isArray(parsed)) return { events: parsed, source: '' };
  if (parsed && Array.isArray(parsed.events)) return { events: parsed.events, source: String(parsed.source || '') };
  throw new Error('同步命令输出缺少 events 数组');
}

export function runCalendarSync() {
  if (syncPromise) return syncPromise;
  const cfg = calendarConfig();
  if (!cfg.syncCmd) return Promise.reject(new Error('未配置同步命令'));

  syncPromise = new Promise((resolve, reject) => {
    // 命令来自本机 .env（可信来源），不接受请求参数注入
    exec(cfg.syncCmd, {
      timeout: cfg.timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      cwd: process.cwd(),
      env: process.env,
    }, (error, stdout, stderr) => {
      syncPromise = null;
      if (error) {
        lastError = String(stderr || error.message || '同步命令执行失败').trim().slice(0, 800);
        reject(new Error(lastError));
        return;
      }
      try {
        const { events: rawList, source } = parseSyncOutput(stdout);
        const events = normalizeList(rawList);
        const payload = {
          syncedAt: new Date().toISOString(),
          source: source || cfg.sourceName || '',
          events,
        };
        writeCalendarState(payload);
        lastError = '';
        lastSyncAt = Date.now();
        resolve({ syncedAt: payload.syncedAt, source: payload.source, count: events.length });
      } catch (parseError) {
        lastError = parseError.message;
        reject(parseError);
      }
    });
  });
  return syncPromise;
}

function isStale(syncedAt) {
  const cfg = calendarConfig();
  if (!cfg.syncCmd || cfg.staleMinutes <= 0) return false;
  if (!syncedAt) return true;
  const age = Date.now() - new Date(syncedAt).getTime();
  if (!Number.isFinite(age)) return true;
  return age > cfg.staleMinutes * 60000;
}

function overlaps(event, from, to) {
  const last = event.endDate && event.endDate > event.date ? event.endDate : event.date;
  const first = event.date;
  if (from && last < from) return false;
  if (to && first > to) return false;
  return true;
}

// --------------------------------------------------------------------------
// HTTP 路由：/api/calendar*  （由 server.js 分发，返回 true 表示已处理）
// --------------------------------------------------------------------------
export async function handleCalendarApi(url, req, res) {
  const cfg = calendarConfig();

  if (url.pathname === '/api/calendar' && req.method === 'GET') {
    const fromParam = String(url.searchParams.get('from') || '').match(/^\d{4}-\d{2}-\d{2}$/)?.[0] || '';
    const toParam = String(url.searchParams.get('to') || '').match(/^\d{4}-\d{2}-\d{2}$/)?.[0] || '';
    // wait=1：先同步再返回（页面打开时用，数据来自后端数据库本身，而不是旧缓存）
    // 不带 wait 时：只有缓存过期才在后台刷新，返回当前缓存
    const wait = url.searchParams.get('wait') === '1';
    let state = readCalendarState();
    let refreshing = false;
    if (cfg.syncCmd) {
      if (wait) {
        try {
          await (syncPromise || runCalendarSync());
          state = readCalendarState();
        } catch {
          // 同步失败：退回上一份缓存，lastError 会一起返回给前端提示
        }
      } else if (isStale(state.syncedAt) && !syncPromise) {
        refreshing = true;
        runCalendarSync().catch(() => { /* 后台刷新失败时保留旧缓存，错误在下次请求里以 lastError 暴露 */ });
      }
    }
    const events = state.events.filter((event) => overlaps(event, fromParam, toParam));
    return sendJson(res, {
      ok: true,
      events,
      total: state.events.length,
      syncedAt: state.syncedAt,
      source: state.source || cfg.sourceName || '',
      syncEnabled: Boolean(cfg.syncCmd),
      refreshing,
      lastError,
    });
  }

  if (url.pathname === '/api/calendar/sync' && req.method === 'POST') {
    if (!cfg.syncCmd) return sendJson(res, { ok: false, error: '未配置 CALENDAR_SYNC_CMD' }, 400);
    try {
      const result = await runCalendarSync();
      return sendJson(res, { ok: true, ...result });
    } catch (error) {
      return sendJson(res, { ok: false, error: error.message || '同步失败' }, 502);
    }
  }

  if (url.pathname === '/api/calendar/state' && req.method === 'GET') {
    const state = readCalendarState();
    return sendJson(res, {
      ok: true,
      syncedAt: state.syncedAt,
      source: state.source || cfg.sourceName || '',
      syncEnabled: Boolean(cfg.syncCmd),
      lastError,
      syncing: Boolean(syncPromise),
    });
  }

  return false;
}
