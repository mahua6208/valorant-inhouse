// ---------- 全局变量 ----------
let mapCount = 1, mapTimer = null, bannedSet = new Set(), toastTimeout = null, mapSpinText = '开始随机选图';
let agentRole = 'all', agentCount = 1, agentTimer = null, agentMode = 'count', machineSpinning = false;
let agentLockedList = [];
let challengeHistory = [];
let navItems = [], contentLayers = [], mainArea = null;
let mapCardsRendered = false, agentsRendered = false;
let mapRevealTimer = null;
let challengeTimer = null;
let drawerTimer = null;

// 统一 SVG 职业图标表（零 Emoji）
const ROLE_SVG = {
  '一突': '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="square"><path d="M3 13L13 3M7 3h6v6"/></svg>',
  '二突': '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"><path d="M13 3L5.5 10.5M3 13l2.5-2.5M4.5 8.5l3 3M9.5 3H13v3.5"/></svg>',
  '决斗者': '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"><path d="M13 3L5.5 10.5M3 13l2.5-2.5M4.5 8.5l3 3M9.5 3H13v3.5"/></svg>',
  '先锋': '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"><circle cx="8" cy="8" r="5.5"/><path d="M8 1v3M8 12v3M1 8h3M12 8h3"/><circle cx="8" cy="8" r="1.5" fill="currentColor"/></svg>',
  '控场者': '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="6.2" cy="9.2" r="3.6"/><circle cx="10.2" cy="6.6" r="3.2"/></svg>',
  '哨卫': '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"><path d="M8 2L3 4.2v3.6c0 3.2 2.1 5.4 5 6.4 2.9-1 5-3.2 5-6.4V4.2L8 2z"/></svg>'
};

const MAP_FALLBACK_SVG = "data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 320 180%27%3E%3Crect width=%27320%27 height=%27180%27 fill=%27%2315232E%27/%3E%3Cpath d=%27M0 90h320M160 0v180%27 stroke=%27%23ffffff%27 stroke-opacity=%27.07%27/%3E%3Crect x=%27136%27 y=%2766%27 width=%2748%27 height=%2748%27 fill=%27none%27 stroke=%27%23FF4655%27 stroke-opacity=%27.45%27 stroke-width=%272%27/%3E%3C/svg%3E";
const AGENT_FALLBACK_SVG = "data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 96 96%27%3E%3Crect width=%2796%27 height=%2796%27 fill=%27%2315232E%27/%3E%3Ccircle cx=%2748%27 cy=%2738%27 r=%2716%27 fill=%27%232A3C4C%27/%3E%3Cpath d=%27M22 84c3-16 14-24 26-24s23 8 26 24%27 fill=%27%232A3C4C%27/%3E%3C/svg%3E";

// 辅助函数：安全读写 localStorage
function lsGet(key) {
  try { return localStorage.getItem(key); } catch (e) { return null; }
}
function lsSet(key, val) {
  try { localStorage.setItem(key, val); } catch (e) {}
}
function lsRemove(key) {
  try { localStorage.removeItem(key); } catch (e) {}
}

// ---------- 辅助函数：停止抽奖（清理定时器、恢复按钮）----------
function stopMapSpin(resetButtons = true) {
  if (mapTimer) { clearTimeout(mapTimer); mapTimer = null; }
  if (mapRevealTimer) { clearTimeout(mapRevealTimer); mapRevealTimer = null; }
  if (resetButtons) {
    const s = document.getElementById('btnSpin');
    if (s) {
      s.disabled = false;
      const span = s.querySelector('.btn-tac-text');
      if (span) span.textContent = mapSpinText;
      else s.textContent = mapSpinText;
    }
    document.querySelectorAll('.mc-btn').forEach(b => b.disabled = false);
  }
  document.querySelectorAll('.map-card').forEach(c => c.classList.remove('highlight', 'spotlight', 'loser-fade'));
}

function stopAgentSpin(resetButtons = true) {
  if (agentTimer) { clearTimeout(agentTimer); agentTimer = null; }
  if (resetButtons) {
    const s = document.getElementById('btnAgent');
    if (s) {
      s.disabled = false;
      const span = s.querySelector('.btn-tac-text');
      if (span) span.textContent = '锁定随机特工';
      else s.textContent = '锁定随机特工';
    }
    document.querySelectorAll('.ac-btn').forEach(b => b.disabled = false);
  }
  document.querySelectorAll('.agent-card').forEach(c => c.classList.remove('highlight'));
  const cb = document.getElementById('btnChampionComp');
  if (cb) cb.disabled = false;
}

function stopChallenge() {
  machineSpinning = false;
  if (challengeTimer) { clearTimeout(challengeTimer); challengeTimer = null; }
  const b = document.getElementById('btnChallengeSpin');
  const t = document.getElementById('challengeText');
  if (b) b.disabled = false;
  if (t && t.className === 'machine-text spinning') {
    t.className = 'machine-text idle';
    t.textContent = '等待指令 · 点击下方按钮抽取挑战规则';
    setChallengeStatus('standby');
  }
}

// 全局吐司提示（支持手动关闭）
function showToast(msg, duration) {
  if (duration === undefined) duration = 2200;
  const t = document.getElementById('globalToast');
  if (!t) return;
  if (toastTimeout) { clearTimeout(toastTimeout); toastTimeout = null; }
  t.textContent = '';
  const dot = document.createElement('span');
  dot.className = 'toast-bar';
  t.appendChild(dot);
  const span = document.createElement('span');
  span.textContent = msg;
  t.appendChild(span);
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'toast-close';
  closeBtn.setAttribute('aria-label', '关闭提示');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', hideToast);
  t.appendChild(closeBtn);
  t.classList.add('visible');
  toastTimeout = setTimeout(() => { hideToast(); }, duration);
}
function hideToast() {
  const t = document.getElementById('globalToast');
  if (t) t.classList.remove('visible');
  if (toastTimeout) { clearTimeout(toastTimeout); toastTimeout = null; }
}

// ---------- 模块切换 ----------
function switchModule(mod) {
  stopMapSpin(true);
  stopAgentSpin(true);
  stopChallenge();
  if (typeof window.cleanupTeamSplitChannel === 'function') window.cleanupTeamSplitChannel();
  if (typeof window.cleanupSpyChannel === 'function') window.cleanupSpyChannel();
  // 内鬼模式 & 内战分队 需登录
  if ((mod === 'spy' || mod === 'teamsplit') && !window._currentUser) {
    if (typeof window.openAuthModal === 'function') window.openAuthModal('signin');
    else if (typeof toggleAuthOverlay === 'function') toggleAuthOverlay();
    window.showToast && window.showToast('请先登录账号以进入线上房间', 2200);
    return;
  }
  navItems.forEach(i => {
    const active = i.dataset.module === mod;
    i.classList.toggle('active', active);
    if (active) i.setAttribute('aria-current', 'page');
    else i.removeAttribute('aria-current');
  });
  contentLayers.forEach(l => {
    if (l.style.display !== 'none') l.style.display = 'none';
  });
  const tl = document.getElementById('module-' + mod);
  if (tl) tl.style.display = '';
  if (mainArea) {
    mainArea.classList.toggle('homepage', mod === 'home');
    mainArea.classList.toggle('spy-atmosphere', mod === 'spy');
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (window.innerWidth <= 960) closeNavDrawer();
  if (mod === 'wheel') { if (!mapCardsRendered) { renderMapCards(); mapCardsRendered = true; } }
  else if (mod === 'agent') { if (!agentsRendered) { renderAgents(); agentsRendered = true; } }
  else if (mod === 'teamsplit') initTeamSplitView();
  else if (mod === 'stats') initChallengeMachine();
  else if (mod === 'spy' && typeof backToSpyEntry === 'function') backToSpyEntry();
}

// ---------- 地图模块 ----------
function initMapUI() {
  document.querySelectorAll('.mc-btn').forEach(b => b.addEventListener('click', function() {
    if (this.disabled) return;
    document.querySelectorAll('.mc-btn').forEach(x => x.classList.remove('active'));
    this.classList.add('active');
    mapCount = parseInt(this.dataset.count, 10);
  }));
}

function renderMapCards() {
  stopMapSpin(true);
  const c = document.getElementById('mapCards');
  if (!c) return;
  c.innerHTML = maps.map((m, idx) => {
    const b = bannedSet.has(m.en);
    const num = String(idx + 1).padStart(2, '0');
    const thumb = getMapThumb(m);
    return (
      `<div class="map-card${b ? ' banned' : ''}" data-map="${m.en}" role="button" tabindex="0" aria-pressed="${b}" onclick="toggleBanMap('${m.en}')">` +
        `<div class="map-card-media skeleton-box">` +
          `<img src="${thumb}" alt="${m.cn} ${m.en}" loading="eager" decoding="async" onload="this.parentElement.classList.remove('skeleton-box')" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='${m.img}';}else{this.onerror=null;this.src='${MAP_FALLBACK_SVG}';this.parentElement.classList.remove('skeleton-box');}">` +
        `</div>` +
        `<div class="map-card-scrim"></div>` +
        `<div class="map-card-top"><span class="map-card-idx">${num}</span><span class="map-card-state" translate="no">${b ? 'BANNED' : 'ACTIVE'}</span></div>` +
        `<div class="map-ban-overlay" aria-hidden="true"><div class="map-ban-slash"></div><span class="map-ban-stamp" translate="no">BAN</span></div>` +
        `<div class="map-card-info"><div class="mc-label">${m.cn}</div><div class="mc-en" translate="no">${m.en.toUpperCase()}</div></div>` +
      `</div>`
    );
  }).join('');
  updateBanStatus();
  const r = document.getElementById('btnResetBan');
  if (r) r.onclick = resetBans;
}

function updateBanStatus() {
  const banned = bannedSet.size;
  const avail = Math.max(0, maps.length - banned);
  const e = document.getElementById('banCount');
  if (e) e.textContent = `已禁用 ${banned} / ${maps.length}`;
  const a = document.getElementById('availMapCount');
  if (a) {
    a.textContent = `${avail} 张`;
    a.classList.toggle('veto-val-warn', avail === 0);
  }
}

function resetBans() {
  stopMapSpin(true);
  bannedSet.clear();
  renderMapCards();
}

function toggleBanMap(en) {
  if (mapTimer || mapRevealTimer) return;
  if (bannedSet.has(en)) bannedSet.delete(en); else bannedSet.add(en);
  updateBanStatus();
  const c = document.querySelector(`.map-card[data-map="${en}"]`);
  if (c) {
    const isBanned = bannedSet.has(en);
    c.classList.toggle('banned', isBanned);
    c.setAttribute('aria-pressed', String(isBanned));
    const st = c.querySelector('.map-card-state');
    if (st) st.textContent = isBanned ? 'BANNED' : 'ACTIVE';
  }
}

function shuffleArray(a) {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}

function drawMaps() {
  const b = document.getElementById('btnSpin');
  if (!b || b.disabled) return;
  const p = maps.filter(m => !bannedSet.has(m.en));
  if (p.length === 0) { showToast('所有地图均已被禁用，请先点击地图恢复或重置', 2500); return; }
  const n = Math.min(mapCount, p.length);
  b.disabled = true;
  const btnSpan = b.querySelector('.btn-tac-text');
  if (btnSpan) btnSpan.textContent = '地图筛选中...';
  document.querySelectorAll('.mc-btn').forEach(x => x.disabled = true);
  const rd = document.getElementById('mapResults');
  if (rd) { rd.innerHTML = ''; rd.classList.remove('has-results'); }
  document.querySelectorAll('.map-card').forEach(c => c.classList.remove('highlight', 'spotlight', 'loser-fade'));

  const winners = shuffleArray(p).slice(0, n);
  const activeCards = Array.from(document.querySelectorAll('.map-card:not(.banned)'));
  const totalSteps = 16;
  let step = 0;

  function stepTick() {
    document.querySelectorAll('.map-card').forEach(c => c.classList.remove('highlight'));
    if (activeCards.length) {
      const picks = shuffleArray([...Array(activeCards.length).keys()]).slice(0, Math.min(n, activeCards.length));
      picks.forEach(idx => activeCards[idx].classList.add('highlight'));
    }
    step++;
    if (step < totalSteps) {
      const delay = Math.round(55 + Math.pow(step / totalSteps, 2.2) * 140);
      mapTimer = setTimeout(stepTick, delay);
    } else {
      mapTimer = null;
      document.querySelectorAll('.map-card').forEach(c => c.classList.remove('highlight'));
      const losers = activeCards.filter(c => !winners.some(x => x.en === c.dataset.map));
      losers.forEach(c => c.classList.add('loser-fade'));
      winners.forEach(x => {
        const c = document.querySelector(`.map-card[data-map="${x.en}"]`);
        if (c) { c.classList.remove('loser-fade'); c.classList.add('spotlight'); }
      });
      if (btnSpan) btnSpan.textContent = '战局锁定中...';
      mapRevealTimer = setTimeout(() => {
        mapRevealTimer = null;
        showMapResults(winners);
        b.disabled = false;
        if (btnSpan) btnSpan.textContent = mapSpinText;
        document.querySelectorAll('.mc-btn').forEach(x => x.disabled = false);
      }, 520);
    }
  }
  stepTick();
}

function showMapResults(w) {
  const c = document.getElementById('mapResults');
  if (!c) return;
  const isSingle = w.length === 1;
  c.classList.add('has-results');
  c.innerHTML =
    `<div class="map-result-head">` +
      `<div class="mr-head-left"><span class="status-dot"></span><span class="mr-kicker">MATCH MAP LOCKED // ${w.length} ${isSingle ? 'MAP' : 'MAPS'}</span></div>` +
      `<button type="button" class="btn-tac-sm" onclick="drawMaps()">重新抽取</button>` +
    `</div>` +
    `<div class="map-result-grid${isSingle ? ' is-single' : ''}">` +
      w.map((m, i) => (
        `<div class="map-result-card" data-map="${m.en}">` +
          `<img src="${getMapFull(m)}" alt="${m.cn}" loading="eager" decoding="async" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='${m.img}';}else{this.onerror=null;this.src='${MAP_FALLBACK_SVG}';}">` +
          `<div class="mr-scrim"></div>` +
          `<div class="mr-badge" translate="no">MAP 0${i + 1}</div>` +
          `<div class="mr-info"><div class="mr-en" translate="no">${m.en.toUpperCase()}</div><div class="mr-label">${m.cn}</div></div>` +
        `</div>`
      )).join('') +
    `</div>`;
  requestAnimationFrame(() => {
    c.querySelectorAll('.map-result-card').forEach((e, i) => {
      setTimeout(() => e.classList.add('show'), i * 100);
    });
  });
}

// ---------- 特工模块 ----------
function initAgentUI() {
  document.querySelectorAll('.af-btn').forEach(b => b.addEventListener('click', function() {
    document.querySelectorAll('.af-btn').forEach(x => x.classList.remove('active'));
    this.classList.add('active');
    agentRole = this.dataset.role;
    resetAgentMode();
    renderAgents();
  }));
  document.querySelectorAll('.ac-btn').forEach(b => b.addEventListener('click', function() {
    if (this.disabled) return;
    document.querySelectorAll('.ac-btn').forEach(x => x.classList.remove('active'));
    this.classList.add('active');
    agentCount = parseInt(this.dataset.count, 10);
    agentMode = 'count';
    syncChampionButton();
  }));
  const cb = document.getElementById('btnChampionComp');
  if (cb) cb.addEventListener('click', function() {
    if (this.disabled) return;
    // 任意筛选下均可一键开启 5 人标准位置组合，自动切回全部特工池并立即抽取
    if (agentRole !== 'all') {
      agentRole = 'all';
      document.querySelectorAll('.af-btn').forEach(x => x.classList.toggle('active', x.dataset.role === 'all'));
      renderAgents();
    }
    agentMode = 'champion';
    document.querySelectorAll('.ac-btn').forEach(b => b.classList.remove('active'));
    syncChampionButton();
    randomAgent();
  });
}

function getAgentPool() {
  if (agentRole === 'all') return [...agents];
  if (agentRole === '一突' || agentRole === '二突') {
    return agents.filter(a => a.role === '决斗者' && a.entryTag === agentRole);
  }
  return agents.filter(a => a.role === agentRole);
}
function resetAgentMode() {
  agentMode = 'count';
  document.querySelectorAll('.ac-btn').forEach(b => b.classList.toggle('active', +b.dataset.count === agentCount));
  syncChampionButton();
}

function syncChampionButton() {
  const c = document.getElementById('btnChampionComp');
  if (!c) return;
  c.style.display = '';
  c.classList.toggle('active', agentMode === 'champion');
}

function getChampionCompWinners() {
  // 严格 5 人标准位置组合：1 一突 + 1 二突 + 1 先锋 + 1 控场者 + 1 哨卫
  return [
    ...shuffleArray(agents.filter(a => a.role === '决斗者' && a.entryTag === '一突')).slice(0, 1),
    ...shuffleArray(agents.filter(a => a.role === '决斗者' && a.entryTag === '二突')).slice(0, 1),
    ...shuffleArray(agents.filter(a => a.role === '先锋')).slice(0, 1),
    ...shuffleArray(agents.filter(a => a.role === '控场者')).slice(0, 1),
    ...shuffleArray(agents.filter(a => a.role === '哨卫')).slice(0, 1)
  ];
}

function getAgentPositionLabel(a) {
  return a.entryTag ? a.entryTag : a.role;
}

function renderAgentSpotlight(a, isLocked) {
  const box = document.getElementById('agentResults');
  if (!box || !a) return;
  const portraitUrl = getAgentPortrait(a);
  const remotePortrait = `${VALORANT_API}/agents/${a.id}/fullportrait.png`;
  const iconUrl = getAgentIcon(a);
  const posKey = a.entryTag || a.role;
  const roleSvg = ROLE_SVG[posKey] || ROLE_SVG[a.role] || '';
  const roleDisplay = a.entryTag ? `${a.role} · ${a.entryTag}` : a.role;
  const tagHtml = a.entryTag ? `<span class="spot-entry-tag${a.entryTag === '二突' ? ' is-entry-2' : ''}">${a.entryTag}</span>` : '';
  box.innerHTML =
    `<div class="agent-spotlight-card${isLocked ? ' is-locked' : ''}" style="--role-accent:${a.rc}">` +
      `<div class="spot-bg-en" aria-hidden="true" translate="no">${a.en.toUpperCase()}</div>` +
      `<div class="spot-top">` +
        `<span class="spot-status" translate="no">${isLocked ? '<span class="status-dot"></span>AGENT LOCKED' : 'AGENT PREVIEW'}</span>` +
        `<span class="spot-role-badge">${roleSvg}<span>${roleDisplay}</span></span>` +
      `</div>` +
      `<div class="spot-portrait-wrap">` +
        `<img class="spot-portrait" src="${portraitUrl}" alt="${a.cn} ${a.en}" decoding="async" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='${remotePortrait}';}else{this.onerror=null;this.src='${iconUrl}';this.classList.add('is-icon-fallback');}">` +
      `</div>` +
      `<div class="spot-bottom">` +
        `<div class="spot-en" translate="no">${a.en.toUpperCase()}</div>` +
        `<div class="spot-name-row"><span class="spot-cn">${a.cn}</span>${tagHtml}</div>` +
      `</div>` +
    `</div>`;
}

function renderAgents() {
  stopAgentSpin(true);
  const p = getAgentPool();
  const c = document.getElementById('agentGrid');
  if (!c) return;
  c.innerHTML = p.map(a => {
    const iconUrl = getAgentIcon(a);
    const remoteIcon = `${VALORANT_API}/agents/${a.id}/displayicon.png`;
    const entryBadge = a.entryTag
      ? `<span class="agent-entry-badge ${a.entryTag === '一突' ? 'badge-entry-1' : 'badge-entry-2'}">${a.entryTag}</span>`
      : '';
    const titleRole = a.entryTag ? `${a.role} · ${a.entryTag}` : a.role;
    return (
      `<div class="agent-card" data-agent-id="${a.id}" role="button" tabindex="0" title="${a.cn} · ${titleRole}" style="--role-accent:${a.rc}">` +
        `<div class="agent-avatar-wrap skeleton-box">` +
          entryBadge +
          `<img src="${iconUrl}" alt="${a.cn}" loading="eager" decoding="async" onload="this.parentElement.classList.remove('skeleton-box')" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='${remoteIcon}';}else{this.onerror=null;this.src='${AGENT_FALLBACK_SVG}';this.parentElement.classList.remove('skeleton-box');}">` +
        `</div>` +
        `<div class="agent-name"><span class="agent-role-dot" style="background:${a.rc}"></span><span>${a.cn}</span></div>` +
      `</div>`
    );
  }).join('');

  c.querySelectorAll('.agent-card').forEach(card => {
    const id = card.dataset.agentId;
    const target = p.find(x => x.id === id);
    if (!target) return;
    card.addEventListener('click', () => {
      if (agentTimer) return;
      c.querySelectorAll('.agent-card').forEach(el => el.classList.remove('previewing'));
      card.classList.add('previewing');
      renderAgentSpotlight(target, false);
    });
    card.addEventListener('mouseenter', () => {
      if (agentTimer || agentLockedList.length > 0) return;
      renderAgentSpotlight(target, false);
    });
  });

  if (p.length) {
    renderAgentSpotlight(p[0], false);
  }
  syncChampionButton();
}

function showAgentResults(list, isChampion) {
  agentLockedList = list;
  const rosterEl = document.getElementById('agentRosterStage');
  if (list.length > 0) {
    renderAgentSpotlight(list[0], true);
  }
  if (!rosterEl) return;
  if (list.length <= 1) {
    rosterEl.style.display = 'none';
    rosterEl.innerHTML = '';
    return;
  }
  rosterEl.style.display = '';
  rosterEl.innerHTML =
    `<div class="roster-head">` +
      `<div class="mr-head-left"><span class="status-dot"></span><span class="mr-kicker">${isChampion ? '5人标准位置组合 // 一突 · 二突 · 先锋 · 控场者 · 哨卫' : 'SQUAD LOCKED // ' + list.length + ' AGENTS'}</span></div>` +
      `<div class="roster-head-right"><span class="roster-tip">点击任意特工可在右侧查看完整立绘</span><button type="button" class="btn-tac-sm" onclick="randomAgent()">重新抽取</button></div>` +
    `</div>` +
    `<div class="roster-grid roster-cols-${list.length}">` +
      list.map((a, idx) => {
        const posLabel = getAgentPositionLabel(a);
        const posSvg = ROLE_SVG[posLabel] || ROLE_SVG[a.role] || '';
        const slotTag = isChampion
          ? `<div class="roster-slot-tag"><span class="roster-slot-idx">0${idx + 1}</span><span>${posLabel}</span></div>`
          : '';
        return (
          `<div class="roster-card" data-agent-id="${a.id}" style="--role-accent:${a.rc};animation-delay:${idx * 70}ms" role="button" tabindex="0">` +
            slotTag +
            `<div class="roster-portrait-wrap skeleton-box">` +
              `<img src="${getAgentPortrait(a)}" alt="${a.cn}" loading="eager" decoding="async" onload="this.parentElement.classList.remove('skeleton-box')" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='${VALORANT_API}/agents/${a.id}/fullportrait.png';}else{this.onerror=null;this.src='${getAgentIcon(a)}';this.classList.add('is-icon-fallback');this.parentElement.classList.remove('skeleton-box');}">` +
            `</div>` +
            `<div class="roster-scrim"></div>` +
            `<div class="roster-info">` +
              `<div class="roster-role">${posSvg}<span>${a.entryTag ? a.role + ' · ' + a.entryTag : a.role}</span></div>` +
              `<div class="roster-cn">${a.cn}</div>` +
              `<div class="roster-en" translate="no">${a.en.toUpperCase()}</div>` +
            `</div>` +
          `</div>`
        );
      }).join('') +
    `</div>`;
  rosterEl.querySelectorAll('.roster-card').forEach(el => {
    el.addEventListener('click', () => {
      const a = list.find(x => x.id === el.dataset.agentId);
      if (a) renderAgentSpotlight(a, true);
    });
  });
}

function randomAgent() {
  const b = document.getElementById('btnAgent');
  if (!b || b.disabled) return;
  const p = getAgentPool();
  const cc = agentRole === 'all' && agentMode === 'champion';
  if (!cc && !p.length) return;
  const n = cc ? 5 : Math.min(agentCount, p.length);
  const w = cc ? getChampionCompWinners() : shuffleArray(p).slice(0, n);
  b.disabled = true;
  const btnSpan = b.querySelector('.btn-tac-text');
  if (btnSpan) btnSpan.textContent = '特工匹配中...';
  document.querySelectorAll('.ac-btn').forEach(x => x.disabled = true);
  const cb = document.getElementById('btnChampionComp');
  if (cb) cb.disabled = true;
  document.querySelectorAll('.agent-card').forEach(c => c.classList.remove('highlight', 'previewing'));

  const cards = Array.from(document.querySelectorAll('.agent-card'));
  const totalSteps = 16;
  let step = 0;

  function stepTick() {
    cards.forEach(c => c.classList.remove('highlight'));
    if (cards.length) {
      const picks = shuffleArray([...Array(cards.length).keys()]).slice(0, Math.min(n, cards.length));
      picks.forEach(idx => cards[idx].classList.add('highlight'));
      const firstId = cards[picks[0]].dataset.agentId;
      const previewObj = p.find(x => x.id === firstId);
      if (previewObj) renderAgentSpotlight(previewObj, false);
    }
    step++;
    if (step < totalSteps) {
      const delay = Math.round(45 + Math.pow(step / totalSteps, 2.3) * 135);
      agentTimer = setTimeout(stepTick, delay);
    } else {
      agentTimer = null;
      cards.forEach(c => c.classList.remove('highlight'));
      w.forEach(x => {
        const c = document.querySelector(`.agent-card[data-agent-id="${x.id}"]`);
        if (c) c.classList.add('highlight');
      });
      showAgentResults(w, cc);
      b.disabled = false;
      if (btnSpan) btnSpan.textContent = '锁定随机特工';
      document.querySelectorAll('.ac-btn').forEach(x => x.disabled = false);
      if (cb) cb.disabled = false;
    }
  }
  stepTick();
}

// ---------- 内战挑战终端 ----------
function setChallengeStatus(state, protocolNum) {
  const badge = document.getElementById('challengeStatusBadge');
  const txt = document.getElementById('challengeStatusText');
  const pid = document.getElementById('challengeProtocolId');
  const frame = document.getElementById('machineFrame');
  if (badge) {
    badge.className = 'machine-status status-' + state;
  }
  if (txt) {
    txt.textContent = state === 'rolling' ? 'ROLLING' : (state === 'locked' ? 'LOCKED' : 'STANDBY');
  }
  if (pid && protocolNum !== undefined) {
    pid.textContent = protocolNum === null ? '#--' : '#' + String(protocolNum).padStart(2, '0');
  }
  if (frame) {
    frame.classList.toggle('is-locked', state === 'locked');
    frame.classList.toggle('is-rolling', state === 'rolling');
  }
}

function spinChallenge() {
  if (machineSpinning) return;
  machineSpinning = true;
  const b = document.getElementById('btnChallengeSpin');
  const t = document.getElementById('challengeText');
  if (b) b.disabled = true;
  if (t) t.className = 'machine-text spinning';
  setChallengeStatus('rolling');

  const ti = Math.floor(Math.random() * challengeRules.length);
  const td = 1150 + Math.random() * 250;
  const maxDuration = 5000;
  const st = performance.now();
  let li = -1;
  function easeOut(x) { return 1 - Math.pow(1 - x, 4); }

  function tick(now) {
    if (!machineSpinning) return;
    const el = now - st;
    const pg = Math.min(el / td, 1);
    const iv = 32 + easeOut(pg) * 135;
    const ci = (li + 1 + Math.floor(Math.random() * 3)) % challengeRules.length;
    if (t) t.textContent = challengeRules[ci];
    setChallengeStatus('rolling', ci + 1);
    li = ci;
    if (el < maxDuration && pg < 1) {
      challengeTimer = setTimeout(() => { challengeTimer = null; requestAnimationFrame(tick); }, iv);
    } else {
      if (el >= maxDuration) showToast('抽取超时，请重试', 2000);
      if (t) {
        t.textContent = challengeRules[ti];
        t.className = 'machine-text result';
      }
      setChallengeStatus('locked', ti + 1);
      challengeHistory.unshift({ id: ti + 1, text: challengeRules[ti] });
      if (challengeHistory.length > 20) challengeHistory.pop();
      updateChallengeCount();
      showChallengeHistory();
      machineSpinning = false;
      if (b) b.disabled = false;
    }
  }
  requestAnimationFrame(tick);
}

function updateChallengeCount() {
  const e = document.getElementById('challengeCount');
  if (e) e.textContent = challengeHistory.length > 0 ? `已抽取 ${challengeHistory.length} 次` : '尚未抽取';
  const poolTextEl = document.getElementById('challengePoolCountText');
  if (poolTextEl) {
    poolTextEl.textContent = `规则库 ${challengeRules.length} 条`;
  } else {
    const poolEl = document.getElementById('challengePoolCount');
    if (poolEl) poolEl.textContent = `规则库 ${challengeRules.length} 条`;
  }
}

// ---------- 规则与任务库弹窗 ----------
let ruleLibActiveTab = 'challenge';

function escHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, function(c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function openRuleLibraryModal(tab) {
  const ov = document.getElementById('ruleLibraryOverlay');
  if (!ov) return;
  const cCount = document.getElementById('ruleTabChallengeCount');
  const sCount = document.getElementById('ruleTabSpyCount');
  const pCount = document.getElementById('ruleTabPenaltyCount');
  if (cCount) cCount.textContent = String((window.challengeRules || challengeRules || []).length);
  if (sCount) sCount.textContent = String((window.spyTasks || spyTasks || []).length);
  if (pCount) pCount.textContent = String((window.spyPenalties || []).length);
  ov.style.display = 'flex';
  document.body.classList.add('modal-open');
  switchRuleLibraryTab(tab === 'spy' || tab === 'penalty' ? tab : 'challenge');
}

function closeRuleLibraryModal() {
  const ov = document.getElementById('ruleLibraryOverlay');
  if (ov) ov.style.display = 'none';
  document.body.classList.remove('modal-open');
}

// ---------- 赞赏弹窗 ----------
function openDonateModal() {
  const ov = document.getElementById('donateOverlay');
  if (!ov) return;
  ov.style.display = 'flex';
  document.body.classList.add('modal-open');
}

function closeDonateModal() {
  const ov = document.getElementById('donateOverlay');
  if (ov) ov.style.display = 'none';
  document.body.classList.remove('modal-open');
}

function switchRuleLibraryTab(tab) {
  ruleLibActiveTab = (tab === 'spy' || tab === 'penalty') ? tab : 'challenge';
  const tabC = document.getElementById('tabRuleChallenge');
  const tabS = document.getElementById('tabRuleSpy');
  const tabP = document.getElementById('tabRulePenalty');
  [
    [tabC, 'challenge'],
    [tabS, 'spy'],
    [tabP, 'penalty']
  ].forEach(([el, key]) => {
    if (!el) return;
    const active = ruleLibActiveTab === key;
    el.classList.toggle('active', active);
    el.setAttribute('aria-selected', String(active));
  });
  renderRuleLibraryBody();
}

function renderRuleLibraryBody() {
  const body = document.getElementById('ruleLibBody');
  const kicker = document.getElementById('ruleLibKicker');
  const title = document.getElementById('ruleLibTitle');
  const sub = document.getElementById('ruleLibSub');
  if (!body) return;

  if (ruleLibActiveTab === 'challenge') {
    const rules = window.challengeRules || challengeRules || [];
    const currentId = challengeHistory.length > 0 ? challengeHistory[0].id : null;
    if (kicker) kicker.textContent = 'RANDOM CHALLENGE // TACTICAL PROTOCOL';
    if (title) title.textContent = '内战挑战规则库';
    if (sub) sub.textContent = `抽取全员或单局特殊限制规则，共 ${rules.length} 条（编号 #01 - #${String(rules.length).padStart(2, '0')}）`;

    body.innerHTML =
      `<div class="rule-lib-challenge-grid">` +
      rules.map((rule, idx) => {
        const num = String(idx + 1).padStart(2, '0');
        const isCurrent = currentId === (idx + 1);
        return (
          `<div class="rule-lib-item${isCurrent ? ' is-current' : ''}">` +
            `<span class="rule-lib-idx" translate="no">${num}</span>` +
            `<span class="rule-lib-text">${escHtml(rule)}</span>` +
            (isCurrent ? `<span class="rule-lib-current-tag">当前抽中</span>` : '') +
          `</div>`
        );
      }).join('') +
      `</div>`;
  } else if (ruleLibActiveTab === 'spy') {
    const tasks = window.spyTasks || spyTasks || [];
    const rulesObj = window.spyModeRules || {};
    const ruleNote = window.spyTaskRuleNote || '上下半场均从第 3 回合开始计算（第 1、2 回合不计入）';
    if (kicker) kicker.textContent = 'CLASSIFIED // COVERT OPERATION';
    if (title) title.textContent = '内鬼模式秘密任务库';
    if (sub) sub.textContent = `隐藏身份并完成对应序号任务，共 ${tasks.length} 项（编号 #01 - #${String(tasks.length).padStart(2, '0')}）`;

    body.innerHTML =
      `<div class="rule-lib-protocol-grid">` +
        `<div class="rule-lib-protocol-card">` +
          `<span class="rule-lib-notice-tag">生效时机</span>` +
          `<p>${escHtml(rulesObj.timing || ruleNote)}</p>` +
        `</div>` +
        `<div class="rule-lib-protocol-card">` +
          `<span class="rule-lib-notice-tag is-ref">裁判席位</span>` +
          `<p>${escHtml(rulesObj.referee || '独立内鬼房间支持 10 选手 + 1 裁判，裁判不抽内鬼、拥有上帝视角，负责开播与核验。')}</p>` +
        `</div>` +
        `<div class="rule-lib-protocol-card">` +
          `<span class="rule-lib-notice-tag is-amber">延迟播报</span>` +
          `<p>${escHtml(rulesObj.broadcast || '裁判确认某队内鬼完成任务后，延迟 1 回合在游戏内播报对应队伍与下回合处罚。')}</p>` +
        `</div>` +
        `<div class="rule-lib-protocol-card">` +
          `<span class="rule-lib-notice-tag is-cyan">局内处罚</span>` +
          `<p>${escHtml(rulesObj.penalty || '仅局内即时连坐处罚：播报后该队全员下一回合共同执行 1 条抽取的局内惩罚，赛后仅揭晓身份。')}</p>` +
        `</div>` +
      `</div>` +
      `<div class="rule-lib-spy-list">` +
      tasks.map((t, idx) => {
        const num = String(t.id != null ? t.id : idx + 1).padStart(2, '0');
        const scope = t.scope || '';
        const rawDesc = String(t.desc || '');
        const cleanDesc = scope && rawDesc.startsWith(scope + '：')
          ? rawDesc.slice(scope.length + 1)
          : rawDesc;
        const scopeCls = scope === '整个回合' ? ' is-fullgame' : '';
        return (
          `<div class="rule-lib-item rule-lib-spy-item">` +
            `<span class="rule-lib-idx" translate="no">${num}</span>` +
            `<div class="rule-lib-spy-content">` +
              (scope ? `<span class="rule-lib-scope${scopeCls}">${escHtml(scope)}</span>` : '') +
              `<span class="rule-lib-text">${escHtml(cleanDesc)}</span>` +
            `</div>` +
          `</div>`
        );
      }).join('') +
      `</div>`;
  } else {
    const penalties = window.spyPenalties || [];
    if (kicker) kicker.textContent = 'IN-MATCH PENALTY // REFEREE BROADCAST';
    if (title) title.textContent = '内鬼局内连坐处罚池';
    if (sub) sub.textContent = `裁判确认某队内鬼完成任务并延迟 1 回合播报后，该队全员下一回合共同执行以下随机抽取的 1 条处罚（共 ${penalties.length} 条）`;

    body.innerHTML =
      `<div class="rule-lib-notice">` +
        `<span class="rule-lib-notice-tag">执行说明</span>` +
        `<span class="rule-lib-notice-text">为防止内鬼因不受罚而当场暴露，惩罚由受罚队伍<strong>全员（含内鬼）</strong>在裁判播报后的下一回合共同遵守；仅局内触发，赛后仅解密揭晓身份。</span>` +
      `</div>` +
      `<div class="rule-lib-challenge-grid">` +
      penalties.map((pen, idx) => {
        const num = String(idx + 1).padStart(2, '0');
        return (
          `<div class="rule-lib-item rule-lib-penalty-item">` +
            `<span class="rule-lib-idx" translate="no">${num}</span>` +
            `<span class="rule-lib-text">${escHtml(pen)}</span>` +
          `</div>`
        );
      }).join('') +
      `</div>`;
  }
  body.scrollTop = 0;
}

function showChallengeHistory() {
  const wrap = document.getElementById('challengeHistoryWrap');
  const c = document.getElementById('challengeHistory');
  if (!c) return;
  if (wrap) wrap.style.display = challengeHistory.length > 0 ? '' : 'none';
  c.innerHTML = challengeHistory.map((item, i) => {
    const num = '#' + String(item.id).padStart(2, '0');
    return `<div class="history-chip${i === 0 ? ' latest' : ''}"><span class="hc-id">${num}</span><span class="hc-text">${item.text}</span></div>`;
  }).join('');
  requestAnimationFrame(() => c.querySelectorAll('.history-chip').forEach((e, i) => setTimeout(() => e.classList.add('show'), i * 35)));
}

function initChallengeMachine() {
  machineSpinning = false;
  if (challengeHistory.length > 0) {
    const t = document.getElementById('challengeText');
    if (t) { t.textContent = challengeHistory[0].text; t.className = 'machine-text result'; }
    setChallengeStatus('locked', challengeHistory[0].id);
    showChallengeHistory();
    updateChallengeCount();
  } else {
    const t = document.getElementById('challengeText');
    if (t) { t.textContent = '等待指令 · 点击下方按钮抽取挑战规则'; t.className = 'machine-text idle'; }
    setChallengeStatus('standby', null);
    updateChallengeCount();
  }
}

// ---------- 移动端抽屉导航 ----------
let navHamburger = null, navDrawerOverlay = null;

function openNavDrawer() {
  if (!navHamburger) return;
  if (drawerTimer) { clearTimeout(drawerTimer); drawerTimer = null; }
  document.body.classList.add('drawer-open');
  navHamburger.setAttribute('aria-expanded', 'true');
  const drawer = document.getElementById('mobileDrawer');
  if (drawer) drawer.setAttribute('aria-hidden', 'false');
  navDrawerOverlay.style.display = 'block';
  requestAnimationFrame(() => navDrawerOverlay.classList.add('open'));
}
function closeNavDrawer() {
  if (!navHamburger) return;
  document.body.classList.remove('drawer-open');
  navHamburger.setAttribute('aria-expanded', 'false');
  const drawer = document.getElementById('mobileDrawer');
  if (drawer) drawer.setAttribute('aria-hidden', 'true');
  navDrawerOverlay.classList.remove('open');
  drawerTimer = setTimeout(() => { navDrawerOverlay.style.display = 'none'; drawerTimer = null; }, 220);
}
function toggleNavDrawer() {
  if (document.body.classList.contains('drawer-open')) closeNavDrawer();
  else openNavDrawer();
}

// ---------- 深浅主题切换（默认深色电竞风）----------
function setThemeClass(useDark) {
  document.documentElement.classList.toggle('theme-dark', useDark);
  document.documentElement.classList.toggle('theme-light', !useDark);
  updateThemeToggleLabel();
}

function applyThemeFromStorage() {
  const s = lsGet('ui-theme');
  const useDark = s ? s === 'dark' : true;
  setThemeClass(useDark);
}

function toggleTheme() {
  const nextDark = !document.documentElement.classList.contains('theme-dark');
  setThemeClass(nextDark);
  lsSet('ui-theme', nextDark ? 'dark' : 'light');
}

function updateThemeToggleLabel() {
  const b = document.getElementById('themeToggle');
  if (!b) return;
  const isDark = document.documentElement.classList.contains('theme-dark');
  b.setAttribute('title', isDark ? '切换到浅色模式' : '切换到深色模式');
  b.setAttribute('aria-label', isDark ? '切换到浅色模式' : '切换到深色模式');
  b.innerHTML = isDark
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="square"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M4.93 4.93l1.77 1.77M17.3 17.3l1.77 1.77M2 12h2.5M19.5 12H22M4.93 19.07l1.77-1.77M17.3 6.7l1.77-1.77"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="square"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/></svg>';
}

async function init() {
  try {
    applyThemeFromStorage();
    const tb = document.getElementById('themeToggle');
    if (tb) tb.addEventListener('click', toggleTheme);

    navHamburger = document.getElementById('navHamburger');
    navDrawerOverlay = document.getElementById('navDrawerOverlay');
    if (navHamburger) navHamburger.addEventListener('click', toggleNavDrawer);
    if (navDrawerOverlay) navDrawerOverlay.addEventListener('click', closeNavDrawer);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && document.body.classList.contains('drawer-open')) {
        closeNavDrawer();
      }
    });

    navItems = Array.from(document.querySelectorAll('.nav-item'));
    contentLayers = Array.from(document.querySelectorAll('.content-layer'));
    mainArea = document.getElementById('mainArea');

    if (!mainArea) {
      console.error('初始化失败: mainArea DOM 元素不存在');
      return;
    }
    initAgentUI();
    initMapUI();
    navItems.forEach(i => i.addEventListener('click', () => switchModule(i.dataset.module)));

    function updateNetStatus() {
      const el = document.getElementById('netStatus');
      if (!el) return;
      if (navigator.onLine) {
        el.classList.remove('offline', 'visible');
      } else {
        el.textContent = '网络连接已断开，线上房间与实时同步暂不可用';
        el.classList.add('offline', 'visible');
      }
    }
    window.addEventListener('online', updateNetStatus);
    window.addEventListener('offline', updateNetStatus);
    updateNetStatus();

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        stopMapSpin(true); stopAgentSpin(true); stopChallenge();
      }
    });

    document.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        const el = e.target.closest && e.target.closest('[role="button"][tabindex]');
        if (el) { e.preventDefault(); el.click(); }
      } else if (e.key === 'Escape') {
        const ov = document.getElementById('authOverlay');
        if (ov && ov.style.display !== 'none') {
          ov.style.display = 'none';
        }
        const rov = document.getElementById('rankEditOverlay');
        if (rov && rov.style.display !== 'none') {
          rov.style.display = 'none';
        }
        const rlov = document.getElementById('ruleLibraryOverlay');
        if (rlov && rlov.style.display !== 'none') {
          closeRuleLibraryModal();
        }
        const bev = document.getElementById('botEditOverlay');
        if (bev && bev.style.display !== 'none' && typeof window.closeBotEditModal === 'function') {
          window.closeBotEditModal();
        }
        const dov = document.getElementById('donateOverlay');
        if (dov && dov.style.display !== 'none') {
          closeDonateModal();
        }
        hideToast();
      }
    });

    switchModule('home');
    // 首页稳定后闲时静默预热默认首位特工立绘，切换特工页 0 延迟
    const warmUp = () => {
      if (agents && agents.length) {
        const pre = new Image();
        pre.src = getAgentPortrait(agents[0]);
      }
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(warmUp, { timeout: 1500 });
    else setTimeout(warmUp, 800);
    if (typeof initAuth === 'function') {
      try { await initAuth(); } catch (e) { /* optional */ }
    }
  } catch (e) {
    console.error('初始化失败:', e);
    showToast('页面初始化失败，请刷新重试', 5000);
  }
}

window.closeNavDrawer = closeNavDrawer;
window.openRuleLibraryModal = openRuleLibraryModal;
window.closeRuleLibraryModal = closeRuleLibraryModal;
window.switchRuleLibraryTab = switchRuleLibraryTab;
window.openDonateModal = openDonateModal;
window.closeDonateModal = closeDonateModal;
init();
