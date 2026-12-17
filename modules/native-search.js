// Native SQLite retrieval channel for VaultDesk.
//
// Why a separate module: Native's own CLI (`native sql`) re-opens the ~3 GB
// database and takes ~35 s per call — measured, not guessed — which is far too
// slow for an interactive chat request. The database is a plain SQLite file, so
// this module opens it read-only and queries the projection tables directly.
//
// Contract with the vault:
//   - READ ONLY. VaultDesk must never write to the Native database; the
//     Markdown vault stays the single source of truth and Native's copy is a
//     rebuildable index. Every connection uses `mode=ro`.
//   - Never fatal. If the database is missing, locked, or holds an unexpected
//     schema, this channel returns no sources and the other channels carry on.
//
// Verified schema facts (2026-10-29, Native commit 94352f9d):
//   records(id, type, kind, name, body, home_id, deleted_at, ...)
//   records_fts: fts5(name, body), external content over records rowid
//   facet_values(record_id, key, value)  — frontmatter lands as `fm.<key>`
//   body_blocks(record_id, text, heading_path, block_kind, ...)
//   links(source_id, target_id, relationship, note)
//
// Ingest limit: the FTS tokenizer is `porter unicode61`, which does not
// segment Chinese words. Match quality on Chinese queries is therefore weaker
// than a purpose-built CJK tokenizer; treat this channel as a precision filter
// (dates, paths, names) rather than the primary semantic retriever.

import fs from 'node:fs';

let DatabaseSync = null;
try {
  // node:sqlite is available on Node 22+ without a native build step.
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}

export const NATIVE_DB_DEFAULT = `${process.env.HOME || ''}/native-data/native.db`;

// Which frontmatter keys are worth exposing as structured filters.
const FACET_PREFIX = 'fm.';

function openReadOnly(dbPath) {
  if (!DatabaseSync) throw new Error('node:sqlite 不可用（需要 Node 22+）');
  if (!fs.existsSync(dbPath)) throw new Error(`Native 数据库不存在：${dbPath}`);
  return new DatabaseSync(`file:${dbPath}?mode=ro`, { readOnly: true });
}

// FTS5 query syntax treats these as operators; strip them so a user's question
// is searched literally instead of erroring.
function ftsQuery(text) {
  const cleaned = String(text || '')
    .replace(/["*(){}:^~[\]\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  // OR the terms: FTS5 defaults to AND, which is too strict for a question.
  return cleaned.split(' ').filter(Boolean).map((t) => `"${t}"`).join(' OR ');
}

export function nativeAvailable(dbPath = NATIVE_DB_DEFAULT) {
  if (!DatabaseSync || !fs.existsSync(dbPath)) {
    return { ok: false, error: DatabaseSync ? '数据库不存在' : 'node:sqlite 不可用' };
  }
  let db;
  try {
    db = openReadOnly(dbPath);
    const row = db.prepare('SELECT COUNT(*) AS n FROM records').get();
    return { ok: true, records: row?.n ?? 0, dbPath };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  } finally {
    try { db?.close(); } catch { /* already closed */ }
  }
}

// Full-text search over record name/body. Returns VaultDesk source objects.
export function searchNative(dbPath, query, { limit = 5, pathPrefix = '' } = {}) {
  const match = ftsQuery(query);
  if (!match) return [];
  let db;
  try {
    db = openReadOnly(dbPath);
    const rows = db.prepare(`
      SELECT r.id, r.name, r.type, r.kind,
             bm25(records_fts) AS rank,
             snippet(records_fts, 1, '', '', ' … ', 24) AS excerpt,
             (SELECT value FROM facet_values f
               WHERE f.record_id = r.id AND f.key = 'source_path') AS source_path
      FROM records_fts
      JOIN records r ON r.rowid = records_fts.rowid
      WHERE records_fts MATCH ?1
        AND r.deleted_at IS NULL
      ORDER BY rank
      LIMIT ?2
    `).all(match, Math.max(limit * 4, 20));

    const out = [];
    for (const row of rows) {
      const rel = row.source_path || '';
      if (!rel) continue; // records with no vault path (e.g. folder rows)
      if (pathPrefix && !rel.startsWith(pathPrefix)) continue;
      out.push({
        title: row.name || rel,
        path: rel,
        line: 1,
        score: Math.round(-(row.rank || 0) * 100),
        scope: 'native',
        tags: [],
        excerpt: (row.excerpt || '').slice(0, 2000),
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return []; // never fatal: the other retrieval channels still run
  } finally {
    try { db?.close(); } catch { /* already closed */ }
  }
}

// Structured filter: frontmatter equality / range, plus folder scoping. This is
// the capability the vector channel cannot express.
export function filterNative(dbPath, { facetKey, facetValue, facetGte, facetLte, pathPrefix = '', limit = 5 } = {}) {
  if (!facetKey) return [];
  let db;
  try {
    db = openReadOnly(dbPath);
    const where = ['f.key = ?1', 'r.deleted_at IS NULL'];
    const params = [FACET_PREFIX + facetKey];
    if (facetValue !== undefined) { where.push('f.value = ?'); params.push(String(facetValue)); }
    if (facetGte !== undefined) { where.push('f.value >= ?'); params.push(String(facetGte)); }
    if (facetLte !== undefined) { where.push('f.value <= ?'); params.push(String(facetLte)); }

    params.push(Math.max(limit * 4, 20));
    const rows = db.prepare(`
      SELECT r.id, r.name, f.value AS facet_value,
             p.value AS source_path,
             substr(COALESCE(r.body, ''), 1, 600) AS head
      FROM facet_values f
      JOIN records r ON r.id = f.record_id
      LEFT JOIN facet_values p ON p.record_id = r.id AND p.key = 'source_path'
      WHERE ${where.join(' AND ')}
      ORDER BY f.value DESC
      LIMIT ?${params.length}
    `).all(...params);

    const out = [];
    for (const row of rows) {
      const rel = row.source_path || '';
      if (!rel) continue;
      if (pathPrefix && !rel.startsWith(pathPrefix)) continue;
      out.push({
        title: `${row.name}［${facetKey}=${row.facet_value}］`,
        path: rel,
        line: 1,
        score: 1500,
        scope: 'native',
        tags: [],
        excerpt: row.head || '',
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* already closed */ }
  }
}

// Relationship neighbours for a set of records: what does this note depend on,
// and what depends on it. Only meaningful for records that have relationships.
export function neighboursNative(dbPath, recordIds, { limit = 5 } = {}) {
  if (!recordIds?.length) return [];
  let db;
  try {
    db = openReadOnly(dbPath);
    const marks = recordIds.map(() => '?').join(',');
    const rows = db.prepare(`
      SELECT l.relationship, l.source_id, l.target_id,
             s.name AS source_name, t.name AS target_name,
             sp.value AS source_path, tp.value AS target_path
      FROM links l
      JOIN records s ON s.id = l.source_id
      JOIN records t ON t.id = l.target_id
      LEFT JOIN facet_values sp ON sp.record_id = l.source_id AND sp.key = 'source_path'
      LEFT JOIN facet_values tp ON tp.record_id = l.target_id AND tp.key = 'source_path'
      WHERE l.relationship <> 'relates_to'
        AND (l.source_id IN (${marks}) OR l.target_id IN (${marks}))
      LIMIT ?${recordIds.length * 2 + 1}
    `).all(...recordIds, ...recordIds, Math.max(limit, 10));

    return rows.filter((r) => r.source_path || r.target_path).map((r) => ({
      title: `${r.source_name} —[${r.relationship}]→ ${r.target_name}`,
      path: r.target_path || r.source_path,
      line: 1,
      score: 1800,
      scope: 'native',
      tags: [r.relationship],
      excerpt: `关系：${r.relationship}\n${r.source_path || ''}\n→ ${r.target_path || ''}`,
    })).slice(0, limit);
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* already closed */ }
  }
}

// Path-substring search. The FTS tokenizer (porter unicode61) does not segment
// Chinese, so a query like 「星辰科技」 misses notes whose text says it.
//
// The vault path almost always carries the subject (folder = project + date),
// so matching against paths recovers what FTS loses. The hard part is finding
// the subject: a Chinese question has no spaces, so the whole sentence would
// never match a path. Instead, split the question into CJK n-grams and keep the
// longest runs that actually appear in some path — the specific entity name wins over
// shared words like 「设计方案」, which match thousands of paths.
export function searchNativeByPath(dbPath, query, { limit = 5, pathPrefix = '' } = {}) {
  const text = String(query || '').trim();
  if (text.length < 2) return [];

  let db;
  try {
    db = openReadOnly(dbPath);

    // Candidate subject phrases: every 2–10 char CJK run inside the question.
    // Strip grammatical particles first — 「星辰科技的设计方案」 otherwise
    // yields 「科技的设计」, which matches no path, and the real subject
    // 「星辰科技」 never surfaces as a candidate.
    const stripped = text.replace(/[的了和与及或是在有为对把被从到以及什么怎样如何哪些哪个吗呢吧]/g, ' ');
    const cjk = (stripped.match(/[\u4e00-\u9fa5]+/g) || []).join('|');
    const phrases = new Set();
    for (const run of cjk.split('|')) {
      for (let len = Math.min(10, run.length); len >= 2; len--) {
        for (let i = 0; i + len <= run.length; i++) phrases.add(run.slice(i, i + len));
      }
    }
    const probes = [...phrases].sort((a, b) => b.length - a.length).slice(0, 60);
    if (!probes.length) return [];

    // Count how many paths each phrase hits; the rarest long phrase is the most
    // specific subject, so keep the top hit then prefer longer phrases.
    const scored = [];
    const stmt = db.prepare(
      "SELECT COUNT(*) AS n FROM facet_values WHERE key='source_path' AND value LIKE ?1"
    );
    for (const p of probes) {
      const { n } = stmt.get(`%${p}%`);
      if (n > 0) scored.push({ phrase: p, count: n });
    }
    if (!scored.length) return [];

    // Specificity: long phrase with a bounded number of hits. A phrase hitting
    // hundreds of paths is a topic word, not a subject.
    scored.sort((a, b) => (b.phrase.length - a.phrase.length) || (a.count - b.count));
    const subject = scored[0].phrase;

    const rows = db.prepare(`
      SELECT record_id, value AS source_path
      FROM facet_values
      WHERE key = 'source_path' AND value LIKE ?1
      LIMIT ?2
    `).all(`%${subject}%`, Math.max(limit * 6, 30));

    const out = [];
    for (const row of rows) {
      const rel = row.source_path || '';
      if (!rel.endsWith('.md')) continue;
      if (pathPrefix && !rel.startsWith(pathPrefix)) continue;
      out.push({
        title: rel.split('/').pop().replace(/\.md$/, ''),
        path: rel,
        line: 1,
        score: 1900, // above FTS/kw hits: a path match is a strong signal
        scope: 'native',
        tags: [],
        excerpt: `路径命中「${subject}」：${rel}`,
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* already closed */ }
  }
}

// Path → Native record id. The relationship functions need ids, but VaultDesk
// sources carry only vault-relative paths.
export function recordIdForPath(dbPath, sourcePath) {
  if (!sourcePath) return '';
  let db;
  try {
    db = openReadOnly(dbPath);
    // Folder records store the path with a trailing slash; notes without one.
    const row = db.prepare(`
      SELECT record_id FROM facet_values
      WHERE key = 'source_path' AND (value = ?1 OR value = ?1 || '/')
      LIMIT 1
    `).get(sourcePath);
    return row?.record_id || '';
  } catch {
    return '';
  } finally {
    try { db?.close(); } catch { /* already closed */ }
  }
}

// Determine whether a question is asking something the structured channel can
// answer better than free-text search. Deliberately conservative: a wrong
// structured lookup would inject irrelevant context.
export function structuredIntent(question) {
  const q = String(question || '');
  const out = {};
  // Match "从/自/after/since X 到/至/before/until Y" and bare "X 到 Y".
  const range = q.match(
    /(?:从|自|after|since)?\s*(\d{4}-\d{2}-\d{2})\s*(?:到|至|~|—|-{1,2}|before|until|through)\s*(\d{4}-\d{2}-\d{2})/i
  );
  const dateGte = q.match(/(?:从|自|after|since)\s*(\d{4}-\d{2}-\d{2})/i)?.[1];
  const dateLte = q.match(/(?:到|至|before|until)\s*(\d{4}-\d{2}-\d{2})/i)?.[1];
  if (range) { out.facetKey = 'date'; out.facetGte = range[1]; out.facetLte = range[2]; }
  else if (dateGte || dateLte) { out.facetKey = 'date'; out.facetGte = dateGte; out.facetLte = dateLte; }

  // A date question with no explicit range still wants a date filter, bounded
  // by whatever month/year the question names.
  if (!out.facetKey) {
    const ym = q.match(/(\d{4})-(\d{2})(?!-\d{2})/);
    if (ym) { out.facetKey = 'date'; out.facetGte = `${ym[1]}-${ym[2]}-01`; out.facetLte = `${ym[1]}-${ym[2]}-31`; }
  }

  const typeMatch = q.match(/(?:type|类型|标签)\s*[:=是为]\s*([A-Za-z0-9_-]+)/);
  if (typeMatch) { out.facetKey = 'type'; out.facetValue = typeMatch[1]; }

  if (/(依赖|前提|前置|depends)/.test(q)) out.wantsRelations = true;
  return out;
}
