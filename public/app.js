const CATEGORY_META = {
  browser: { label: 'Браузер', icon: '🌐' },
  call: { label: 'Созвоны', icon: '📞' },
  messenger: { label: 'Telegram и чаты', icon: '💬' },
  ai: { label: 'Работа с ИИ', icon: '✨' },
  office: { label: 'Документы', icon: '📄' },
  other: { label: 'Другие программы', icon: '💻' },
};

const FRIENDLY_APPS = {
  chrome: 'Google Chrome',
  msedge: 'Microsoft Edge',
  firefox: 'Firefox',
  yandex: 'Яндекс Браузер',
  telegram: 'Telegram',
  zoom: 'Zoom',
  winword: 'Word',
  excel: 'Excel',
  powerpnt: 'PowerPoint',
  explorer: 'Проводник',
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  cursor: 'Cursor',
};

const RULE_FIELD_LABELS = {
  chrome_profile: 'Профиль Chrome',
  title: 'Чат / документ',
  domain: 'Сайт',
  app: 'Программа',
};

const SWATCH_COLORS = ['#4f46e5', '#059669', '#0284c7', '#d97706', '#db2777', '#7c3aed', '#64748b'];

const TAB_TITLES = {
  overview: ['Сводка', 'Сколько времени ушло на каждый проект и задачу'],
  inbox: ['Разобрать время', 'Нажмите на проект, чтобы разнести накопленные записи'],
  projects: ['Мои проекты', 'Создайте проекты и укажите, что к ним относится автоматически'],
  chrome: ['Профили Chrome', 'Привяжите каждый профиль браузера к своему проекту'],
  help: ['Справка и поддержка', 'Краткая инструкция по функциям и контакты для обратной связи'],
};

let state = {
  projects: [],
  rules: [],
  report: null,
  status: null,
  reassignTarget: null,
  bannerDismissed: localStorage.getItem('chromeBannerDismissed') === '1',
};

function friendlyApp(name) {
  if (!name) return '';
  return FRIENDLY_APPS[name.toLowerCase()] || name;
}

function formatDuration(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h} ч ${m} мин`;
  if (m > 0) return `${m} мин`;
  if (s > 0) return `${s} сек`;
  return '0 мин';
}

function formatTime(ms) {
  return new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function toIsoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.remove('show'), 2500);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Ошибка запроса' }));
    throw new Error(err.error || 'Ошибка запроса');
  }
  return res.json();
}

// Date presets
function setPreset(preset) {
  const now = new Date();
  let from = new Date(now);
  let to = new Date(now);

  if (preset === 'yesterday') {
    from.setDate(now.getDate() - 1);
    to.setDate(now.getDate() - 1);
  } else if (preset === 'week') {
    from.setDate(now.getDate() - 6);
  } else if (preset === 'month') {
    from = new Date(now.getFullYear(), now.getMonth(), 1);
  }

  document.getElementById('dateFrom').value = toIsoDate(from);
  document.getElementById('dateTo').value = toIsoDate(to);

  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.preset === preset);
  });

  loadReport();
}

// Loaders
async function loadStatus() {
  try {
    const data = await api('/api/status');
    state.status = data;
    state.projects = data.projects || [];
    renderLiveSidebar();
    renderActiveProjectSelect();
    renderChromeProfiles();
    updateOnboardingBanner();
  } catch {
    document.getElementById('liveActivity').textContent = 'Трекер не запущен';
  }
}

async function loadProjectsAndRules() {
  const [projects, rules] = await Promise.all([api('/api/projects'), api('/api/rules')]);
  state.projects = projects;
  state.rules = rules;
  renderActiveProjectSelect();
  renderProjectsCards();
  renderChromeProfiles();
}

async function loadReport() {
  const from = document.getElementById('dateFrom').value;
  const to = document.getElementById('dateTo').value;
  state.report = await api(`/api/report?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  renderOverview();
  renderInbox();
}

function updateOnboardingBanner() {
  const banner = document.getElementById('chromeBanner');
  const hasProfiles = (state.status?.knownChromeProfiles || []).length > 0;
  banner.style.display = !hasProfiles && !state.bannerDismissed ? 'flex' : 'none';
}

// Renderers
function renderLiveSidebar() {
  const s = state.status;
  if (!s) return;

  const dot = document.getElementById('statusDot');
  const badgeText = document.getElementById('statusBadgeText');
  const label = document.getElementById('liveStateLabel');
  const text = document.getElementById('liveActivity');
  const pauseBtn = document.getElementById('pauseBtn');

  dot.classList.remove('paused', 'idle');
  badgeText.classList.remove('paused');

  if (s.isPaused) {
    dot.classList.add('paused');
    badgeText.classList.add('paused');
    badgeText.textContent = 'На паузе';
    label.textContent = 'Запись приостановлена';
    text.textContent = 'Нажмите «Продолжить», чтобы снова считать время';
    pauseBtn.textContent = '▶ Продолжить запись';
    return;
  }

  badgeText.textContent = 'Запись идёт';
  pauseBtn.textContent = '⏸ Поставить на паузу';

  const c = s.current || {};
  if (c.is_idle) {
    dot.classList.add('idle');
    label.textContent = 'Перерыв / нет активности';
    text.textContent = `Бездействует ${formatDuration(c.idle_sec)}`;
    return;
  }

  label.textContent = c.is_call ? 'Идёт созвон' : 'Сейчас записывается';
  const parts = [];
  if (c.chrome_profile) parts.push(`Chrome (${c.chrome_profile})`);
  else if (c.app_name) parts.push(friendlyApp(c.app_name));

  if (c.domain) parts.push(c.domain);
  else if (c.window_title) parts.push(c.window_title);

  text.textContent = parts.length ? parts.join(' — ') : 'Переключитесь в рабочее окно...';

  if (s.extensionPath) {
    document.getElementById('extensionPathCode').textContent = s.extensionPath;
  }
}

function renderActiveProjectSelect() {
  const sel = document.getElementById('activeProjectSelect');
  const activeId = state.status?.activeProjectId ? String(state.status.activeProjectId) : '';
  const html =
    '<option value="">Определять автоматически</option>' +
    state.projects.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('');
  if (sel.innerHTML !== html) sel.innerHTML = html;
  sel.value = activeId;
}

function renderOverview() {
  const r = state.report;
  if (!r) return;

  document.getElementById('kpiTotal').textContent = formatDuration(r.summary.totalSec);
  document.getElementById('kpiAssigned').textContent = formatDuration(r.summary.assignedSec);
  document.getElementById('kpiUnassigned').textContent = formatDuration(r.summary.unassignedSec);
  document.getElementById('kpiCalls').textContent = formatDuration(r.summary.callSec);

  const badge = document.getElementById('inboxBadge');
  if (r.inbox.length > 0) {
    badge.textContent = r.inbox.length;
    badge.style.display = 'inline-block';
  } else {
    badge.style.display = 'none';
  }

  // Stacked visual bar
  const barEl = document.getElementById('stackedBar');
  const legendEl = document.getElementById('stackedLegend');
  const segs = [];
  const legends = [];

  for (const p of r.byProject) {
    segs.push(
      `<div class="stacked-seg" style="width:${p.percent}%; background:${escapeHtml(
        p.color
      )}" title="${escapeHtml(p.name)}: ${formatDuration(p.totalSec)}"></div>`
    );
    legends.push(
      `<span class="legend-item"><span class="dot" style="background:${escapeHtml(
        p.color
      )}"></span>${escapeHtml(p.name)} — <b>${formatDuration(p.totalSec)}</b></span>`
    );
  }
  if (r.summary.unassignedSec > 0 && r.summary.totalSec > 0) {
    const pct = Math.round((r.summary.unassignedSec / r.summary.totalSec) * 1000) / 10;
    segs.push(
      `<div class="stacked-seg" style="width:${pct}%; background:#f59e0b" title="Ждёт разбора: ${formatDuration(
        r.summary.unassignedSec
      )}"></div>`
    );
    legends.push(
      `<span class="legend-item"><span class="dot" style="background:#f59e0b"></span>Ждёт разбора — <b>${formatDuration(
        r.summary.unassignedSec
      )}</b></span>`
    );
  }

  barEl.innerHTML = segs.join('');
  legendEl.innerHTML = legends.length
    ? legends.join('')
    : '<span class="hint">Поработайте несколько минут — здесь появится цветная шкала дня</span>';

  // Projects breakdown
  const projEl = document.getElementById('projectsReportList');
  const rows = r.byProject.map((p) => {
    const details = p.topItems
      .map(
        (item) => `
        <div class="detail-line">
          <span class="detail-name">${escapeHtml(item.label)}</span>
          <span>${formatDuration(item.duration_sec)}</span>
        </div>`
      )
      .join('');

    return `
      <div class="proj-row" onclick="this.classList.toggle('expanded')">
        <div class="proj-row-top">
          <div class="proj-title">
            <span class="dot" style="background:${escapeHtml(p.color)}"></span>
            <span>${escapeHtml(p.name)}</span>
          </div>
          <div class="proj-time">${formatDuration(p.totalSec)} <span class="proj-pct">${p.percent}%</span></div>
        </div>
        <div class="bar-bg"><div class="bar-fill" style="width:${p.percent}%; background:${escapeHtml(p.color)}"></div></div>
        <div class="proj-details">${details || '<span class="hint">Нет подробностей</span>'}</div>
      </div>
    `;
  });

  if (r.summary.unassignedSec > 0) {
    const pct = r.summary.totalSec > 0 ? Math.round((r.summary.unassignedSec / r.summary.totalSec) * 1000) / 10 : 0;
    rows.push(`
      <div class="proj-row" onclick="switchTab('inbox')" style="border-color:#fde68a; background:#fffbeb;">
        <div class="proj-row-top">
          <div class="proj-title">
            <span class="dot" style="background:#f59e0b"></span>
            <span>Ждёт разбора — нажмите, чтобы распределить</span>
          </div>
          <div class="proj-time">${formatDuration(r.summary.unassignedSec)} <span class="proj-pct">${pct}%</span></div>
        </div>
        <div class="bar-bg"><div class="bar-fill" style="width:${pct}%; background:#f59e0b"></div></div>
      </div>
    `);
  }

  projEl.innerHTML = rows.length
    ? rows.join('')
    : '<div class="empty">За выбранный период пока нет записей</div>';

  // Categories (expandable!)
  const catEl = document.getElementById('categoriesReportList');
  const cats = Object.entries(r.byCategory || {}).sort((a, b) => b[1] - a[1]);
  const catDetailsMap = r.byCategoryDetails || {};
  catEl.innerHTML = cats.length
    ? cats
        .map(([cat, sec]) => {
          const meta = CATEGORY_META[cat] || { label: cat, icon: '💻' };
          const items = catDetailsMap[cat] || [];
          const detailsHtml = items
            .map((it) => {
              const timeStr = `${formatTime(it.first_started_at)}–${formatTime(it.last_ended_at)}`;
              const projTag = it.project_name
                ? `<span style="color:${escapeHtml(it.project_color || '#6b7280')}; font-weight:600;">· ${escapeHtml(it.project_name)}</span>`
                : '';
              return `
                <div class="detail-line">
                  <span class="detail-name" title="${escapeHtml(it.label)}">
                    <span style="color:#9ca3af; font-size:11.5px;">${timeStr}</span> ${escapeHtml(it.label)} ${projTag}
                  </span>
                  <span style="white-space:nowrap; font-weight:600;">${formatDuration(it.duration_sec)}</span>
                </div>
              `;
            })
            .join('');

          return `
            <div class="cat-item" onclick="this.classList.toggle('expanded')">
              <div class="cat-item-top">
                <div class="cat-left"><span>${meta.icon}</span><span>${meta.label}</span></div>
                <b>${formatDuration(sec)}</b>
              </div>
              <div class="cat-details">${detailsHtml || '<span class="hint">Нет подробностей</span>'}</div>
            </div>
          `;
        })
        .join('')
    : '<div class="empty">Пока нет данных</div>';

  // Timeline
  const tlEl = document.getElementById('timelineList');
  if (!r.timeline.length) {
    tlEl.innerHTML = '<div class="empty">Хронология пока пуста</div>';
  } else {
    tlEl.innerHTML = r.timeline
      .slice()
      .reverse()
      .map((item, idx) => {
        const meta = CATEGORY_META[item.category] || { label: item.category, icon: '💻' };
        const desc = item.chrome_profile
          ? `Chrome (${item.chrome_profile}) · ${item.domain || item.window_title}`
          : `${friendlyApp(item.app_name)}${item.window_title ? ' · ' + item.window_title : ''}`;
        return `
          <div class="tl-item" data-tl-idx="${r.timeline.length - 1 - idx}">
            <span class="tl-time">${formatTime(item.started_at)} – ${formatTime(item.ended_at)}</span>
            <span class="tl-dur">${formatDuration(item.duration_sec)}</span>
            <span class="tl-proj">
              <span class="dot" style="background:${escapeHtml(item.project_color)}"></span>
              ${escapeHtml(item.project_id ? item.project_name : 'Ждёт разбора')}
            </span>
            <span class="tl-desc" title="${escapeHtml(desc)}">${meta.icon} ${escapeHtml(desc)}</span>
          </div>
        `;
      })
      .join('');

    tlEl.querySelectorAll('.tl-item').forEach((row) => {
      row.addEventListener('click', () => {
        openReassignModal(state.report.timeline[Number(row.dataset.tlIdx)]);
      });
    });
  }
}

function renderInbox() {
  const el = document.getElementById('inboxList');
  const inbox = state.report?.inbox || [];

  if (!inbox.length) {
    el.innerHTML =
      '<div class="empty">🎉 Всё разобрано! За этот период не осталось нераспределённого времени.</div>';
    return;
  }

  el.innerHTML = inbox
    .map((group, idx) => {
      const meta = CATEGORY_META[group.category] || { label: group.category, icon: '💻' };
      const title = group.chrome_profile
        ? `Профиль Chrome: ${group.chrome_profile}`
        : group.window_title || group.domain || friendlyApp(group.app_name);

      const projBtns = state.projects
        .map(
          (p) => `
          <button class="proj-pick-btn" data-group-idx="${idx}" data-proj-id="${p.id}">
            <span class="dot" style="background:${escapeHtml(p.color)}"></span>
            ${escapeHtml(p.name)}
          </button>
        `
        )
        .join('');

      return `
        <div class="inbox-card">
          <div class="inbox-top">
            <div>
              <div class="inbox-name">${escapeHtml(title)}</div>
              <div class="inbox-meta">
                <span class="tag tag-${group.category}">${meta.icon} ${meta.label}</span>
                <span>${escapeHtml(friendlyApp(group.app_name))}</span>
                ${group.domain ? `<span>· ${escapeHtml(group.domain)}</span>` : ''}
                <span>· ${formatTime(group.first_started_at)} – ${formatTime(group.last_ended_at)}</span>
              </div>
            </div>
            <div class="inbox-time">${formatDuration(group.duration_sec)}</div>
          </div>
          <div class="pill-buttons">
            ${projBtns}
            <button class="btn btn-soft btn-sm" data-split-idx="${idx}" title="Разделить это время между несколькими проектами">
              ✂️ Разделить
            </button>
            <button class="btn btn-danger-soft btn-sm" data-ignore-idx="${idx}" style="margin-left:auto">
              Скрыть
            </button>
          </div>
        </div>
      `;
    })
    .join('');

  el.querySelectorAll('.proj-pick-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const group = state.report.inbox[Number(btn.dataset.groupIdx)];
      const projectId = Number(btn.dataset.projId);
      const rememberRule = document.getElementById('rememberRuleToggle').checked;

      const payload = { sessionIds: group.session_ids, projectId };
      if (rememberRule && group.suggested_rule_field && group.suggested_rule_value) {
        payload.createRule = {
          matchField: group.suggested_rule_field,
          matchValue: group.suggested_rule_value,
        };
      }
      await api('/api/sessions/assign', { method: 'POST', body: JSON.stringify(payload) });
      showToast(rememberRule ? 'Готово! Выбор запомнен на будущее' : 'Время перенесено в проект');
      await Promise.all([loadReport(), loadProjectsAndRules()]);
    });
  });

  el.querySelectorAll('[data-split-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const group = state.report.inbox[Number(btn.dataset.splitIdx)];
      openSplitModal(group);
    });
  });

  el.querySelectorAll('[data-ignore-idx]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const group = state.report.inbox[Number(btn.dataset.ignoreIdx)];
      await api('/api/sessions/assign', {
        method: 'POST',
        body: JSON.stringify({ sessionIds: group.session_ids, isIgnored: true }),
      });
      showToast('Скрыто из отчёта');
      await loadReport();
    });
  });
}

function renderProjectsCards() {
  const el = document.getElementById('projectsCardsGrid');
  if (!state.projects.length) {
    el.innerHTML = '<div class="empty">Создайте свой первый проект выше</div>';
    return;
  }

  el.innerHTML = state.projects
    .map((p) => {
      const projRules = state.rules.filter((r) => r.project_id === p.id);
      const rulesHtml = projRules.length
        ? projRules
            .map(
              (r) => `
              <div class="rule-chip">
                <span><b>${RULE_FIELD_LABELS[r.match_field] || r.match_field}:</b> ${escapeHtml(
                  r.match_value
                )}</span>
                <button class="rule-del" title="Удалить привязку" onclick="deleteRule(${r.id})">✕</button>
              </div>
            `
            )
            .join('')
        : '<div class="hint" style="font-size:12.5px;">Пока без авто-привязок (можно относить время вручную или привязать профиль/чат)</div>';

      return `
        <div class="project-card">
          <div class="project-card-head">
            <div class="project-card-name">
              <span class="dot" style="background:${escapeHtml(p.color)}; width:12px; height:12px;"></span>
              <span>${escapeHtml(p.name)}</span>
            </div>
            <div style="display:flex; gap:4px;">
              <button class="btn btn-ghost btn-sm" onclick="openEditProjectModal(${p.id})">✏️ Изменить</button>
              <button class="btn btn-ghost btn-sm" onclick="deleteProject(${p.id})">Удалить</button>
            </div>
          </div>
          <div class="project-rules-list">${rulesHtml}</div>
          <button class="btn btn-soft btn-sm" style="margin-top:auto" onclick="openRuleModal(${p.id}, '${escapeHtml(
            p.name
          ).replace(/'/g, "\\'")}')">
            + Привязать профиль, чат или сайт
          </button>
        </div>
      `;
    })
    .join('');
}

function renderChromeProfiles() {
  const el = document.getElementById('chromeProfilesList');
  if (!el) return;
  const known = state.status?.knownChromeProfiles || [];
  const connected = new Set(state.status?.connectedChromeProfiles || []);

  if (!known.length) {
    el.innerHTML =
      '<div class="empty">Пока не подключён ни один профиль Chrome.<br/>Следуйте короткой инструкции справа — это займёт 1 минуту.</div>';
    return;
  }

  el.innerHTML = known
    .map((profile) => {
      const existingRule = state.rules.find(
        (r) =>
          r.match_field === 'chrome_profile' &&
          r.match_value.toLowerCase() === profile.toLowerCase()
      );
      const isOnline = connected.has(profile);

      return `
        <div class="profile-map-row">
          <div>
            <div style="display:flex; align-items:center; gap:8px; font-weight:600;">
              <span class="dot" style="background:${isOnline ? '#059669' : '#9ca3af'}"></span>
              <span>${escapeHtml(profile)}</span>
            </div>
            <div class="hint" style="font-size:12px; margin-left:18px;">
              ${isOnline ? 'Подключён прямо сейчас' : 'Был активен ранее'}
            </div>
          </div>
          <select class="chrome-map-select" data-profile="${escapeHtml(profile)}">
            <option value="">— Выберите проект —</option>
            ${state.projects
              .map(
                (p) =>
                  `<option value="${p.id}" ${
                    existingRule && existingRule.project_id === p.id ? 'selected' : ''
                  }>${escapeHtml(p.name)}</option>`
              )
              .join('')}
          </select>
        </div>
      `;
    })
    .join('');

  el.querySelectorAll('.chrome-map-select').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const profile = sel.dataset.profile;
      const projectId = Number(sel.value);
      if (!projectId) return;
      await api('/api/rules', {
        method: 'POST',
        body: JSON.stringify({
          project_id: projectId,
          match_field: 'chrome_profile',
          match_value: profile,
          priority: 20,
          applyToExisting: true,
        }),
      });
      showToast(`Профиль «${profile}» привязан к проекту`);
      await Promise.all([loadProjectsAndRules(), loadReport()]);
    });
  });
}

// Modals
function openReassignModal(item) {
  state.reassignTarget = item;
  const modal = document.getElementById('reassignModal');
  document.getElementById('reassignModalDesc').textContent = `${formatTime(item.started_at)} – ${formatTime(
    item.ended_at
  )} (${formatDuration(item.duration_sec)}) · ${friendlyApp(item.app_name)} ${
    item.window_title ? '· ' + item.window_title : ''
  }`;

  const btns = document.getElementById('reassignProjectButtons');
  btns.innerHTML = state.projects
    .map(
      (p) => `
      <button class="proj-pick-btn" data-modal-proj="${p.id}">
        <span class="dot" style="background:${escapeHtml(p.color)}"></span>
        ${escapeHtml(p.name)}
      </button>
    `
    )
    .join('');

  btns.querySelectorAll('[data-modal-proj]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api('/api/sessions/assign', {
        method: 'POST',
        body: JSON.stringify({
          sessionIds: item.session_ids,
          projectId: Number(btn.dataset.modalProj),
        }),
      });
      modal.style.display = 'none';
      showToast('Перенесено в проект');
      await loadReport();
    });
  });

  modal.style.display = 'flex';
}

window.openRuleModal = (projectId, projectName) => {
  document.getElementById('modalRuleProjectId').value = projectId;
  document.getElementById('ruleModalTitle').textContent = `Авто-привязка для «${projectName}»`;
  document.getElementById('modalRuleValue').value = '';
  document.getElementById('ruleModal').style.display = 'flex';
  document.getElementById('modalRuleValue').focus();
};

window.openEditProjectModal = (projectId) => {
  const proj = state.projects.find((p) => p.id === projectId);
  if (!proj) return;
  document.getElementById('editProjectId').value = proj.id;
  document.getElementById('editProjectName').value = proj.name;
  document.getElementById('editProjectColor').value = proj.color;

  const wrap = document.getElementById('editColorSwatches');
  wrap.innerHTML = SWATCH_COLORS.map(
    (c) =>
      `<button type="button" class="swatch ${
        c.toLowerCase() === proj.color.toLowerCase() ? 'selected' : ''
      }" style="background:${c}" data-color="${c}"></button>`
  ).join('');
  wrap.querySelectorAll('.swatch').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('editProjectColor').value = btn.dataset.color;
      wrap.querySelectorAll('.swatch').forEach((s) => s.classList.remove('selected'));
      btn.classList.add('selected');
    });
  });

  document.getElementById('editProjectModal').style.display = 'flex';
  document.getElementById('editProjectName').focus();
};

function openSplitModal(group) {
  state.splitTarget = group;
  const totalMin = Math.max(1, Math.round(group.duration_sec / 60));
  const title = group.chrome_profile
    ? `Профиль Chrome: ${group.chrome_profile}`
    : group.window_title || group.domain || friendlyApp(group.app_name);

  document.getElementById('splitModalDesc').textContent = `${title} · Всего: ${formatDuration(
    group.duration_sec
  )} (${totalMin} мин)`;

  const list = document.getElementById('splitRowsList');
  list.innerHTML = state.projects
    .map(
      (p) => `
      <div class="split-row">
        <div class="split-row-name">
          <span class="dot" style="background:${escapeHtml(p.color)}"></span>
          <span>${escapeHtml(p.name)}</span>
        </div>
        <div class="split-row-controls">
          <input type="number" min="0" max="${totalMin}" step="1" value="0" class="split-min-input" data-split-proj="${p.id}" />
          <span class="hint">мин</span>
          <button type="button" class="btn btn-soft btn-sm" data-split-fill="${p.id}" title="Отдать всё оставшееся время">Всё</button>
        </div>
      </div>
    `
    )
    .join('');

  const updateSummary = () => {
    const inputs = Array.from(list.querySelectorAll('.split-min-input'));
    const used = inputs.reduce((acc, inp) => acc + Math.max(0, Number(inp.value || 0)), 0);
    const rem = totalMin - used;
    const sumEl = document.getElementById('splitSummary');
    const saveBtn = document.getElementById('splitSaveBtn');

    sumEl.classList.remove('ok', 'over');
    if (rem < 0) {
      sumEl.classList.add('over');
      sumEl.innerHTML = `<span>Превышение на ${Math.abs(rem)} мин</span><span>Всего ${totalMin} мин</span>`;
      saveBtn.disabled = true;
    } else if (rem === 0) {
      sumEl.classList.add('ok');
      sumEl.innerHTML = `<span>Всё время распределено ✓</span><span>${used} / ${totalMin} мин</span>`;
      saveBtn.disabled = false;
    } else {
      sumEl.innerHTML = `<span>Останется неразобранным: ${rem} мин</span><span>${used} / ${totalMin} мин</span>`;
      saveBtn.disabled = used === 0;
    }
  };

  list.querySelectorAll('.split-min-input').forEach((inp) => {
    inp.addEventListener('input', updateSummary);
  });

  list.querySelectorAll('[data-split-fill]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.splitFill;
      const inputs = Array.from(list.querySelectorAll('.split-min-input'));
      const otherUsed = inputs
        .filter((i) => i.dataset.splitProj !== targetId)
        .reduce((acc, i) => acc + Math.max(0, Number(i.value || 0)), 0);
      const targetInput = list.querySelector(`.split-min-input[data-split-proj="${targetId}"]`);
      if (targetInput) {
        targetInput.value = Math.max(0, totalMin - otherUsed);
        updateSummary();
      }
    });
  });

  updateSummary();
  document.getElementById('splitModal').style.display = 'flex';
}

window.deleteProject = async (id) => {
  if (!confirm('Удалить этот проект? Записанное время не пропадёт — оно вернётся в «Разобрать время».')) return;
  await api(`/api/projects/${id}`, { method: 'DELETE' });
  showToast('Проект удалён');
  await Promise.all([loadProjectsAndRules(), loadReport()]);
};

window.deleteRule = async (id) => {
  await api(`/api/rules/${id}`, { method: 'DELETE' });
  showToast('Привязка удалена');
  await loadProjectsAndRules();
};

function switchTab(tabName) {
  document.querySelectorAll('.nav-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
  const [title, sub] = TAB_TITLES[tabName] || ['Трекер', ''];
  document.getElementById('pageTitle').textContent = title;
  document.getElementById('pageSubtitle').textContent = sub;
}
window.switchTab = switchTab;

// Color swatches init
(function initSwatches() {
  const wrap = document.getElementById('colorSwatches');
  const colorInput = document.getElementById('newProjectColor');
  wrap.innerHTML = SWATCH_COLORS.map(
    (c, i) => `<button type="button" class="swatch ${i === 0 ? 'selected' : ''}" style="background:${c}" data-color="${c}"></button>`
  ).join('');
  wrap.querySelectorAll('.swatch').forEach((btn) => {
    btn.addEventListener('click', () => {
      colorInput.value = btn.dataset.color;
      wrap.querySelectorAll('.swatch').forEach((s) => s.classList.remove('selected'));
      btn.classList.add('selected');
    });
  });
})();

// Wiring
document.querySelectorAll('.nav-item').forEach((b) => {
  b.addEventListener('click', () => switchTab(b.dataset.tab));
});

document.getElementById('kpiUnassignedCard').addEventListener('click', () => switchTab('inbox'));

document.querySelectorAll('.seg-btn').forEach((b) => {
  b.addEventListener('click', () => setPreset(b.dataset.preset));
});

document.getElementById('dateFrom').addEventListener('change', () => {
  document.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
  loadReport();
});
document.getElementById('dateTo').addEventListener('change', () => {
  document.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
  loadReport();
});

document.getElementById('exportCsvBtn').addEventListener('click', () => {
  const from = document.getElementById('dateFrom').value;
  const to = document.getElementById('dateTo').value;
  window.location.href = `/api/export.csv?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
});

document.getElementById('pauseBtn').addEventListener('click', async () => {
  await api('/api/toggle-pause', { method: 'POST' });
  await loadStatus();
});

document.getElementById('activeProjectSelect').addEventListener('change', async (e) => {
  await api('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({ active_project_id: e.target.value }),
  });
  showToast(e.target.value ? 'Спорное время пишется в выбранный проект' : 'Включено авто-определение');
  await loadStatus();
});

document.getElementById('dismissBannerBtn').addEventListener('click', () => {
  state.bannerDismissed = true;
  localStorage.setItem('chromeBannerDismissed', '1');
  updateOnboardingBanner();
});

document.getElementById('copyPathBtn').addEventListener('click', async () => {
  const pathText = document.getElementById('extensionPathCode').textContent;
  await navigator.clipboard.writeText(pathText);
  showToast('Путь скопирован в буфер обмена');
});

document.getElementById('copyEmailBtn').addEventListener('click', async () => {
  await navigator.clipboard.writeText('getassist@yandex.ru');
  showToast('Почта getassist@yandex.ru скопирована');
});

document.getElementById('addProjectForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const nameEl = document.getElementById('newProjectName');
  const colorEl = document.getElementById('newProjectColor');
  try {
    await api('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name: nameEl.value, color: colorEl.value }),
    });
    nameEl.value = '';
    showToast('Проект создан');
    await Promise.all([loadProjectsAndRules(), loadReport()]);
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('modalRuleForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const projectId = Number(document.getElementById('modalRuleProjectId').value);
  const matchField = document.getElementById('modalRuleField').value;
  const matchValue = document.getElementById('modalRuleValue').value;
  const res = await api('/api/rules', {
    method: 'POST',
    body: JSON.stringify({
      project_id: projectId,
      match_field: matchField,
      match_value: matchValue,
      priority: matchField === 'chrome_profile' ? 20 : 10,
      applyToExisting: true,
    }),
  });
  document.getElementById('ruleModal').style.display = 'none';
  showToast(
    res.appliedCount > 0
      ? `Привязка сохранена (разнесено записей: ${res.appliedCount})`
      : 'Привязка сохранена'
  );
  await Promise.all([loadProjectsAndRules(), loadReport()]);
});

document.getElementById('ruleModalCancel').addEventListener('click', () => {
  document.getElementById('ruleModal').style.display = 'none';
});

document.getElementById('editProjectCancel').addEventListener('click', () => {
  document.getElementById('editProjectModal').style.display = 'none';
});

document.getElementById('splitCancelBtn').addEventListener('click', () => {
  document.getElementById('splitModal').style.display = 'none';
});

document.getElementById('splitSaveBtn').addEventListener('click', async () => {
  const group = state.splitTarget;
  if (!group) return;
  const totalMin = Math.max(1, Math.round(group.duration_sec / 60));
  const inputs = Array.from(document.querySelectorAll('#splitRowsList .split-min-input'));
  const raw = inputs
    .map((i) => ({
      projectId: Number(i.dataset.splitProj),
      mins: Math.max(0, Number(i.value || 0)),
    }))
    .filter((x) => x.mins > 0);

  if (!raw.length) return;

  // Convert minutes proportionally to exact seconds so total matches cleanly
  const sumMin = raw.reduce((acc, x) => acc + x.mins, 0);
  const allocations = raw.map((x, idx) => {
    if (sumMin === totalMin && idx === raw.length - 1) {
      const prevSec = raw
        .slice(0, -1)
        .reduce((acc, p) => acc + Math.round((p.mins / totalMin) * group.duration_sec), 0);
      return { projectId: x.projectId, durationSec: Math.max(1, group.duration_sec - prevSec) };
    }
    return { projectId: x.projectId, durationSec: Math.round(x.mins * 60) };
  });

  await api('/api/sessions/split', {
    method: 'POST',
    body: JSON.stringify({ sessionIds: group.session_ids, allocations }),
  });

  document.getElementById('splitModal').style.display = 'none';
  showToast('Время разделено по проектам!');
  await loadReport();
});

document.getElementById('editProjectForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = Number(document.getElementById('editProjectId').value);
  const name = document.getElementById('editProjectName').value.trim();
  const color = document.getElementById('editProjectColor').value;
  if (!name) return;
  try {
    await api(`/api/projects/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ name, color, is_billable: 1 }),
    });
    document.getElementById('editProjectModal').style.display = 'none';
    showToast('Проект обновлён');
    await Promise.all([loadProjectsAndRules(), loadReport()]);
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('reassignCancelBtn').addEventListener('click', () => {
  document.getElementById('reassignModal').style.display = 'none';
});
document.getElementById('reassignIgnoreBtn').addEventListener('click', async () => {
  if (!state.reassignTarget) return;
  await api('/api/sessions/assign', {
    method: 'POST',
    body: JSON.stringify({ sessionIds: state.reassignTarget.session_ids, isIgnored: true }),
  });
  document.getElementById('reassignModal').style.display = 'none';
  showToast('Скрыто из отчёта');
  await loadReport();
});

// Init
(async function init() {
  await loadProjectsAndRules();
  setPreset('today');
  await loadStatus();

  setInterval(loadStatus, 3000);
  setInterval(loadReport, 15000);
})();
