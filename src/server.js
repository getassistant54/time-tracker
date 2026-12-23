const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const { queries, DB_PATH } = require('./db');
const { WindowMonitor } = require('./monitor');
const {
  BROWSER_APPS,
  detectCategory,
  isCallActivity,
  matchProject,
  extractDomain,
} = require('./classifier');

const PORT = Number(process.env.TRACKER_PORT || 47321);
const HOST = '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const EXTENSION_DIR =
  process.env.TRACKER_EXTENSION_DIR || path.join(__dirname, '..', 'chrome-extension');

// State
let isPaused = false;
let currentSession = null; // { id, started_at, ended_at, key }
let lastSampleState = {
  app_name: '',
  window_title: '',
  chrome_profile: '',
  domain: '',
  url: '',
  category: 'other',
  project_id: null,
  idle_sec: 0,
  is_idle: false,
  is_call: false,
  updated_at: 0,
};

// Map of profileName -> { profileName, url, title, domain, isFocused, updatedAt }
const chromeHeartbeats = new Map();
let lastFocusedChromeProfile = '';

const IGNORED_SYSTEM_APPS = new Set(['lockapp', 'logonui', 'screensaver']);

function pickChromeContext(windowTitle) {
  const now = Date.now();
  const cleanWinTitle = (windowTitle || '').toLowerCase();

  // Remove stale heartbeats (> 60s old)
  for (const [k, hb] of chromeHeartbeats.entries()) {
    if (now - hb.updatedAt > 60000) {
      chromeHeartbeats.delete(k);
    }
  }

  if (chromeHeartbeats.size === 0) return null;

  // 1. Best match: heartbeat whose tab title is inside the Windows Chrome window title
  let titleMatch = null;
  for (const hb of chromeHeartbeats.values()) {
    const t = (hb.title || '').trim().toLowerCase();
    if (t && t.length >= 3 && cleanWinTitle.includes(t)) {
      if (!titleMatch || hb.updatedAt > titleMatch.updatedAt) {
        titleMatch = hb;
      }
    }
  }
  if (titleMatch) return titleMatch;

  // 2. Fallback: most recently focused Chrome profile heartbeat
  if (lastFocusedChromeProfile && chromeHeartbeats.has(lastFocusedChromeProfile)) {
    return chromeHeartbeats.get(lastFocusedChromeProfile);
  }

  // 3. Fallback: freshest heartbeat overall
  let latest = null;
  for (const hb of chromeHeartbeats.values()) {
    if (!latest || hb.updatedAt > latest.updatedAt) latest = hb;
  }
  return latest;
}

function handleSample(sample) {
  const now = sample.ts || Date.now();
  const settings = queries.getSettings();
  const idleThreshold = Number(settings.idle_threshold_sec || 240);
  const activeProjectId = settings.active_project_id ? Number(settings.active_project_id) : null;

  let appName = (sample.app || '').trim();
  let windowTitle = (sample.title || '').trim();
  const idleSec = Number(sample.idleSec || 0);
  const inZoomCall = Boolean(sample.inZoomCall);

  // If a Zoom meeting is running in the background and user is just listening (no mouse/keyboard for >=15s),
  // attribute that listening time to Zoom instead of whatever window (e.g. Skrinshoter) was left on top.
  if (!isPaused && inZoomCall && idleSec >= 15 && appName.toLowerCase() !== 'zoom') {
    appName = 'Zoom';
    windowTitle = 'Zoom Конференция';
  }

  if (isPaused || !appName || IGNORED_SYSTEM_APPS.has(appName.toLowerCase())) {
    currentSession = null;
    lastSampleState = {
      ...lastSampleState,
      app_name: appName,
      window_title: windowTitle,
      idle_sec: idleSec,
      is_idle: true,
      updated_at: now,
    };
    return;
  }

  let chromeProfile = '';
  let url = '';
  let domain = '';

  if (BROWSER_APPS.has(appName.toLowerCase())) {
    const hb = pickChromeContext(windowTitle);
    if (hb) {
      chromeProfile = hb.profileName || '';
      url = hb.url || '';
      domain = hb.domain || extractDomain(url);
    }
  }

  const category = detectCategory({ appName, windowTitle, domain });
  const isCall = inZoomCall || isCallActivity({ appName, windowTitle, domain, category });
  const isIdle = !isCall && idleSec >= idleThreshold;

  // Ignore the tracker's own dashboard page so viewing stats doesn't clutter work time
  const isSelfDashboard =
    ((domain === '127.0.0.1' || domain === 'localhost') && url.includes(`:${PORT}`)) ||
    windowTitle.includes('TimeTracker') ||
    windowTitle.includes('Мой трекер времени');

  if (isIdle) {
    currentSession = null;
    lastSampleState = {
      app_name: appName,
      window_title: windowTitle,
      chrome_profile: chromeProfile,
      domain,
      url,
      category,
      project_id: null,
      idle_sec: idleSec,
      is_idle: true,
      is_call: false,
      updated_at: now,
    };
    return;
  }

  const rules = queries.getRules();
  const match = isSelfDashboard
    ? { projectId: null, assignedBy: 'auto' }
    : matchProject(
        {
          app_name: appName,
          window_title: windowTitle,
          chrome_profile: chromeProfile,
          domain,
        },
        rules,
        activeProjectId
      );

  lastSampleState = {
    app_name: appName,
    window_title: windowTitle,
    chrome_profile: chromeProfile,
    domain,
    url,
    category,
    project_id: match.projectId,
    idle_sec: idleSec,
    is_idle: false,
    is_call: isCall,
    updated_at: now,
  };

  if (isSelfDashboard) {
    currentSession = null;
    return;
  }

  // Normalize grouping key so minor title fluctuations inside the same session stay clean
  const sessionKey = [
    appName.toLowerCase(),
    windowTitle,
    chromeProfile,
    domain,
    match.projectId ?? 'null',
  ].join('||');

  const pollSec = Math.max(1, Math.round(Number(settings.poll_interval_ms || 2000) / 1000));

  if (
    currentSession &&
    currentSession.key === sessionKey &&
    now - currentSession.ended_at <= 12000
  ) {
    const newEndedAt = now;
    const durationSec = Math.max(
      pollSec,
      Math.round((newEndedAt - currentSession.started_at) / 1000) + pollSec
    );
    queries.extendSession(currentSession.id, newEndedAt, durationSec);
    currentSession.ended_at = newEndedAt;
  } else {
    const id = queries.insertSession({
      started_at: now,
      ended_at: now,
      duration_sec: pollSec,
      app_name: appName,
      window_title: windowTitle,
      chrome_profile: chromeProfile,
      url,
      domain,
      category,
      project_id: match.projectId,
      is_ignored: 0,
      assigned_by: match.assignedBy,
    });
    currentSession = {
      id,
      started_at: now,
      ended_at: now,
      key: sessionKey,
    };
  }
}

// Date range helper (local timezone)
function parseDateRange(fromStr, toStr) {
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;

  const f = fromStr || todayStr;
  const t = toStr || f;

  const [fy, fm, fd] = f.split('-').map(Number);
  const [ty, tm, td] = t.split('-').map(Number);

  const fromMs = new Date(fy, fm - 1, fd, 0, 0, 0, 0).getTime();
  const toMs = new Date(ty, tm - 1, td + 1, 0, 0, 0, 0).getTime();
  return { fromMs, toMs, fromStr: f, toStr: t };
}

function buildReport(fromStr, toStr) {
  const { fromMs, toMs } = parseDateRange(fromStr, toStr);
  const sessions = queries.getSessionsInRange(fromMs, toMs);
  const projects = queries.getProjects();

  let totalSec = 0;
  let assignedSec = 0;
  let unassignedSec = 0;
  let ignoredSec = 0;
  let callSec = 0;

  const projectMap = new Map();
  for (const p of projects) {
    projectMap.set(p.id, {
      id: p.id,
      name: p.name,
      color: p.color,
      is_billable: p.is_billable,
      totalSec: 0,
      byCategory: {},
      items: new Map(),
    });
  }

  const categoryTotals = {};
  const categoryItemsMap = new Map();
  const inboxGroups = new Map();

  for (const s of sessions) {
    const dur = Number(s.duration_sec || 0);

    if (s.is_ignored) {
      ignoredSec += dur;
      continue;
    }

    totalSec += dur;
    if (s.category === 'call') callSec += dur;
    categoryTotals[s.category] = (categoryTotals[s.category] || 0) + dur;

    // Collect details for expandable category list
    if (!categoryItemsMap.has(s.category)) {
      categoryItemsMap.set(s.category, new Map());
    }
    const catMap = categoryItemsMap.get(s.category);
    const catLabel = s.chrome_profile
      ? `[${s.chrome_profile}] ${s.window_title || s.domain || s.app_name}`
      : s.window_title || s.domain || s.app_name;
    const catKey = `${s.app_name}||${catLabel}`;
    if (!catMap.has(catKey)) {
      catMap.set(catKey, {
        app_name: s.app_name,
        label: catLabel,
        project_name: s.project_name || '',
        project_color: s.project_color || '',
        first_started_at: s.started_at,
        last_ended_at: s.ended_at,
        duration_sec: 0,
      });
    }
    const ci = catMap.get(catKey);
    ci.duration_sec += dur;
    ci.first_started_at = Math.min(ci.first_started_at, s.started_at);
    ci.last_ended_at = Math.max(ci.last_ended_at, s.ended_at);
    if (s.project_name && !ci.project_name) {
      ci.project_name = s.project_name;
      ci.project_color = s.project_color || '';
    }

    if (s.project_id && projectMap.has(s.project_id)) {
      assignedSec += dur;
      const pm = projectMap.get(s.project_id);
      pm.totalSec += dur;
      pm.byCategory[s.category] = (pm.byCategory[s.category] || 0) + dur;

      const label = s.chrome_profile
        ? `[${s.chrome_profile}] ${s.domain || s.window_title || s.app_name}`
        : s.domain || s.window_title || s.app_name;
      const itemKey = `${s.app_name}||${label}`;
      if (!pm.items.has(itemKey)) {
        pm.items.set(itemKey, {
          app_name: s.app_name,
          label,
          category: s.category,
          chrome_profile: s.chrome_profile,
          domain: s.domain,
          duration_sec: 0,
        });
      }
      pm.items.get(itemKey).duration_sec += dur;
    } else {
      unassignedSec += dur;
      // Group unassigned items smartly for fast 1-click triage
      const groupKey = s.chrome_profile
        ? `profile::${s.chrome_profile}`
        : s.domain
        ? `domain::${s.domain}`
        : `win::${s.app_name.toLowerCase()}::${s.window_title}`;

      if (!inboxGroups.has(groupKey)) {
        let suggestedRuleField = 'title';
        let suggestedRuleValue = s.window_title || s.app_name;
        if (s.chrome_profile) {
          suggestedRuleField = 'chrome_profile';
          suggestedRuleValue = s.chrome_profile;
        } else if (s.domain) {
          suggestedRuleField = 'domain';
          suggestedRuleValue = s.domain;
        } else if (!s.window_title) {
          suggestedRuleField = 'app';
          suggestedRuleValue = s.app_name;
        }

        inboxGroups.set(groupKey, {
          key: groupKey,
          app_name: s.app_name,
          window_title: s.window_title,
          chrome_profile: s.chrome_profile,
          domain: s.domain,
          category: s.category,
          duration_sec: 0,
          first_started_at: s.started_at,
          last_ended_at: s.ended_at,
          session_ids: [],
          suggested_rule_field: suggestedRuleField,
          suggested_rule_value: suggestedRuleValue,
        });
      }
      const g = inboxGroups.get(groupKey);
      g.duration_sec += dur;
      g.last_ended_at = Math.max(g.last_ended_at, s.ended_at);
      g.session_ids.push(s.id);
    }
  }

  const byProject = Array.from(projectMap.values())
    .filter((p) => p.totalSec > 0)
    .sort((a, b) => b.totalSec - a.totalSec)
    .map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      is_billable: p.is_billable,
      totalSec: p.totalSec,
      percent: totalSec > 0 ? Math.round((p.totalSec / totalSec) * 1000) / 10 : 0,
      byCategory: p.byCategory,
      topItems: Array.from(p.items.values())
        .sort((a, b) => b.duration_sec - a.duration_sec)
        .slice(0, 15),
    }));

  const inbox = Array.from(inboxGroups.values()).sort(
    (a, b) => b.duration_sec - a.duration_sec
  );

  // Merge adjacent timeline blocks of the same project+app for cleaner visualization
  const timeline = [];
  for (const s of sessions) {
    if (s.is_ignored) continue;
    const prev = timeline[timeline.length - 1];
    if (
      prev &&
      prev.project_id === s.project_id &&
      prev.app_name === s.app_name &&
      prev.chrome_profile === s.chrome_profile &&
      s.started_at - prev.ended_at <= 60000
    ) {
      prev.ended_at = s.ended_at;
      prev.duration_sec += s.duration_sec;
      prev.session_ids.push(s.id);
    } else {
      timeline.push({
        id: s.id,
        session_ids: [s.id],
        started_at: s.started_at,
        ended_at: s.ended_at,
        duration_sec: s.duration_sec,
        app_name: s.app_name,
        window_title: s.window_title,
        chrome_profile: s.chrome_profile,
        domain: s.domain,
        category: s.category,
        project_id: s.project_id,
        project_name: s.project_name || 'Неразобранное',
        project_color: s.project_color || '#f59e0b',
      });
    }
  }

  const byCategoryDetails = {};
  for (const [cat, cmap] of categoryItemsMap.entries()) {
    byCategoryDetails[cat] = Array.from(cmap.values())
      .sort((a, b) => b.duration_sec - a.duration_sec)
      .slice(0, 20);
  }

  return {
    from: fromStr,
    to: toStr,
    summary: {
      totalSec,
      assignedSec,
      unassignedSec,
      ignoredSec,
      callSec,
      sessionCount: sessions.length,
    },
    byProject,
    byCategory: categoryTotals,
    byCategoryDetails,
    inbox,
    timeline,
  };
}

function buildCsv(fromStr, toStr) {
  const { fromMs, toMs } = parseDateRange(fromStr, toStr);
  const sessions = queries.getSessionsInRange(fromMs, toMs);

  const esc = (v) => {
    const s = String(v ?? '');
    if (s.includes(';') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const lines = [
    [
      'Дата',
      'Начало',
      'Конец',
      'Минут',
      'Секунд',
      'Проект',
      'Категория',
      'Приложение',
      'Профиль Chrome',
      'Домен',
      'Заголовок окна',
    ].join(';'),
  ];

  for (const s of sessions) {
    if (s.is_ignored) continue;
    const dStart = new Date(s.started_at);
    const dEnd = new Date(s.ended_at);
    const dateStr = dStart.toLocaleDateString('ru-RU');
    const startStr = dStart.toLocaleTimeString('ru-RU');
    const endStr = dEnd.toLocaleTimeString('ru-RU');
    const mins = (s.duration_sec / 60).toFixed(2).replace('.', ',');

    lines.push(
      [
        dateStr,
        startStr,
        endStr,
        mins,
        s.duration_sec,
        s.project_name || 'Неразобранное',
        s.category,
        s.app_name,
        s.chrome_profile,
        s.domain,
        s.window_title,
      ]
        .map(esc)
        .join(';')
    );
  }

  // UTF-8 BOM for Excel on Windows
  return '\uFEFF' + lines.join('\r\n');
}

// HTTP helpers
function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname) {
  const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, relPath);
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url, `http://${HOST}:${PORT}`);
  const pathname = parsedUrl.pathname;

  try {
    // Chrome extension heartbeat
    if (req.method === 'POST' && pathname === '/api/chrome-heartbeat') {
      const body = await readBody(req);
      const profileName = String(body.profileName || '').trim();
      const url = String(body.url || '');
      const title = String(body.title || '');
      const isFocused = Boolean(body.isFocused);
      const domain = extractDomain(url);

      if (profileName) {
        chromeHeartbeats.set(profileName, {
          profileName,
          url,
          title,
          domain,
          isFocused,
          updatedAt: Date.now(),
        });
        if (isFocused) {
          lastFocusedChromeProfile = profileName;
        }
      }
      return sendJson(res, 200, { ok: true });
    }

    // Live status
    if (req.method === 'GET' && pathname === '/api/status') {
      const settings = queries.getSettings();
      const projects = queries.getProjects();
      const activeProfiles = Array.from(chromeHeartbeats.keys());
      const dbProfiles = queries.getKnownChromeProfiles();
      const allProfiles = Array.from(new Set([...activeProfiles, ...dbProfiles]));

      return sendJson(res, 200, {
        isPaused,
        current: lastSampleState,
        activeProjectId: settings.active_project_id ? Number(settings.active_project_id) : null,
        knownChromeProfiles: allProfiles,
        connectedChromeProfiles: activeProfiles,
        extensionPath: EXTENSION_DIR,
        projects,
      });
    }

    if (req.method === 'POST' && pathname === '/api/toggle-pause') {
      isPaused = !isPaused;
      if (isPaused) currentSession = null;
      return sendJson(res, 200, { isPaused });
    }

    // Report
    if (req.method === 'GET' && pathname === '/api/report') {
      const from = parsedUrl.searchParams.get('from');
      const to = parsedUrl.searchParams.get('to');
      return sendJson(res, 200, buildReport(from, to));
    }

    // CSV export
    if (req.method === 'GET' && pathname === '/api/export.csv') {
      const from = parsedUrl.searchParams.get('from');
      const to = parsedUrl.searchParams.get('to');
      const csv = buildCsv(from, to);
      const filename = `time-report-${from || 'today'}_${to || from || 'today'}.csv`;
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
      });
      res.end(csv);
      return;
    }

    // Assign sessions (Inbox triage / timeline edit)
    if (req.method === 'POST' && pathname === '/api/sessions/assign') {
      const body = await readBody(req);
      const sessionIds = Array.isArray(body.sessionIds) ? body.sessionIds.map(Number) : [];
      const projectId = body.projectId ? Number(body.projectId) : null;
      const isIgnored = Boolean(body.isIgnored);

      queries.assignSessions(sessionIds, projectId, isIgnored);

      let ruleAppliedCount = 0;
      if (body.createRule && projectId && !isIgnored) {
        const { matchField, matchValue } = body.createRule;
        if (matchField && matchValue) {
          queries.createRule(projectId, matchField, matchValue, 10);
          ruleAppliedCount = queries.applyRuleToUnassigned(projectId, matchField, matchValue);
        }
      }

      return sendJson(res, 200, { ok: true, updated: sessionIds.length, ruleAppliedCount });
    }

    // Split unassigned sessions across multiple projects
    if (req.method === 'POST' && pathname === '/api/sessions/split') {
      const body = await readBody(req);
      const sessionIds = Array.isArray(body.sessionIds) ? body.sessionIds.map(Number) : [];
      const allocations = Array.isArray(body.allocations) ? body.allocations : [];
      const created = queries.splitSessions(sessionIds, allocations);
      return sendJson(res, 200, { ok: true, created });
    }

    // Projects CRUD
    if (req.method === 'GET' && pathname === '/api/projects') {
      return sendJson(res, 200, queries.getProjects());
    }
    if (req.method === 'POST' && pathname === '/api/projects') {
      const body = await readBody(req);
      if (!body.name || !body.name.trim()) {
        return sendJson(res, 400, { error: 'Название проекта обязательно' });
      }
      const proj = queries.createProject(body.name, body.color || '#6366f1', body.is_billable ?? 1);
      return sendJson(res, 201, proj);
    }
    if (req.method === 'PUT' && pathname.startsWith('/api/projects/')) {
      const id = Number(pathname.split('/').pop());
      const body = await readBody(req);
      const proj = queries.updateProject(id, body.name, body.color, body.is_billable ?? 1);
      return sendJson(res, 200, proj);
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/projects/')) {
      const id = Number(pathname.split('/').pop());
      queries.deleteProject(id);
      return sendJson(res, 200, { ok: true });
    }

    // Rules CRUD
    if (req.method === 'GET' && pathname === '/api/rules') {
      return sendJson(res, 200, queries.getRules());
    }
    if (req.method === 'POST' && pathname === '/api/rules') {
      const body = await readBody(req);
      if (!body.project_id || !body.match_field || !body.match_value) {
        return sendJson(res, 400, { error: 'Заполните проект, тип правила и значение' });
      }
      const rule = queries.createRule(
        Number(body.project_id),
        body.match_field,
        body.match_value,
        Number(body.priority || 10)
      );
      let appliedCount = 0;
      if (body.applyToExisting !== false) {
        appliedCount = queries.applyRuleToUnassigned(
          Number(body.project_id),
          body.match_field,
          body.match_value
        );
      }
      return sendJson(res, 201, { rule, appliedCount });
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/rules/')) {
      const id = Number(pathname.split('/').pop());
      queries.deleteRule(id);
      return sendJson(res, 200, { ok: true });
    }

    // Settings
    if (req.method === 'GET' && pathname === '/api/settings') {
      return sendJson(res, 200, queries.getSettings());
    }
    if (req.method === 'PUT' && pathname === '/api/settings') {
      const body = await readBody(req);
      for (const [k, v] of Object.entries(body)) {
        queries.setSetting(k, v ?? '');
      }
      return sendJson(res, 200, queries.getSettings());
    }

    // Static UI files
    if (req.method === 'GET') {
      return serveStatic(req, res, pathname);
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error('[API error]', err);
    sendJson(res, 500, { error: err.message || 'Internal error' });
  }
});

// Start monitor + server
const settings = queries.getSettings();
const pollMs = Number(settings.poll_interval_ms || 2000);
const monitor = new WindowMonitor(pollMs);

monitor.on('sample', handleSample);
monitor.on('error_log', (msg) => console.error('[Monitor]', msg));

function startTrackerServer() {
  return new Promise((resolve) => {
    if (server.listening) {
      return resolve({ port: PORT, host: HOST });
    }
    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.log(`Порт ${PORT} уже занят — подключаемся к запущенному трекеру.`);
        resolve({ port: PORT, host: HOST, alreadyRunning: true });
      } else {
        console.error('[Server error]', err);
      }
    });
    server.listen(PORT, HOST, () => {
      console.log(`Time Tracker запущен: http://${HOST}:${PORT}`);
      console.log(`База данных: ${DB_PATH}`);
      monitor.start();
      resolve({ port: PORT, host: HOST });
    });
  });
}

function stopTrackerServer() {
  monitor.stop();
  try {
    server.close();
  } catch {}
}

function togglePause() {
  isPaused = !isPaused;
  if (isPaused) currentSession = null;
  return isPaused;
}

if (require.main === module) {
  startTrackerServer();
  process.on('SIGINT', () => {
    stopTrackerServer();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    stopTrackerServer();
    process.exit(0);
  });
}

module.exports = { startTrackerServer, stopTrackerServer, togglePause, PORT, HOST };
