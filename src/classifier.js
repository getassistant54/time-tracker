// Categorizes active window and resolves project via rules

const BROWSER_APPS = new Set(['chrome', 'google chrome', 'msedge', 'firefox', 'brave', 'opera', 'yandex', 'browser', 'safari', 'arc']);
const CALL_APPS = new Set(['zoom', 'zoom.us', 'cpthost', 'teams', 'ms-teams', 'skype', 'webex', 'cisco', 'facetime']);
const MESSENGER_APPS = new Set(['telegram', 'whatsapp', 'discord', 'slack', 'viber', 'mattermost', 'messages']);
const OFFICE_APPS = new Set(['winword', 'excel', 'powerpnt', 'onenote', 'outlook', 'soffice.bin', 'acrobat', 'acrord32', 'pages', 'numbers', 'keynote', 'preview']);
const AI_APPS = new Set(['chatgpt', 'claude', 'cursor', 'antigravity', 'lmstudio', 'ollama', 'jan', 'perplexity']);

const CALL_DOMAINS = [
  'zoom.us',
  'meet.google.com',
  'telemost.yandex',
  'teams.microsoft.com',
  'discord.com',
  'jitsi',
  'kontur.ru/talk',
  'salutejazz',
];

const AI_DOMAINS = [
  'chatgpt.com',
  'chat.openai.com',
  'claude.ai',
  'gemini.google.com',
  'aistudio.google.com',
  'perplexity.ai',
  'deepseek.com',
  'grok.com',
  'poe.com',
  'midjourney.com',
  'notebooklm.google.com',
];

const MESSENGER_DOMAINS = [
  'web.telegram.org',
  'web.whatsapp.com',
  'app.slack.com',
];

function detectCategory({ appName, windowTitle, domain }) {
  const app = (appName || '').toLowerCase();
  const title = (windowTitle || '').toLowerCase();
  const dom = (domain || '').toLowerCase();

  // Check calls first (even inside browser!)
  if (CALL_APPS.has(app)) return 'call';
  if (dom && CALL_DOMAINS.some((d) => dom.includes(d))) return 'call';
  if (title.includes('zoom meeting') || title.includes('конференция zoom') || title.includes('google meet')) {
    return 'call';
  }

  // Check AI (desktop apps or browser AI tabs)
  if (AI_APPS.has(app)) return 'ai';
  if (dom && AI_DOMAINS.some((d) => dom.includes(d))) return 'ai';
  if (title.includes('chatgpt') || title.includes('claude') || title.includes('gemini')) {
    return 'ai';
  }

  // Messengers
  if (MESSENGER_APPS.has(app)) return 'messenger';
  if (dom && MESSENGER_DOMAINS.some((d) => dom.includes(d))) return 'messenger';

  // Office
  if (OFFICE_APPS.has(app)) return 'office';

  // Browser
  if (BROWSER_APPS.has(app)) return 'browser';

  return 'other';
}

function isCallActivity({ appName, windowTitle, domain, category }) {
  if (category === 'call') return true;
  const app = (appName || '').toLowerCase();
  if (CALL_APPS.has(app)) return true;
  const title = (windowTitle || '').toLowerCase();
  return title.includes('zoom meeting') || title.includes('конференция zoom');
}

function matchProject(activity, rules, activeProjectId) {
  // 1. Try rules ordered by priority DESC
  const chromeProfile = (activity.chrome_profile || '').toLowerCase();
  const domain = (activity.domain || '').toLowerCase();
  const app = (activity.app_name || '').toLowerCase();
  const title = (activity.window_title || '').toLowerCase();

  for (const rule of rules) {
    const val = (rule.match_value || '').trim().toLowerCase();
    if (!val) continue;

    if (rule.match_field === 'chrome_profile' && chromeProfile && chromeProfile === val) {
      return { projectId: rule.project_id, assignedBy: 'auto' };
    }
    if (rule.match_field === 'domain' && domain && domain.includes(val)) {
      return { projectId: rule.project_id, assignedBy: 'auto' };
    }
    if (rule.match_field === 'app' && app && app.includes(val)) {
      return { projectId: rule.project_id, assignedBy: 'auto' };
    }
    if (rule.match_field === 'title' && title && title.includes(val)) {
      return { projectId: rule.project_id, assignedBy: 'auto' };
    }
  }

  // 2. Fallback to optional manual active project override
  if (activeProjectId) {
    return { projectId: Number(activeProjectId), assignedBy: 'manual_active' };
  }

  // 3. Otherwise -> Inbox (Неразобранное)
  return { projectId: null, assignedBy: 'auto' };
}

function extractDomain(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

module.exports = {
  BROWSER_APPS,
  detectCategory,
  isCallActivity,
  matchProject,
  extractDomain,
};
