(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const EFFORT_LABELS = {
    none: 'None',
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    xhigh: 'Extra high',
    max: 'Max',
    ultra: 'Ultra',
    persistent: 'Persistent',
  };

  const PERMISSION_META = {
    ask: {
      label: '编辑前询问',
      short: '写入和运行命令前先询问',
      description: 'Taoix 每次写入文件或运行命令前，都会先征求你的同意。',
    },
    auto: {
      label: '完全访问',
      short: '自动执行命令和编辑',
      description: '写入文件和运行命令会立即执行，适合在受信任的工作区中使用。',
    },
    readonly: {
      label: '只读',
      short: '只读取和分析，不修改文件',
      description: 'Taoix 只能浏览、搜索和读取文件，不会写入文件或运行命令。',
    },
  };

  const LS = {
    sidebar: 'taoix.sidebarCollapsed',
    workbenchOpen: 'taoix.workbenchOpen',
    workbenchTab: 'taoix.workbenchTab',
    activeThread: 'taoix.activeThreadId',
    draftProject: 'taoix.draftProject',
    drafts: 'taoix.drafts',
    projectsExpanded: 'taoix.projectsExpanded',
    fetchedModels: 'taoix.fetchedModels',
  };

  const state = {
    settings: null,
    threads: [],
    modelSuggestions: [],
    fetchedModels: [],
    activeId: null,
    thread: null,
    draftProjectPath: null,
    drafts: {},
    attachments: [],
    projectsExpanded: new Set(),
    openActivities: new Set(),
    openReasoning: new Set(),
    openChanges: new Set(),
    approvals: new Map(),
    queue: new Map(),
    sidebarCollapsed: false,
    workbenchOpen: false,
    workbenchTab: 'changes',
    workspace: { threadId: null, loading: false, loaded: false, files: [], cwd: '', error: null },
    previewFile: null,
    gitInfo: null,
    settingsOpen: false,
    settingsTab: 'general',
    settingsDraft: null,
    welcome: null,
    palette: null,
    popover: null,
    scrollTimer: null,
    draftSaveTimer: null,
    messagesQueued: false,
    lastThreadId: null,
  };

  // --------------------------------------------------------------- utilities

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function icon(name, cls = '') {
    return `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  }

  function taoixMark() {
    return `<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 2.8c.75 8.1 4.3 11.65 12.4 12.4-8.1.75-11.65 4.3-12.4 12.4-.75-8.1-4.3-11.65-12.4-12.4C11.7 14.45 15.25 10.9 16 2.8Z" fill="url(#brandGrad)"/><path d="M24.5 20.2c.28 3.05 1.65 4.42 4.7 4.7-3.05.28-4.42 1.65-4.7 4.7-.28-3.05-1.65-4.42-4.7-4.7 3.05-.28 4.42-1.65 4.7-4.7Z" fill="#b5c8ff" opacity=".82"/></svg>`;
  }

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* localStorage full or unavailable */
    }
  }

  function basename(filePath) {
    if (!filePath) return '';
    const parts = String(filePath).split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || filePath;
  }

  function compactPath(filePath, max = 46) {
    if (!filePath) return '';
    if (filePath.length <= max) return filePath;
    const parts = filePath.split(/[\\/]/);
    if (parts.length <= 2) return `…${filePath.slice(-max + 1)}`;
    return `…${filePath.slice(-(max - 1))}`;
  }

  function truncate(text, length = 76) {
    const value = String(text ?? '').replace(/\s+/g, ' ').trim();
    return value.length > length ? `${value.slice(0, length - 1)}…` : value;
  }

  function relativeTime(timestamp) {
    if (!timestamp) return '';
    const diff = Date.now() - timestamp;
    if (diff < 60_000) return '刚刚';
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
    if (diff < 172_800_000) return '昨天';
    return new Date(timestamp).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
  }

  function toast(message, kind = '') {
    const root = $('#toast-root');
    if (!root) return;
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = message;
    root.appendChild(el);
    setTimeout(() => el.classList.add('hide'), 2400);
    setTimeout(() => el.remove(), 2750);
  }

  function isAbortError(error) {
    return error?.name === 'AbortError' || /abort/i.test(String(error?.message || ''));
  }

  function isLocalUrl(baseUrl) {
    return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(
      String(baseUrl || '').trim()
    );
  }

  function effectiveModel() {
    return state.thread?.model || state.settings?.api?.model || 'gpt-6.2-sol';
  }

  function effectiveEffort() {
    return state.thread?.reasoningEffort ?? state.settings?.api?.reasoningEffort ?? 'medium';
  }

  function effectivePermission() {
    return state.thread?.permission || state.settings?.defaultPermission || 'ask';
  }

  function effectiveProjectPath() {
    return state.thread ? state.thread.projectPath : state.draftProjectPath;
  }

  function isRunning(thread = state.thread) {
    return Boolean(thread && thread.status === 'running');
  }

  function draftKey() {
    return state.activeId || '__new__';
  }

  // ------------------------------------------------------------ persistence

  async function saveSettings(patch) {
    const next = await window.taoix.saveSettings(patch);
    if (next) {
      state.settings = next;
      applyTheme();
      renderComposerLabels();
      renderAccount();
    }
    return next;
  }

  let modelRefreshInFlight = false;

  async function refreshAvailableModelsSilently() {
    if (modelRefreshInFlight || !state.settings?.api) return;
    const api = state.settings.api;
    if (!api.apiKey && !isLocalUrl(api.baseUrl)) return;
    modelRefreshInFlight = true;
    try {
      const result = await window.taoix.fetchModels({
        baseUrl: api.baseUrl,
        wireApi: api.wireApi,
        apiKey: api.apiKey,
        model: api.model,
      });
      if (result.ok && Array.isArray(result.models)) {
        const list = result.models;
        const changed = JSON.stringify(list) !== JSON.stringify(state.fetchedModels);
        state.fetchedModels = list;
        if (changed) {
          state.settings = await window.taoix.saveSettings({ availableModels: list });
          renderComposerLabels();
        }
        if (state.settingsOpen && state.settingsDraft) {
          state.settingsDraft.fetchedModels = list;
        }
      }
    } catch {
      /* background discovery must never disturb the user */
    } finally {
      modelRefreshInFlight = false;
    }
  }

  function saveDraftsSoon() {
    if (state.draftSaveTimer) clearTimeout(state.draftSaveTimer);
    state.draftSaveTimer = setTimeout(() => {
      saveJson(LS.drafts, state.drafts);
      state.draftSaveTimer = null;
    }, 220);
  }

  function persistExpandedProjects() {
    saveJson(LS.projectsExpanded, Array.from(state.projectsExpanded));
  }

  function rememberActiveThread() {
    if (state.activeId) localStorage.setItem(LS.activeThread, state.activeId);
    else localStorage.removeItem(LS.activeThread);
  }

  async function rememberDraftProject(path) {
    state.draftProjectPath = path || null;
    if (state.draftProjectPath) localStorage.setItem(LS.draftProject, state.draftProjectPath);
    else localStorage.removeItem(LS.draftProject);
  }

  // ---------------------------------------------------------------- theming

  function applyTheme() {
    if (!state.settings) return;
    let theme = state.settings.theme || 'dark';
    if (theme === 'system') {
      theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    document.documentElement.dataset.theme = theme;
  }

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (state.settings?.theme === 'system') applyTheme();
  });

  // --------------------------------------------------------------- summaries

  function summarize(thread) {
    const messages = thread.messages || [];
    const assistant = [...messages].reverse().find((m) => m.role === 'assistant' && m.content?.trim());
    const user = [...messages].reverse().find((m) => m.role === 'user' && m.content?.trim());
    return {
      id: thread.id,
      title: thread.title || '新线程',
      createdAt: thread.createdAt || 0,
      updatedAt: thread.updatedAt || 0,
      projectPath: thread.projectPath || null,
      pinned: Boolean(thread.pinned),
      archived: Boolean(thread.archived),
      status: thread.status || 'idle',
      preview: String(assistant?.content || user?.content || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      model: thread.model || null,
      reasoningEffort: thread.reasoningEffort || null,
      permission: thread.permission || null,
      changedFiles: Array.isArray(thread.changedFiles) ? thread.changedFiles.length : 0,
      messageCount: messages.length,
    };
  }

  function upsertSummaryFromThread(thread) {
    if (!thread) return;
    const summary = summarize(thread);
    const index = state.threads.findIndex((item) => item.id === summary.id);
    if (index >= 0) state.threads[index] = summary;
    else state.threads.push(summary);
    state.threads.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
  }

  // ------------------------------------------------------------------ chrome

  function toggleSidebar(forceCollapsed) {
    state.sidebarCollapsed = typeof forceCollapsed === 'boolean'
      ? forceCollapsed
      : !state.sidebarCollapsed;
    localStorage.setItem(LS.sidebar, state.sidebarCollapsed ? '1' : '0');
    applySidebarState();
  }

  function applySidebarState() {
    const app = $('#app');
    if (!app) return;
    app.classList.toggle('sidebar-collapsed', state.sidebarCollapsed);
    const showBtn = $('#sidebar-show-btn');
    if (showBtn) showBtn.classList.toggle('hidden', !state.sidebarCollapsed);
  }

  function renderSidebar() {
    const root = $('#sidebar-scroll');
    if (!root) return;
    const threads = state.threads.filter((thread) => !thread.archived);
    const pinned = threads.filter((thread) => thread.pinned);
    const rest = threads.filter((thread) => !thread.pinned);
    const projects = new Map();
    const projectless = [];
    for (const thread of rest) {
      if (thread.projectPath) {
        if (!projects.has(thread.projectPath)) projects.set(thread.projectPath, []);
        projects.get(thread.projectPath).push(thread);
      } else {
        projectless.push(thread);
      }
    }
    const projectOrder = [...projects.entries()].sort((a, b) => {
      const latestA = Math.max(...a[1].map((thread) => thread.updatedAt || 0));
      const latestB = Math.max(...b[1].map((thread) => thread.updatedAt || 0));
      return latestB - latestA;
    });

    if (!threads.length) {
      root.innerHTML = `
        <div class="sidebar-empty">
          <strong>还没有线程</strong><br />
          点击上方“新线程”，或者打开一个项目文件夹开始。
          <button class="sidebar-empty-cta" data-action="choose-folder">
            ${icon('folder-plus')} 打开项目文件夹
          </button>
        </div>`;
      return;
    }

    let html = '';
    if (pinned.length) {
      html += `<section class="sidebar-section">
        <div class="section-header"><span class="section-label">已置顶</span></div>
        ${pinned.map(renderSidebarThread).join('')}
      </section>`;
    }

    if (projectOrder.length) {
      html += `<section class="sidebar-section">
        <div class="section-header">
          <span class="section-label">项目</span>
          <button class="section-add" data-action="add-project" title="打开项目文件夹">${icon('plus')}</button>
        </div>`;
      for (const [projectPath, projectThreads] of projectOrder) {
        const expanded = state.projectsExpanded.has(projectPath);
        html += `<div class="project-block ${expanded ? 'expanded' : ''}" data-project-path="${escapeHtml(projectPath)}">
          <div class="project-row" role="button" tabindex="0" data-project-toggle="${escapeHtml(projectPath)}" title="${escapeHtml(projectPath)}">
            ${icon('chevron-right', 'project-chevron')}
            ${icon('folder', 'project-icon')}
            <span class="project-name">${escapeHtml(basename(projectPath))}</span>
            <span class="project-count">${projectThreads.length}</span>
            <button class="project-add" data-project-add="${escapeHtml(projectPath)}" title="在这个项目中新建线程">${icon('plus')}</button>
          </div>
          ${expanded ? `<div class="project-threads">${projectThreads.map(renderSidebarThread).join('')}</div>` : ''}
        </div>`;
      }
      html += '</section>';
    }

    if (projectless.length) {
      html += `<section class="sidebar-section">
        <div class="section-header"><span class="section-label">线程</span></div>
        ${projectless.map(renderSidebarThread).join('')}
      </section>`;
    }
    root.innerHTML = html;
  }

  function renderSidebarThread(thread) {
    const active = thread.id === state.activeId;
    return `<div class="thread-row ${active ? 'active' : ''}" role="button" tabindex="0"
        data-thread-id="${escapeHtml(thread.id)}" title="${escapeHtml(thread.preview || thread.title)}">
      ${thread.status === 'running' ? '<span class="thread-spinner"></span>' : ''}
      <span class="thread-title">${escapeHtml(thread.title || '新线程')}</span>
      <button class="thread-more" data-thread-menu="${escapeHtml(thread.id)}" title="线程菜单">${icon('more')}</button>
    </div>`;
  }

  function renderHeader() {
    const thread = state.thread;
    const projectPath = effectiveProjectPath();
    const title = thread?.title || '新线程';
    const titleEl = $('#topbar-title');
    const subEl = $('#topbar-sub');
    if (titleEl) {
      titleEl.textContent = title;
      titleEl.title = title;
    }
    if (subEl) {
      let sub = projectPath ? compactPath(projectPath, 56) : '本地工作区';
      if (isRunning(thread)) sub = `正在处理 · ${sub}`;
      subEl.textContent = sub;
      subEl.title = projectPath || '未选择项目，Taoix 会使用主目录作为工作区';
    }
    const branch = $('#branch-chip');
    if (branch) {
      if (state.gitInfo?.isRepo) {
        branch.classList.remove('hidden');
        branch.innerHTML = `${icon('git')}<span>${escapeHtml(state.gitInfo.branch)}</span>${
          state.gitInfo.dirty ? '<span class="dirty-dot"></span>' : ''
        }`;
        branch.title = `${state.gitInfo.branch}${state.gitInfo.dirty ? ` · ${state.gitInfo.dirty} 项未提交更改` : ' · 工作区干净'}`;
      } else {
        branch.classList.add('hidden');
      }
    }
    applySidebarState();
    const wb = $('#workbench-toggle');
    if (wb) wb.classList.toggle('active', state.workbenchOpen);
  }

  function renderAccount() {
    const status = $('#account-status');
    if (!status || !state.settings) return;
    const api = state.settings.api;
    if (api.apiKey) {
      status.textContent = `已连接 · ${api.model}`;
      status.className = 'account-status ok';
    } else if (isLocalUrl(api.baseUrl)) {
      status.textContent = `本地端点 · ${api.model}`;
      status.className = 'account-status ok';
    } else {
      status.textContent = '未配置 API Key';
      status.className = 'account-status warn';
    }
  }

  function renderComposerLabels() {
    if (!state.settings) return;
    const projectPath = effectiveProjectPath();
    const projectLabel = $('#project-chip-label');
    if (projectLabel) projectLabel.textContent = projectPath ? basename(projectPath) : '选择项目';
    const projectChip = $('#project-chip');
    if (projectChip) projectChip.title = projectPath || '选择工作区';

    const model = effectiveModel();
    const modelLabel = $('#model-chip-label');
    if (modelLabel) {
      modelLabel.textContent = model;
      modelLabel.title = model;
    }
    const effort = effectiveEffort();
    const effortLabel = $('#effort-chip-label');
    if (effortLabel) effortLabel.textContent = EFFORT_LABELS[effort] || effort || 'Medium';
    const permission = effectivePermission();
    const permissionLabel = $('#permission-chip-label');
    if (permissionLabel) permissionLabel.textContent = PERMISSION_META[permission]?.label || permission;

    renderQueue();
    updateSendButton();
  }

  function renderQueue() {
    const strip = $('#queue-strip');
    if (!strip) return;
    const queued = state.queue.get(state.activeId) || [];
    if (!queued.length) {
      strip.classList.add('hidden');
      strip.innerHTML = '';
      return;
    }
    strip.classList.remove('hidden');
    strip.innerHTML = `${icon('list')}<span>排队中</span>${queued
      .slice(0, 2)
      .map((item) => `<span class="queue-chip">${escapeHtml(truncate(item, 44))}</span>`)
      .join('')}${queued.length > 2 ? `<span>+${queued.length - 2}</span>` : ''}`;
  }

  function updateSendButton() {
    const btn = $('#send-btn');
    const input = $('#composer-input');
    if (!btn || !input) return;
    const running = isRunning();
    btn.classList.toggle('stop', running);
    btn.disabled = !running && !input.value.trim();
    btn.title = running ? '停止生成' : '发送 (Enter)';
    btn.setAttribute('aria-label', running ? '停止生成' : '发送');
    btn.innerHTML = icon(running ? 'stop' : 'arrow-up');
  }

  function renderChrome() {
    renderSidebar();
    renderHeader();
    renderComposerLabels();
    renderAccount();
  }

  function renderAll(options = {}) {
    applyTheme();
    renderChrome();
    renderThreadView({ forceBottom: options.forceBottom });
    renderWorkbench();
  }

  // --------------------------------------------------------------- markdown

  function inlineMarkdown(raw) {
    const codeSpans = [];
    let text = escapeHtml(raw);
    text = text.replace(/`([^`\n]+)`/g, (_match, code) => {
      const token = `\u0000${codeSpans.length}\u0000`;
      codeSpans.push(`<code>${code}</code>`);
      return token;
    });
    text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_match, label, url) => {
      return `<a href="${url}" data-external-url="${url}" target="_blank" rel="noreferrer">${label}</a>`;
    });
    text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    text = text.replace(/\n/g, '<br>');
    return text.replace(/\u0000(\d+)\u0000/g, (_match, index) => codeSpans[Number(index)]);
  }

  function codeBlockHtml(code, lang) {
    const language = (lang || 'text').replace(/[^a-zA-Z0-9_+#.-]/g, '').slice(0, 24) || 'text';
    return `<div class="code-wrap">
      <div class="code-tools">
        <span class="code-lang">${escapeHtml(language)}</span>
        <button class="code-copy" data-action="copy-code" title="复制代码">${icon('copy')}复制</button>
      </div>
      <pre><code>${escapeHtml(code)}</code></pre>
    </div>`;
  }

  function markdownToHtml(source) {
    const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
    let html = '';
    let paragraph = [];
    let i = 0;

    const flushParagraph = () => {
      if (!paragraph.length) return;
      html += `<p>${inlineMarkdown(paragraph.join('\n'))}</p>`;
      paragraph = [];
    };

    const isTableSeparator = (line) =>
      /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);

    while (i < lines.length) {
      const line = lines[i];
      const fence = line.match(/^\s*```\s*([^\s`]*)\s*$/);
      if (fence) {
        flushParagraph();
        const lang = fence[1] || 'text';
        i += 1;
        const code = [];
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
          code.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        html += codeBlockHtml(code.join('\n'), lang);
        continue;
      }
      if (!line.trim()) {
        flushParagraph();
        i += 1;
        continue;
      }
      const heading = line.match(/^(#{1,4})\s+(.*)$/);
      if (heading) {
        flushParagraph();
        const level = heading[1].length;
        html += `<h${level}>${inlineMarkdown(heading[2])}</h${level}>`;
        i += 1;
        continue;
      }
      if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
        flushParagraph();
        html += '<hr />';
        i += 1;
        continue;
      }
      if (/^\s*>\s?/.test(line)) {
        flushParagraph();
        const quote = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quote.push(lines[i].replace(/^\s*>\s?/, ''));
          i += 1;
        }
        html += `<blockquote>${markdownToHtml(quote.join('\n'))}</blockquote>`;
        continue;
      }
      if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
        flushParagraph();
        const ordered = /^\s*\d+\.\s+/.test(line);
        const items = [];
        let taskList = false;
        while (i < lines.length) {
          const item = lines[i].match(/^\s*([-*+]|\d+\.)\s+(.*)$/);
          if (!item) break;
          const itemOrdered = /^\d+\./.test(item[1]);
          if (itemOrdered !== ordered) break;
          let itemText = item[2];
          const task = itemText.match(/^\[([ xX])\]\s+(.*)$/);
          if (task) {
            taskList = true;
            const checked = task[1].toLowerCase() === 'x';
            items.push(
              `<li class="task-item"><input type="checkbox" disabled ${checked ? 'checked' : ''} /><span>${inlineMarkdown(task[2])}</span></li>`
            );
          } else {
            items.push(`<li>${inlineMarkdown(itemText)}</li>`);
          }
          i += 1;
        }
        html += `<${ordered ? 'ol' : 'ul'}${taskList ? ' class="task-list"' : ''}>${items.join('')}</${ordered ? 'ol' : 'ul'}>`;
        continue;
      }
      if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        flushParagraph();
        const splitRow = (row) =>
          row
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((cell) => cell.trim());
        const headers = splitRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          rows.push(splitRow(lines[i]));
          i += 1;
        }
        html += `<table><thead><tr>${headers
          .map((cell) => `<th>${inlineMarkdown(cell)}</th>`)
          .join('')}</tr></thead><tbody>${rows
          .map((row) => `<tr>${row.map((cell) => `<td>${inlineMarkdown(cell)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`;
        continue;
      }
      paragraph.push(line);
      i += 1;
    }
    flushParagraph();
    return html;
  }

  // -------------------------------------------------------------------- diff

  function splitLines(text) {
    if (text == null || text === '') return [];
    return String(text).replace(/\r\n?/g, '\n').split('\n');
  }

  function computeLineDiff(before, after) {
    const a = splitLines(before);
    const b = splitLines(after);
    if (a.length * b.length > 500_000) {
      return [
        ...a.map((text) => ({ type: 'del', text })),
        ...b.map((text) => ({ type: 'add', text })),
      ];
    }
    const m = a.length;
    const n = b.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const ops = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        ops.push({ type: 'ctx', text: a[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'del', text: a[i] });
        i += 1;
      } else {
        ops.push({ type: 'add', text: b[j] });
        j += 1;
      }
    }
    while (i < m) ops.push({ type: 'del', text: a[i++] });
    while (j < n) ops.push({ type: 'add', text: b[j++] });
    return ops;
  }

  function diffStats(ops) {
    let add = 0;
    let del = 0;
    for (const op of ops) {
      if (op.type === 'add') add += 1;
      if (op.type === 'del') del += 1;
    }
    return { add, del };
  }

  function renderDiffPreview(ops) {
    if (!ops.length) return '<div class="diff-line ctx">（内容没有变化）</div>';
    const visible = ops.slice(0, 420);
    const prefix = { add: '+', del: '-', ctx: ' ' };
    let html = visible
      .map((op) => `<div class="diff-line ${op.type}">${prefix[op.type]}${escapeHtml(op.text)}</div>`)
      .join('');
    if (ops.length > visible.length) {
      html += `<div class="diff-line ctx">… 还有 ${ops.length - visible.length} 行</div>`;
    }
    return html;
  }

  // ---------------------------------------------------------------- messages

  function findApproval(threadId, activityId) {
    for (const request of state.approvals.values()) {
      if (request.threadId === threadId && request.activityId === activityId) return request;
    }
    return null;
  }

  function activityMeta(activity) {
    const args = activity.args || {};
    switch (activity.type) {
      case 'run_command':
        return {
          iconName: 'terminal',
          label: '运行了',
          main: `<code>${escapeHtml(truncate(args.command || '', 96))}</code>`,
        };
      case 'write_file': {
        const stats = activity.info ? diffStats(computeLineDiff(activity.info.before ?? '', activity.info.after ?? '')) : null;
        const extra = stats ? ` <span class="change-add">+${stats.add}</span> <span class="change-del">−${stats.del}</span>` : '';
        return {
          iconName: 'file-pen',
          label: '已编辑',
          main: `<code>${escapeHtml(truncate(args.path || '', 96))}</code>${extra}`,
        };
      }
      case 'read_file':
        return { iconName: 'eye', label: '读取了', main: `<code>${escapeHtml(truncate(args.path || '', 96))}</code>` };
      case 'list_files':
        return {
          iconName: 'folder',
          label: '浏览了',
          main: `<code>${escapeHtml(truncate(args.path || '.', 96))}</code>`,
        };
      case 'search_files':
        return {
          iconName: 'search-file',
          label: '搜索了',
          main: `<code>${escapeHtml(truncate(args.query || '', 96))}</code>`,
        };
      default:
        return {
          iconName: 'sparkle',
          label: '调用了工具',
          main: `<code>${escapeHtml(activity.type || '')}</code>`,
        };
    }
  }

  function activityStatusIcon(status) {
    if (status === 'running' || status === 'awaiting-approval') return '<span class="spinner"></span>';
    if (status === 'error') return icon('x');
    if (status === 'denied') return icon('x');
    if (status === 'done') return icon('check');
    return icon('circle');
  }

  function renderActivity(activity, message, thread) {
    const meta = activityMeta(activity);
    const open = state.openActivities.has(activity.id);
    let output = '';
    if (activity.output) output = `<div class="activity-output">${escapeHtml(activity.output)}</div>`;
    if (activity.type === 'write_file' && activity.info && !activity.output) {
      output = `<div class="activity-output">${escapeHtml(JSON.stringify(activity.info))}</div>`;
    }
    if (!output && activity.status === 'pending') {
      output = '<div class="activity-output">等待执行…</div>';
    }
    let card = '';
    if (activity.status === 'awaiting-approval') {
      const request = findApproval(thread.id, activity.id);
      if (request) {
        const isWrite = request.tool === 'write_file';
        const title = isWrite ? '允许 Taoix 写入这个文件吗？' : '允许 Taoix 运行这条命令吗？';
        const detail = isWrite
          ? `${request.args.path || ''}\n\n${truncate(request.args.content || '', 700)}`
          : String(request.args.command || '');
        card = `<div class="approval-card">
          <div class="approval-title">${icon('sparkle')}${title}</div>
          <pre class="approval-code">${escapeHtml(detail)}</pre>
          <div class="approval-actions">
            <button class="btn btn-primary" data-approve-id="${escapeHtml(request.requestId)}">允许</button>
            <button class="btn btn-ghost" data-deny-id="${escapeHtml(request.requestId)}">拒绝</button>
          </div>
        </div>`;
      }
    }
    return `<div class="activity-wrap">
      <details class="activity" data-status="${escapeHtml(activity.status)}" data-activity-id="${escapeHtml(activity.id)}" ${open ? 'open' : ''}>
        <summary>
          ${icon(meta.iconName, 'activity-icon')}
          <span class="activity-label">${meta.label}</span>
          <span class="activity-main">${meta.main}</span>
          <span class="activity-status">${activityStatusIcon(activity.status)}</span>
          ${icon('chevron-right', 'activity-chevron')}
        </summary>
        ${output}
      </details>
      ${card}
    </div>`;
  }

  function renderPlan(plan) {
    if (!plan || !Array.isArray(plan.steps) || !plan.steps.length) return '';
    return `<div class="plan-card">
      <div class="plan-head">${icon('list')}计划</div>
      ${plan.explanation ? `<div class="plan-explanation">${escapeHtml(plan.explanation)}</div>` : ''}
      <div class="plan-steps">${plan.steps
        .map((step) => {
          const status = ['pending', 'in_progress', 'completed'].includes(step.status) ? step.status : 'pending';
          const glyph = status === 'completed' ? icon('check') : status === 'in_progress' ? icon('circle') : icon('circle');
          return `<div class="plan-step" data-status="${status}">${glyph}<span class="plan-step-text">${escapeHtml(step.step || '')}</span></div>`;
        })
        .join('')}</div>
    </div>`;
  }

  function renderAssistantMessage(message) {
    const streaming = message.status === 'running';
    const activities = message.activities || [];
    const hasAnything = Boolean(message.content || message.reasoning || activities.length || message.plan);
    let html = `<div class="message assistant ${streaming ? 'streaming' : ''}" data-message-id="${escapeHtml(message.id)}">
      <div class="message-avatar">${taoixMark()}</div>
      <div class="assistant-body">
        <div class="assistant-topline">
          <span class="assistant-name">Taoix</span>
          ${streaming ? '<span class="assistant-status"><span class="dot"></span><span class="streaming-label">正在思考…</span></span>' : ''}
        </div>`;
    if (message.notice) {
      html += `<div class="message-notice">${icon('sparkle')}<span>${escapeHtml(message.notice)}</span></div>`;
    }
    if (message.reasoning) {
      const open = state.openReasoning.has(message.id);
      html += `<details class="reasoning" data-reasoning-id="${escapeHtml(message.id)}" ${open ? 'open' : ''}>
        <summary>${icon('chevron-right')}思考过程</summary>
        <div class="reasoning-body">${escapeHtml(message.reasoning)}</div>
      </details>`;
    }
    html += renderPlan(message.plan);
    if (activities.length) {
      html += `<div class="activities">${activities
        .map((activity) => renderActivity(activity, message, state.thread))
        .join('')}</div>`;
    }
    if (message.content) {
      html += `<div class="md-body">${markdownToHtml(message.content)}${streaming ? '<span class="stream-cursor"></span>' : ''}</div>`;
    } else if (streaming && !activities.length && !message.plan) {
      html += `<div class="typing-row"><span class="typing-orb"></span><span>正在思考…</span></div>`;
    } else if (streaming && message.reasoning) {
      html += `<div class="typing-row"><span class="typing-orb"></span><span>正在组织回复…</span></div>`;
    }
    if (message.error) {
      html += `<div class="message-error">${icon('sparkle')}<span>${escapeHtml(message.error)}</span></div>`;
    }
    if (message.status === 'aborted' && !message.error) {
      html += `<div class="message-error">${icon('stop')}<span>已停止生成。</span></div>`;
    }
    if (!streaming && (message.content || message.error || message.status === 'aborted')) {
      const tokenText =
        message.usage && message.usage.totalTokens
          ? `<span class="message-action">${escapeHtml(String(message.usage.totalTokens))} tokens</span>`
          : '';
      html += `<div class="message-actions">
        ${message.content ? `<button class="message-action" data-action="copy-message" data-message-id="${escapeHtml(message.id)}">${icon('copy')}复制</button>` : ''}
        ${tokenText}
      </div>`;
    }
    html += '</div></div>';
    return html;
  }

  function renderUserMessage(message) {
    return `<div class="message user" data-message-id="${escapeHtml(message.id)}">
      <div class="user-bubble">${escapeHtml(message.content || '')}</div>
    </div>`;
  }

  function renderMessages(options = {}) {
    const container = $('#messages');
    const scroller = $('#thread-scroll');
    if (!container || !scroller || !state.thread) return;
    const wasNearBottom =
      scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 170;
    container.innerHTML = (state.thread.messages || [])
      .map((message) => (message.role === 'user' ? renderUserMessage(message) : renderAssistantMessage(message)))
      .join('');
    if (options.forceBottom || wasNearBottom) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  }

  function scheduleMessagesRender() {
    if (state.messagesQueued) return;
    state.messagesQueued = true;
    requestAnimationFrame(() => {
      state.messagesQueued = false;
      renderMessages();
    });
  }

  function renderThreadView(options = {}) {
    const chatPane = $('#chat-pane');
    const empty = $('#empty-state');
    const messages = $('#messages');
    if (!chatPane || !empty || !messages) return;
    const isEmpty = !state.thread || !(state.thread.messages || []).length;
    chatPane.classList.toggle('is-empty', isEmpty);
    empty.classList.toggle('hidden', !isEmpty);
    messages.classList.toggle('hidden', isEmpty);
    if (isEmpty) {
      messages.innerHTML = '';
      return;
    }
    renderMessages(options);
  }

  // --------------------------------------------------------------- workbench

  function toggleWorkbench(force) {
    state.workbenchOpen = typeof force === 'boolean' ? force : !state.workbenchOpen;
    localStorage.setItem(LS.workbenchOpen, state.workbenchOpen ? '1' : '0');
    if (state.workbenchOpen) ensureWorkspaceFiles();
    renderHeader();
    renderWorkbench();
  }

  function setWorkbenchTab(tab) {
    state.workbenchTab = tab;
    localStorage.setItem(LS.workbenchTab, tab);
    if (tab === 'files') ensureWorkspaceFiles();
    renderWorkbench();
  }

  function ensureWorkspaceFiles(force = false) {
    if (!state.thread || !state.workbenchOpen || state.workbenchTab !== 'files') return;
    const id = state.thread.id;
    if (!force && state.workspace.threadId === id && (state.workspace.loading || state.workspace.loaded)) {
      return;
    }
    state.workspace = {
      threadId: id,
      loading: true,
      loaded: false,
      files: [],
      cwd: state.thread.projectPath || '',
      error: null,
    };
    window.taoix
      .listFiles(id)
      .then((result) => {
        if (state.thread?.id !== id) return;
        state.workspace = {
          threadId: id,
          loading: false,
          loaded: true,
          files: result.files || [],
          cwd: result.cwd || state.thread.projectPath || '',
          error: result.error || null,
        };
        renderWorkbench();
      })
      .catch((error) => {
        if (state.thread?.id !== id) return;
        state.workspace = {
          threadId: id,
          loading: false,
          loaded: true,
          files: [],
          cwd: state.thread.projectPath || '',
          error: error.message,
        };
        renderWorkbench();
      });
  }

  function renderWorkbench() {
    const panel = $('#workbench');
    const tabs = $('#workbench-tabs');
    const body = $('#workbench-body');
    if (!panel || !tabs || !body) return;
    panel.classList.toggle('hidden', !state.workbenchOpen);
    const thread = state.thread;
    const changes = thread?.changedFiles || [];
    tabs.innerHTML = `
      <button class="workbench-tab ${state.workbenchTab === 'changes' ? 'active' : ''}" data-wb-tab="changes">更改${changes.length ? ` <span class="tab-count">${changes.length}</span>` : ''}</button>
      <button class="workbench-tab ${state.workbenchTab === 'files' ? 'active' : ''}" data-wb-tab="files">文件</button>
      <button class="workbench-tab ${state.workbenchTab === 'terminal' ? 'active' : ''}" data-wb-tab="terminal">终端</button>`;
    if (!state.workbenchOpen) return;
    if (!thread) {
      body.innerHTML = `<div class="workbench-empty">${icon('panel-right')}开始一个线程后，这里会显示文件、更改和终端记录。</div>`;
      return;
    }
    if (state.workbenchTab === 'changes') {
      renderChanges(body, thread);
    } else if (state.workbenchTab === 'files') {
      ensureWorkspaceFiles();
      renderFiles(body, thread);
    } else {
      renderTerminal(body, thread);
    }
  }

  function renderChanges(body, thread) {
    const changes = thread.changedFiles || [];
    if (!changes.length) {
      body.innerHTML = `<div class="workbench-empty">${icon('file-pen')}还没有文件改动。<br />让 Taoix 编辑文件后，改动会显示在这里。</div>`;
      return;
    }
    let html = `<div class="workbench-title-row">${icon('file-pen')}<span>本次线程修改的文件</span></div>`;
    for (const change of [...changes].reverse()) {
      const ops = computeLineDiff(change.before ?? '', change.after ?? '');
      const stats = diffStats(ops);
      const open = state.openChanges.has(change.path);
      html += `<details class="change-card" data-change-path="${escapeHtml(change.path)}" ${open ? 'open' : ''}>
        <summary class="change-head">
          ${icon('file')}
          <span class="change-path">${escapeHtml(change.path)}</span>
          ${change.created ? '<span class="change-badge">新文件</span>' : ''}
          <span class="change-add">+${stats.add}</span>
          <span class="change-del">−${stats.del}</span>
        </summary>
        <div class="diff-preview">${renderDiffPreview(ops)}</div>
      </details>`;
    }
    body.innerHTML = html;
  }

  function renderFiles(body, thread) {
    const ws = state.workspace;
    if (state.previewFile) {
      const preview = state.previewFile;
      body.innerHTML = `
        <div class="file-preview-head">
          <button class="icon-btn" data-file-preview-back title="返回文件列表">${icon('arrow-left')}</button>
          <span class="file-preview-name" title="${escapeHtml(preview.path)}">${escapeHtml(preview.path)}</span>
          <button class="icon-btn" data-open-file="${escapeHtml(preview.path)}" title="用系统应用打开">${icon('external')}</button>
        </div>
        ${preview.loading ? '<div class="workbench-empty"><span class="spinner"></span></div>' : ''}
        ${preview.error ? `<div class="workbench-empty">${escapeHtml(preview.error)}</div>` : ''}
        ${preview.output ? `<pre class="file-preview">${escapeHtml(preview.output)}</pre>` : ''}`;
      return;
    }
    if (ws.threadId !== thread.id || ws.loading) {
      body.innerHTML = `<div class="workbench-empty"><span class="spinner"></span></div>`;
      return;
    }
    if (ws.error) {
      body.innerHTML = `<div class="workbench-empty">${escapeHtml(ws.error)}</div>`;
      return;
    }
    if (!ws.files.length) {
      body.innerHTML = `<div class="workbench-empty">${icon('folder')}这个目录里没有可显示的文件。</div>`;
      return;
    }
    body.innerHTML = `<div class="workbench-title-row">${icon('folder')}<span class="path" title="${escapeHtml(ws.cwd)}">${escapeHtml(compactPath(ws.cwd, 48))}</span></div>
      <div class="file-list">${ws.files
        .map(
          (file) =>
            `<button class="file-row" data-file-path="${escapeHtml(file)}" title="${escapeHtml(file)}">${icon('file')}<span class="file-name">${escapeHtml(file)}</span></button>`
        )
        .join('')}</div>
      <div class="workbench-note">最多显示 260 个文件${ws.truncated ? '（已截断）' : ''}。点击文件可预览，运行命令请看“终端”标签。</div>`;
  }

  function renderTerminal(body, thread) {
    const entries = [];
    for (const message of thread.messages || []) {
      for (const activity of message.activities || []) {
        if (activity.type === 'run_command') entries.push(activity);
      }
    }
    if (!entries.length) {
      body.innerHTML = `<div class="workbench-empty">${icon('terminal')}还没有运行过命令。<br />当 Taoix 运行命令时，输出会显示在这里。</div>`;
      return;
    }
    body.innerHTML = entries
      .map(
        (activity) => `<div class="terminal-entry">
          <div class="terminal-command"><span class="prompt">❯</span><span>${escapeHtml(activity.args?.command || '')}</span></div>
          <pre class="terminal-output">${escapeHtml(activity.output || '（暂无输出）')}</pre>
        </div>`
      )
      .join('');
  }

  // ------------------------------------------------------------- threading

  function restoreComposerDraft() {
    const input = $('#composer-input');
    if (!input) return;
    input.value = state.drafts[draftKey()] || '';
    autoResizeComposer();
  }

  function autoResizeComposer() {
    const input = $('#composer-input');
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(240, Math.max(24, input.scrollHeight))}px`;
    updateSendButton();
  }

  async function refreshGit() {
    if (!state.thread) {
      state.gitInfo = null;
      renderHeader();
      return;
    }
    const id = state.thread.id;
    try {
      const info = await window.taoix.getGitInfo(id);
      if (state.thread?.id === id) {
        state.gitInfo = info;
        renderHeader();
      }
    } catch {
      if (state.thread?.id === id) {
        state.gitInfo = null;
        renderHeader();
      }
    }
  }

  async function openThread(id) {
    const thread = await window.taoix.getThread(id);
    if (!thread) {
      toast('这个线程已经不存在了', 'error');
      return;
    }
    state.activeId = id;
    state.thread = thread;
    state.lastThreadId = id;
    state.workspace = { threadId: null, loading: false, loaded: false, files: [], cwd: '', error: null };
    state.previewFile = null;
    state.gitInfo = null;
    state.attachments = [];
    state.openActivities.clear();
    state.openReasoning.clear();
    state.openChanges.clear();
    if (thread.projectPath) {
      state.projectsExpanded.add(thread.projectPath);
      persistExpandedProjects();
    }
    rememberActiveThread();
    upsertSummaryFromThread(thread);
    renderAll({ forceBottom: true });
    restoreComposerDraft();
    refreshGit();
    if (state.workbenchOpen && state.workbenchTab === 'files') ensureWorkspaceFiles();
    setTimeout(() => $('#composer-input')?.focus(), 0);
  }

  function newThreadState(projectPath = null) {
    state.activeId = null;
    state.thread = null;
    state.lastThreadId = null;
    state.gitInfo = null;
    state.workspace = { threadId: null, loading: false, loaded: false, files: [], cwd: '', error: null };
    state.previewFile = null;
    state.attachments = [];
    state.openActivities.clear();
    state.openReasoning.clear();
    state.openChanges.clear();
    state.draftProjectPath = projectPath || null;
    if (state.draftProjectPath) localStorage.setItem(LS.draftProject, state.draftProjectPath);
    else localStorage.removeItem(LS.draftProject);
    if (projectPath) {
      state.projectsExpanded.add(projectPath);
      persistExpandedProjects();
    }
    rememberActiveThread();
    renderAll();
    restoreComposerDraft();
    setTimeout(() => $('#composer-input')?.focus(), 0);
  }

  async function chooseProjectPath(path) {
    if (state.thread) {
      const previous = state.thread.projectPath;
      const updated = await window.taoix.updateThread(state.thread.id, { projectPath: path || null });
      if (updated) state.thread = updated;
      state.gitInfo = null;
      state.workspace = { threadId: null, loading: false, loaded: false, files: [], cwd: '', error: null };
      state.previewFile = null;
      if (path) {
        state.projectsExpanded.add(path);
        persistExpandedProjects();
      }
      renderChrome();
      renderWorkbench();
      if (state.workbenchOpen && state.workbenchTab === 'files') ensureWorkspaceFiles();
      if (previous !== path) refreshGit();
    } else {
      await rememberDraftProject(path || null);
      if (path) {
        state.projectsExpanded.add(path);
        persistExpandedProjects();
      }
      renderChrome();
    }
  }

  async function pickProjectFolder() {
    const chosen = await window.taoix.chooseDirectory();
    if (!chosen) return;
    await chooseProjectPath(chosen);
  }

  async function pickAttachments() {
    if (!window.taoix.chooseFiles) return;
    const files = await window.taoix.chooseFiles();
    if (!files || !files.length) return;
    state.attachments = [...new Set([...state.attachments, ...files])];
    renderComposerAttachments();
    $('#composer-input')?.focus();
  }

  function renderComposerAttachments() {
    const box = $('#composer-box');
    if (!box) return;
    let row = $('#composer-attachment-row');
    if (!state.attachments.length) {
      if (row) row.remove();
      return;
    }
    if (!row) {
      row = document.createElement('div');
      row.id = 'composer-attachment-row';
      row.className = 'composer-attachment-row';
      box.insertBefore(row, $('#composer-input'));
    }
    row.innerHTML = state.attachments
      .map(
        (file) =>
          `<span class="attachment-chip" title="${escapeHtml(file)}">${icon('file')}<span>${escapeHtml(basename(file))}</span><button class="attachment-remove" data-remove-attachment="${escapeHtml(file)}" title="移除">${icon('x')}</button></span>`
      )
      .join('');
  }

  function streamMatchesInput(text) {
    return text + (
      state.attachments.length
        ? `\n\nAttached files:\n${state.attachments.map((file) => `- ${file}`).join('\n')}`
        : ''
    );
  }

  async function sendMessage() {
    const input = $('#composer-input');
    if (!input) return;
    const rawText = input.value.trim();
    if (!rawText && !state.attachments.length) return;
    const text = rawText || '请查看这些附件。';
    let thread = state.thread;

    if (thread && isRunning(thread)) {
      const items = state.queue.get(thread.id) || [];
      items.push(state.attachments.length ? streamMatchesInput(text) : text);
      state.queue.set(thread.id, items);
      state.drafts[draftKey()] = '';
      input.value = '';
      state.attachments = [];
      renderComposerAttachments();
      autoResizeComposer();
      renderQueue();
      return;
    }

    if (!state.settings.api.apiKey && !isLocalUrl(state.settings.api.baseUrl)) {
      toast('请先在设置里填写 API Key。');
      openSettings('api');
      return;
    }

    if (!thread) {
      thread = await window.taoix.createThread({ projectPath: state.draftProjectPath || null });
      if (!thread) return;
      const oldKey = '__new__';
      if (state.drafts[oldKey]) state.drafts[thread.id] = state.drafts[oldKey];
      state.activeId = thread.id;
      state.thread = thread;
      state.lastThreadId = thread.id;
      state.draftProjectPath = null;
      localStorage.removeItem(LS.draftProject);
      rememberActiveThread();
      upsertSummaryFromThread(thread);
      if (thread.projectPath) {
        state.projectsExpanded.add(thread.projectPath);
        persistExpandedProjects();
      }
      state.workspace = { threadId: null, loading: false, loaded: false, files: [], cwd: '', error: null };
      state.gitInfo = null;
    }

    const payload = streamMatchesInput(text);
    const result = await window.taoix.sendChat(thread.id, payload);
    if (!result.ok) {
      if (result.code === 'NO_API_KEY') {
        toast(result.message || '请先配置 API Key。');
        openSettings('api');
      } else if (result.code === 'BUSY') {
        const items = state.queue.get(thread.id) || [];
        items.push(payload);
        state.queue.set(thread.id, items);
      } else if (result.code === 'EMPTY') {
        /* ignore */
      } else {
        toast(result.message || '发送失败', 'error');
      }
      return;
    }
    state.drafts[draftKey()] = '';
    input.value = '';
    state.attachments = [];
    renderComposerAttachments();
    autoResizeComposer();
    if (state.thread?.status !== 'running') {
      // If the update has not arrived yet, optimistically reflect the running state.
      if (state.thread) state.thread.status = 'running';
      updateSendButton();
      renderQueue();
    }
  }

  async function sendNextQueued(threadId) {
    const items = state.queue.get(threadId);
    if (!items || !items.length) return;
    const next = items.shift();
    if (!items.length) state.queue.delete(threadId);
    renderQueue();
    const result = await window.taoix.sendChat(threadId, next);
    if (!result.ok) {
      state.queue.set(threadId, [next, ...(state.queue.get(threadId) || [])]);
      renderQueue();
      if (result.code === 'NO_API_KEY') toast('请先配置 API Key。');
    }
  }

  async function stopGeneration() {
    if (!state.activeId) return;
    await window.taoix.stopChat(state.activeId);
  }

  // --------------------------------------------------------------- switching

  async function setModel(modelId) {
    const id = String(modelId || '').trim();
    if (!id) return;
    if (state.thread) {
      const updated = await window.taoix.updateThread(state.thread.id, { model: id });
      if (updated) state.thread = updated;
    } else {
      await saveSettings({ api: { model: id } });
    }
    renderComposerLabels();
  }

  async function setEffort(effort) {
    if (state.thread) {
      const updated = await window.taoix.updateThread(state.thread.id, { reasoningEffort: effort });
      if (updated) state.thread = updated;
    } else {
      await saveSettings({ api: { reasoningEffort: effort } });
    }
    renderComposerLabels();
  }

  async function setPermission(permission) {
    state.openActivities.clear();
    if (state.thread) {
      const updated = await window.taoix.updateThread(state.thread.id, { permission });
      if (updated) state.thread = updated;
    } else {
      await saveSettings({ defaultPermission: permission });
    }
    state.openActivities.clear();
    renderComposerLabels();
  }

  // ----------------------------------------------------------- thread events

  function handleEvent(event) {
    if (!event || !event.type) return;
    switch (event.type) {
      case 'thread:update': {
        const thread = event.thread;
        if (!thread) return;
        upsertSummaryFromThread(thread);
        if (state.activeId === thread.id) {
          const previousProject = state.thread?.projectPath;
          state.thread = thread;
          if (previousProject !== thread.projectPath) {
            state.workspace = { threadId: null, loading: false, loaded: false, files: [], cwd: '', error: null };
            state.previewFile = null;
            refreshGit();
          }
          renderSidebar();
          renderHeader();
          renderComposerLabels();
          renderAccount();
          renderThreadView();
          renderWorkbench();
        } else {
          renderSidebar();
        }
        break;
      }
      case 'thread:delta': {
        if (state.activeId !== event.threadId || !state.thread) return;
        const message = (state.thread.messages || []).find((item) => item.id === event.messageId);
        if (!message) return;
        message[event.field] = (message[event.field] || '') + (event.delta || '');
        scheduleMessagesRender();
        break;
      }
      case 'approval:request': {
        state.approvals.set(event.requestId, event);
        if (state.activeId === event.threadId) {
          scheduleMessagesRender();
          if (!document.hidden) {
            // Bring an approval into view only when it belongs to the active thread.
            setTimeout(() => {
              const card = $(`[data-approve-id="${event.requestId}"]`);
              if (card) card.scrollIntoView({ block: 'nearest' });
            }, 30);
          }
        } else {
          toast('另一个线程正在等待你的批准。');
        }
        break;
      }
      case 'threads:deleted': {
        state.threads = state.threads.filter((thread) => thread.id !== event.threadId);
        state.queue.delete(event.threadId);
        if (state.activeId === event.threadId) {
          const next = state.threads.find((thread) => !thread.archived);
          if (next) openThread(next.id);
          else newThreadState(null);
        }
        renderSidebar();
        break;
      }
      case 'turn-end': {
        state.approvals.forEach((value, key) => {
          if (value.threadId === event.threadId) {
            const stillWaiting = state.thread?.id === event.threadId
              ? state.thread.messages?.some((message) =>
                  (message.activities || []).some((activity) => activity.status === 'awaiting-approval')
                )
              : false;
            if (!stillWaiting) state.approvals.delete(key);
          }
        });
        if (state.queue.get(event.threadId)?.length) {
          setTimeout(() => sendNextQueued(event.threadId), 80);
        }
        if (state.activeId === event.threadId) {
          scheduleMessagesRender();
          updateSendButton();
        }
        break;
      }
      case 'wire-fallback': {
        if (state.activeId === event.threadId) {
          toast(
            event.to === 'chat'
              ? '服务端接口不兼容，已自动切换到 Chat Completions'
              : '服务端接口不兼容，已自动切换接口类型'
          );
        }
        break;
      }
      case 'settings:changed': {
        if (event.settings) {
          state.settings = event.settings;
          applyTheme();
          renderComposerLabels();
          renderAccount();
        }
        break;
      }
      case 'window:state': {
        updateMaxIcon(event.maximized);
        break;
      }
      default:
        break;
    }
  }

  function updateMaxIcon(maximized) {
    const btn = $('#win-max-btn');
    if (!btn) return;
    btn.innerHTML = icon(maximized ? 'restore' : 'square');
    btn.title = maximized ? '还原' : '最大化';
    btn.setAttribute('aria-label', btn.title);
  }

  // ---------------------------------------------------------------- popovers

  function closePopover() {
    if (state.popover) {
      state.popover.remove();
      state.popover = null;
    }
    document.removeEventListener('mousedown', onDocMouseDownForPopover, true);
  }

  function onDocMouseDownForPopover(event) {
    if (state.popover && !state.popover.contains(event.target)) {
      const anchor = event.target.closest?.('[data-popover-owns]');
      if (!anchor) closePopover();
    }
  }

  function mountPopover(anchor, content, options = {}) {
    closePopover();
    const el = document.createElement('div');
    el.className = 'popover';
    el.style.width = options.width ? `${options.width}px` : '';
    el.style.maxHeight = `${options.maxHeight || 460}px`;
    el.style.overflowY = 'auto';
    el.appendChild(content);
    document.body.appendChild(el);
    state.popover = el;
    const rect = anchor.getBoundingClientRect();
    const width = el.offsetWidth;
    let left = options.align === 'right' ? rect.right - width : rect.left;
    left = Math.max(8, Math.min(window.innerWidth - width - 8, left));
    const roomAbove = rect.top;
    const onTop = roomAbove > el.offsetHeight + 16;
    let top = onTop ? rect.top - el.offsetHeight - 7 : rect.bottom + 7;
    top = Math.max(8, Math.min(window.innerHeight - el.offsetHeight - 8, top));
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    setTimeout(() => document.addEventListener('mousedown', onDocMouseDownForPopover, true), 0);
    return el;
  }

  function popoverItem(attributes, title, subtitle, iconName, selected = false, className = '') {
    return `<button class="popover-item ${selected ? 'selected' : ''} ${className}" ${attributes}>
      ${iconName ? icon(iconName) : ''}
      <span class="popover-item-copy">
        <span class="popover-item-title">${escapeHtml(title)}</span>
        ${subtitle ? `<span class="popover-item-sub">${escapeHtml(subtitle)}</span>` : ''}
      </span>
      ${selected ? icon('check', 'check') : ''}
    </button>`;
  }

  function allModelOptions() {
    const ids = new Set(state.fetchedModels || []);
    const current = effectiveModel();
    if (current) ids.add(current);
    return Array.from(ids).map((id) => {
      // The bundled Codex catalog is only used for metadata (context window,
      // effort hints). It is never offered as a selectable model unless the
      // current provider's /models endpoint actually returned it.
      const meta = state.modelSuggestions.find((model) => model.id === id);
      return meta
        ? { ...meta, id, name: meta.name || id }
        : { id, name: id, efforts: [], contextWindow: 0 };
    });
  }

  function showModelMenu(anchor) {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="popover-title">模型 · 当前服务可用列表</div>
      <input class="popover-input" id="model-menu-search" placeholder="筛选或输入模型 ID…" autocomplete="off" />
      <div class="popover-list" id="model-menu-list"></div>
      <div class="popover-sep"></div>
      <button class="popover-item" data-model-menu-action="fetch">${icon('sparkle')}<span class="popover-item-copy"><span class="popover-item-title">刷新当前服务的模型列表</span></span></button>
      <div class="popover-note">列表来自当前 Base URL 的 /models；也可以直接输入任意模型 ID 后回车。</div>`;
    const input = wrap.querySelector('#model-menu-search');
    const list = wrap.querySelector('#model-menu-list');
    const current = effectiveModel();

    const draw = () => {
      const query = input.value.trim().toLowerCase();
      const options = allModelOptions().filter(
        (model) =>
          !query ||
          model.id.toLowerCase().includes(query) ||
          (model.name || '').toLowerCase().includes(query)
      );
      const rows = options.slice(0, 40).map((model) =>
        popoverItem(
          `data-model-pick="${escapeHtml(model.id)}"`,
          model.name || model.id,
          model.contextWindow ? `${model.id} · ${Math.round(model.contextWindow / 1000)}k context` : model.id,
          model.id === current ? 'check' : 'sparkle',
          model.id === current
        )
      );
      if (query && !allModelOptions().some((model) => model.id.toLowerCase() === query)) {
        rows.unshift(
          popoverItem(
            `data-model-pick="${escapeHtml(input.value.trim())}"`,
            `使用 “${input.value.trim()}”`,
            '自定义模型 ID',
            'sparkle'
          )
        );
      }
      list.innerHTML = rows.join('') || `<div class="popover-note">没有匹配的模型。</div>`;
    };
    draw();
    mountPopover(anchor, wrap, { width: 320, maxHeight: 420 });
    input.focus();
    input.addEventListener('input', draw);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && input.value.trim()) {
        event.preventDefault();
        const target = allModelOptions().find(
          (model) => model.id.toLowerCase() === input.value.trim().toLowerCase()
        );
        closePopover();
        setModel(target ? target.id : input.value.trim());
      } else if (event.key === 'Escape') {
        closePopover();
        anchor.focus();
      }
    });
    wrap.addEventListener('click', (event) => {
      const pick = event.target.closest('[data-model-pick]');
      if (pick) {
        closePopover();
        setModel(pick.dataset.modelPick);
        return;
      }
      const action = event.target.closest('[data-model-menu-action]');
      if (action) {
        action.disabled = true;
        action.innerHTML = `${icon('sparkle')}<span class="popover-item-copy"><span class="popover-item-title">正在获取…</span></span>`;
        window.taoix
          .fetchModels({
            baseUrl: state.settings.api.baseUrl,
            wireApi: state.settings.api.wireApi,
            apiKey: state.settings.api.apiKey,
            model: effectiveModel(),
          })
          .then((result) => {
            if (result.ok) {
              state.fetchedModels = result.models || [];
              window.taoix.saveSettings({ availableModels: state.fetchedModels }).then((next) => {
                if (next) state.settings = next;
              }).catch(() => {});
              toast(`已获取 ${state.fetchedModels.length} 个模型`);
              draw();
              action.disabled = false;
              action.innerHTML = `${icon('sparkle')}<span class="popover-item-copy"><span class="popover-item-title">刷新当前服务的模型列表</span></span>`;
            } else {
              action.disabled = false;
              toast(result.error || '获取失败', 'error');
              action.innerHTML = `${icon('sparkle')}<span class="popover-item-copy"><span class="popover-item-title">刷新当前服务的模型列表</span></span>`;
            }
          })
          .catch((error) => {
            action.disabled = false;
            toast(error.message || '获取失败', 'error');
          });
      }
    });
  }

  function showEffortMenu(anchor) {
    const wrap = document.createElement('div');
    const supported = state.modelSuggestions.find((model) => model.id === effectiveModel())?.efforts || [];
    const efforts = Array.from(new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent', ...supported]));
    const current = effectiveEffort();
    wrap.innerHTML = `<div class="popover-title">推理强度</div>${efforts
      .map((effort) =>
        popoverItem(
          `data-effort-pick="${escapeHtml(effort)}"`,
          EFFORT_LABELS[effort] || effort,
          effort === 'none' ? '不发送 reasoning 配置' : '',
          effort === current ? 'check' : 'sparkle',
          effort === current
        )
      )
      .join('')}
      <div class="popover-note">强度越高越适合复杂任务，也会更慢、更费 token。</div>`;
    mountPopover(anchor, wrap, { width: 250, maxHeight: 390 });
    wrap.addEventListener('click', (event) => {
      const pick = event.target.closest('[data-effort-pick]');
      if (!pick) return;
      closePopover();
      setEffort(pick.dataset.effortPick);
    });
  }

  function showPermissionMenu(anchor) {
    const wrap = document.createElement('div');
    const current = effectivePermission();
    wrap.innerHTML = `<div class="popover-title">线程权限</div>${Object.entries(PERMISSION_META)
      .map(([key, meta]) =>
        popoverItem(
          `data-permission-pick="${key}"`,
          meta.label,
          meta.short,
          key === current ? 'check' : 'sparkle',
          key === current
        )
      )
      .join('')}
      <div class="popover-note">只读模式下，写入和命令工具不会提供给模型。</div>`;
    mountPopover(anchor, wrap, { width: 292, maxHeight: 330 });
    wrap.addEventListener('click', (event) => {
      const pick = event.target.closest('[data-permission-pick]');
      if (!pick) return;
      closePopover();
      setPermission(pick.dataset.permissionPick);
    });
  }

  function showProjectMenu(anchor) {
    const current = effectiveProjectPath();
    const recent = [...new Set(state.threads.map((thread) => thread.projectPath).filter(Boolean))].slice(0, 6);
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="popover-title">工作区</div>
      ${popoverItem('data-project-action="choose"', '选择文件夹…', '使用另一个目录作为工作区', 'folder')}
      ${current ? popoverItem('data-project-action="clear"', '不使用项目', '在用户主目录中工作', 'folder', false) : ''}
      ${recent.length ? '<div class="popover-sep"></div><div class="popover-title">最近项目</div>' : ''}
      ${recent
        .map((projectPath) =>
          popoverItem(
            `data-project-action="recent" data-project-path="${escapeHtml(projectPath)}"`,
            basename(projectPath),
            compactPath(projectPath, 36),
            'folder',
            projectPath === current
          )
        )
        .join('')}
      <div class="popover-note">工作区决定 Taoix 读写文件和运行命令的根目录。</div>`;
    mountPopover(anchor, wrap, { width: 330, maxHeight: 380 });
    wrap.addEventListener('click', (event) => {
      const pick = event.target.closest('[data-project-action]');
      if (!pick) return;
      const action = pick.dataset.projectAction;
      closePopover();
      if (action === 'choose') pickProjectFolder();
      else if (action === 'clear') chooseProjectPath(null);
      else if (action === 'recent') chooseProjectPath(pick.dataset.projectPath);
    });
  }

  function showThreadMenu(anchor, threadId) {
    const summary = state.threads.find((thread) => thread.id === threadId);
    if (!summary) return;
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      ${popoverItem(`data-thread-action="rename" data-thread-id="${escapeHtml(threadId)}"`, '重命名', '', 'pen')}
      ${popoverItem(`data-thread-action="pin" data-thread-id="${escapeHtml(threadId)}"`, summary.pinned ? '取消置顶' : '置顶', '', 'pin')}
      ${summary.projectPath ? popoverItem(`data-thread-action="show-folder" data-thread-id="${escapeHtml(threadId)}"`, '在文件夹中显示', compactPath(summary.projectPath, 28), 'folder') : ''}
      <div class="popover-sep"></div>
      ${popoverItem(`data-thread-action="delete" data-thread-id="${escapeHtml(threadId)}"`, '删除线程', '', 'trash', false, 'popover-danger')}`;
    mountPopover(anchor, wrap, { width: 255, maxHeight: 360, align: 'left' });
    wrap.addEventListener('click', (event) => {
      const pick = event.target.closest('[data-thread-action]');
      if (!pick) return;
      const action = pick.dataset.threadAction;
      const id = pick.dataset.threadId;
      closePopover();
      if (action === 'rename') openRenameDialog(id);
      else if (action === 'pin') togglePinned(id);
      else if (action === 'show-folder') showThreadFolder(id);
      else if (action === 'delete') openDeleteDialog(id);
    });
  }

  async function togglePinned(threadId) {
    const summary = state.threads.find((thread) => thread.id === threadId);
    if (!summary) return;
    const updated = await window.taoix.updateThread(threadId, { pinned: !summary.pinned });
    if (updated && state.activeId === threadId) state.thread = updated;
    upsertSummaryFromThread(updated);
    renderSidebar();
  }

  async function showThreadFolder(threadId) {
    try {
      const result = await window.taoix.openPath(threadId, '.');
      if (!result.ok) toast(result.error || '无法打开文件夹', 'error');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  // --------------------------------------------------------------- dialogs

  function openDialog(content) {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop dialog-backdrop';
    backdrop.innerHTML = `<div class="dialog-card" role="dialog" aria-modal="true">${content}</div>`;
    document.body.appendChild(backdrop);
    const close = () => backdrop.remove();
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) close();
    });
    return { backdrop, card: backdrop.querySelector('.dialog-card'), close };
  }

  function openRenameDialog(threadId) {
    const summary = state.threads.find((thread) => thread.id === threadId);
    if (!summary) return;
    const { card, close } = openDialog(`
      <div class="dialog-title">重命名线程</div>
      <div class="dialog-copy">给这个线程一个更容易记住的名字。</div>
      <input class="input dialog-input" id="rename-input" value="${escapeHtml(summary.title || '新线程')}" />
      <div class="dialog-actions">
        <button class="btn btn-ghost" data-dialog-cancel>取消</button>
        <button class="btn btn-primary" data-dialog-confirm>保存</button>
      </div>`);
    const input = card.querySelector('#rename-input');
    const confirm = async () => {
      const title = input.value.trim();
      if (!title) {
        input.focus();
        return;
      }
      close();
      const updated = await window.taoix.updateThread(threadId, { title });
      if (updated && state.activeId === threadId) state.thread = updated;
      upsertSummaryFromThread(updated);
      renderSidebar();
      renderHeader();
    };
    setTimeout(() => {
      input.focus();
      input.select();
    }, 30);
    card.querySelector('[data-dialog-cancel]').addEventListener('click', close);
    card.querySelector('[data-dialog-confirm]').addEventListener('click', confirm);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        confirm();
      } else if (event.key === 'Escape') {
        close();
      }
    });
  }

  function openDeleteDialog(threadId) {
    const summary = state.threads.find((thread) => thread.id === threadId);
    if (!summary) return;
    const { card, close } = openDialog(`
      <div class="dialog-title">删除这个线程？</div>
      <div class="dialog-copy">“${escapeHtml(summary.title)}”的对话记录将被移除。这个操作无法撤销。</div>
      <div class="dialog-actions">
        <button class="btn btn-ghost" data-dialog-cancel>取消</button>
        <button class="btn btn-danger" data-dialog-confirm>删除线程</button>
      </div>`);
    card.querySelector('[data-dialog-cancel]').addEventListener('click', close);
    card.querySelector('[data-dialog-confirm]').addEventListener('click', async () => {
      close();
      await window.taoix.deleteThread(threadId);
    });
  }

  // ------------------------------------------------------------- settings UI

  function openSettings(tab = 'general') {
    state.settingsOpen = true;
    state.settingsTab = tab;
    state.settingsDraft = {
      theme: state.settings.theme,
      defaultPermission: state.settings.defaultPermission,
      customInstructions: state.settings.customInstructions || '',
      api: {
        providerLabel: state.settings.api.providerLabel,
        baseUrl: state.settings.api.baseUrl,
        wireApi: state.settings.api.wireApi,
        model: state.settings.api.model,
        reasoningEffort: state.settings.api.reasoningEffort || 'medium',
        verbosity: state.settings.api.verbosity || 'low',
        apiKey: state.settings.api.apiKey,
      },
      fetchedModels: state.fetchedModels.slice(),
      status: { text: '', kind: '' },
      busy: false,
    };
    renderSettingsModal();
  }

  function closeSettings() {
    state.settingsOpen = false;
    state.settingsDraft = null;
    $('#modal-root').innerHTML = '';
    applyTheme();
    renderChrome();
  }

  function renderSettingsModal() {
    const root = $('#modal-root');
    if (!root) return;
    const draft = state.settingsDraft;
    if (!draft) return;
    const tabs = [
      { id: 'general', label: '常规', icon: 'gear' },
      { id: 'api', label: '模型与 API', icon: 'sparkle' },
      { id: 'about', label: '关于', icon: 'folder' },
    ];
    const tabTitles = { general: '常规', api: '模型与 API', about: '关于' };
    root.innerHTML = `<div class="modal-backdrop" data-settings-backdrop>
      <div class="settings-modal">
        <nav class="settings-nav">
          <div class="settings-nav-title">设置</div>
          ${tabs
            .map(
              (tab) =>
                `<button class="settings-nav-item ${state.settingsTab === tab.id ? 'active' : ''}" data-settings-tab="${tab.id}">${icon(tab.icon)}${tab.label}</button>`
            )
            .join('')}
          <div class="settings-nav-spacer"></div>
          <div class="settings-nav-foot">Taoix Desktop<br />本地优先的编码工作台</div>
        </nav>
        <section class="settings-main">
          <header class="settings-header">
            <div class="settings-title">${tabTitles[state.settingsTab] || '设置'}</div>
            <button class="icon-btn" data-settings-close title="关闭" aria-label="关闭">${icon('x')}</button>
          </header>
          <div class="settings-content" id="settings-content"></div>
          <footer class="settings-footer">
            <div class="status-box ${draft.status.kind}" id="settings-status">${escapeHtml(draft.status.text || '')}</div>
            <div class="spacer"></div>
            <button class="btn btn-ghost" data-settings-cancel>取消</button>
            <button class="btn btn-primary" data-settings-save>保存</button>
          </footer>
        </section>
      </div>
    </div>`;
    renderSettingsContent();
    root.querySelector('[data-settings-backdrop]').addEventListener('mousedown', (event) => {
      if (event.target === event.currentTarget) closeSettings();
    });
    root.querySelector('[data-settings-close]').addEventListener('click', closeSettings);
    root.querySelector('[data-settings-cancel]').addEventListener('click', closeSettings);
    root.querySelector('[data-settings-save]').addEventListener('click', saveSettingsFromModal);
    root.querySelectorAll('[data-settings-tab]').forEach((button) => {
      button.addEventListener('click', () => {
        collectSettingsForm();
        state.settingsTab = button.dataset.settingsTab;
        renderSettingsModal();
      });
    });
  }

  function collectSettingsForm() {
    const draft = state.settingsDraft;
    if (!draft) return;
    const root = $('#settings-content');
    if (!root) return;
    const custom = root.querySelector('[data-setting-custom]');
    if (custom) draft.customInstructions = custom.value;
    const permission = root.querySelector('[data-setting-permission]');
    if (permission) draft.defaultPermission = permission.value;
    root.querySelectorAll('[data-api-field]').forEach((field) => {
      draft.api[field.dataset.apiField] = field.value;
    });
  }

  function renderSettingsContent() {
    const content = $('#settings-content');
    if (!content || !state.settingsDraft) return;
    const draft = state.settingsDraft;
    if (state.settingsTab === 'general') {
      content.innerHTML = `
        <section class="settings-section">
          <h3 class="settings-section-title">外观</h3>
          <p class="settings-section-desc">选择 Taoix 的界面主题。跟随系统会随 Windows 的浅色/深色模式自动切换。</p>
          <div class="theme-cards">
            ${themeCard('dark', '深色', '深色背景', draft.theme === 'dark')}
            ${themeCard('light', '浅色', '明亮背景', draft.theme === 'light')}
            ${themeCard('system', '跟随系统', '自动切换', draft.theme === 'system')}
          </div>
        </section>
        <section class="settings-section">
          <h3 class="settings-section-title">默认权限</h3>
          <p class="settings-section-desc">新线程会使用这个权限模式。已有线程可以在输入框下方单独切换。</p>
          <select class="select" data-setting-permission style="max-width: 280px">
            ${Object.entries(PERMISSION_META)
              .map(
                ([key, meta]) =>
                  `<option value="${key}" ${draft.defaultPermission === key ? 'selected' : ''}>${meta.label} — ${meta.short}</option>`
              )
              .join('')}
          </select>
        </section>
        <section class="settings-section">
          <h3 class="settings-section-title">自定义指令</h3>
          <p class="settings-section-desc">这段文字会追加到每次发送给模型的系统提示中，例如你的编码习惯或回复偏好。</p>
          <textarea class="input" data-setting-custom rows="5" style="height:auto;min-height:108px;padding:9px 10px;resize:vertical;line-height:1.6" placeholder="例如：回答请使用简体中文，修改代码后尽量运行相关测试。">${escapeHtml(draft.customInstructions || '')}</textarea>
          <p class="settings-section-desc" style="margin-top:10px">发送键：Enter 发送，Shift+Enter 换行。</p>
        </section>`;
      content.querySelectorAll('[data-theme-option]').forEach((card) => {
        card.addEventListener('click', () => {
          draft.theme = card.dataset.themeOption;
          previewTheme(draft.theme);
          renderSettingsModal();
        });
      });
      return;
    }
    if (state.settingsTab === 'api') {
      const api = draft.api;
      content.innerHTML = `
        <section class="settings-section">
          <h3 class="settings-section-title">接入模型 API</h3>
          <p class="settings-section-desc">Taoix 使用你自己的 API Key。密钥使用 Windows 的 safeStorage 加密保存，只在请求模型时由主进程读取。</p>
          <div class="settings-presets">
            <button class="preset-chip" data-preset="openai">OpenAI</button>
            <button class="preset-chip" data-preset="openrouter">OpenRouter</button>
            <button class="preset-chip" data-preset="ollama">Ollama 本地</button>
            <button class="preset-chip" data-preset="custom">自定义</button>
          </div>
          <div class="settings-stack" style="margin-top:14px">
            <div class="field">
              <label>API Key</label>
              <div class="settings-inline">
                <input class="input" type="password" data-api-field="apiKey" value="${escapeHtml(api.apiKey || '')}" placeholder="sk-…（本地 Ollama 可留空）" autocomplete="off" spellcheck="false" />
                <button class="btn btn-ghost" data-toggle-key type="button" style="height:32px">显示</button>
              </div>
            </div>
            <div class="field">
              <label>Base URL</label>
              <input class="input" data-api-field="baseUrl" value="${escapeHtml(api.baseUrl)}" placeholder="https://api.openai.com/v1" spellcheck="false" />
              <div class="field-hint">指向兼容 OpenAI 的服务根地址，通常以 /v1 结尾。</div>
            </div>
            <div class="field-row">
              <div class="field">
                <label>接口类型</label>
                <select class="select" data-api-field="wireApi">
                  <option value="responses" ${api.wireApi === 'responses' ? 'selected' : ''}>Responses API（Codex 同款）</option>
                  <option value="chat" ${api.wireApi === 'chat' ? 'selected' : ''}>Chat Completions（兼容性更广）</option>
                </select>
              </div>
              <div class="field">
                <label>默认模型</label>
                <input class="input" data-api-field="model" list="settings-model-list" value="${escapeHtml(api.model)}" placeholder="从服务列表选择或手输模型 ID" spellcheck="false" />
                <datalist id="settings-model-list">
                  ${allModelOptions().map((model) => `<option value="${escapeHtml(model.id)}"></option>`).join('')}
                </datalist>
                <div class="field-hint">列表来自当前服务的 /models，不再预设未经校验的模型。</div>
              </div>
            </div>
            <div class="field-row">
              <div class="field">
                <label>推理强度</label>
                <select class="select" data-api-field="reasoningEffort">
                  ${['none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
                    .map((effort) => `<option value="${effort}" ${api.reasoningEffort === effort ? 'selected' : ''}>${EFFORT_LABELS[effort] || effort}</option>`)
                    .join('')}
                </select>
              </div>
              <div class="field">
                <label>回复详细度</label>
                <select class="select" data-api-field="verbosity">
                  ${['low', 'medium', 'high']
                    .map((level) => `<option value="${level}" ${api.verbosity === level ? 'selected' : ''}>${level}</option>`)
                    .join('')}
                </select>
              </div>
            </div>
            <div class="settings-inline" style="flex-wrap:wrap;margin-top:2px">
              <button class="btn btn-secondary" data-api-test type="button">${icon('sparkle')}测试连接</button>
              <button class="btn btn-ghost" data-api-fetch type="button">${icon('list')}获取模型列表</button>
            </div>
            <div class="field-hint">发送给模型的内容会离开本机。API Key 仅保存在本机设置文件中。使用 Ollama 或其他本地端点时，可以留空 API Key。</div>
          </div>
        </section>`;
      const contentEl = content;
      contentEl.querySelectorAll('[data-preset]').forEach((button) => {
        button.addEventListener('click', () => applyPreset(button.dataset.preset));
      });
      const keyInput = contentEl.querySelector('[data-api-field="apiKey"]');
      contentEl.querySelector('[data-toggle-key]')?.addEventListener('click', (event) => {
        keyInput.type = keyInput.type === 'password' ? 'text' : 'password';
        event.currentTarget.textContent = keyInput.type === 'password' ? '显示' : '隐藏';
      });
      contentEl.querySelector('[data-api-test]')?.addEventListener('click', runApiTest);
      contentEl.querySelector('[data-api-fetch]')?.addEventListener('click', runFetchModels);
      return;
    }
    content.innerHTML = `
      <div class="about-logo">${taoixMark()}<div><div class="about-title">Taoix Desktop</div><div class="about-version">版本 ${escapeHtml(state.version || '0.1.0')}</div></div></div>
      <p class="settings-section-desc">一个本地优先的编码代理桌面应用，参照 Codex Desktop 的三栏工作区设计；可通过任意 OpenAI 兼容 API Key 接入模型。</p>
      <table class="kv-table">
        <tr><td>数据目录</td><td>${escapeHtml(state.dataDir || '')}</td></tr>
        <tr><td>配置与线程</td><td>settings.json · threads.json（本地 JSON，API Key 加密保存）</td></tr>
        <tr><td>模型接口</td><td>Responses API · Chat Completions</td></tr>
        <tr><td>内置工具</td><td>read_file · list_files · search_files · write_file · run_command · update_plan</td></tr>
        <tr><td>致谢</td><td>界面设计语言参考 OpenAI Codex Desktop；Taoix 为独立实现。</td></tr>
      </table>
      <div class="settings-inline" style="margin-top:18px">
        <button class="btn btn-secondary" data-open-data-dir>${icon('folder')}打开数据目录</button>
      </div>
      <p class="settings-section-desc" style="margin-top:18px">快捷键：Ctrl+N 新线程 · Ctrl+K 搜索 · Ctrl+, 设置 · Ctrl+B 侧边栏 · Ctrl+Alt+B 工作台</p>`;
    content.querySelector('[data-open-data-dir]')?.addEventListener('click', () => window.taoix.openDataDir());
  }

  function themeCard(value, name, sub, active) {
    return `<button class="theme-card ${active ? 'active' : ''}" data-theme-option="${value}">
      <div class="theme-swatch"><div class="sw-side"></div><div class="sw-main"></div></div>
      <div class="theme-name">${name}</div><div class="theme-sub">${sub}</div>
    </button>`;
  }

  function previewTheme(theme) {
    const root = document.documentElement;
    let resolved = theme;
    if (theme === 'system') resolved = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    root.dataset.theme = resolved;
  }

  function applyPreset(preset) {
    const draft = state.settingsDraft;
    if (!draft) return;
    collectSettingsForm();
    if (preset === 'openai') {
      draft.api.baseUrl = 'https://api.openai.com/v1';
      draft.api.wireApi = 'responses';
      draft.api.providerLabel = 'OpenAI';
    } else if (preset === 'openrouter') {
      draft.api.baseUrl = 'https://openrouter.ai/api/v1';
      draft.api.wireApi = 'chat';
      draft.api.providerLabel = 'OpenRouter';
    } else if (preset === 'ollama') {
      draft.api.baseUrl = 'http://127.0.0.1:11434/v1';
      draft.api.wireApi = 'chat';
      draft.api.providerLabel = 'Ollama';
    } else {
      draft.api.providerLabel = 'Custom';
    }
    renderSettingsContent();
  }

  function settingsDraftPayload() {
    collectSettingsForm();
    const draft = state.settingsDraft;
    return {
      baseUrl: draft.api.baseUrl.trim(),
      wireApi: draft.api.wireApi,
      apiKey: draft.api.apiKey,
      model: draft.api.model.trim(),
      reasoningEffort: draft.api.reasoningEffort,
      verbosity: draft.api.verbosity,
    };
  }

  async function runApiTest() {
    const draft = state.settingsDraft;
    if (!draft || draft.busy) return;
    const requestedWire = draft.api.wireApi;
    const requestedModel = draft.api.model.trim();
    draft.busy = true;
    draft.status = { text: '正在连接模型…', kind: 'busy' };
    updateSettingsStatus();
    try {
      const result = await window.taoix.testApi(settingsDraftPayload());
      if (result.ok) {
        const recommended = result.recommendedWireApi || draft.api.wireApi;
        const switched = recommended !== requestedWire;
        let uiChanged = false;
        if (switched) draft.api.wireApi = recommended;
        if (result.recommendedModel && result.recommendedModel !== requestedModel) {
          draft.api.model = result.recommendedModel;
          uiChanged = true;
        }
        if (Array.isArray(result.availableModels)) {
          draft.fetchedModels = result.availableModels;
          state.fetchedModels = result.availableModels;
          uiChanged = true;
        }
        const details = [];
        if (switched) {
          details.push(
            `接口已自动切换为 ${recommended === 'chat' ? 'Chat Completions' : 'Responses API'}。`
          );
        }
        if (result.recommendedModel && result.recommendedModel !== requestedModel) {
          details.push(`模型已自动改用 ${result.recommendedModel}。`);
        }
        if (result.note) details.push(result.note);
        draft.status = {
          text:
            `连接成功 · ${result.latencyMs} ms · 模型回复：${truncate(result.text || '（空响应）', 110)}` +
            (details.length ? `\n${details.join('\n')}` : ''),
          kind: 'ok',
        };
        if (switched || uiChanged) {
          renderSettingsContent();
          updateSettingsStatus(true);
          return;
        }
      } else {
        draft.status = { text: `连接失败：${result.error || '未知错误'}`, kind: 'error' };
      }
    } catch (error) {
      draft.status = { text: `连接失败：${error.message}`, kind: 'error' };
    } finally {
      draft.busy = false;
      updateSettingsStatus();
    }
  }

  async function runFetchModels() {
    const draft = state.settingsDraft;
    if (!draft || draft.busy) return;
    draft.busy = true;
    draft.status = { text: '正在获取模型列表…', kind: 'busy' };
    updateSettingsStatus();
    try {
      const result = await window.taoix.fetchModels(settingsDraftPayload());
      if (result.ok) {
        draft.fetchedModels = result.models || [];
        state.fetchedModels = draft.fetchedModels;
        draft.status = { text: `已获取 ${draft.fetchedModels.length} 个模型，可在“默认模型”中输入或选择。`, kind: 'ok' };
        renderSettingsContent();
        updateSettingsStatus(true);
      } else {
        draft.status = { text: `获取失败：${result.error || '未知错误'}`, kind: 'error' };
      }
    } catch (error) {
      draft.status = { text: `获取失败：${error.message}`, kind: 'error' };
    } finally {
      draft.busy = false;
      updateSettingsStatus();
    }
  }

  function updateSettingsStatus(skipRender = false) {
    const draft = state.settingsDraft;
    if (draft && !skipRender) {
      const el = $('#settings-status');
      if (el) {
        el.className = `status-box ${draft.status.kind}`;
        el.textContent = draft.status.text;
      }
    }
  }

  async function saveSettingsFromModal() {
    const draft = state.settingsDraft;
    if (!draft) return;
    collectSettingsForm();
    const api = draft.api;
    if (!api.baseUrl.trim() || !api.model.trim()) {
      draft.status = { text: '请填写 Base URL 和模型。', kind: 'error' };
      updateSettingsStatus();
      return;
    }
    draft.status = { text: '正在保存…', kind: 'busy' };
    updateSettingsStatus();
    const next = await window.taoix.saveSettings({
      theme: draft.theme,
      defaultPermission: draft.defaultPermission,
      customInstructions: draft.customInstructions,
      welcomeSeen: true,
      availableModels: draft.fetchedModels || [],
      api: {
        providerLabel: api.providerLabel,
        baseUrl: api.baseUrl.trim(),
        wireApi: api.wireApi,
        model: api.model.trim(),
        reasoningEffort: api.reasoningEffort,
        verbosity: api.verbosity,
        apiKey: api.apiKey,
      },
    });
    state.settings = next;
    state.settingsOpen = false;
    state.settingsDraft = null;
    $('#modal-root').innerHTML = '';
    applyTheme();
    renderChrome();
    toast('设置已保存');
  }

  // --------------------------------------------------------------- welcome

  function showWelcome() {
    const api = state.settings.api;
    state.welcome = {
      apiKey: api.apiKey || '',
      baseUrl: api.baseUrl || 'https://api.openai.com/v1',
      wireApi: api.wireApi || 'responses',
      model: api.model || 'gpt-6.2-sol',
      models: state.settings.availableModels || state.fetchedModels || [],
      fetchingModels: false,
      busy: false,
      error: '',
    };
    renderWelcome();
  }

  function renderWelcome() {
    const root = $('#welcome-screen');
    const welcome = state.welcome;
    if (!root || !welcome) return;
    root.classList.remove('hidden');
    root.innerHTML = `<div class="welcome-card">
      <div class="welcome-logo">${taoixMark()}</div>
      <div class="welcome-eyebrow">TAOIX DESKTOP</div>
      <h1 class="welcome-title">欢迎使用你的编码工作台</h1>
      <p class="welcome-copy">带上你自己的 API Key。线程、文件变更和密钥都留在这台电脑上；模型兼容 OpenAI Responses 与 Chat Completions 接口。</p>
      <form class="welcome-form" id="welcome-form" autocomplete="off">
        <div class="field">
          <label for="welcome-key">API Key</label>
          <input class="input" id="welcome-key" type="password" placeholder="sk-…" value="${escapeHtml(welcome.apiKey)}" spellcheck="false" autocomplete="off" />
        </div>
        <div class="field">
          <label for="welcome-base">Base URL</label>
          <input class="input" id="welcome-base" value="${escapeHtml(welcome.baseUrl)}" spellcheck="false" />
          <div class="field-hint">OpenAI 默认 https://api.openai.com/v1；本地 Ollama 可填 http://127.0.0.1:11434/v1。</div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="welcome-model">模型</label>
            <input class="input" id="welcome-model" list="welcome-models" value="${escapeHtml(welcome.model)}" spellcheck="false" />
            <datalist id="welcome-models">${(welcome.models || []).map((id) => `<option value="${escapeHtml(id)}"></option>`).join('')}</datalist>
            <button class="text-link-button" id="welcome-fetch-models" type="button" ${welcome.busy || welcome.fetchingModels ? 'disabled' : ''}>
              ${welcome.fetchingModels ? '正在获取当前服务的模型…' : (welcome.models?.length ? `刷新当前服务的模型（已获取 ${welcome.models.length} 个）` : '从当前服务获取模型列表')}
            </button>
            <div class="field-hint">模型列表来自当前 Base URL 的 /models，没有预设的假模型。</div>
          </div>
          <div class="field">
            <label for="welcome-wire">接口类型</label>
            <select class="select" id="welcome-wire">
              <option value="responses" ${welcome.wireApi === 'responses' ? 'selected' : ''}>Responses API</option>
              <option value="chat" ${welcome.wireApi === 'chat' ? 'selected' : ''}>Chat Completions</option>
            </select>
          </div>
        </div>
        <div class="welcome-error" id="welcome-error">${escapeHtml(welcome.error || '')}</div>
        <div class="welcome-actions">
          <button class="btn btn-primary" id="welcome-connect" type="submit" ${welcome.busy ? 'disabled' : ''}>
            ${welcome.busy ? '<span class="welcome-spinner"></span> 正在连接…' : '连接并开始'}
          </button>
          <button class="btn btn-ghost" id="welcome-skip" type="button" ${welcome.busy ? 'disabled' : ''}>稍后设置</button>
        </div>
      </form>
      <div class="welcome-note">Taoix 不会把 API Key 写入日志或发送到模型。你可以随时在“设置 → 模型与 API”中更改。</div>
    </div>`;
    const form = root.querySelector('#welcome-form');
    const keyInput = root.querySelector('#welcome-key');
    const baseInput = root.querySelector('#welcome-base');
    const modelInput = root.querySelector('#welcome-model');
    const wireInput = root.querySelector('#welcome-wire');
    const readForm = () => {
      state.welcome.apiKey = keyInput.value.trim();
      state.welcome.baseUrl = baseInput.value.trim();
      state.welcome.model = modelInput.value.trim();
      state.welcome.wireApi = wireInput.value;
    };
    root.querySelector('#welcome-fetch-models')?.addEventListener('click', async () => {
      readForm();
      if (state.welcome.busy || state.welcome.fetchingModels) return;
      state.welcome.fetchingModels = true;
      state.welcome.error = '';
      renderWelcome();
      try {
        const result = await window.taoix.fetchModels({
          baseUrl: state.welcome.baseUrl,
          wireApi: state.welcome.wireApi,
          apiKey: state.welcome.apiKey,
          model: state.welcome.model,
        });
        if (result.ok) {
          state.welcome.models = result.models || [];
          if (state.welcome.models.length && !state.welcome.models.includes(state.welcome.model)) {
            state.welcome.model = state.welcome.models[0];
          }
          if (!state.welcome.models.length) state.welcome.error = '服务返回了空的模型列表。';
        } else {
          state.welcome.error = `获取模型失败：${result.error || '未知错误'}`;
        }
      } catch (error) {
        state.welcome.error = `获取模型失败：${error.message}`;
      }
      state.welcome.fetchingModels = false;
      renderWelcome();
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (state.welcome.busy) return;
      readForm();
      state.welcome.busy = true;
      state.welcome.error = '';
      renderWelcome();
      const draft = {
        baseUrl: state.welcome.baseUrl,
        wireApi: state.welcome.wireApi,
        model: state.welcome.model,
        apiKey: state.welcome.apiKey,
        reasoningEffort: state.settings.api.reasoningEffort || 'medium',
      };
      let result;
      try {
        result = await window.taoix.testApi(draft);
      } catch (error) {
        result = { ok: false, error: error.message };
      }
      if (!result.ok) {
        if (Array.isArray(result.availableModels) && result.availableModels.length) {
          state.welcome.models = result.availableModels;
        }
        state.welcome.busy = false;
        state.welcome.error = `连接失败：${result.error || '请检查 API Key、Base URL 和模型。'}`;
        renderWelcome();
        return;
      }
      const recommended = result.recommendedWireApi || draft.wireApi;
      const switched = recommended !== draft.wireApi;
      if (switched) draft.wireApi = recommended;
      const submittedModel = draft.model;
      if (result.recommendedModel && result.recommendedModel !== draft.model) {
        draft.model = result.recommendedModel;
      }
      const switchedModel = draft.model !== submittedModel;
      if (Array.isArray(result.availableModels) && result.availableModels.length) {
        state.welcome.models = result.availableModels;
      }
      const availableModels = state.welcome.models || [];
      const next = await window.taoix.saveSettings({
        welcomeSeen: true,
        availableModels,
        api: {
          baseUrl: draft.baseUrl,
          wireApi: draft.wireApi,
          model: draft.model,
          apiKey: draft.apiKey,
        },
      });
      state.settings = next;
      state.fetchedModels = availableModels;
      state.welcome = null;
      $('#welcome-screen').classList.add('hidden');
      $('#welcome-screen').innerHTML = '';
      applyTheme();
      renderChrome();
      renderAccount();
      toast(
        `已连接 ${draft.model}` +
          (switched
            ? ` · 已自动选择 ${recommended === 'chat' ? 'Chat Completions' : 'Responses API'}`
            : '') +
          (switchedModel ? ' · 已自动改用可用模型' : '')
      );
      $('#composer-input')?.focus();
    });
    root.querySelector('#welcome-skip').addEventListener('click', async () => {
      const next = await window.taoix.saveSettings({ welcomeSeen: true });
      state.settings = next;
      state.welcome = null;
      root.classList.add('hidden');
      root.innerHTML = '';
      renderChrome();
      $('#composer-input')?.focus();
    });
    setTimeout(() => {
      if (state.welcome) keyInput.focus();
    }, 30);
  }

  // ---------------------------------------------------------------- palette

  function openPalette() {
    state.palette = { query: '', selected: 0, items: [] };
    buildPaletteItems();
    renderPalette();
    setTimeout(() => {
      const input = $('#palette-input');
      if (input) {
        input.focus();
        input.select();
      }
    }, 20);
  }

  function closePalette() {
    state.palette = null;
    $('#palette-root').innerHTML = '';
  }

  function buildPaletteItems() {
    if (!state.palette) return;
    const query = state.palette.query.trim().toLowerCase();
    const actions = [
      { type: 'action', id: 'new-thread', title: '新建线程', subtitle: '打开一个新的空白任务', icon: 'plus' },
      { type: 'action', id: 'settings', title: '打开设置', subtitle: 'API Key、模型和外观', icon: 'gear' },
      { type: 'action', id: 'toggle-theme', title: '切换深浅主题', subtitle: state.settings.theme === 'dark' ? '切换到浅色' : '切换到深色', icon: 'sparkle' },
      { type: 'action', id: 'choose-folder', title: '打开项目文件夹', subtitle: '选择 Taoix 的工作区', icon: 'folder-plus' },
      { type: 'action', id: 'toggle-workbench', title: '切换右侧工作台', subtitle: '更改、文件与终端', icon: 'panel-right' },
    ].filter((item) => !query || `${item.title} ${item.subtitle}`.toLowerCase().includes(query));
    const threads = state.threads
      .filter((thread) => !thread.archived)
      .filter((thread) => {
        if (!query) return true;
        return `${thread.title} ${thread.preview} ${thread.projectPath || ''}`.toLowerCase().includes(query);
      })
      .slice(0, 10)
      .map((thread) => ({
        type: 'thread',
        id: thread.id,
        title: thread.title,
        subtitle: thread.preview || compactPath(thread.projectPath || '', 40) || '线程',
        icon: 'thread',
        pinned: thread.pinned,
      }));
    state.palette.items = [...actions, ...threads];
    if (state.palette.selected >= state.palette.items.length) state.palette.selected = 0;
  }

  function renderPalette() {
    const root = $('#palette-root');
    const palette = state.palette;
    if (!root || !palette) return;
    const items = palette.items;
    root.innerHTML = `<div class="palette-backdrop" data-palette-backdrop>
      <div class="palette" role="dialog">
        <div class="palette-input-row">${icon('search')}<input class="palette-input" id="palette-input" placeholder="搜索线程，或输入命令…" value="${escapeHtml(palette.query)}" autocomplete="off" spellcheck="false" /></div>
        <div class="palette-list" id="palette-list">
          ${items
            .map((item, index) => {
              const active = index === palette.selected;
              return `<button class="palette-item ${active ? 'active' : ''}" data-palette-index="${index}">
                ${icon(item.icon === 'thread' ? 'file' : item.icon)}
                <span class="palette-item-copy"><span class="palette-item-title">${escapeHtml(item.title)}</span><span class="palette-item-preview">${escapeHtml(item.subtitle || '')}</span></span>
              </button>`;
            })
            .join('')}
          ${items.length ? '' : '<div class="palette-empty">没有找到匹配的线程或命令。</div>'}
        </div>
      </div>
    </div>`;
    const input = $('#palette-input');
    input.addEventListener('input', () => {
      if (!state.palette) return;
      state.palette.query = input.value;
      state.palette.selected = 0;
      buildPaletteItems();
      renderPalette();
      const nextInput = $('#palette-input');
      nextInput.focus();
      nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length);
    });
    input.addEventListener('keydown', (event) => {
      if (!state.palette) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        state.palette.selected = Math.min(state.palette.items.length - 1, state.palette.selected + 1);
        renderPalette();
        $('#palette-input').focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        state.palette.selected = Math.max(0, state.palette.selected - 1);
        renderPalette();
        $('#palette-input').focus();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        runPaletteItem(state.palette.items[state.palette.selected]);
      }
    });
    root.querySelector('[data-palette-backdrop]').addEventListener('mousedown', (event) => {
      if (event.target === event.currentTarget) closePalette();
    });
    root.querySelectorAll('[data-palette-index]').forEach((button) => {
      button.addEventListener('click', () => {
        const item = state.palette?.items[Number(button.dataset.paletteIndex)];
        if (item) runPaletteItem(item);
      });
    });
  }

  async function runPaletteItem(item) {
    if (!item) return;
    closePalette();
    if (item.type === 'thread') {
      openThread(item.id);
      return;
    }
    switch (item.id) {
      case 'new-thread':
        newThreadState(null);
        break;
      case 'settings':
        openSettings('general');
        break;
      case 'toggle-theme': {
        const next = state.settings.theme === 'dark' ? 'light' : 'dark';
        await saveSettings({ theme: next });
        break;
      }
      case 'choose-folder':
        pickProjectFolder();
        break;
      case 'toggle-workbench':
        toggleWorkbench();
        break;
      default:
        break;
    }
  }

  // -------------------------------------------------------------- event wiring

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('已复制');
    } catch {
      toast('复制失败', 'error');
    }
  }

  function bindStaticEvents() {
    $('#new-thread-btn')?.addEventListener('click', () => newThreadState(null));
    $('#search-btn')?.addEventListener('click', openPalette);
    $('#sidebar-collapse-btn')?.addEventListener('click', () => toggleSidebar(true));
    $('#sidebar-show-btn')?.addEventListener('click', () => toggleSidebar(false));
    $('#settings-btn')?.addEventListener('click', () => openSettings('general'));
    $('#account-btn')?.addEventListener('click', () => openSettings('api'));
    $('#workbench-toggle')?.addEventListener('click', () => toggleWorkbench());
    $('#workbench-close')?.addEventListener('click', () => toggleWorkbench(false));
    $('#win-min-btn')?.addEventListener('click', () => window.taoix.minimizeWindow());
    $('#win-max-btn')?.addEventListener('click', () => window.taoix.toggleMaximize());
    $('#win-close-btn')?.addEventListener('click', () => window.taoix.closeWindow());
    $('#attach-btn')?.addEventListener('click', pickAttachments);
    $('#project-chip')?.addEventListener('click', (event) => showProjectMenu(event.currentTarget));
    $('#model-chip')?.addEventListener('click', (event) => showModelMenu(event.currentTarget));
    $('#effort-chip')?.addEventListener('click', (event) => showEffortMenu(event.currentTarget));
    $('#permission-chip')?.addEventListener('click', (event) => showPermissionMenu(event.currentTarget));
    $('#send-btn')?.addEventListener('click', () => {
      if (isRunning()) stopGeneration();
      else sendMessage();
    });
    $('#composer-input')?.addEventListener('input', () => {
      const input = $('#composer-input');
      state.drafts[draftKey()] = input.value;
      saveDraftsSoon();
      autoResizeComposer();
    });
    $('#composer-input')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendMessage();
      }
    });
    $('#starters')?.addEventListener('click', (event) => {
      const starter = event.target.closest('.starter');
      if (!starter) return;
      const input = $('#composer-input');
      input.value = starter.dataset.prompt || '';
      state.drafts[draftKey()] = input.value;
      saveDraftsSoon();
      autoResizeComposer();
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
    $('#sidebar-scroll')?.addEventListener('click', handleSidebarClick);
    $('#sidebar-scroll')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        const row = event.target.closest('[data-thread-id]');
        if (row && event.target === row) {
          event.preventDefault();
          openThread(row.dataset.threadId);
        }
      }
    });
    $('#workbench-tabs')?.addEventListener('click', (event) => {
      const tab = event.target.closest('[data-wb-tab]');
      if (tab) setWorkbenchTab(tab.dataset.wbTab);
    });
    $('#workbench-body')?.addEventListener('click', handleWorkbenchClick);
    $('#messages')?.addEventListener('click', handleMessagesClick);
    $('#composer-box')?.addEventListener('click', (event) => {
      const remove = event.target.closest('[data-remove-attachment]');
      if (remove) {
        const file = remove.dataset.removeAttachment;
        state.attachments = state.attachments.filter((item) => item !== file);
        renderComposerAttachments();
      }
    });
    document.addEventListener('toggle', handleDetailsToggle, true);
    document.addEventListener('click', handleDocumentClick, true);
    document.addEventListener('keydown', handleGlobalKeydown, true);
    window.addEventListener('focus', () => {
      // When focus returns, no automatic refresh is needed; the main process
      // is the single source of truth and has already streamed any updates.
    });
  }

  function handleSidebarClick(event) {
    const addButton = event.target.closest('[data-project-add]');
    if (addButton) {
      event.stopPropagation();
      newThreadState(addButton.dataset.projectAdd);
      return;
    }
    const threadMenu = event.target.closest('[data-thread-menu]');
    if (threadMenu) {
      event.stopPropagation();
      showThreadMenu(threadMenu, threadMenu.dataset.threadMenu);
      return;
    }
    const threadRow = event.target.closest('[data-thread-id]');
    if (threadRow) {
      openThread(threadRow.dataset.threadId);
      return;
    }
    const projectToggle = event.target.closest('[data-project-toggle]');
    if (projectToggle) {
      const path = projectToggle.dataset.projectToggle;
      if (state.projectsExpanded.has(path)) state.projectsExpanded.delete(path);
      else state.projectsExpanded.add(path);
      persistExpandedProjects();
      renderSidebar();
      return;
    }
    const action = event.target.closest('[data-action]');
    if (action?.dataset.action === 'add-project') pickProjectFolder();
    else if (action?.dataset.action === 'choose-folder') pickProjectFolder();
  }

  function handleDetailsToggle(event) {
    const el = event.target;
    if (!(el instanceof HTMLDetailsElement)) return;
    if (el.classList.contains('activity')) {
      const id = el.dataset.activityId;
      if (el.open) state.openActivities.add(id);
      else state.openActivities.delete(id);
    } else if (el.classList.contains('reasoning')) {
      const id = el.dataset.reasoningId;
      if (el.open) state.openReasoning.add(id);
      else state.openReasoning.delete(id);
    } else if (el.classList.contains('change-card')) {
      const path = el.dataset.changePath;
      if (el.open) state.openChanges.add(path);
      else state.openChanges.delete(path);
    }
  }

  async function handleMessagesClick(event) {
    const approve = event.target.closest('[data-approve-id]');
    if (approve) {
      const requestId = approve.dataset.approveId;
      state.approvals.delete(requestId);
      await window.taoix.respondApproval(requestId, true);
      scheduleMessagesRender();
      return;
    }
    const deny = event.target.closest('[data-deny-id]');
    if (deny) {
      const requestId = deny.dataset.denyId;
      state.approvals.delete(requestId);
      await window.taoix.respondApproval(requestId, false);
      scheduleMessagesRender();
      return;
    }
    const copyCode = event.target.closest('[data-action="copy-code"]');
    if (copyCode) {
      const code = copyCode.closest('.code-wrap')?.querySelector('code')?.textContent || '';
      copyText(code);
      return;
    }
    const copyMessage = event.target.closest('[data-action="copy-message"]');
    if (copyMessage) {
      const message = state.thread?.messages?.find((item) => item.id === copyMessage.dataset.messageId);
      if (message) copyText(message.content || '');
    }
  }

  async function handleWorkbenchClick(event) {
    const back = event.target.closest('[data-file-preview-back]');
    if (back) {
      state.previewFile = null;
      renderWorkbench();
      return;
    }
    const openExternal = event.target.closest('[data-open-file]');
    if (openExternal && state.thread) {
      await window.taoix.openPath(state.thread.id, openExternal.dataset.openFile);
      return;
    }
    const file = event.target.closest('[data-file-path]');
    if (file && state.thread) {
      const filePath = file.dataset.filePath;
      state.previewFile = { path: filePath, loading: true, output: '', error: null };
      renderWorkbench();
      const result = await window.taoix.readFile(state.thread.id, filePath);
      if (state.previewFile?.path !== filePath) return;
      state.previewFile = {
        path: filePath,
        loading: false,
        output: result.ok ? result.output : '',
        error: result.ok ? null : result.error || '读取失败',
      };
      renderWorkbench();
    }
  }

  function handleDocumentClick(event) {
    const external = event.target.closest?.('[data-external-url]');
    if (external) {
      event.preventDefault();
      window.taoix.openExternal(external.dataset.externalUrl);
      return;
    }
    if (state.popover && !state.popover.contains(event.target)) {
      // Popover menus opened from buttons should close when the button is clicked again too.
      const anchor = event.target.closest('#model-chip, #effort-chip, #permission-chip, #project-chip');
      if (anchor) return;
      closePopover();
    }
  }

  function handleGlobalKeydown(event) {
    if (event.defaultPrevented) return;
    const key = event.key.toLowerCase();
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && key === 'k') {
      event.preventDefault();
      openPalette();
      return;
    }
    if (ctrl && key === 'n') {
      event.preventDefault();
      newThreadState(null);
      return;
    }
    if (ctrl && event.key === ',') {
      event.preventDefault();
      openSettings('general');
      return;
    }
    if (ctrl && event.altKey && key === 'b') {
      event.preventDefault();
      toggleWorkbench();
      return;
    }
    if (ctrl && !event.altKey && key === 'b') {
      event.preventDefault();
      toggleSidebar();
      return;
    }
    if (event.key === 'Escape') {
      if (state.palette) {
        closePalette();
        return;
      }
      if (state.popover) {
        closePopover();
        return;
      }
      if (state.settingsOpen) {
        closeSettings();
        return;
      }
      if (state.welcome) {
        // Do not silently dismiss the welcome screen with Escape.
      }
    }
  }

  // ------------------------------------------------------------------- boot

  async function init() {
    bindStaticEvents();
    let boot;
    try {
      boot = await window.taoix.bootstrap();
    } catch (error) {
      document.body.innerHTML = `<div style="padding:32px;color:#ff8a80;font-family:sans-serif">Taoix 启动失败：${escapeHtml(error.message)}</div>`;
      return;
    }
    state.settings = boot.settings;
    state.threads = boot.threads || [];
    state.modelSuggestions = boot.modelSuggestions || [];
    state.version = boot.version;
    state.dataDir = boot.dataDir;
    state.platform = boot.platform;
    state.fetchedModels = boot.settings.availableModels || [];
    state.drafts = loadJson(LS.drafts, {});
    state.sidebarCollapsed = localStorage.getItem(LS.sidebar) === '1';
    state.workbenchOpen = localStorage.getItem(LS.workbenchOpen) === '1';
    state.workbenchTab = localStorage.getItem(LS.workbenchTab) || 'changes';
    if (!['changes', 'files', 'terminal'].includes(state.workbenchTab)) state.workbenchTab = 'changes';
    const savedExpanded = localStorage.getItem(LS.projectsExpanded);
    if (savedExpanded) {
      state.projectsExpanded = new Set(loadJson(LS.projectsExpanded, []));
    } else {
      state.projectsExpanded = new Set(
        state.threads.map((thread) => thread.projectPath).filter(Boolean)
      );
    }
    state.draftProjectPath = localStorage.getItem(LS.draftProject) || null;
    applyTheme();
    window.taoix.onEvent(handleEvent);

    const remembered = localStorage.getItem(LS.activeThread);
    if (remembered && state.threads.some((thread) => thread.id === remembered)) {
      await openThread(remembered);
    } else {
      newThreadState(null);
    }
    updateMaxIcon(await window.taoix.isMaximized());
    if (!state.settings.welcomeSeen && !state.settings.api.apiKey) {
      showWelcome();
    } else {
      // Populate the picker from the provider's own /models on every launch.
      // The static Codex catalog is metadata only, never an availability claim.
      setTimeout(refreshAvailableModelsSilently, 50);
    }
    // Warm up the font faces so the first rendered response does not jump.
    document.fonts?.ready?.then(() => {
      if (state.thread) renderMessages();
    });
  }

  init();
})();
