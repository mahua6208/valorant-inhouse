// ========== 无畏契约内战房 V5.0.0 · 本地隔离测试沙盒服务端 ==========
// 用途：
//   1. 仅在本地开发环境（localhost / 127.0.0.1 且显式开启 ?test=1）或 Node 自动化测试中启用；
//   2. 严格模拟 Postgres V5 服务端表分离、RLS 权限隔离（房主无查牌权、跨队不可读）、
//      事务幂等发牌、版本号防串局、90s 房主自动接管、60s/30s 投票与平票加投、30s 证据审核；
//   3. 生产域名下永远不会加载或暴露测试假人功能。

import { SPY_TASKS, INVESTIGATOR_CARD } from './inhouse-rules.js';
import {
  generateRoomCode,
  pickWeightedSpy,
  pickSpyTaskPair,
  evaluateTeamVote,
  evaluateEvidenceOutcome
} from './inhouse-engine.js';

const STORAGE_KEY = 'inhouse_v5_sandbox_db_v1';
const BC_NAME = 'inhouse_v5_sandbox_bus';

export const SANDBOX_TEST_USERS = [
  { id: '10000000-0000-4000-8000-000000000001', display_name: '小满', rank: 7 },
  { id: '10000000-0000-4000-8000-000000000002', display_name: '阿树', rank: 6 },
  { id: '10000000-0000-4000-8000-000000000003', display_name: '云雀', rank: 5 },
  { id: '10000000-0000-4000-8000-000000000004', display_name: '南风', rank: 4 },
  { id: '10000000-0000-4000-8000-000000000005', display_name: '阿七', rank: 3 },
  { id: '10000000-0000-4000-8000-000000000006', display_name: '山海', rank: 7 },
  { id: '10000000-0000-4000-8000-000000000007', display_name: '芒果', rank: 6 },
  { id: '10000000-0000-4000-8000-000000000008', display_name: '白夜', rank: 5 },
  { id: '10000000-0000-4000-8000-000000000009', display_name: '小满月', rank: 4 },
  { id: '10000000-0000-4000-8000-000000000010', display_name: '火花', rank: 3 }
];

function clone(obj) {
  return obj == null ? obj : JSON.parse(JSON.stringify(obj));
}

function makeUuid() {
  const g = typeof globalThis !== 'undefined' ? globalThis : window;
  if (g.crypto && typeof g.crypto.randomUUID === 'function') return g.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : ((r & 0x3) | 0x8)).toString(16);
  });
}

function defaultConfig() {
  return {
    split_mode: 'balanced',
    constraints: { together: [], apart: [] },
    spy_channel: 'mixed',
    spy_difficulty: '基础',
    disabled_requires: [],
    allow_small_test: true,
    public_rule: { enabled: false, source: null, round_no: null, consent_uids: [], cleared: false },
    side_map: { A: 'attack', B: 'defense' },
    swap_display: false
  };
}

function createEmptyDb() {
  return {
    rooms: {},          // code -> room row (public)
    members: {},        // code -> member[] (public)
    matches: {},        // matchId -> match row (public)
    secrets: {},        // matchId -> { [uid]: secret } (PRIVATE)
    submissions: {},    // matchId -> { [uid]: submission } (PRIVATE)
    votes: {},          // `${matchId}:${round}` -> { [uid]: vote } (PRIVATE)
    reviews: {},        // matchId -> { [uid]: review } (PRIVATE)
    legacyRooms: {      // 预置一个模拟 V4.7.0 进行中的旧局用于兼容回归测试
      LEG470: {
        code: 'LEG470',
        status: 'lobby',
        host_user_id: SANDBOX_TEST_USERS[0].id,
        created_at: new Date().toISOString(),
        spy_state: {
          phase: 'playing',
          host_name: '小满',
          host_user_id: SANDBOX_TEST_USERS[0].id,
          players: SANDBOX_TEST_USERS.slice(0, 6).map((u, idx) => ({
            user_id: u.id,
            name: u.display_name,
            rank: u.rank,
            team: idx < 3 ? 'A' : 'B'
          })),
          revealed: false
        }
      }
    }
  };
}

export function createSandboxServer(options = {}) {
  const persist = options.persist !== false && typeof localStorage !== 'undefined';
  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
  const listeners = new Set();
  let bc = null;

  if (persist && typeof BroadcastChannel !== 'undefined') {
    try {
      bc = new BroadcastChannel(BC_NAME);
      bc.onmessage = (ev) => {
        if (ev && ev.data && ev.data.type === 'db_updated') {
          db = loadDb();
          listeners.forEach(fn => { try { fn(ev.data.roomCode || null); } catch (e) {} });
        }
      };
    } catch (e) { bc = null; }
  }

  function loadDb() {
    if (!persist) return createEmptyDb();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createEmptyDb();
      const parsed = JSON.parse(raw);
      return Object.assign(createEmptyDb(), parsed);
    } catch (e) {
      return createEmptyDb();
    }
  }

  let db = loadDb();

  function saveDb(roomCode) {
    if (persist) {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(db)); } catch (e) {}
    }
    if (bc) {
      try { bc.postMessage({ type: 'db_updated', roomCode: roomCode || null, ts: nowFn() }); } catch (e) {}
    }
    listeners.forEach(fn => { try { fn(roomCode || null); } catch (e) {} });
  }

  function reloadFromStorage() {
    if (persist) db = loadDb();
  }

  function requireAuth(uid) {
    if (!uid) throw new Error('请先登录');
    return String(uid);
  }

  function getMembers(code) {
    return db.members[code] || [];
  }

  function isMember(code, uid) {
    return getMembers(code).some(m => String(m.user_id) === String(uid));
  }

  function checkHostFailover(code) {
    const room = db.rooms[code];
    if (!room || !room.host_disconnected_at) return;
    const elapsed = nowFn() - new Date(room.host_disconnected_at).getTime();
    if (elapsed >= 90 * 1000) {
      const candidates = getMembers(code)
        .filter(m => String(m.user_id) !== String(room.host_user_id) && m.is_online && !m.is_bot)
        .sort((a, b) => new Date(a.joined_at) - new Date(b.joined_at) || a.id - b.id);
      if (candidates.length > 0) {
        room.host_user_id = candidates[0].user_id;
        room.host_disconnected_at = null;
        room.state_version += 1;
        room.updated_at = new Date(nowFn()).toISOString();
      }
    }
  }

  function buildSnapshot(code, callerUid) {
    const uid = requireAuth(callerUid);
    checkHostFailover(code);
    const room = db.rooms[code];
    if (!room) throw new Error('房间不存在或已关闭');
    if (String(room.host_user_id) !== uid && !isMember(code, uid)) {
      throw new Error('你不在该房间中');
    }
    const members = getMembers(code).slice().sort((a, b) => new Date(a.joined_at) - new Date(b.joined_at) || a.id - b.id);
    const match = room.current_match_id ? db.matches[room.current_match_id] || null : null;
    // 严格确保快照仅包含公共数据，绝不混入 secrets / submissions / votes / reviews
    return clone({
      room,
      members,
      match,
      server_time: new Date(nowFn()).toISOString()
    });
  }

  // ===== 严格 RLS 模拟查询（供自动化权限测试校验：房主无查牌权、跨队不可读）=====
  function queryPrivateTableAs(tableName, matchId, callerUid) {
    reloadFromStorage();
    const uid = requireAuth(callerUid);
    if (tableName === 'inhouse_match_secrets') {
      const bag = db.secrets[matchId] || {};
      return bag[uid] ? [clone(bag[uid])] : [];
    }
    if (tableName === 'inhouse_submissions') {
      const bag = db.submissions[matchId] || {};
      return bag[uid] ? [clone(bag[uid])] : [];
    }
    if (tableName === 'inhouse_votes') {
      const out = [];
      for (const round of [1, 2]) {
        const bag = db.votes[`${matchId}:${round}`] || {};
        if (bag[uid]) out.push(clone(bag[uid]));
      }
      return out;
    }
    if (tableName === 'inhouse_evidence_reviews') {
      const bag = db.reviews[matchId] || {};
      return bag[uid] ? [clone(bag[uid])] : [];
    }
    throw new Error('未知私密表');
  }

  const api = {
    resetAll() {
      db = createEmptyDb();
      saveDb(null);
    },

    subscribe(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },

    queryPrivateTableAs,

    // 测试专用：强制将房主离线时间拨回 N 秒前以验证 90s 自动转让
    _testSetHostOfflineAgo(code, secondsAgo) {
      reloadFromStorage();
      const room = db.rooms[code];
      if (!room) throw new Error('房间不存在');
      const hostMember = getMembers(code).find(m => String(m.user_id) === String(room.host_user_id));
      if (hostMember) hostMember.is_online = false;
      room.host_disconnected_at = new Date(nowFn() - secondsAgo * 1000).toISOString();
      saveDb(code);
    },

    // 测试专用：将当前阶段截止时间拨至已过期，方便测试超时弃权与 30s 审核截止
    _testExpireDeadline(code) {
      reloadFromStorage();
      const room = db.rooms[code];
      if (!room || !room.current_match_id) return;
      const mt = db.matches[room.current_match_id];
      if (mt) mt.phase_deadline = new Date(nowFn() - 1000).toISOString();
      saveDb(code);
    },

    // 测试专用：一键填充测试账号至满 10 人（仅在本地沙盒启用）
    _testFillPlayers(code, callerUid, targetCount = 10) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room) throw new Error('房间不存在');
      if (String(room.host_user_id) !== uid) throw new Error('仅房主可添加测试玩家');
      if (!['waiting', 'preview'].includes(room.phase)) throw new Error('当前阶段不可添加成员');
      const members = getMembers(code);
      const used = new Set(members.map(m => String(m.user_id)));
      let seq = members.length + 1;
      for (const u of SANDBOX_TEST_USERS) {
        if (members.length >= Math.min(10, targetCount)) break;
        if (used.has(u.id)) continue;
        members.push({
          id: seq,
          room_code: code,
          user_id: u.id,
          display_name: u.display_name,
          rank: u.rank,
          team: null,
          seat_order: seq,
          is_ready: true,
          confirmed_version: 0,
          card_confirmed_match_id: null,
          submitted_match_id: null,
          voted_round_key: null,
          no_voice: false,
          is_online: true,
          last_seen_at: new Date(nowFn()).toISOString(),
          is_bot: false,
          joined_at: new Date(nowFn() + seq * 10).toISOString()
        });
        used.add(u.id);
        seq++;
      }
      room.state_version += 1;
      room.updated_at = new Date(nowFn()).toISOString();
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    // 兼容旧 V4.7.0 进行中房间检测与收尾
    checkLegacyRoom(code) {
      reloadFromStorage();
      const c = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      const r = db.legacyRooms[c];
      return r ? clone(r) : null;
    },

    finishLegacyRoom(code, callerUid) {
      reloadFromStorage();
      requireAuth(callerUid);
      const r = db.legacyRooms[code];
      if (!r) throw new Error('旧房间不存在');
      r.spy_state.phase = 'revealed';
      r.spy_state.revealed = true;
      r.status = 'done';
      saveDb(code);
      return clone(r);
    },

    createRoom(callerUid, { mode = 'standard', displayName = '玩家', rank = 0 } = {}) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      let code = generateRoomCode();
      while (db.rooms[code]) code = generateRoomCode();
      const ts = new Date(nowFn()).toISOString();
      db.rooms[code] = {
        code,
        host_user_id: uid,
        mode: mode === 'spy' ? 'spy' : 'standard',
        phase: 'waiting',
        state_version: 1,
        current_match_id: null,
        config: defaultConfig(),
        draft_split: null,
        host_disconnected_at: null,
        pause_state: { paused: false, paused_at: null, remaining_ms: null },
        legacy_room_code: null,
        created_at: ts,
        updated_at: ts
      };
      db.members[code] = [{
        id: 1,
        room_code: code,
        user_id: uid,
        display_name: String(displayName || '玩家').slice(0, 24),
        rank: (rank >= 1 && rank <= 9) ? parseInt(rank, 10) : 0,
        team: null,
        seat_order: 1,
        is_ready: true,
        confirmed_version: 0,
        card_confirmed_match_id: null,
        submitted_match_id: null,
        voted_round_key: null,
        no_voice: false,
        is_online: true,
        last_seen_at: ts,
        is_bot: false,
        joined_at: ts
      }];
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    joinRoom(callerUid, { code, displayName = '玩家', rank = 0 } = {}) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const clean = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      if (clean.length !== 6) throw new Error('请输入有效的 6 位房间码');
      const room = db.rooms[clean];
      if (!room || room.phase === 'closed') throw new Error('房间不存在或已关闭');

      const members = getMembers(clean);
      const existing = members.find(m => String(m.user_id) === uid);
      const ts = new Date(nowFn()).toISOString();
      if (existing) {
        existing.is_online = true;
        existing.last_seen_at = ts;
        if (['waiting', 'preview'].includes(room.phase) && displayName) {
          existing.display_name = String(displayName).slice(0, 24);
        }
        if (String(room.host_user_id) === uid) room.host_disconnected_at = null;
        saveDb(clean);
        return buildSnapshot(clean, uid);
      }

      if (!['waiting', 'preview'].includes(room.phase)) {
        throw new Error('该房间已锁定阵容或正在对局中，暂不可新加入');
      }
      if (members.length >= 10) throw new Error('房间已满（10 / 10）');

      const nextId = members.reduce((mx, m) => Math.max(mx, m.id || 0), 0) + 1;
      members.push({
        id: nextId,
        room_code: clean,
        user_id: uid,
        display_name: String(displayName || '玩家').slice(0, 24),
        rank: (rank >= 1 && rank <= 9) ? parseInt(rank, 10) : 0,
        team: null,
        seat_order: members.length + 1,
        is_ready: false,
        confirmed_version: 0,
        card_confirmed_match_id: null,
        submitted_match_id: null,
        voted_round_key: null,
        no_voice: false,
        is_online: true,
        last_seen_at: ts,
        is_bot: false,
        joined_at: ts
      });
      room.state_version += 1;
      room.updated_at = ts;
      saveDb(clean);
      return buildSnapshot(clean, uid);
    },

    getRoomSnapshot(callerUid, code) {
      reloadFromStorage();
      const prevHost = db.rooms[code]?.host_user_id;
      const snap = buildSnapshot(code, callerUid);
      if (prevHost !== snap.room.host_user_id) saveDb(code);
      return snap;
    },

    findMyActiveRoom(callerUid) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const list = Object.values(db.rooms)
        .filter(r => r.phase !== 'closed' && isMember(r.code, uid))
        .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
      return list[0] ? clone(list[0]) : null;
    },

    heartbeat(callerUid, code, isOnline = true) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room) throw new Error('房间不存在');
      const m = getMembers(code).find(x => String(x.user_id) === uid);
      if (m) {
        m.is_online = !!isOnline;
        m.last_seen_at = new Date(nowFn()).toISOString();
      }
      if (String(room.host_user_id) === uid) {
        room.host_disconnected_at = isOnline ? null : (room.host_disconnected_at || new Date(nowFn()).toISOString());
      }
      checkHostFailover(code);
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    updateMember(callerUid, code, patch = {}) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room) throw new Error('房间不存在');
      if (!['waiting', 'preview'].includes(room.phase)) throw new Error('当前阶段不可修改准备或段位');
      const m = getMembers(code).find(x => String(x.user_id) === uid);
      if (!m) throw new Error('你不在该房间中');
      if (patch.rank !== undefined && patch.rank !== null) {
        const r = parseInt(patch.rank, 10);
        if (r >= 0 && r <= 9) m.rank = r;
      }
      if (typeof patch.is_ready === 'boolean') m.is_ready = patch.is_ready;
      if (typeof patch.no_voice === 'boolean') m.no_voice = patch.no_voice;
      m.is_online = true;
      m.last_seen_at = new Date(nowFn()).toISOString();

      if (getMembers(code).some(x => x.no_voice)) {
        room.config.spy_channel = 'action';
      }
      room.state_version += 1;
      room.updated_at = new Date(nowFn()).toISOString();
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    leaveRoom(callerUid, code) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room) return { left: true };

      if (!['waiting', 'preview', 'summary'].includes(room.phase)) {
        const m = getMembers(code).find(x => String(x.user_id) === uid);
        if (m) m.is_online = false;
        if (String(room.host_user_id) === uid && !room.host_disconnected_at) {
          room.host_disconnected_at = new Date(nowFn()).toISOString();
        }
        saveDb(code);
        return { left: false, kept_seat: true };
      }

      db.members[code] = getMembers(code).filter(x => String(x.user_id) !== uid);
      const humans = db.members[code].filter(x => !x.is_bot);
      if (humans.length === 0) {
        room.phase = 'closed';
        saveDb(code);
        return { left: true, closed: true };
      }
      if (String(room.host_user_id) === uid) {
        humans.sort((a, b) => (b.is_online - a.is_online) || (new Date(a.joined_at) - new Date(b.joined_at)));
        room.host_user_id = humans[0].user_id;
        room.host_disconnected_at = null;
      }
      room.state_version += 1;
      room.updated_at = new Date(nowFn()).toISOString();
      saveDb(code);
      return { left: true, closed: false };
    },

    hostManage(callerUid, code, action, payload = {}) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      checkHostFailover(code);
      const room = db.rooms[code];
      if (!room) throw new Error('房间不存在');

      if (action === 'consent_public_rule') {
        if (!isMember(code, uid)) throw new Error('你不在该房间中');
        const pub = room.config.public_rule || {};
        if (!pub.enabled) throw new Error('当前未开启可选公开规则');
        if (!pub.consent_uids.includes(uid)) pub.consent_uids.push(uid);
        room.config.public_rule = pub;
        saveDb(code);
        return buildSnapshot(code, uid);
      }
      if (action === 'claim_host_if_timeout') {
        saveDb(code);
        return buildSnapshot(code, uid);
      }

      if (String(room.host_user_id) !== uid) throw new Error('仅房主可执行此操作');

      if (action === 'set_mode') {
        if (!['waiting', 'preview', 'locked'].includes(room.phase)) throw new Error('发牌或开局后不可切换模式');
        room.mode = payload.mode === 'spy' ? 'spy' : 'standard';
        if (room.mode === 'spy') {
          room.config.public_rule = { enabled: false, source: null, round_no: null, consent_uids: [], cleared: false };
        }
        if (room.phase === 'locked') {
          room.phase = 'preview';
          getMembers(code).forEach(m => { m.confirmed_version = 0; });
        }
        room.state_version += 1;
      } else if (action === 'transfer_host') {
        const target = getMembers(code).find(m => String(m.user_id) === String(payload.target_user_id) && !m.is_bot);
        if (!target) throw new Error('目标玩家不在房间中');
        room.host_user_id = target.user_id;
        room.host_disconnected_at = null;
        room.state_version += 1;
      } else if (action === 'kick_member') {
        if (!['waiting', 'preview'].includes(room.phase)) throw new Error('锁阵或对局中不可移出成员');
        if (String(payload.target_user_id) === uid) throw new Error('不能移出自己');
        db.members[code] = getMembers(code).filter(m => String(m.user_id) !== String(payload.target_user_id));
        room.state_version += 1;
      } else if (action === 'set_config') {
        if (!['waiting', 'preview', 'locked'].includes(room.phase)) throw new Error('发牌后禁止修改房间规则');
        room.config = Object.assign({}, room.config, payload);
        if (room.mode === 'spy') {
          room.config.public_rule = { enabled: false, source: null, round_no: null, consent_uids: [], cleared: false };
        }
        if (getMembers(code).some(m => m.no_voice)) room.config.spy_channel = 'action';
        if (room.phase === 'locked') {
          room.phase = 'preview';
          getMembers(code).forEach(m => { m.confirmed_version = 0; });
        }
        room.state_version += 1;
      } else if (action === 'clear_public_rule') {
        room.config.public_rule = { enabled: false, source: null, round_no: null, consent_uids: [], cleared: true };
        if (room.current_match_id && db.matches[room.current_match_id] && db.matches[room.current_match_id].public_rule) {
          db.matches[room.current_match_id].public_rule.cleared = true;
        }
      } else if (action === 'toggle_pause') {
        const mt = room.current_match_id ? db.matches[room.current_match_id] : null;
        if (room.pause_state && room.pause_state.paused) {
          const rem = room.pause_state.remaining_ms || 0;
          room.pause_state = { paused: false, paused_at: null, remaining_ms: null };
          if (mt && rem > 0) mt.phase_deadline = new Date(nowFn() + rem).toISOString();
        } else {
          const rem = (mt && mt.phase_deadline) ? Math.max(0, new Date(mt.phase_deadline).getTime() - nowFn()) : 0;
          room.pause_state = { paused: true, paused_at: new Date(nowFn()).toISOString(), remaining_ms: rem };
        }
      } else {
        throw new Error('未知管理操作');
      }

      room.updated_at = new Date(nowFn()).toISOString();
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    proposeSplit(callerUid, code, draftSplit, expectedVersion = null) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room) throw new Error('房间不存在');
      if (String(room.host_user_id) !== uid) throw new Error('仅房主可调整分队方案');
      if (!['waiting', 'preview', 'locked'].includes(room.phase)) throw new Error('发牌后禁止换人或重抽');
      if (expectedVersion != null && room.state_version !== expectedVersion) {
        throw new Error('房间状态已更新，请刷新后重试');
      }
      const setA = new Set((draftSplit.teamA || []).map(String));
      const setB = new Set((draftSplit.teamB || []).map(String));
      getMembers(code).forEach(m => {
        const id = String(m.user_id);
        m.team = setA.has(id) ? 'A' : (setB.has(id) ? 'B' : null);
        m.confirmed_version = 0;
      });
      room.draft_split = clone(draftSplit);
      room.phase = 'preview';
      room.state_version += 1;
      room.updated_at = new Date(nowFn()).toISOString();
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    lockRoster(callerUid, code, lock = true, expectedVersion = null) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room) throw new Error('房间不存在');
      if (String(room.host_user_id) !== uid) throw new Error('仅房主可锁定或解锁阵容');
      if (expectedVersion != null && room.state_version !== expectedVersion) {
        throw new Error('房间状态已更新，请重新核对阵容');
      }

      if (!lock) {
        if (room.phase !== 'locked') throw new Error('仅发牌前可解锁阵容');
        getMembers(code).forEach(m => { m.confirmed_version = 0; });
        room.phase = 'preview';
        room.state_version += 1;
        room.updated_at = new Date(nowFn()).toISOString();
        saveDb(code);
        return buildSnapshot(code, uid);
      }

      const members = getMembers(code);
      const cntA = members.filter(m => m.team === 'A').length;
      const cntB = members.filter(m => m.team === 'B').length;
      const unready = members.filter(m => !m.is_ready).length;
      if (!cntA || !cntB) throw new Error('请先生成双方队伍方案');
      if (unready > 0) throw new Error(`还有 ${unready} 名玩家未准备`);
      if (room.mode === 'spy' && (cntA !== 5 || cntB !== 5)) {
        throw new Error('正式内鬼局需满 10 人（双方各 5 人）且全员就绪');
      }
      if (room.mode === 'standard' && !room.config.allow_small_test && (cntA !== 5 || cntB !== 5)) {
        throw new Error('正式对局需满 10 人且全员就绪');
      }

      room.state_version += 1;
      room.phase = 'locked';
      members.forEach(m => {
        m.confirmed_version = (String(m.user_id) === uid || m.is_bot) ? room.state_version : 0;
      });
      room.updated_at = new Date(nowFn()).toISOString();
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    confirmRoster(callerUid, code, expectedVersion) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room) throw new Error('房间不存在');
      if (room.phase !== 'locked') throw new Error('当前未处于锁定阵容阶段');
      if (room.state_version !== expectedVersion) throw new Error('阵容或规则刚刚变更，请重新核对后确认');
      const m = getMembers(code).find(x => String(x.user_id) === uid);
      if (!m) throw new Error('你不在该房间中');
      m.confirmed_version = room.state_version;
      m.is_online = true;
      m.last_seen_at = new Date(nowFn()).toISOString();
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    // 测试快捷动作：让沙盒中所有其他成员一键确认阵容 / 领卡 / 提交（仅隔离测试用）
    _testAllConfirmRoster(code) {
      reloadFromStorage();
      const room = db.rooms[code];
      if (!room || room.phase !== 'locked') return;
      getMembers(code).forEach(m => { m.confirmed_version = room.state_version; });
      saveDb(code);
    },

    _testAllConfirmCards(code) {
      reloadFromStorage();
      const room = db.rooms[code];
      if (!room || !room.current_match_id || room.phase !== 'dealing') return;
      getMembers(code).forEach(m => { m.card_confirmed_match_id = room.current_match_id; });
      room.phase = 'playing';
      room.state_version += 1;
      saveDb(code);
    },

    startMatch(callerUid, code, expectedVersion) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room) throw new Error('房间不存在');
      if (String(room.host_user_id) !== uid) throw new Error('仅房主可开始对局或发牌');

      // 事务幂等：防双击重复发牌
      if (['dealing', 'playing'].includes(room.phase) && room.current_match_id) {
        return buildSnapshot(code, uid);
      }

      if (room.phase !== 'locked') throw new Error('请先锁定最终阵容');
      if (room.state_version !== expectedVersion) throw new Error('阵容或规则已更新，请重新确认后再发牌');

      const members = getMembers(code);
      const unconfirmed = members.filter(m => m.confirmed_version !== room.state_version).length;
      if (unconfirmed > 0) throw new Error(`还有 ${unconfirmed} 名玩家未确认最终阵容`);

      let pubRule = null;
      if (room.mode === 'standard' && room.config.public_rule && room.config.public_rule.enabled) {
        const consents = room.config.public_rule.consent_uids || [];
        if (consents.length < members.length) throw new Error('可选公开规则尚未获得全员同意');
        pubRule = clone(room.config.public_rule);
      }

      const prevMatches = Object.values(db.matches)
        .filter(m => m.room_code === code)
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      const matchNo = (prevMatches[0]?.match_no || 0) + 1;
      const matchId = makeUuid();
      const teamA = members.filter(m => m.team === 'A').map(m => ({ user_id: m.user_id, display_name: m.display_name, rank: m.rank, team: 'A' }));
      const teamB = members.filter(m => m.team === 'B').map(m => ({ user_id: m.user_id, display_name: m.display_name, rank: m.rank, team: 'B' }));
      const roster = {
        teamA,
        teamB,
        summary: room.draft_split?.summary || '',
        metrics: room.draft_split?.metrics || {}
      };
      const ts = new Date(nowFn()).toISOString();

      if (room.mode === 'standard') {
        db.matches[matchId] = {
          id: matchId,
          room_code: code,
          match_no: matchNo,
          mode: 'standard',
          status: 'active',
          void_reason: null,
          roster,
          side_map: clone(room.config.side_map || { A: 'attack', B: 'defense' }),
          public_rule: pubRule,
          score_a: null,
          score_b: null,
          score_status: 'pending',
          score_proposed_by: null,
          score_confirmed_by: null,
          score_skip_teams: [],
          spy_config: null,
          phase_deadline: null,
          voting_round: 1,
          runoff_candidates: null,
          reveal_stage: null,
          public_summary: null,
          created_at: ts,
          ended_at: null
        };
        room.phase = 'playing';
        room.current_match_id = matchId;
        room.state_version += 1;
        room.updated_at = ts;
        saveDb(code);
        return buildSnapshot(code, uid);
      }

      if (teamA.length !== 5 || teamB.length !== 5) {
        throw new Error('内鬼模式必须为双方各 5 人（共 10 人）');
      }

      // 近一场有效内鬼局降权
      const validSpyMatches = prevMatches.filter(m => m.mode === 'spy' && m.status !== 'voided');
      const prevSpySet = new Set();
      if (validSpyMatches[0] && db.secrets[validSpyMatches[0].id]) {
        Object.values(db.secrets[validSpyMatches[0].id]).forEach(s => {
          if (s.role === 'spy') prevSpySet.add(String(s.user_id));
        });
      }

      const recentTaskIds = [];
      for (const vm of validSpyMatches.slice(0, 3)) {
        const secBag = db.secrets[vm.id] || {};
        Object.values(secBag).forEach(s => { if (s.task_id) recentTaskIds.push(s.task_id); });
      }

      const effChannel = members.some(m => m.no_voice) ? 'action' : (room.config.spy_channel || 'mixed');
      const taskPick = pickSpyTaskPair({
        catalog: SPY_TASKS,
        channel: effChannel,
        difficulty: room.config.spy_difficulty || '基础',
        disabledRequires: room.config.disabled_requires || [],
        recentTaskIds
      });
      if (!taskPick.ok) throw new Error(taskPick.message);

      const spyA = pickWeightedSpy(teamA, prevSpySet);
      const spyB = pickWeightedSpy(teamB, prevSpySet);

      db.matches[matchId] = {
        id: matchId,
        room_code: code,
        match_no: matchNo,
        mode: 'spy',
        status: 'active',
        void_reason: null,
        roster,
        side_map: clone(room.config.side_map || { A: 'attack', B: 'defense' }),
        public_rule: null,
        score_a: null,
        score_b: null,
        score_status: 'pending',
        score_proposed_by: null,
        score_confirmed_by: null,
        score_skip_teams: [],
        spy_config: {
          channel: effChannel,
          difficulty: taskPick.effectiveDifficulty,
          disabled_requires: clone(room.config.disabled_requires || []),
          fallback_note: taskPick.fallbackNote || null
        },
        phase_deadline: null,
        voting_round: 1,
        runoff_candidates: null,
        reveal_stage: null,
        public_summary: null,
        created_at: ts,
        ended_at: null
      };

      // 仅写入私密表，绝不写入 room 或 match 公共字段！
      db.secrets[matchId] = {};
      for (const m of members) {
        const isSpyA = String(m.user_id) === String(spyA.user_id);
        const isSpyB = String(m.user_id) === String(spyB.user_id);
        const isSpy = isSpyA || isSpyB;
        const task = isSpyA ? taskPick.taskA : (isSpyB ? taskPick.taskB : null);
        db.secrets[matchId][String(m.user_id)] = {
          match_id: matchId,
          room_code: code,
          user_id: m.user_id,
          team: m.team,
          role: isSpy ? 'spy' : 'investigator',
          task_id: task ? task.id : null,
          task_snapshot: task ? clone(task) : null,
          created_at: ts
        };
        m.card_confirmed_match_id = m.is_bot ? matchId : null;
        m.submitted_match_id = null;
        m.voted_round_key = null;
      }

      room.phase = 'dealing';
      room.current_match_id = matchId;
      room.state_version += 1;
      room.updated_at = ts;
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    getMySecret(callerUid, code, matchId) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const mt = db.matches[matchId];
      if (!mt || mt.room_code !== code || mt.mode !== 'spy') return null;
      const bag = db.secrets[matchId] || {};
      const sec = bag[uid];
      if (!sec) throw new Error('你不在本场对局名单中');
      return clone({
        match_id: sec.match_id,
        team: sec.team,
        role: sec.role,
        task: sec.role === 'spy' ? sec.task_snapshot : null,
        investigator_prompt: INVESTIGATOR_CARD.objective
      });
    },

    confirmCard(callerUid, code, matchId) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room || room.current_match_id !== matchId) throw new Error('场次已变更或不存在');
      if (!['dealing', 'playing'].includes(room.phase)) throw new Error('当前不处于领卡阶段');
      const m = getMembers(code).find(x => String(x.user_id) === uid);
      if (!m) throw new Error('你不在该房间中');
      m.card_confirmed_match_id = matchId;
      m.last_seen_at = new Date(nowFn()).toISOString();
      const pending = getMembers(code).filter(x => x.card_confirmed_match_id !== matchId).length;
      if (pending === 0 && room.phase === 'dealing') {
        room.phase = 'playing';
        room.state_version += 1;
      }
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    voidMatch(callerUid, code, matchId, reason = '房主作废本场', keepScore = false) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room) throw new Error('房间不存在');
      if (String(room.host_user_id) !== uid) throw new Error('仅房主可作废本场');
      if (room.current_match_id !== matchId) throw new Error('场次编号不匹配');
      const mt = db.matches[matchId];
      const ts = new Date(nowFn()).toISOString();

      if (keepScore && mt && mt.score_status === 'confirmed') {
        mt.status = 'completed';
        mt.reveal_stage = 'final';
        mt.public_summary = {
          reasoning_voided: true,
          void_reason: reason || '人员掉线，本场作废推理保留比分'
        };
        mt.ended_at = ts;
        room.phase = 'summary';
      } else {
        if (mt) {
          mt.status = 'voided';
          mt.void_reason = reason || '本场已作废';
          mt.ended_at = ts;
        }
        getMembers(code).forEach(m => {
          m.confirmed_version = 0;
          m.card_confirmed_match_id = null;
          m.submitted_match_id = null;
          m.voted_round_key = null;
        });
        room.phase = 'preview';
        room.current_match_id = null;
      }
      room.state_version += 1;
      room.updated_at = ts;
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    scoreAction(callerUid, code, matchId, action, scoreA = null, scoreB = null) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room || room.current_match_id !== matchId) throw new Error('场次不存在或已变更');
      const mt = db.matches[matchId];
      const members = getMembers(code);
      const me = members.find(m => String(m.user_id) === uid);
      const hostM = members.find(m => String(m.user_id) === String(room.host_user_id));
      if (!me || !me.team) throw new Error('你不在本场阵容中');
      const ts = new Date(nowFn()).toISOString();

      if (action === 'open_scoring') {
        if (String(room.host_user_id) !== uid) throw new Error('仅房主可发起比分录入');
        room.phase = 'scoring';
      } else if (action === 'propose') {
        if (String(room.host_user_id) !== uid) throw new Error('仅房主可录入比分');
        const sa = parseInt(scoreA, 10);
        const sb = parseInt(scoreB, 10);
        if (!Number.isFinite(sa) || !Number.isFinite(sb) || sa < 0 || sb < 0 || sa > 50 || sb > 50) {
          throw new Error('请输入有效比分（0~50）');
        }
        mt.score_a = sa;
        mt.score_b = sb;
        mt.score_status = 'proposed';
        mt.score_proposed_by = uid;
        mt.score_confirmed_by = null;
        room.phase = 'scoring';
      } else if (action === 'dispute') {
        if (hostM && me.team === hostM.team) throw new Error('请由对队代表提出争议');
        mt.score_status = 'disputed';
      } else if (action === 'confirm') {
        if (mt.score_status !== 'proposed') throw new Error('当前无可确认的比分');
        if (hostM && me.team === hostM.team) throw new Error('需由对队代表确认比分');
        mt.score_status = 'confirmed';
        mt.score_confirmed_by = uid;
        if (mt.mode === 'standard') {
          mt.status = 'completed';
          mt.ended_at = ts;
          room.phase = 'summary';
        } else {
          room.phase = 'submitting';
        }
      } else if (action === 'skip') {
        mt.score_skip_teams = mt.score_skip_teams || [];
        if (!mt.score_skip_teams.includes(me.team)) mt.score_skip_teams.push(me.team);
        if (mt.score_skip_teams.length >= 2) {
          mt.score_status = 'skipped';
          mt.score_a = null;
          mt.score_b = null;
          if (mt.mode === 'standard') {
            mt.status = 'completed';
            mt.ended_at = ts;
            room.phase = 'summary';
          } else {
            room.phase = 'submitting';
          }
        }
      } else {
        throw new Error('未知比分操作');
      }

      room.state_version += 1;
      room.updated_at = ts;
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    submitPostgame(callerUid, code, matchId, claimStatus, content = '') {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room || room.current_match_id !== matchId) throw new Error('场次不匹配');
      if (room.phase !== 'submitting') throw new Error('当前不在赛后记录提交阶段');
      const sec = (db.secrets[matchId] || {})[uid];
      if (!sec) throw new Error('你不在本场对局中');
      const status = sec.role === 'spy' ? (claimStatus === 'completed' ? 'completed' : 'failed') : 'note';
      db.submissions[matchId] = db.submissions[matchId] || {};
      db.submissions[matchId][uid] = {
        match_id: matchId,
        room_code: code,
        user_id: uid,
        team: sec.team,
        claim_status: status,
        content: String(content || '').trim().slice(0, 500),
        updated_at: new Date(nowFn()).toISOString()
      };
      const m = getMembers(code).find(x => String(x.user_id) === uid);
      if (m) m.submitted_match_id = matchId;

      const pending = getMembers(code).filter(x => !x.is_bot && x.submitted_match_id !== matchId).length;
      if (pending === 0) {
        const mt = db.matches[matchId];
        mt.voting_round = 1;
        mt.phase_deadline = new Date(nowFn() + 60 * 1000).toISOString();
        room.phase = 'voting';
        room.state_version += 1;
      }
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    startVoting(callerUid, code, matchId) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room || room.current_match_id !== matchId) throw new Error('场次不匹配');
      if (String(room.host_user_id) !== uid) throw new Error('仅房主可开启匿名投票');
      if (room.phase === 'voting') return buildSnapshot(code, uid);
      if (room.phase !== 'submitting') throw new Error('当前不在赛后提交阶段');
      const mt = db.matches[matchId];
      mt.voting_round = 1;
      mt.phase_deadline = new Date(nowFn() + 60 * 1000).toISOString();
      room.phase = 'voting';
      room.state_version += 1;
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    castVote(callerUid, code, matchId, targetUserId = null, lock = false) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room || room.current_match_id !== matchId) throw new Error('场次不匹配');
      if (!['voting', 'runoff'].includes(room.phase)) throw new Error('当前不在投票阶段');
      if (room.pause_state && room.pause_state.paused) throw new Error('对局已暂停，请先恢复');
      const mt = db.matches[matchId];
      if (mt.phase_deadline && nowFn() > new Date(mt.phase_deadline).getTime()) {
        throw new Error('本轮投票已截止');
      }

      const members = getMembers(code);
      const me = members.find(m => String(m.user_id) === uid);
      if (!me || !me.team) throw new Error('你不在本场对局中');
      const round = mt.voting_round || 1;
      if (room.phase === 'runoff') {
        const cands = (mt.runoff_candidates && mt.runoff_candidates[me.team]) || [];
        if (cands.length === 0) throw new Error('你所在队伍无需加投，请等待另一队完成');
      }

      const key = `${matchId}:${round}`;
      db.votes[key] = db.votes[key] || {};
      const prev = db.votes[key][uid];
      if (prev && prev.locked) throw new Error('你的选票已锁定，不可再更改');

      if (targetUserId != null) {
        const tid = String(targetUserId);
        if (tid === uid) throw new Error('不能投给自己');
        const target = members.find(m => String(m.user_id) === tid);
        if (!target || target.team !== me.team) throw new Error('只能投票给本队队友或弃权');
        if (room.phase === 'runoff') {
          const cands = (mt.runoff_candidates && mt.runoff_candidates[me.team]) || [];
          if (!cands.includes(tid)) throw new Error('平票加投仅限同票候选人或弃权');
        }
      }

      db.votes[key][uid] = {
        match_id: matchId,
        room_code: code,
        round_no: round,
        team: me.team,
        voter_user_id: uid,
        target_user_id: targetUserId ? String(targetUserId) : null,
        locked: !!lock,
        updated_at: new Date(nowFn()).toISOString()
      };

      if (lock) me.voted_round_key = key;

      const needMembers = room.phase === 'voting'
        ? members.filter(m => !m.is_bot)
        : members.filter(m => !m.is_bot && ((mt.runoff_candidates && mt.runoff_candidates[m.team]) || []).length > 0);
      const pending = needMembers.filter(m => m.voted_round_key !== key).length;
      saveDb(code);
      if (pending === 0) {
        return api.advanceVote(uid, code, matchId);
      }
      return buildSnapshot(code, uid);
    },

    getMyVote(callerUid, matchId, roundNo = 1) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const bag = db.votes[`${matchId}:${roundNo}`] || {};
      return bag[uid] ? clone(bag[uid]) : null;
    },

    getMySubmission(callerUid, matchId) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const bag = db.submissions[matchId] || {};
      return bag[uid] ? clone(bag[uid]) : null;
    },

    getMyReview(callerUid, matchId) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const bag = db.reviews[matchId] || {};
      return bag[uid] ? clone(bag[uid]) : null;
    },

    advanceVote(callerUid, code, matchId) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room || room.current_match_id !== matchId) throw new Error('场次不匹配');
      if (!['voting', 'runoff'].includes(room.phase)) return buildSnapshot(code, uid);
      const mt = db.matches[matchId];
      const round = mt.voting_round || 1;
      const key = `${matchId}:${round}`;
      const members = getMembers(code);
      const needMembers = room.phase === 'voting'
        ? members.filter(m => !m.is_bot)
        : members.filter(m => !m.is_bot && ((mt.runoff_candidates && mt.runoff_candidates[m.team]) || []).length > 0);
      const pending = needMembers.filter(m => m.voted_round_key !== key).length;
      const expired = mt.phase_deadline && nowFn() >= new Date(mt.phase_deadline).getTime();

      if (pending > 0 && !expired) {
        throw new Error('投票尚未截止且仍有玩家未锁票，禁止提前跳票');
      }

      const secBag = db.secrets[matchId] || {};
      const spyOf = (team) => Object.values(secBag).find(s => s.team === team && s.role === 'spy');
      const spyA = spyOf('A');
      const spyB = spyOf('B');

      const tallyFor = (rNo, team, spyUid) => {
        const bag = db.votes[`${matchId}:${rNo}`] || {};
        const teamVotes = Object.values(bag).filter(v => v.team === team);
        return evaluateTeamVote(teamVotes, spyUid, rNo);
      };

      let resA;
      let resB;
      if (round === 1) {
        resA = tallyFor(1, 'A', spyA.user_id);
        resB = tallyFor(1, 'B', spyB.user_id);
        const ro = {
          A: resA.outcome === 'tie_runoff' ? resA.leaders : [],
          B: resB.outcome === 'tie_runoff' ? resB.leaders : []
        };
        if (ro.A.length > 0 || ro.B.length > 0) {
          mt.voting_round = 2;
          mt.runoff_candidates = ro;
          mt.phase_deadline = new Date(nowFn() + 30 * 1000).toISOString();
          mt.public_summary = { round1: { A: resA, B: resB } };
          room.phase = 'runoff';
          room.state_version += 1;
          saveDb(code);
          return buildSnapshot(code, uid);
        }
      } else {
        const ro = mt.runoff_candidates || { A: [], B: [] };
        resA = ro.A.length > 0 ? tallyFor(2, 'A', spyA.user_id) : (mt.public_summary?.round1?.A || tallyFor(1, 'A', spyA.user_id));
        resB = ro.B.length > 0 ? tallyFor(2, 'B', spyB.user_id) : (mt.public_summary?.round1?.B || tallyFor(1, 'B', spyB.user_id));
      }

      const subBag = db.submissions[matchId] || {};
      const subA = subBag[String(spyA.user_id)];
      const subB = subBag[String(spyB.user_id)];

      const buildTeamSummary = (voteRes, spySec, spySub) => {
        const selfClaim = spySub ? spySub.claim_status : 'failed';
        return {
          vote: voteRes,
          spy_user_id: spySec.user_id,
          task: spySec.task_snapshot,
          self_claim: selfClaim,
          evidence: spySub ? spySub.content : '',
          review: { approve: 0, reject: 0, unsure: 0, status: selfClaim === 'completed' ? 'pending' : 'failed' }
        };
      };

      mt.public_summary = {
        A: buildTeamSummary(resA, spyA, subA),
        B: buildTeamSummary(resB, spyB, subB)
      };
      mt.reveal_stage = 'votes';
      mt.phase_deadline = new Date(nowFn() + 30 * 1000).toISOString();
      room.phase = 'revealing';
      room.state_version += 1;
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    advanceRevealStage(callerUid, code, matchId, stage) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room || room.current_match_id !== matchId) throw new Error('场次不匹配');
      if (String(room.host_user_id) !== uid) throw new Error('仅房主可推进揭晓步骤');
      if (room.phase !== 'revealing') throw new Error('当前不在揭晓阶段');
      if (!['votes', 'identities', 'tasks_review'].includes(stage)) throw new Error('无效的揭晓步骤');
      const mt = db.matches[matchId];
      mt.reveal_stage = stage;
      if (stage === 'tasks_review') {
        mt.phase_deadline = new Date(nowFn() + 30 * 1000).toISOString();
      }
      room.state_version += 1;
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    reviewEvidence(callerUid, code, matchId, verdict) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      if (!['approve', 'reject', 'unsure'].includes(verdict)) throw new Error('无效认可选项');
      const room = db.rooms[code];
      if (!room || room.current_match_id !== matchId) throw new Error('场次不匹配');
      if (room.phase !== 'revealing') throw new Error('当前不在证据审核阶段');
      const sec = (db.secrets[matchId] || {})[uid];
      if (!sec || sec.role !== 'investigator') throw new Error('仅本队调查员可对任务证据进行认可表决');

      db.reviews[matchId] = db.reviews[matchId] || {};
      db.reviews[matchId][uid] = {
        match_id: matchId,
        room_code: code,
        team: sec.team,
        reviewer_user_id: uid,
        verdict,
        updated_at: new Date(nowFn()).toISOString()
      };
      saveDb(code);
      return api.finalizeMatch(uid, code, matchId, false);
    },

    finalizeMatch(callerUid, code, matchId, forceEnd = false) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room || room.current_match_id !== matchId) throw new Error('场次不匹配');
      const mt = db.matches[matchId];
      if (room.phase === 'summary') return buildSnapshot(code, uid);
      if (room.phase !== 'revealing') throw new Error('当前不在揭晓结算阶段');

      const expired = mt.phase_deadline && nowFn() >= new Date(mt.phase_deadline).getTime();
      const revBag = db.reviews[matchId] || {};
      let allDone = true;

      for (const tk of ['A', 'B']) {
        const tObj = mt.public_summary[tk];
        const teamRevs = Object.values(revBag).filter(r => r.team === tk);
        const evalRes = evaluateEvidenceOutcome(tObj.vote.outcome, tObj.self_claim, teamRevs);
        const needMore = tObj.self_claim === 'completed'
          && evalRes.review.approve < 3
          && evalRes.review.reject < 3
          && teamRevs.length < 4
          && !forceEnd
          && !expired;

        if (needMore) {
          allDone = false;
          tObj.review = Object.assign({}, evalRes.review, { status: 'pending' });
        } else {
          tObj.review = evalRes.review;
          tObj.final_result = evalRes.final_result;
        }
      }

      if (allDone || forceEnd || expired) {
        mt.reveal_stage = 'final';
        mt.status = 'completed';
        mt.ended_at = new Date(nowFn()).toISOString();
        room.phase = 'summary';
        room.state_version += 1;
      }
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    rematch(callerUid, code, action = 'same_teams') {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      const room = db.rooms[code];
      if (!room) throw new Error('房间不存在');
      if (String(room.host_user_id) !== uid) throw new Error('仅房主可开启下一局');

      if (action === 'swap_sides') {
        const sm = room.config.side_map || { A: 'attack', B: 'defense' };
        room.config.side_map = {
          A: sm.A === 'attack' ? 'defense' : 'attack',
          B: sm.B === 'attack' ? 'defense' : 'attack'
        };
      }
      room.config.public_rule = { enabled: false, source: null, round_no: null, consent_uids: [], cleared: false };
      getMembers(code).forEach(m => {
        m.confirmed_version = 0;
        m.card_confirmed_match_id = null;
        m.submitted_match_id = null;
        m.voted_round_key = null;
        if (action === 'rebalance') m.team = null;
      });
      room.phase = action === 'rebalance' ? 'waiting' : 'preview';
      room.current_match_id = null;
      if (action === 'rebalance') room.draft_split = null;
      room.pause_state = { paused: false, paused_at: null, remaining_ms: null };
      room.state_version += 1;
      room.updated_at = new Date(nowFn()).toISOString();
      saveDb(code);
      return buildSnapshot(code, uid);
    },

    recentMatches(callerUid, code = null) {
      reloadFromStorage();
      const uid = requireAuth(callerUid);
      return clone(
        Object.values(db.matches)
          .filter(mt => {
            if (mt.status !== 'completed') return false;
            if (code && mt.room_code === code && isMember(code, uid)) return true;
            const all = (mt.roster?.teamA || []).concat(mt.roster?.teamB || []);
            return all.some(p => String(p.user_id) === uid);
          })
          .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
          .slice(0, 20)
      );
    }
  };

  return api;
}
