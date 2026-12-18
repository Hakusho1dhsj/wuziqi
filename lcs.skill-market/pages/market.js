(function () {
  'use strict';

  var CONTENT_LIMIT = 6000;
  var SOURCE_NAMES = {
    skillhub: 'SkillHub',
    claudeskills: 'ClaudeSkills.club',
    skillssh: 'skills.sh',
    github: 'GitHub'
  };
  var SOURCES = [
    { id: 'all', label: '全部' },
    { id: 'skillhub', label: 'SkillHub' },
    { id: 'claudeskills', label: 'ClaudeSkills.club' },
    { id: 'skillssh', label: 'skills.sh' },
    { id: 'github', label: 'GitHub' }
  ];

  var app = document.getElementById('app');
  var searchSerial = 0;
  var detailSerial = 0;
  var installedSerial = 0;
  var settingsSerial = 0;

  var state = {
    available: true,
    tab: 'discover',
    view: 'list',
    query: '',
    source: 'all',
    items: [],
    errors: [],
    searchLoading: false,
    searchError: '',
    page: 1,
    hasMore: false,
    loadingMore: false,
    moreError: '',
    detail: null,
    listScroll: 0,
    restoreScroll: false,
    installedDir: '~/.aicode/skills',
    installedSkills: [],
    installedLoaded: false,
    installedLoading: false,
    installedError: '',
    removing: '',
    settingsOpen: false,
    settingsError: '',
    tokenDraft: '',
    tokenOperation: '',
    autoTranslate: true,
    translations: {}
  };

  try {
    state.autoTranslate = window.localStorage.getItem('skillmarket.autoTranslate') !== '0';
  } catch (e) {}

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function errorMessage(error) {
    return error && error.message ? error.message : String(error || '未知错误');
  }

  function bridge() {
    if (!window.aicode || typeof window.aicode.invoke !== 'function') return null;
    return window.aicode;
  }

  function showToast(message) {
    var api = bridge();
    if (!api || typeof api.toast !== 'function') return;
    try {
      var result = api.toast(message);
      if (result && typeof result.catch === 'function') result.catch(function () {});
    } catch (e) {}
  }

  function sourceName(source) {
    if (Object.prototype.hasOwnProperty.call(SOURCE_NAMES, source)) return SOURCE_NAMES[source];
    return String(source || '未知来源');
  }

  function sourceClass(source) {
    if (Object.prototype.hasOwnProperty.call(SOURCE_NAMES, source)) return source;
    return 'github';
  }

  function sourceBadge(skill) {
    var source = skill && skill.source;
    return '<span class="badge source-badge ' + sourceClass(source) + '">' + esc(sourceName(source)) + '</span>';
  }

  function formatCount(value) {
    var number = Number(value);
    if (!isFinite(number)) return String(value);
    if (number >= 100000000) return (number / 100000000).toFixed(1).replace(/\.0$/, '') + '亿';
    if (number >= 10000) return (number / 10000).toFixed(1).replace(/\.0$/, '') + '万';
    return String(number);
  }

  function hasStat(value) {
    return value !== undefined && value !== null && value !== '';
  }

  function needsTranslation(text) {
    if (!text) return false;
    var s = String(text);
    if (/[\u4e00-\u9fff]/.test(s)) return false;
    return /[A-Za-z]{3,}/.test(s);
  }

  function translatedOf(text) {
    if (!text || !Object.prototype.hasOwnProperty.call(state.translations, text)) return '';
    return state.translations[text];
  }

  function metaItems(skill) {
    var items = [];
    if (!skill) return items;
    if (skill.author) items.push('作者：' + skill.author);
    if (hasStat(skill.stars)) items.push('星标 ' + formatCount(skill.stars));
    if (hasStat(skill.downloads)) items.push('下载 ' + formatCount(skill.downloads));
    if (hasStat(skill.installs)) items.push('安装 ' + formatCount(skill.installs));
    return items;
  }

  function renderMeta(skill, className) {
    var items = metaItems(skill);
    if (!items.length) return '';
    return '<div class="meta' + (className ? ' ' + className : '') + '">' + items.map(function (item) {
      return '<span>' + esc(item) + '</span>';
    }).join('') + '</div>';
  }

  function skillName(skill) {
    return skill && (skill.name || skill.id) ? skill.name || skill.id : '未命名技能';
  }

  function renderHeader() {
    return '<header class="bar"><h1>技能市场</h1>' +
      '<button type="button" class="iconbtn" data-act="open-settings" aria-label="设置" title="设置">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle>' +
      '<path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1.03 1.56V21h-4v-.08A1.7 1.7 0 0 0 8.96 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15 1.7 1.7 0 0 0 3.08 14H3v-4h.08A1.7 1.7 0 0 0 4.6 8.96a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6 1.7 1.7 0 0 0 10 3.08V3h4v.08A1.7 1.7 0 0 0 15.04 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9c.16.6.7 1 1.32 1H21v4h-.08c-.62 0-1.16.4-1.52 1z"></path></svg></button></header>';
  }

  function renderMainTabs() {
    var installedLabel = '已安装' + (state.installedLoaded ? '（' + state.installedSkills.length + '）' : '');
    return '<nav class="main-tabs" aria-label="技能市场视图">' +
      '<button type="button" class="main-tab' + (state.tab === 'discover' ? ' on' : '') + '" data-act="switch-tab" data-tab="discover" aria-pressed="' + (state.tab === 'discover') + '">发现技能</button>' +
      '<button type="button" class="main-tab' + (state.tab === 'installed' ? ' on' : '') + '" data-act="switch-tab" data-tab="installed" aria-pressed="' + (state.tab === 'installed') + '">' + esc(installedLabel) + '</button></nav>';
  }

  function renderSearch() {
    return '<div class="searchrow"><input id="q" type="search" enterkeyhint="search" autocomplete="off" ' +
      'placeholder="搜索技能：pdf、简历、前端设计…" aria-label="搜索技能" value="' + esc(state.query) + '">' +
      '<button type="button" class="btn" data-act="search"' + (state.searchLoading ? ' disabled' : '') + '>搜索</button></div>';
  }

  function renderSources() {
    return '<div class="source-tabs" aria-label="技能来源">' + SOURCES.map(function (source) {
      return '<button type="button" class="filter-chip' + (state.source === source.id ? ' on' : '') + '" ' +
        'data-act="switch-source" data-source="' + source.id + '" aria-pressed="' + (state.source === source.id) + '">' + esc(source.label) + '</button>';
    }).join('') + '</div>';
  }

  function renderSearchErrors() {
    if (!state.errors.length) return '';
    var messages = state.errors.map(function (error) {
      if (!error) return '';
      return sourceName(error.source) + '：' + (error.message || '暂时不可用');
    }).filter(Boolean);
    if (!messages.length) return '';
    return '<div class="hintbar">部分来源暂时不可用：' + esc(messages.join('；')) + '</div>';
  }

  function renderCard(skill, index) {
    skill = skill || {};
    var badge = skill.badge ? '<span class="badge note">' + esc(skill.badge) + '</span>' : '';
    var zh = translatedOf(skill.desc);
    return '<button type="button" class="card skill-card" data-act="open-detail" data-index="' + index + '" aria-label="查看 ' + esc(skillName(skill)) + '">' +
      '<span class="titleline"><span class="name">' + esc(skillName(skill)) + '</span>' + sourceBadge(skill) + badge + '</span>' +
      '<span class="desc">' + esc(skill.desc || '暂无描述') + '</span>' +
      (zh ? '<span class="desc desc-zh">' + esc(zh) + '</span>' : '') +
      renderMeta(skill) + '</button>';
  }

  function renderDiscoverList() {
    var html = renderSearch() + renderSources() + renderSearchErrors();
    if (state.searchLoading) {
      return html + '<div class="loading"><span class="spinner"></span>搜索中…</div>';
    }
    if (state.searchError) {
      return html + '<div class="hintbar err">搜索失败：' + esc(state.searchError) + '</div>' +
        '<div class="empty">请稍后重试或切换来源</div>';
    }
    if (!state.items.length) {
      return html + '<div class="empty">没有找到相关技能，换个关键词试试</div>';
    }
    var more = '';
    if (state.moreError) {
      more = '<div class="hintbar err">加载更多失败：' + esc(state.moreError) + '</div>' +
        '<button type="button" class="btn loadmore" data-act="load-more">重试加载更多</button>';
    } else if (state.hasMore) {
      more = '<button type="button" class="btn loadmore" data-act="load-more"' +
        (state.loadingMore ? ' disabled' : '') + '>' + (state.loadingMore ? '加载中…' : '加载更多') + '</button>';
    }
    return html + '<div class="list">' + state.items.map(renderCard).join('') + '</div>' + more;
  }

  function renderBackButton() {
    return '<button type="button" class="backbtn" data-act="back-list">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"></path></svg>返回</button>';
  }

  function renderCandidates(detail) {
    if (!detail.candidates.length) return '';
    return '<div class="section"><h3>选择要安装的技能</h3><div class="candidate-list">' + detail.candidates.map(function (candidate, index) {
      candidate = candidate || {};
      var key = 'candidate-' + index;
      var label = detail.installing === key ? '安装中…' : '安装';
      return '<div class="candidate-row"><div class="candidate-info"><code>' + esc(candidate.path || '') + '</code>' +
        '<span>' + esc(candidate.name ? '（' + candidate.name + '）' : '') + '</span></div>' +
        '<button type="button" class="btn sm" data-act="install-candidate" data-index="' + index + '"' + (detail.installing ? ' disabled' : '') + '>' + label + '</button></div>';
    }).join('') + '</div></div>';
  }

  function renderContent(detail) {
    var data = detail.data || {};
    if (!data.content) return '';
    var content = String(data.content);
    var truncated = content.length > CONTENT_LIMIT && !detail.contentExpanded;
    var visible = truncated ? content.slice(0, CONTENT_LIMIT) : content;
    var html = '<div class="section"><h3>SKILL.md</h3>';
    if (detail.contentZh) {
      html += '<div class="translated-label">中文翻译（前 ' + detail.translatedLength + ' 字）</div>' +
        '<pre class="skill-content zh">' + esc(detail.contentZh) + '</pre>' +
        '<div class="translated-label">原文</div>';
    }
    html += '<pre class="skill-content">' + esc(visible) + '</pre>' +
      (truncated ? '<div class="content-more"><button type="button" class="btn ghost sm" data-act="expand-content">展开全部</button></div>' : '');
    if (detail.contentExpanded && detail.contentZh && !detail.translating && content.length > detail.translatedLength) {
      html += '<div class="content-more"><button type="button" class="btn ghost sm" data-act="translate-more">翻译后文</button></div>';
    }
    return html + '</div>';
  }

  function renderFiles(detail) {
    var files = detail.data && Array.isArray(detail.data.files) ? detail.data.files : [];
    if (!files.length) return '';
    return '<div class="section"><h3>文件列表</h3><ul class="file-list">' + files.map(function (file) {
      return '<li>' + esc(file) + '</li>';
    }).join('') + '</ul></div>';
  }

  function renderDetail() {
    var detail = state.detail;
    if (!detail) return renderDiscoverList();
    var html = '<section class="detail">' + renderBackButton();
    if (detail.loading) {
      return html + '<div class="loading"><span class="spinner"></span>加载中…</div></section>';
    }
    if (detail.error) {
      return html + '<div class="hintbar err">加载详情失败：' + esc(detail.error) + '</div>' +
        '<div class="actions"><button type="button" class="btn ghost" data-act="retry-detail">重试</button></div></section>';
    }

    var skill = detail.data && detail.data.skill ? detail.data.skill : detail.skill;
    var badge = skill.badge ? '<span class="badge note">' + esc(skill.badge) + '</span>' : '';
    html += '<div class="detail-title"><h2>' + esc(skillName(skill)) + '</h2>' + sourceBadge(skill) + badge + '</div>';
    html += '<div class="detail-desc">' + esc(skill.desc || '暂无描述') + '</div>';
    if (detail.descZh) html += '<div class="detail-desc desc-zh">' + esc(detail.descZh) + '</div>';
    html += renderMeta(skill, 'detail-meta');
    html += '<div class="actions">';
    if (!detail.candidates.length) {
      html += '<button type="button" class="btn" data-act="install-main"' + (detail.installing ? ' disabled' : '') + '>' +
        (detail.installing === 'main' ? '安装中…' : '安装到本应用') + '</button>';
    }
    if (skill.url) html += '<button type="button" class="btn ghost" data-act="open-url">打开原页面</button>';
    if (!detail.translating && !detail.descZh && !detail.contentZh) {
      html += '<button type="button" class="btn ghost" data-act="translate-detail">翻译成中文</button>';
    }
    html += '</div>';
    if (detail.translating) html += '<div class="translate-line"><span class="spinner"></span>翻译中…</div>';
    if (detail.translateError) html += '<div class="hintbar err">翻译失败：' + esc(detail.translateError) + '</div>';
    if (detail.installError) html += '<div class="hintbar err">' + esc(detail.installError) + '</div>';
    if (detail.installMessage) html += '<div class="hintbar ok">' + esc(detail.installMessage) + '</div>';
    html += renderCandidates(detail);
    html += renderContent(detail);
    html += renderFiles(detail);
    return html + '</section>';
  }

  function renderInstalled() {
    var html = '<div class="installed-intro">已安装到 ~/.aicode/skills，新开会话即可在可用技能清单中使用' +
      '<div class="installed-dir">目录：<code>' + esc(state.installedDir || '~/.aicode/skills') + '</code></div></div>';
    if (state.installedError) html += '<div class="hintbar err">' + esc(state.installedError) + '</div>';
    if (state.installedLoading) {
      return html + '<div class="loading"><span class="spinner"></span>加载中…</div>';
    }
    if (!state.installedSkills.length) {
      return html + (state.installedError ? '' : '<div class="empty">还没有安装任何技能</div>');
    }
    html += '<div class="list">' + state.installedSkills.map(function (skill, index) {
      skill = skill || {};
      var name = skillName(skill);
      var removing = state.removing && state.removing === String(skill.dirName || '');
      return '<article class="card installed-row"><div class="installed-body"><div class="titleline"><span class="name">' + esc(name) + '</span></div>' +
        '<code class="dirname">' + esc(skill.dirName || '') + '</code>' +
        (skill.desc ? '<div class="desc">' + esc(skill.desc) + '</div>' : '') + '</div>' +
        '<button type="button" class="btn danger sm" data-act="remove-skill" data-index="' + index + '"' + (state.removing ? ' disabled' : '') + '>' +
        (removing ? '删除中…' : '删除') + '</button></article>';
    }).join('') + '</div>';
    return html;
  }

  function renderSettings() {
    if (!state.settingsOpen) return '';
    var busy = !!state.tokenOperation;
    return '<div class="modal-backdrop" data-act="close-settings"></div><section class="settings-sheet" role="dialog" aria-modal="true" aria-labelledby="settings-title">' +
      '<h2 id="settings-title">设置</h2>' +
      '<label class="toggle-row"><input id="auto-translate-toggle" type="checkbox"' + (state.autoTranslate ? ' checked' : '') + '>' +
      '<span>自动翻译英文技能（简介与 SKILL.md）</span></label>' +
      '<p>GitHub Token（可选）：配置后 GitHub 搜索/读取走账号额度，不填则使用公共镜像。</p>' +
      '<div class="field"><label for="github-token">GitHub Token</label><input id="github-token" type="password" autocomplete="off" spellcheck="false" ' +
      'placeholder="输入 GitHub Token" value="' + esc(state.tokenDraft) + '"' + (busy ? ' disabled' : '') + '></div>' +
      (state.tokenOperation === 'load' ? '<div class="settings-status">读取中…</div>' : '') +
      (state.settingsError ? '<div class="hintbar err">' + esc(state.settingsError) + '</div>' : '') +
      '<div class="actions"><button type="button" class="btn" data-act="save-token"' + (busy ? ' disabled' : '') + '>' +
      (state.tokenOperation === 'save' ? '保存中…' : '保存') + '</button>' +
      '<button type="button" class="btn ghost" data-act="clear-token"' + (busy ? ' disabled' : '') + '>' +
      (state.tokenOperation === 'clear' ? '清空中…' : '清空') + '</button>' +
      '<button type="button" class="btn ghost" data-act="close-settings">关闭</button></div></section>';
  }

  function render() {
    if (!state.available) {
      app.innerHTML = '<main class="page"><div class="empty">请在 AiCode 中打开本页面</div></main>';
      return;
    }
    var html = renderHeader();
    if (!(state.tab === 'discover' && state.view === 'detail')) html += renderMainTabs();
    if (state.tab === 'installed') html += renderInstalled();
    else if (state.view === 'detail') html += renderDetail();
    else html += renderDiscoverList();
    app.innerHTML = '<main class="page">' + html + '</main>' + renderSettings();
    if (state.restoreScroll) {
      state.restoreScroll = false;
      window.scrollTo(0, state.listScroll || 0);
    }
  }

  function mergeItems(base, extra) {
    var seen = {};
    var out = [];
    (base || []).concat(extra || []).forEach(function (item) {
      var key = (item && item.source) + '\u0000' + (item && item.id);
      if (seen[key]) return;
      seen[key] = true;
      out.push(item);
    });
    return out;
  }

  async function runSearch(pageArg) {
    var api = bridge();
    if (!api) return;
    var page = pageArg > 1 ? pageArg : 1;
    var append = page > 1;
    var serial = ++searchSerial;
    if (append) {
      state.loadingMore = true;
      state.moreError = '';
    } else {
      state.searchLoading = true;
      state.searchError = '';
      state.errors = [];
      state.items = [];
      state.hasMore = false;
      state.moreError = '';
    }
    state.page = page;
    render();
    try {
      var result = await api.invoke('tools.search', {
        query: state.query.trim(),
        source: state.source,
        limit: 50,
        page: page
      });
      if (serial !== searchSerial) return;
      var incoming = result && Array.isArray(result.items) ? result.items : [];
      state.items = append ? mergeItems(state.items, incoming) : incoming;
      state.errors = result && Array.isArray(result.errors) ? result.errors : [];
      state.hasMore = !!(result && result.hasMore) && incoming.length > 0;
    } catch (error) {
      if (serial !== searchSerial) return;
      if (append) state.moreError = errorMessage(error);
      else {
        state.searchError = errorMessage(error);
        state.items = [];
        state.hasMore = false;
      }
    } finally {
      if (serial === searchSerial) {
        state.searchLoading = false;
        state.loadingMore = false;
        render();
        queueListTranslations(serial);
      }
    }
  }

  async function queueListTranslations(serial) {
    if (!state.autoTranslate) return;
    var api = bridge();
    if (!api) return;
    var queue = [];
    for (var i = 0; i < state.items.length && queue.length < 16; i++) {
      var text = state.items[i].desc;
      if (needsTranslation(text) && !translatedOf(text)) queue.push(text);
    }
    for (var j = 0; j < queue.length; j++) {
      if (serial !== searchSerial) return;
      try {
        var result = await api.invoke('tools.translate', { text: queue[j] });
        if (serial !== searchSerial) return;
        if (result && result.translated) {
          state.translations[queue[j]] = String(result.translated);
          if (state.tab === 'discover' && state.view === 'list') render();
        }
      } catch (error) {
        return;
      }
    }
  }

  async function refreshInstalled() {
    var api = bridge();
    if (!api) return;
    var serial = ++installedSerial;
    state.installedLoading = true;
    state.installedError = '';
    render();
    try {
      var result = await api.invoke('tools.list', {});
      if (serial !== installedSerial) return;
      state.installedDir = result && result.dir ? String(result.dir) : '~/.aicode/skills';
      state.installedSkills = result && Array.isArray(result.skills) ? result.skills : [];
      state.installedLoaded = true;
    } catch (error) {
      if (serial !== installedSerial) return;
      state.installedError = '读取已安装技能失败：' + errorMessage(error);
    } finally {
      if (serial === installedSerial) {
        state.installedLoading = false;
        render();
      }
    }
  }

  async function loadDetail() {
    var api = bridge();
    var detail = state.detail;
    if (!api || !detail) return;
    var serial = ++detailSerial;
    detail.loading = true;
    detail.error = '';
    detail.installError = '';
    detail.installMessage = '';
    detail.candidates = [];
    detail.contentExpanded = false;
    render();
    var selected = detail.skill;
    var args = { source: selected.source, id: selected.id };
    if (detail.path) args.path = detail.path;
    try {
      var result = await api.invoke('tools.detail', args);
      if (state.detail !== detail || serial !== detailSerial) return;
      detail.data = result || {};
      detail.candidates = result && Array.isArray(result.candidates) ? result.candidates : [];
      if (state.autoTranslate) translateDetail(detail);
    } catch (error) {
      if (state.detail !== detail || serial !== detailSerial) return;
      detail.error = errorMessage(error);
    } finally {
      if (state.detail === detail && serial === detailSerial) {
        detail.loading = false;
        render();
      }
    }
  }

  async function translateDetail(detail) {
    var api = bridge();
    if (!api || !detail || !detail.data || detail.translating) return;
    var skill = detail.data.skill || detail.skill || {};
    var desc = skill.desc || '';
    var content = String(detail.data.content || '');
    var wantDesc = needsTranslation(desc) && !detail.descZh;
    var preview = content.slice(0, CONTENT_LIMIT);
    var wantContent = preview && needsTranslation(preview) && !detail.contentZh;
    if (!wantDesc && !wantContent) return;
    detail.translating = true;
    detail.translateError = '';
    render();
    try {
      if (wantDesc) {
        var r1 = await api.invoke('tools.translate', { text: desc });
        if (state.detail !== detail) return;
        if (r1 && r1.translated) detail.descZh = String(r1.translated);
      }
      if (wantContent) {
        var r2 = await api.invoke('tools.translate', { text: preview });
        if (state.detail !== detail) return;
        if (r2 && r2.translated) {
          detail.contentZh = String(r2.translated);
          detail.translatedLength = preview.length;
        }
      }
    } catch (error) {
      if (state.detail === detail) detail.translateError = errorMessage(error);
    } finally {
      if (state.detail === detail) {
        detail.translating = false;
        render();
      }
    }
  }

  async function translateMore(detail) {
    var api = bridge();
    if (!api || !detail || !detail.data || detail.translating) return;
    var content = String(detail.data.content || '');
    var start = detail.translatedLength || 0;
    if (start >= content.length) return;
    var piece = content.slice(start, start + CONTENT_LIMIT);
    detail.translating = true;
    detail.translateError = '';
    render();
    try {
      var r = await api.invoke('tools.translate', { text: piece });
      if (state.detail !== detail) return;
      if (r && r.translated) {
        detail.contentZh = (detail.contentZh || '') + '\n' + String(r.translated);
        detail.translatedLength = start + piece.length;
      }
    } catch (error) {
      if (state.detail === detail) detail.translateError = errorMessage(error);
    } finally {
      if (state.detail === detail) {
        detail.translating = false;
        render();
      }
    }
  }

  function openDetail(skill) {
    state.listScroll = window.scrollY || 0;
    state.view = 'detail';
    state.detail = {
      skill: skill,
      path: skill.path || '',
      data: null,
      candidates: [],
      loading: true,
      error: '',
      installing: '',
      installError: '',
      installMessage: '',
      contentExpanded: false,
      descZh: '',
      contentZh: '',
      translatedLength: 0,
      translating: false,
      translateError: ''
    };
    render();
    window.scrollTo(0, 0);
    loadDetail();
  }

  function backToList() {
    detailSerial++;
    state.view = 'list';
    state.detail = null;
    state.restoreScroll = true;
    render();
  }

  async function installSkill(path, index) {
    var api = bridge();
    var detail = state.detail;
    if (!api || !detail || detail.loading || detail.installing) return;
    var key = path == null ? 'main' : 'candidate-' + index;
    detail.installing = key;
    detail.installError = '';
    detail.installMessage = '';
    render();
    var args = { source: detail.skill.source, id: detail.skill.id };
    if (path != null) args.path = path;
    else if (detail.path) args.path = detail.path;
    try {
      var result = await api.invoke('tools.install', args);
      if (result && result.ok === false && result.needPath) {
        if (state.detail === detail) detail.candidates = Array.isArray(result.candidates) ? result.candidates : [];
        return;
      }
      if (!result || result.ok !== true) throw new Error('插件未返回安装结果');
      var name = result.name || skillName(detail.skill);
      var dir = result.dir || '';
      var message = '已安装 ' + name + (dir ? ' 到 ' + dir : '') + '，新开会话即可使用';
      if (state.detail === detail) detail.installMessage = message;
      showToast(message);
      await refreshInstalled();
    } catch (error) {
      if (state.detail === detail) detail.installError = '安装失败：' + errorMessage(error);
    } finally {
      if (state.detail === detail) {
        detail.installing = '';
        render();
      }
    }
  }

  async function removeInstalled(index) {
    var api = bridge();
    var skill = state.installedSkills[index];
    if (!api || !skill || state.removing) return;
    var name = skillName(skill);
    if (!window.confirm('确定删除技能 ' + name + '？删除后不可恢复')) return;
    state.removing = String(skill.dirName || '');
    state.installedError = '';
    render();
    try {
      await api.invoke('tools.remove', { name: skill.dirName });
      showToast('已删除技能 ' + name);
      await refreshInstalled();
    } catch (error) {
      state.installedError = '删除失败：' + errorMessage(error);
    } finally {
      state.removing = '';
      render();
    }
  }

  async function openExternal() {
    var api = bridge();
    var detail = state.detail;
    if (!api || !detail || !api.ui || typeof api.ui.openUrl !== 'function') return;
    var skill = detail.data && detail.data.skill ? detail.data.skill : detail.skill;
    if (!skill.url) return;
    try {
      await api.ui.openUrl(skill.url);
    } catch (error) {
      showToast('打开原页面失败：' + errorMessage(error));
    }
  }

  async function openSettings() {
    var api = bridge();
    if (!api || !api.secrets) return;
    var serial = ++settingsSerial;
    state.settingsOpen = true;
    state.settingsError = '';
    state.tokenDraft = '';
    state.tokenOperation = 'load';
    render();
    try {
      var result = await api.secrets.get('github_token');
      if (!state.settingsOpen || serial !== settingsSerial) return;
      if (typeof result === 'string') state.tokenDraft = result;
      else if (result && result.value != null) state.tokenDraft = String(result.value);
      else state.tokenDraft = '';
    } catch (error) {
      if (state.settingsOpen && serial === settingsSerial) state.settingsError = '读取 GitHub Token 失败：' + errorMessage(error);
    } finally {
      if (state.settingsOpen && serial === settingsSerial) {
        state.tokenOperation = '';
        render();
      }
    }
  }

  function closeSettings() {
    settingsSerial++;
    state.settingsOpen = false;
    state.settingsError = '';
    state.tokenOperation = '';
    render();
  }

  async function saveToken() {
    var api = bridge();
    if (!api || !api.secrets || state.tokenOperation) return;
    var value = state.tokenDraft.trim();
    if (!value) {
      showToast('请输入 GitHub Token');
      return;
    }
    var serial = settingsSerial;
    state.tokenOperation = 'save';
    state.settingsError = '';
    render();
    try {
      await api.secrets.set('github_token', value);
      showToast('已保存 GitHub Token');
    } catch (error) {
      if (state.settingsOpen && serial === settingsSerial) state.settingsError = '保存失败：' + errorMessage(error);
    } finally {
      if (state.settingsOpen && serial === settingsSerial) {
        state.tokenOperation = '';
        render();
      }
    }
  }

  async function clearToken() {
    var api = bridge();
    if (!api || !api.secrets || state.tokenOperation) return;
    var serial = settingsSerial;
    state.tokenOperation = 'clear';
    state.settingsError = '';
    render();
    try {
      await api.secrets.delete('github_token');
      if (state.settingsOpen && serial === settingsSerial) state.tokenDraft = '';
      showToast('已清空 GitHub Token');
    } catch (error) {
      if (state.settingsOpen && serial === settingsSerial) state.settingsError = '清空失败：' + errorMessage(error);
    } finally {
      if (state.settingsOpen && serial === settingsSerial) {
        state.tokenOperation = '';
        render();
      }
    }
  }

  app.addEventListener('click', function (event) {
    var target = event.target.closest('[data-act]');
    if (!target || target.disabled) return;
    var action = target.getAttribute('data-act');
    if (action === 'search') {
      runSearch();
    } else if (action === 'switch-source') {
      var source = target.getAttribute('data-source');
      if (source !== state.source && (source === 'all' || Object.prototype.hasOwnProperty.call(SOURCE_NAMES, source))) {
        state.source = source;
        runSearch();
      }
    } else if (action === 'load-more') {
      runSearch(state.page + 1);
    } else if (action === 'open-detail') {
      var item = state.items[Number(target.getAttribute('data-index'))];
      if (item) openDetail(item);
    } else if (action === 'back-list') {
      backToList();
    } else if (action === 'retry-detail') {
      loadDetail();
    } else if (action === 'install-main') {
      installSkill(null, -1);
    } else if (action === 'install-candidate') {
      var candidateIndex = Number(target.getAttribute('data-index'));
      var candidate = state.detail && state.detail.candidates[candidateIndex];
      if (candidate) installSkill(candidate.path, candidateIndex);
    } else if (action === 'expand-content') {
      if (state.detail) {
        state.detail.contentExpanded = true;
        render();
      }
    } else if (action === 'translate-detail') {
      translateDetail(state.detail);
    } else if (action === 'translate-more') {
      translateMore(state.detail);
    } else if (action === 'open-url') {
      openExternal();
    } else if (action === 'switch-tab') {
      var tab = target.getAttribute('data-tab');
      if (tab !== state.tab && (tab === 'discover' || tab === 'installed')) {
        state.tab = tab;
        render();
        if (tab === 'installed') refreshInstalled();
      }
    } else if (action === 'remove-skill') {
      removeInstalled(Number(target.getAttribute('data-index')));
    } else if (action === 'open-settings') {
      openSettings();
    } else if (action === 'close-settings') {
      closeSettings();
    } else if (action === 'save-token') {
      saveToken();
    } else if (action === 'clear-token') {
      clearToken();
    }
  });

  app.addEventListener('input', function (event) {
    if (event.target.id === 'q') state.query = event.target.value;
    else if (event.target.id === 'github-token') state.tokenDraft = event.target.value;
  });

  app.addEventListener('change', function (event) {
    if (event.target.id === 'auto-translate-toggle') {
      state.autoTranslate = !!event.target.checked;
      try { window.localStorage.setItem('skillmarket.autoTranslate', state.autoTranslate ? '1' : '0'); } catch (e) {}
      render();
      if (state.autoTranslate && state.detail && state.detail.data) translateDetail(state.detail);
      if (state.autoTranslate && state.tab === 'discover' && state.view === 'list') queueListTranslations(searchSerial);
    }
  });

  app.addEventListener('keydown', function (event) {
    if (event.target.id === 'q' && event.key === 'Enter') {
      event.preventDefault();
      runSearch();
    }
  });

  function init() {
    var api = bridge();
    if (!api) {
      state.available = false;
      render();
      return;
    }
    render();
    if (api.ui && typeof api.ui.onBack === 'function') {
      try {
        var registration = api.ui.onBack(function () {
          if (state.settingsOpen) {
            closeSettings();
            return true;
          }
          if (state.tab === 'discover' && state.view === 'detail') {
            backToList();
            return true;
          }
          return false;
        });
        if (registration && typeof registration.catch === 'function') registration.catch(function () {});
      } catch (e) {}
    }
    refreshInstalled();
    runSearch();
  }

  init();
})();
