// ========== 房间共享战术模块（随机地图 + 个人/分队随机特工 + 模拟假人识别）==========
// 供 teamsplit.js（内战分队 + 桥接内鬼）与 spy-mode.js（独立内鬼 Lobby/Playing/Revealed）共同复用。
// 所有写入通过 Postgres 原子 RPC `room_update_tactics` 落入 rooms.spy_state.tactics，
// 利用已有 Realtime 订阅实时同步给房间全员，绝不触碰内鬼保密表 spy_identities。
(function () {
  const BOT_UID_PREFIX = '00000000-0000-4b07-8000-';

  const POOL_OPTIONS = [
    { value: 'all', label: '全部英雄', short: '全部' },
    { value: '一突', label: '一突（主突进）', short: '一突' },
    { value: '二突', label: '二突（副突击）', short: '二突' },
    { value: '先锋', label: '先锋', short: '先锋' },
    { value: '控场者', label: '控场者', short: '控场者' },
    { value: '哨卫', label: '哨卫', short: '哨卫' }
  ];

  const STANDARD_SLOTS = ['一突', '二突', '先锋', '控场者', '哨卫'];

  const ROLE_SVG = {
    '一突': '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="square"><path d="M3 13L13 3M7 3h6v6"/></svg>',
    '二突': '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"><path d="M13 3L5.5 10.5M3 13l2.5-2.5M4.5 8.5l3 3M9.5 3H13v3.5"/></svg>',
    '决斗者': '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"><path d="M13 3L5.5 10.5M3 13l2.5-2.5M4.5 8.5l3 3M9.5 3H13v3.5"/></svg>',
    '先锋': '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"><circle cx="8" cy="8" r="5.5"/><path d="M8 1v3M8 12v3M1 8h3M12 8h3"/><circle cx="8" cy="8" r="1.5" fill="currentColor"/></svg>',
    '控场者': '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="6.2" cy="9.2" r="3.6"/><circle cx="10.2" cy="6.6" r="3.2"/></svg>',
    '哨卫': '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"><path d="M8 2L3 4.2v3.6c0 3.2 2.1 5.4 5 6.4 2.9-1 5-3.2 5-6.4V4.2L8 2z"/></svg>'
  };

  const DICE_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" aria-hidden="true"><rect x="2.2" y="2.2" width="11.6" height="11.6"/><circle cx="5.5" cy="5.5" r="0.9" fill="currentColor" stroke="none"/><circle cx="10.5" cy="5.5" r="0.9" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="0.9" fill="currentColor" stroke="none"/><circle cx="5.5" cy="10.5" r="0.9" fill="currentColor" stroke="none"/><circle cx="10.5" cy="10.5" r="0.9" fill="currentColor" stroke="none"/></svg>';
  const CROWN_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" aria-hidden="true"><path d="M2.5 12h11M3.3 9.8L4.5 4.2 8 7l3.5-2.8 1.2 5.6H3.3z"/></svg>';
  const MAP_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" aria-hidden="true"><path d="M2 3.8l4-1.3 4 1.3 4-1.3v9.7l-4 1.3-4-1.3-4 1.3V3.8z"/><path d="M6 2.5v9.7M10 3.8v9.7"/></svg>';
  const BAN_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="M4.2 4.2l7.6 7.6"/></svg>';
  const BOT_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" aria-hidden="true"><rect x="2.5" y="4.5" width="11" height="8.5"/><path d="M8 2v2.5M5.8 8.3h.8M9.4 8.3h.8M5.8 10.7h4.4"/></svg>';
  const EDIT_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square" aria-hidden="true"><path d="M11.2 2.4l2.4 2.4-8 8H3.2v-2.4l8-8z"/></svg>';

  const RANK_ITEMS = [
    { value: 1, name: '黑铁' },
    { value: 2, name: '青铜' },
    { value: 3, name: '白银' },
    { value: 4, name: '黄金' },
    { value: 5, name: '铂金' },
    { value: 6, name: '钻石' },
    { value: 7, name: '超凡' },
    { value: 8, name: '神话' },
    { value: 9, name: '赋能' }
  ];

  const MAP_FALLBACK_SVG = "data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 320 180%27%3E%3Crect width=%27320%27 height=%27180%27 fill=%27%2315232E%27/%3E%3Cpath d=%27M0 90h320M160 0v180%27 stroke=%27%23ffffff%27 stroke-opacity=%27.07%27/%3E%3Crect x=%27136%27 y=%2766%27 width=%2748%27 height=%2748%27 fill=%27none%27 stroke=%27%23FF4655%27 stroke-opacity=%27.45%27 stroke-width=%272%27/%3E%3C/svg%3E";
  const AGENT_FALLBACK_SVG = "data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 96 96%27%3E%3Crect width=%2796%27 height=%2796%27 fill=%27%2315232E%27/%3E%3Ccircle cx=%2748%27 cy=%2738%27 r=%2716%27 fill=%27%232A3C4C%27/%3E%3Cpath d=%27M22 84c3-16 14-24 26-24s23 8 26 24%27 fill=%27%232A3C4C%27/%3E%3C/svg%3E";

  // 本地 UI 状态（防止 Realtime 刷新冲掉用户的下拉选择与 Ban 图面板展开态）
  const poolPrefs = new Map();
  const banDrawerOpen = {};

  function esc(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function isBotUserId(uid) {
    return String(uid || '').toLowerCase().indexOf(BOT_UID_PREFIX) === 0;
  }

  function isBotPlayer(p) {
    return !!(p && (p.is_bot === true || isBotUserId(p.user_id)));
  }

  function cryptoRandInt(max) {
    if (max <= 1) return 0;
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return arr[0] % max;
  }

  function cryptoShuffle(list) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = cryptoRandInt(i + 1);
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function getMapsList() {
    return Array.isArray(window.maps) ? window.maps : [];
  }

  function getAgentsList() {
    return Array.isArray(window.agents) ? window.agents : [];
  }

  function getPoolAgents(pool) {
    const list = getAgentsList();
    if (!pool || pool === 'all') return list.slice();
    if (pool === '一突' || pool === '二突') {
      return list.filter(function (a) { return a.role === '决斗者' && a.entryTag === pool; });
    }
    return list.filter(function (a) { return a.role === pool; });
  }

  function serializeAgent(agent, pool, slot) {
    if (!agent) return null;
    return {
      id: agent.id,
      en: agent.en,
      cn: agent.cn,
      role: agent.role,
      entryTag: agent.entryTag || null,
      rc: agent.rc || '#ff4655',
      pool: pool || 'all',
      slot: slot || agent.entryTag || agent.role,
      updated_at: Date.now()
    };
  }

  function getPlayerPool(scope, userId, agentEntry) {
    const key = scope + ':' + String(userId || '');
    if (poolPrefs.has(key)) return poolPrefs.get(key);
    if (agentEntry && agentEntry.pool) return agentEntry.pool;
    return 'all';
  }

  function setPlayerPool(scope, userId, pool) {
    const key = scope + ':' + String(userId || '');
    poolPrefs.set(key, pool || 'all');
  }

  function isBanDrawerOpen(scope) {
    return !!banDrawerOpen[scope];
  }

  function toggleBanDrawer(scope) {
    banDrawerOpen[scope] = !banDrawerOpen[scope];
    return banDrawerOpen[scope];
  }

  function setBanDrawer(scope, open) {
    banDrawerOpen[scope] = !!open;
  }

  // ===== 随机地图算法 =====
  function pickRandomMap(bannedList, currentMapEn) {
    const bannedSet = new Set(Array.isArray(bannedList) ? bannedList : []);
    const allMaps = getMapsList();
    const avail = allMaps.filter(function (m) { return !bannedSet.has(m.en); });
    if (avail.length === 0) {
      return { error: '所有地图均已被禁用，请先点击恢复或重置禁用' };
    }
    let candidates = avail;
    if (avail.length > 1 && currentMapEn) {
      const others = avail.filter(function (m) { return m.en !== currentMapEn; });
      if (others.length > 0) candidates = others;
    }
    const picked = candidates[cryptoRandInt(candidates.length)];
    return {
      map: {
        en: picked.en,
        cn: picked.cn,
        updated_at: Date.now(),
        by: window._currentUserDisplayName || ''
      }
    };
  }

  // ===== 单人按类别随机特工（自动避开本队队友已选特工，连续重抽尽量换新）=====
  function pickSingleAgent(pool, teammateUsedIds, currentAgentId) {
    const used = teammateUsedIds instanceof Set ? teammateUsedIds : new Set(teammateUsedIds || []);
    const poolList = getPoolAgents(pool);
    if (!poolList.length) {
      return { error: '该类别暂无可选特工' };
    }
    const available = poolList.filter(function (a) { return !used.has(a.id); });
    if (!available.length) {
      const label = pool === 'all' ? '全部特工' : ('「' + pool + '」');
      return { error: label + '已被同队队友选满，请切换其他位置类别' };
    }
    let candidates = available;
    if (available.length > 1 && currentAgentId) {
      const fresh = available.filter(function (a) { return a.id !== currentAgentId; });
      if (fresh.length > 0) candidates = fresh;
    }
    const picked = candidates[cryptoRandInt(candidates.length)];
    const slotLabel = (pool && pool !== 'all') ? pool : (picked.entryTag || picked.role);
    return {
      agent: serializeAgent(picked, pool || 'all', slotLabel)
    };
  }

  // ===== 整队「5人标准位置组合」抽取：1 一突 + 1 二突 + 1 先锋 + 1 控场者 + 1 哨卫 =====
  // 位置随机打乱分配给队内成员，同队零重复。不足 5 人时取不重复的标准位置；超过 5 人时额外位置从剩余特工补齐。
  function buildStandardFiveAgents(teamPlayers) {
    const players = (teamPlayers || []).filter(function (p) { return p && p.user_id; });
    if (!players.length) return { error: '该队伍暂无成员' };

    const shuffledPlayers = cryptoShuffle(players);
    const shuffledSlots = cryptoShuffle(STANDARD_SLOTS);
    const usedIds = new Set();
    const agentsPatch = {};

    shuffledPlayers.forEach(function (p, idx) {
      let chosen = null;
      let slotName = null;
      let poolName = 'all';

      if (idx < shuffledSlots.length) {
        slotName = shuffledSlots[idx];
        poolName = slotName;
        const pool = getPoolAgents(slotName).filter(function (a) { return !usedIds.has(a.id); });
        if (pool.length) {
          chosen = pool[cryptoRandInt(pool.length)];
        }
      }
      if (!chosen) {
        const rest = getAgentsList().filter(function (a) { return !usedIds.has(a.id); });
        if (rest.length) {
          chosen = rest[cryptoRandInt(rest.length)];
          slotName = chosen.entryTag || chosen.role;
          poolName = 'all';
        }
      }
      if (chosen) {
        usedIds.add(chosen.id);
        agentsPatch[String(p.user_id)] = serializeAgent(chosen, poolName, slotName);
      }
    });

    return { agentsPatch: agentsPatch, count: Object.keys(agentsPatch).length };
  }

  // ===== 整队全池随机（不限位置，队内零重复）=====
  function buildFreeRandomAgents(teamPlayers) {
    const players = (teamPlayers || []).filter(function (p) { return p && p.user_id; });
    if (!players.length) return { error: '该队伍暂无成员' };

    const shuffledAgents = cryptoShuffle(getAgentsList());
    const agentsPatch = {};
    players.forEach(function (p, idx) {
      const a = shuffledAgents[idx];
      if (a) {
        agentsPatch[String(p.user_id)] = serializeAgent(a, 'all', a.entryTag || a.role);
      }
    });
    return { agentsPatch: agentsPatch, count: Object.keys(agentsPatch).length };
  }

  // ===== RPC 调用统一封装 =====
  async function updateTactics(roomCode, action, payload) {
    const sb = await window._getSupabase();
    const res = await sb.rpc('room_update_tactics', {
      p_code: roomCode,
      p_action: action,
      p_payload: payload || {}
    });
    if (res.error) throw res.error;
    return res.data;
  }

  function findMapObj(mapEntry) {
    if (!mapEntry || !mapEntry.en) return null;
    const list = getMapsList();
    return list.find(function (m) { return m.en === mapEntry.en; }) || {
      en: mapEntry.en,
      cn: mapEntry.cn || mapEntry.en,
      img: ''
    };
  }

  function getAgentThumbUrl(agentEntry) {
    if (!agentEntry) return AGENT_FALLBACK_SVG;
    if (typeof window.getAgentIcon === 'function') {
      return window.getAgentIcon(agentEntry);
    }
    return AGENT_FALLBACK_SVG;
  }

  // ===== 渲染：对局地图横幅 + 可展开 Ban 图面板 =====
  // handlers: { draw, toggleBanDrawer, toggleBanMap, resetBan, clearMap } （均为挂在 window 上的函数名字符串）
  function renderMapBanner(opts) {
    const tactics = (opts && opts.tactics) || {};
    const isHost = !!(opts && opts.isHost);
    const scope = (opts && opts.scope) || 'teamsplit';
    const compact = !!(opts && opts.compact);
    const h = (opts && opts.handlers) || {};
    const mapEntry = tactics.map || null;
    const mapObj = findMapObj(mapEntry);
    const bannedList = Array.isArray(tactics.banned) ? tactics.banned : [];
    const bannedSet = new Set(bannedList);
    const allMaps = getMapsList();
    const availCount = Math.max(0, allMaps.length - bannedSet.size);
    const drawerOpen = isHost && isBanDrawerOpen(scope);

    let bgHtml = '';
    if (mapObj) {
      const fullUrl = typeof window.getMapFull === 'function' ? window.getMapFull(mapObj) : MAP_FALLBACK_SVG;
      const remoteUrl = mapObj.img || MAP_FALLBACK_SVG;
      bgHtml =
        '<div class="rt-map-bg" aria-hidden="true">' +
          '<img src="' + esc(fullUrl) + '" alt="" decoding="async" onerror="if(!this.dataset.fb){this.dataset.fb=\'1\';this.src=\'' + esc(remoteUrl) + '\';}else{this.onerror=null;this.src=\'' + MAP_FALLBACK_SVG + '\';}">' +
          '<div class="rt-map-scrim"></div>' +
        '</div>';
    }

    const leftHtml = mapObj
      ? '<div class="rt-map-info">' +
          '<div class="rt-map-kicker"><span class="status-dot"></span><span translate="no">MATCH MAP LOCKED</span>' +
            (bannedSet.size > 0 ? '<span class="rt-map-ban-pill">已禁 ' + bannedSet.size + ' 张</span>' : '') +
          '</div>' +
          '<div class="rt-map-title-row">' +
            '<span class="rt-map-cn">' + esc(mapObj.cn) + '</span>' +
            '<span class="rt-map-en" translate="no">' + esc(mapObj.en.toUpperCase()) + '</span>' +
          '</div>' +
        '</div>'
      : '<div class="rt-map-info">' +
          '<div class="rt-map-kicker is-idle">' + MAP_SVG + '<span translate="no">MATCH MAP // STANDBY</span></div>' +
          '<div class="rt-map-idle-title">本局地图待抽取 <span class="rt-map-avail">可用 ' + availCount + ' / ' + allMaps.length + ' 张</span></div>' +
        '</div>';

    let actionsHtml = '';
    if (isHost && h.draw) {
      actionsHtml =
        '<div class="rt-map-actions">' +
          (h.toggleBanDrawer
            ? '<button type="button" class="rt-btn-ghost' + (drawerOpen ? ' active' : '') + '" onclick="' + h.toggleBanDrawer + '()">' +
                BAN_SVG + '<span>Ban 图' + (bannedSet.size ? ' (' + bannedSet.size + ')' : '') + '</span>' +
              '</button>'
            : '') +
          '<button type="button" class="rt-btn-primary" onclick="' + h.draw + '()">' +
            DICE_SVG + '<span>' + (mapObj ? '重抽地图' : '随机选图') + '</span>' +
          '</button>' +
          (mapObj && h.clearMap
            ? '<button type="button" class="rt-btn-icon" title="清除已选地图" aria-label="清除已选地图" onclick="' + h.clearMap + '()">&times;</button>'
            : '') +
        '</div>';
    } else if (!isHost) {
      actionsHtml =
        '<div class="rt-map-readonly">' +
          (mapObj ? '全员已同步' : '等待房主随机地图') +
        '</div>';
    }

    let drawerHtml = '';
    if (drawerOpen && h.toggleBanMap) {
      drawerHtml =
        '<div class="rt-ban-drawer">' +
          '<div class="rt-ban-drawer-head">' +
            '<span class="rt-ban-drawer-title">点击地图禁用（BAN）或恢复 · 剩余可用 <strong>' + availCount + '</strong> 张</span>' +
            (bannedSet.size > 0 && h.resetBan
              ? '<button type="button" class="rt-btn-ghost rt-btn-xs" onclick="' + h.resetBan + '()">重置禁用</button>'
              : '') +
          '</div>' +
          '<div class="rt-ban-grid">' +
            allMaps.map(function (m) {
              const isBanned = bannedSet.has(m.en);
              const thumb = typeof window.getMapThumb === 'function' ? window.getMapThumb(m) : MAP_FALLBACK_SVG;
              return (
                '<button type="button" class="rt-ban-chip' + (isBanned ? ' is-banned' : '') + '" onclick="' + h.toggleBanMap + '(\'' + esc(m.en) + '\')">' +
                  '<img src="' + esc(thumb) + '" alt="" loading="lazy" decoding="async" onerror="this.onerror=null;this.src=\'' + MAP_FALLBACK_SVG + '\'">' +
                  '<span class="rt-ban-chip-scrim"></span>' +
                  '<span class="rt-ban-chip-name">' + esc(m.cn) + '</span>' +
                  (isBanned ? '<span class="rt-ban-mark" translate="no">BAN</span>' : '') +
                '</button>'
              );
            }).join('') +
          '</div>' +
        '</div>';
    }

    return (
      '<div class="rt-map-shell' + (compact ? ' is-compact' : '') + '">' +
        '<div class="rt-map-banner' + (mapObj ? ' has-map' : '') + '">' +
          bgHtml +
          '<div class="rt-map-content">' + leftHtml + actionsHtml + '</div>' +
        '</div>' +
        drawerHtml +
      '</div>'
    );
  }

  // ===== 渲染：玩家行内的特工展示徽章 =====
  function renderAgentBadge(agentEntry) {
    if (!agentEntry || !agentEntry.cn) {
      return '<div class="rt-agent-empty"><span class="rt-agent-empty-dot"></span><span>待抽特工</span></div>';
    }
    const posLabel = agentEntry.slot || agentEntry.entryTag || agentEntry.role || '';
    const iconUrl = getAgentThumbUrl(agentEntry);
    const remoteIcon = 'https://media.valorant-api.com/agents/' + encodeURIComponent(agentEntry.id || '') + '/displayicon.png';
    const roleSvg = ROLE_SVG[posLabel] || ROLE_SVG[agentEntry.role] || '';
    const accent = agentEntry.rc || '#ff4655';

    return (
      '<div class="rt-agent-badge" style="--agent-rc:' + esc(accent) + ';">' +
        '<span class="rt-agent-avatar">' +
          '<img src="' + esc(iconUrl) + '" alt="' + esc(agentEntry.cn) + '" loading="lazy" decoding="async" onerror="if(!this.dataset.fb){this.dataset.fb=\'1\';this.src=\'' + esc(remoteIcon) + '\';}else{this.onerror=null;this.src=\'' + AGENT_FALLBACK_SVG + '\';}">' +
        '</span>' +
        '<span class="rt-agent-meta">' +
          '<span class="rt-agent-cn">' + esc(agentEntry.cn) + '</span>' +
          '<span class="rt-agent-pos">' + roleSvg + '<span>' + esc(posLabel) + '</span></span>' +
        '</span>' +
      '</div>'
    );
  }

  // ===== 渲染：个人随机类别下拉 + 随机按钮 =====
  // 仅当「是房主」或「是本人」时调用渲染
  function renderPlayerPicker(opts) {
    const scope = opts.scope || 'teamsplit';
    const userId = String(opts.userId || '');
    const teamKey = opts.teamKey || '';
    const agentEntry = opts.agentEntry || null;
    const pool = getPlayerPool(scope, userId, agentEntry);
    const onPoolChange = opts.onPoolChange; // 函数名，签名 (userId, value)
    const onRoll = opts.onRoll;             // 函数名，签名 (userId, teamKey)
    const isSelf = !!opts.isSelf;

    const optionsHtml = POOL_OPTIONS.map(function (opt) {
      return '<option value="' + esc(opt.value) + '"' + (pool === opt.value ? ' selected' : '') + '>' + esc(opt.short) + '</option>';
    }).join('');

    return (
      '<div class="rt-player-picker' + (isSelf ? ' is-self' : '') + '" onclick="event.stopPropagation()">' +
        '<select class="rt-pool-select" aria-label="选择随机英雄类别" onchange="' + onPoolChange + '(\'' + esc(userId) + '\', this.value)">' +
          optionsHtml +
        '</select>' +
        '<button type="button" class="rt-roll-btn" title="' + (agentEntry ? '按所选类别重抽特工' : '按所选类别随机特工') + '" onclick="' + onRoll + '(\'' + esc(userId) + '\',\'' + esc(teamKey) + '\')">' +
          DICE_SVG + '<span>' + (agentEntry ? '重抽' : '随机') + '</span>' +
        '</button>' +
      '</div>'
    );
  }

  // ===== 渲染：某队顶部随机英雄操作条（标准5人阵 / 全队随机 / 清空）=====
  function renderTeamAgentToolbar(opts) {
    const teamKey = opts.teamKey || 'A';
    const isHost = !!opts.isHost;
    const teamSize = opts.teamSize || 0;
    const teamMode = opts.teamMode || '';
    const hasAgents = !!opts.hasAgents;
    const onStd5 = opts.onStd5;
    const onFree = opts.onFree;
    const onClear = opts.onClear;

    if (!isHost) {
      if (teamMode === 'standard5') {
        return '<div class="rt-team-bar is-readonly"><span class="rt-mode-pill">' + CROWN_SVG + '<span>标准 5 人位置组合（一突·二突·先锋·控场者·哨卫）</span></span></div>';
      }
      return '';
    }

    const disabled = teamSize === 0 ? ' disabled' : '';
    return (
      '<div class="rt-team-bar">' +
        '<button type="button" class="rt-team-btn rt-team-btn-std' + (teamMode === 'standard5' ? ' active' : '') + '" title="为本队抽取：1一突 + 1二突 + 1先锋 + 1控场者 + 1哨卫" onclick="' + onStd5 + '(\'' + esc(teamKey) + '\')"' + disabled + '>' +
          CROWN_SVG + '<span>标准5人阵</span>' +
        '</button>' +
        '<button type="button" class="rt-team-btn" title="从全30位特工中为本队不重复随机抽取" onclick="' + onFree + '(\'' + esc(teamKey) + '\')"' + disabled + '>' +
          DICE_SVG + '<span>全队随机</span>' +
        '</button>' +
        (hasAgents && onClear
          ? '<button type="button" class="rt-team-btn rt-team-btn-clear" title="清空本队已抽特工" onclick="' + onClear + '(\'' + esc(teamKey) + '\')">清空</button>'
          : '') +
      '</div>'
    );
  }

  // ===== 模拟玩家（BOT）名称与段位编辑弹窗（内战分队 & 内鬼模式共享）=====
  let botEditState = null;

  function renderBotRankGrid(selectedRank) {
    const grid = document.getElementById('botEditRankGrid');
    if (!grid) return;
    grid.innerHTML = RANK_ITEMS.map(function (r) {
      const active = Number(selectedRank) === r.value;
      const iconUrl = typeof window.getRankIcon === 'function'
        ? window.getRankIcon(r.value)
        : ('assets/ranks/' + r.value + '.webp');
      return (
        '<button type="button" class="bot-rank-item' + (active ? ' active' : '') + '" role="radio" aria-checked="' + String(active) + '" data-rank="' + r.value + '" onclick="selectBotEditRank(' + r.value + ')">' +
          '<img src="' + esc(iconUrl) + '" alt="' + esc(r.name) + '" loading="eager" decoding="async">' +
          '<span>' + esc(r.name) + '</span>' +
        '</button>'
      );
    }).join('');
  }

  function openBotEditModal(opts) {
    const ov = document.getElementById('botEditOverlay');
    const nameInput = document.getElementById('botEditName');
    const sub = document.getElementById('botEditSubtitle');
    const err = document.getElementById('botEditError');
    const btn = document.getElementById('botEditSaveBtn');
    if (!ov || !nameInput) return;

    const initRank = (opts && opts.rank >= 1 && opts.rank <= 9) ? parseInt(opts.rank, 10) : 5;
    botEditState = {
      rank: initRank,
      saving: false,
      onSave: opts && typeof opts.onSave === 'function' ? opts.onSave : null
    };

    if (sub) sub.textContent = (opts && opts.moduleLabel) ? (opts.moduleLabel + ' · 修改模拟玩家显示名称与竞技段位') : '修改模拟玩家显示名称与竞技段位';
    nameInput.value = (opts && opts.name) ? String(opts.name) : '';
    if (err) err.textContent = '';
    if (btn) { btn.disabled = false; btn.textContent = '保存修改'; }
    renderBotRankGrid(initRank);

    ov.style.display = 'flex';
    document.body.classList.add('modal-open');
    setTimeout(function () {
      nameInput.focus();
      nameInput.select();
    }, 30);
  }

  function closeBotEditModal() {
    const ov = document.getElementById('botEditOverlay');
    if (ov) ov.style.display = 'none';
    document.body.classList.remove('modal-open');
    botEditState = null;
  }

  function selectBotEditRank(rank) {
    if (!botEditState || botEditState.saving) return;
    const r = parseInt(rank, 10);
    if (r < 1 || r > 9) return;
    botEditState.rank = r;
    const grid = document.getElementById('botEditRankGrid');
    if (grid) {
      grid.querySelectorAll('.bot-rank-item').forEach(function (el) {
        const active = parseInt(el.dataset.rank, 10) === r;
        el.classList.toggle('active', active);
        el.setAttribute('aria-checked', String(active));
      });
    }
  }

  async function saveBotEditModal() {
    if (!botEditState || botEditState.saving) return;
    const nameInput = document.getElementById('botEditName');
    const err = document.getElementById('botEditError');
    const btn = document.getElementById('botEditSaveBtn');
    const name = nameInput ? nameInput.value.trim() : '';
    const rank = botEditState.rank;

    if (!name) {
      if (err) err.textContent = '请输入模拟玩家名称';
      if (nameInput) nameInput.focus();
      return;
    }
    if (name.length > 12) {
      if (err) err.textContent = '名称不能超过 12 个字符';
      if (nameInput) nameInput.focus();
      return;
    }
    if (!rank || rank < 1 || rank > 9) {
      if (err) err.textContent = '请选择有效段位';
      return;
    }

    botEditState.saving = true;
    if (err) err.textContent = '';
    if (btn) { btn.disabled = true; btn.textContent = '保存中...'; }

    try {
      if (botEditState.onSave) {
        await botEditState.onSave(name, rank);
      }
      closeBotEditModal();
    } catch (e) {
      if (err) err.textContent = (e && e.message) ? e.message : '保存失败，请重试';
      if (botEditState) botEditState.saving = false;
      if (btn) { btn.disabled = false; btn.textContent = '保存修改'; }
    }
  }

  window.openBotEditModal = openBotEditModal;
  window.closeBotEditModal = closeBotEditModal;
  window.selectBotEditRank = selectBotEditRank;
  window.saveBotEditModal = saveBotEditModal;

  window.RoomTactics = {
    BOT_UID_PREFIX: BOT_UID_PREFIX,
    POOL_OPTIONS: POOL_OPTIONS,
    STANDARD_SLOTS: STANDARD_SLOTS,
    ROLE_SVG: ROLE_SVG,
    DICE_SVG: DICE_SVG,
    CROWN_SVG: CROWN_SVG,
    MAP_SVG: MAP_SVG,
    BAN_SVG: BAN_SVG,
    BOT_SVG: BOT_SVG,
    EDIT_SVG: EDIT_SVG,
    openBotEditModal: openBotEditModal,
    closeBotEditModal: closeBotEditModal,
    esc: esc,
    isBotUserId: isBotUserId,
    isBotPlayer: isBotPlayer,
    getPoolAgents: getPoolAgents,
    getPlayerPool: getPlayerPool,
    setPlayerPool: setPlayerPool,
    isBanDrawerOpen: isBanDrawerOpen,
    toggleBanDrawer: toggleBanDrawer,
    setBanDrawer: setBanDrawer,
    pickRandomMap: pickRandomMap,
    pickSingleAgent: pickSingleAgent,
    buildStandardFiveAgents: buildStandardFiveAgents,
    buildFreeRandomAgents: buildFreeRandomAgents,
    updateTactics: updateTactics,
    findMapObj: findMapObj,
    getAgentThumbUrl: getAgentThumbUrl,
    renderMapBanner: renderMapBanner,
    renderAgentBadge: renderAgentBadge,
    renderPlayerPicker: renderPlayerPicker,
    renderTeamAgentToolbar: renderTeamAgentToolbar
  };
})();
