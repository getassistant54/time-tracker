const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.TRACKER_DATA_DIR || path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'tracker.db');
const db = new DatabaseSync(DB_PATH);

// Enable WAL mode for safe concurrent reads/writes
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL DEFAULT '#6366f1',
    is_billable INTEGER NOT NULL DEFAULT 1,
    is_archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    match_field TEXT NOT NULL, -- 'chrome_profile' | 'domain' | 'app' | 'title'
    match_value TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 10,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at INTEGER NOT NULL,   -- Unix ms
    ended_at INTEGER NOT NULL,     -- Unix ms
    duration_sec INTEGER NOT NULL,
    app_name TEXT NOT NULL,        -- e.g. chrome, Telegram, Zoom, WINWORD
    window_title TEXT NOT NULL DEFAULT '',
    chrome_profile TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL DEFAULT '',
    domain TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'other', -- browser | call | messenger | ai | office | other
    project_id INTEGER,            -- NULL = Неразобранное (Inbox)
    is_ignored INTEGER NOT NULL DEFAULT 0,
    assigned_by TEXT NOT NULL DEFAULT 'auto', -- 'auto' | 'manual' | 'manual_active'
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions(started_at);
  CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id);

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

// Seed default settings if empty
const setDefaultSetting = db.prepare(
  'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
);
setDefaultSetting.run('idle_threshold_sec', '240'); // 4 minutes
setDefaultSetting.run('poll_interval_ms', '2000');  // 2 seconds
setDefaultSetting.run('active_project_id', '');     // Optional manual override

// Seed example projects only on first run
const projectCount = db.prepare('SELECT COUNT(*) as cnt FROM projects').get().cnt;
if (projectCount === 0) {
  const insertProj = db.prepare(
    'INSERT INTO projects (name, color, is_billable) VALUES (?, ?, ?)'
  );
  insertProj.run('Проект 1', '#6366f1', 1);
  insertProj.run('Проект 2', '#10b981', 1);
  insertProj.run('Личное / Не рабочее', '#64748b', 0);
}

// Helper queries
const queries = {
  // Projects
  getProjects: () =>
    db.prepare('SELECT * FROM projects WHERE is_archived = 0 ORDER BY id ASC').all(),

  createProject: (name, color = '#6366f1', isBillable = 1) => {
    const stmt = db.prepare(
      'INSERT INTO projects (name, color, is_billable) VALUES (?, ?, ?)'
    );
    const info = stmt.run(name.trim(), color, isBillable ? 1 : 0);
    return db.prepare('SELECT * FROM projects WHERE id = ?').get(info.lastInsertRowid);
  },

  updateProject: (id, name, color, isBillable) => {
    db.prepare(
      'UPDATE projects SET name = ?, color = ?, is_billable = ? WHERE id = ?'
    ).run(name.trim(), color, isBillable ? 1 : 0, id);
    return db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
  },

  deleteProject: (id) => {
    db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  },

  // Rules
  getRules: () =>
    db.prepare(`
      SELECT r.*, p.name as project_name, p.color as project_color
      FROM rules r
      JOIN projects p ON p.id = r.project_id
      ORDER BY r.priority DESC, r.id DESC
    `).all(),

  createRule: (projectId, matchField, matchValue, priority = 10) => {
    const cleanVal = matchValue.trim();
    const existing = db.prepare(
      'SELECT id FROM rules WHERE match_field = ? AND LOWER(match_value) = LOWER(?)'
    ).get(matchField, cleanVal);
    if (existing) {
      db.prepare('UPDATE rules SET project_id = ?, priority = ? WHERE id = ?')
        .run(projectId, priority, existing.id);
      return db.prepare('SELECT * FROM rules WHERE id = ?').get(existing.id);
    }
    const info = db.prepare(
      'INSERT INTO rules (project_id, match_field, match_value, priority) VALUES (?, ?, ?, ?)'
    ).run(projectId, matchField, cleanVal, priority);
    return db.prepare('SELECT * FROM rules WHERE id = ?').get(info.lastInsertRowid);
  },

  deleteRule: (id) => {
    db.prepare('DELETE FROM rules WHERE id = ?').run(id);
  },

  // Settings
  getSettings: () => {
    const rows = db.prepare('SELECT key, value FROM settings').all();
    const result = {};
    for (const r of rows) result[r.key] = r.value;
    return result;
  },

  setSetting: (key, value) => {
    db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(key, String(value));
  },

  // Sessions
  getLastSession: () =>
    db.prepare('SELECT * FROM sessions ORDER BY id DESC LIMIT 1').get(),

  insertSession: (s) => {
    const info = db.prepare(`
      INSERT INTO sessions (
        started_at, ended_at, duration_sec, app_name, window_title,
        chrome_profile, url, domain, category, project_id, is_ignored, assigned_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      s.started_at,
      s.ended_at,
      s.duration_sec,
      s.app_name,
      s.window_title,
      s.chrome_profile,
      s.url,
      s.domain,
      s.category,
      s.project_id ?? null,
      s.is_ignored ? 1 : 0,
      s.assigned_by || 'auto'
    );
    return info.lastInsertRowid;
  },

  extendSession: (id, endedAt, durationSec) => {
    db.prepare('UPDATE sessions SET ended_at = ?, duration_sec = ? WHERE id = ?')
      .run(endedAt, durationSec, id);
  },

  getSessionsInRange: (fromMs, toMs) =>
    db.prepare(`
      SELECT s.*, p.name as project_name, p.color as project_color, p.is_billable
      FROM sessions s
      LEFT JOIN projects p ON p.id = s.project_id
      WHERE s.started_at >= ? AND s.started_at < ?
      ORDER BY s.started_at ASC
    `).all(fromMs, toMs),

  assignSessions: (sessionIds, projectId, isIgnored = 0) => {
    const stmt = db.prepare(
      'UPDATE sessions SET project_id = ?, is_ignored = ?, assigned_by = ? WHERE id = ?'
    );
    for (const id of sessionIds) {
      stmt.run(projectId ?? null, isIgnored ? 1 : 0, 'manual', id);
    }
  },

  splitSessions: (sessionIds, allocations) => {
    if (!sessionIds.length) return 0;
    const placeholders = sessionIds.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT * FROM sessions WHERE id IN (${placeholders}) ORDER BY started_at ASC`)
      .all(...sessionIds);
    if (!rows.length) return 0;

    const first = rows[0];
    const totalSec = rows.reduce((acc, r) => acc + Number(r.duration_sec || 0), 0);
    const validAllocs = allocations
      .map((a) => ({
        projectId: a.projectId ? Number(a.projectId) : null,
        durationSec: Math.max(0, Math.round(Number(a.durationSec || 0))),
      }))
      .filter((a) => a.durationSec > 0);

    if (!validAllocs.length) return 0;

    const allocatedSum = validAllocs.reduce((acc, a) => acc + a.durationSec, 0);
    const remainderSec = Math.max(0, totalSec - allocatedSum);

    // Delete original sessions and replace with clean split slices
    db.prepare(`DELETE FROM sessions WHERE id IN (${placeholders})`).run(...sessionIds);

    const insertStmt = db.prepare(`
      INSERT INTO sessions (
        started_at, ended_at, duration_sec, app_name, window_title,
        chrome_profile, url, domain, category, project_id, is_ignored, assigned_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    `);

    let cursorMs = first.started_at;
    for (const a of validAllocs) {
      const endMs = cursorMs + a.durationSec * 1000;
      insertStmt.run(
        cursorMs,
        endMs,
        a.durationSec,
        first.app_name,
        first.window_title,
        first.chrome_profile,
        first.url,
        first.domain,
        first.category,
        a.projectId,
        'manual'
      );
      cursorMs = endMs;
    }

    if (remainderSec >= 1) {
      const endMs = cursorMs + remainderSec * 1000;
      insertStmt.run(
        cursorMs,
        endMs,
        remainderSec,
        first.app_name,
        first.window_title,
        first.chrome_profile,
        first.url,
        first.domain,
        first.category,
        null,
        'auto'
      );
    }

    return validAllocs.length;
  },

  applyRuleToUnassigned: (projectId, matchField, matchValue) => {
    const val = matchValue.trim().toLowerCase();
    if (!val) return 0;
    const unassigned = db.prepare(
      'SELECT id, app_name, window_title, chrome_profile, domain FROM sessions WHERE project_id IS NULL AND is_ignored = 0'
    ).all();
    const update = db.prepare(
      'UPDATE sessions SET project_id = ?, assigned_by = ? WHERE id = ?'
    );
    let count = 0;
    for (const s of unassigned) {
      let target = '';
      if (matchField === 'chrome_profile') target = (s.chrome_profile || '').toLowerCase();
      else if (matchField === 'domain') target = (s.domain || '').toLowerCase();
      else if (matchField === 'app') target = (s.app_name || '').toLowerCase();
      else if (matchField === 'title') target = (s.window_title || '').toLowerCase();

      const matched =
        matchField === 'chrome_profile'
          ? target === val
          : target.includes(val);
      if (matched) {
        update.run(projectId, 'auto', s.id);
        count++;
      }
    }
    return count;
  },

  getKnownChromeProfiles: () =>
    db.prepare(`
      SELECT DISTINCT chrome_profile
      FROM sessions
      WHERE chrome_profile != ''
      ORDER BY chrome_profile ASC
    `).all().map((r) => r.chrome_profile),
};

module.exports = { db, queries, DB_PATH };
