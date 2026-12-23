// ========== 无畏契约内战房 V5.0.0 · 统一数据服务层 ==========
// 架构要点：
//   1. 生产环境默认直连 Supabase（调用 V5 服务端安全隔离 RPC 与公共表 Realtime）；
//   2. 若检测到线上 Supabase 尚未执行 20261223_v5_unified_inhouse.sql 迁移脚本，
//      清晰标记 backendReady = false 并严格禁用未就绪的在线内鬼发牌（绝不用前端遮盖冒充保密）；
//   3. 保留对升级前正在进行的旧 rooms 对局的只读/原规则收尾兼容；
//   4. 仅在本地开发环境（localhost/127.0.0.1 且显式开启 ?test=1）激活隔离测试沙盒。

import { createSandboxServer, SANDBOX_TEST_USERS } from './inhouse-sandbox.js';

export function isLocalTestHost() {
  if (typeof location === 'undefined') return false;
  const h = location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
}

export function isSandboxEnabled() {
  if (!isLocalTestHost()) return false;
  try {
    const p = new URLSearchParams(location.search);
    return p.get('test') === '1' || p.get('sandbox') === '1';
  } catch (e) {
    return false;
  }
}

class SandboxBackendAdapter {
  constructor() {
    this.kind = 'sandbox';
    this.backendReady = true;
    this.server = createSandboxServer({ persist: true });
    this.unsub = null;
  }

  uid() {
    const u = window._currentUser;
    if (!u || !u.id) throw new Error('请先选择测试账号或登录');
    return String(u.id);
  }

  async checkReady() {
    this.backendReady = true;
    return { ready: true, mode: 'sandbox', reason: '' };
  }

  async createRoom(opts) { return this.server.createRoom(this.uid(), opts); }
  async joinRoom(opts) { return this.server.joinRoom(this.uid(), opts); }
  async getRoomSnapshot(code) { return this.server.getRoomSnapshot(this.uid(), code); }
  async findMyActiveRoom() { return this.server.findMyActiveRoom(this.uid()); }
  async heartbeat(code, isOnline) { return this.server.heartbeat(this.uid(), code, isOnline); }
  async updateMember(code, patch) { return this.server.updateMember(this.uid(), code, patch); }
  async leaveRoom(code) { return this.server.leaveRoom(this.uid(), code); }
  async hostManage(code, action, payload) { return this.server.hostManage(this.uid(), code, action, payload); }
  async proposeSplit(code, draftSplit, expectedVersion) { return this.server.proposeSplit(this.uid(), code, draftSplit, expectedVersion); }
  async lockRoster(code, lock, expectedVersion) { return this.server.lockRoster(this.uid(), code, lock, expectedVersion); }
  async confirmRoster(code, expectedVersion) { return this.server.confirmRoster(this.uid(), code, expectedVersion); }
  async startMatch(code, expectedVersion) { return this.server.startMatch(this.uid(), code, expectedVersion); }
  async getMySecret(code, matchId) { return this.server.getMySecret(this.uid(), code, matchId); }
  async confirmCard(code, matchId) { return this.server.confirmCard(this.uid(), code, matchId); }
  async voidMatch(code, matchId, reason, keepScore) { return this.server.voidMatch(this.uid(), code, matchId, reason, keepScore); }
  async scoreAction(code, matchId, action, scoreA, scoreB) { return this.server.scoreAction(this.uid(), code, matchId, action, scoreA, scoreB); }
  async submitPostgame(code, matchId, claimStatus, content) { return this.server.submitPostgame(this.uid(), code, matchId, claimStatus, content); }
  async startVoting(code, matchId) { return this.server.startVoting(this.uid(), code, matchId); }
  async castVote(code, matchId, targetUserId, lock) { return this.server.castVote(this.uid(), code, matchId, targetUserId, lock); }
  async getMyVote(matchId, roundNo) { return this.server.getMyVote(this.uid(), matchId, roundNo); }
  async getMySubmission(matchId) { return this.server.getMySubmission(this.uid(), matchId); }
  async getMyReview(matchId) { return this.server.getMyReview(this.uid(), matchId); }
  async advanceVote(code, matchId) { return this.server.advanceVote(this.uid(), code, matchId); }
  async advanceRevealStage(code, matchId, stage) { return this.server.advanceRevealStage(this.uid(), code, matchId, stage); }
  async reviewEvidence(code, matchId, verdict) { return this.server.reviewEvidence(this.uid(), code, matchId, verdict); }
  async finalizeMatch(code, matchId, forceEnd) { return this.server.finalizeMatch(this.uid(), code, matchId, forceEnd); }
  async rematch(code, action) { return this.server.rematch(this.uid(), code, action); }
  async recentMatches(code) { return this.server.recentMatches(this.uid(), code); }
  async checkLegacyRoom(code) { return this.server.checkLegacyRoom(code); }
  async finishLegacyRoom(code) { return this.server.finishLegacyRoom(code, this.uid()); }

  subscribeRoom(code, onUpdate) {
    this.unsubscribeRoom();
    this.unsub = this.server.subscribe((changedCode) => {
      if (!changedCode || changedCode === code) onUpdate();
    });
  }

  unsubscribeRoom() {
    if (this.unsub) {
      this.unsub();
      this.unsub = null;
    }
  }
}

class SupabaseBackendAdapter {
  constructor() {
    this.kind = 'supabase';
    this.backendReady = null;
    this.notReadyReason = '';
    this.channel = null;
  }

  async sb() {
    return await window._getSupabase();
  }

  async rpc(name, params) {
    const sb = await this.sb();
    const { data, error } = await sb.rpc(name, params || {});
    if (error) {
      if (error.code === 'PGRST202' || /could not find the function/i.test(error.message || '')) {
        this.backendReady = false;
        this.notReadyReason = '服务端 V5 安全迁移脚本尚未部署到当前 Supabase 项目，在线建房与保密发牌已安全禁用。';
        throw new Error(this.notReadyReason);
      }
      throw new Error(error.message || '服务端操作失败');
    }
    return data;
  }

  async checkReady() {
    try {
      const sb = await this.sb();
      // 仅检查用户登录态与表/RPC 是否就绪（不修改任何生产数据）
      const { error } = await sb.from('inhouse_rooms').select('code').limit(0);
      if (error && (error.code === '42P01' || error.code === 'PGRST205' || /does not exist|schema cache/i.test(error.message || ''))) {
        this.backendReady = false;
        this.notReadyReason = '尚未在 Supabase 执行 V5 安全迁移脚本（20261223_v5_unified_inhouse.sql），为防身份泄露，已暂停未就绪的在线内鬼发牌。';
        return { ready: false, mode: 'supabase', reason: this.notReadyReason };
      }
      this.backendReady = true;
      this.notReadyReason = '';
      return { ready: true, mode: 'supabase', reason: '' };
    } catch (e) {
      this.backendReady = false;
      this.notReadyReason = '无法连接服务端验证安全隔离状态，请检查网络或确认已完成数据库迁移。';
      return { ready: false, mode: 'supabase', reason: this.notReadyReason };
    }
  }

  async createRoom({ mode = 'standard', displayName = '玩家', rank = 0 } = {}) {
    return await this.rpc('inhouse_create_room', { p_mode: mode, p_display_name: displayName, p_rank: rank });
  }

  async joinRoom({ code, displayName = '玩家', rank = 0 } = {}) {
    return await this.rpc('inhouse_join_room', { p_code: code, p_display_name: displayName, p_rank: rank });
  }

  async getRoomSnapshot(code) {
    return await this.rpc('inhouse_get_room_snapshot', { p_code: code });
  }

  async findMyActiveRoom() {
    if (this.backendReady === false || !window._currentUser) return null;
    try {
      const sb = await this.sb();
      const uid = window._currentUser.id;
      const { data: mems, error } = await sb
        .from('inhouse_members')
        .select('room_code')
        .eq('user_id', uid)
        .limit(5);
      if (error || !mems || !mems.length) return null;
      const codes = mems.map(m => m.room_code);
      const { data: rooms } = await sb
        .from('inhouse_rooms')
        .select('code, mode, phase, updated_at')
        .in('code', codes)
        .neq('phase', 'closed')
        .order('updated_at', { ascending: false })
        .limit(1);
      return (rooms && rooms[0]) || null;
    } catch (e) {
      return null;
    }
  }

  async heartbeat(code, isOnline = true) {
    return await this.rpc('inhouse_heartbeat', { p_code: code, p_is_online: isOnline });
  }

  async updateMember(code, patch = {}) {
    return await this.rpc('inhouse_update_member', {
      p_code: code,
      p_rank: patch.rank !== undefined ? patch.rank : null,
      p_is_ready: typeof patch.is_ready === 'boolean' ? patch.is_ready : null,
      p_no_voice: typeof patch.no_voice === 'boolean' ? patch.no_voice : null
    });
  }

  async leaveRoom(code) {
    return await this.rpc('inhouse_leave_room', { p_code: code });
  }

  async hostManage(code, action, payload = {}) {
    return await this.rpc('inhouse_host_manage', { p_code: code, p_action: action, p_payload: payload });
  }

  async proposeSplit(code, draftSplit, expectedVersion = null) {
    return await this.rpc('inhouse_propose_split', {
      p_code: code,
      p_draft_split: draftSplit,
      p_expected_version: expectedVersion
    });
  }

  async lockRoster(code, lock = true, expectedVersion = null) {
    return await this.rpc('inhouse_lock_roster', {
      p_code: code,
      p_lock: lock,
      p_expected_version: expectedVersion
    });
  }

  async confirmRoster(code, expectedVersion) {
    return await this.rpc('inhouse_confirm_roster', { p_code: code, p_expected_version: expectedVersion });
  }

  async startMatch(code, expectedVersion) {
    if (this.backendReady === false) {
      throw new Error(this.notReadyReason || '服务端尚未完成安全隔离迁移，在线发牌已禁用');
    }
    return await this.rpc('inhouse_start_match', { p_code: code, p_expected_version: expectedVersion });
  }

  async getMySecret(code, matchId) {
    return await this.rpc('inhouse_get_my_secret', { p_code: code, p_match_id: matchId });
  }

  async confirmCard(code, matchId) {
    return await this.rpc('inhouse_confirm_card', { p_code: code, p_match_id: matchId });
  }

  async voidMatch(code, matchId, reason = '房主作废本场', keepScore = false) {
    return await this.rpc('inhouse_void_match', {
      p_code: code,
      p_match_id: matchId,
      p_reason: reason,
      p_keep_score: keepScore
    });
  }

  async scoreAction(code, matchId, action, scoreA = null, scoreB = null) {
    return await this.rpc('inhouse_score_action', {
      p_code: code,
      p_match_id: matchId,
      p_action: action,
      p_score_a: scoreA,
      p_score_b: scoreB
    });
  }

  async submitPostgame(code, matchId, claimStatus, content = '') {
    return await this.rpc('inhouse_submit_postgame', {
      p_code: code,
      p_match_id: matchId,
      p_claim_status: claimStatus,
      p_content: content
    });
  }

  async startVoting(code, matchId) {
    return await this.rpc('inhouse_start_voting', { p_code: code, p_match_id: matchId });
  }

  async castVote(code, matchId, targetUserId = null, lock = false) {
    return await this.rpc('inhouse_cast_vote', {
      p_code: code,
      p_match_id: matchId,
      p_target_user_id: targetUserId,
      p_lock: lock
    });
  }

  async getMyVote(matchId, roundNo = 1) {
    const sb = await this.sb();
    const uid = window._currentUser?.id;
    if (!uid) return null;
    const { data } = await sb
      .from('inhouse_votes')
      .select('*')
      .eq('match_id', matchId)
      .eq('round_no', roundNo)
      .eq('voter_user_id', uid)
      .maybeSingle();
    return data || null;
  }

  async getMySubmission(matchId) {
    const sb = await this.sb();
    const uid = window._currentUser?.id;
    if (!uid) return null;
    const { data } = await sb
      .from('inhouse_submissions')
      .select('*')
      .eq('match_id', matchId)
      .eq('user_id', uid)
      .maybeSingle();
    return data || null;
  }

  async getMyReview(matchId) {
    const sb = await this.sb();
    const uid = window._currentUser?.id;
    if (!uid) return null;
    const { data } = await sb
      .from('inhouse_evidence_reviews')
      .select('*')
      .eq('match_id', matchId)
      .eq('reviewer_user_id', uid)
      .maybeSingle();
    return data || null;
  }

  async advanceVote(code, matchId) {
    return await this.rpc('inhouse_advance_vote', { p_code: code, p_match_id: matchId });
  }

  async advanceRevealStage(code, matchId, stage) {
    return await this.rpc('inhouse_advance_reveal_stage', { p_code: code, p_match_id: matchId, p_stage: stage });
  }

  async reviewEvidence(code, matchId, verdict) {
    return await this.rpc('inhouse_review_evidence', { p_code: code, p_match_id: matchId, p_verdict: verdict });
  }

  async finalizeMatch(code, matchId, forceEnd = false) {
    return await this.rpc('inhouse_finalize_match', { p_code: code, p_match_id: matchId, p_force_end: forceEnd });
  }

  async rematch(code, action = 'same_teams') {
    return await this.rpc('inhouse_rematch', { p_code: code, p_action: action });
  }

  async recentMatches(code = null) {
    if (this.backendReady === false) return [];
    return await this.rpc('inhouse_recent_matches', { p_code: code });
  }

  // 旧版进行中房间兼容读取（仅查看和按原规则结束，不新建旧局）
  async checkLegacyRoom(code) {
    try {
      const sb = await this.sb();
      const clean = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      const { data, error } = await sb
        .from('rooms')
        .select('code, status, host_user_id, spy_state, created_at')
        .eq('code', clean)
        .maybeSingle();
      if (error || !data) return null;
      if (data.spy_state && data.spy_state.phase === 'closed') return null;
      return data;
    } catch (e) {
      return null;
    }
  }

  async finishLegacyRoom(code) {
    const sb = await this.sb();
    const { data, error } = await sb.rpc('lobby_reveal_spy', { p_code: code });
    if (error) throw new Error(error.message || '旧局收尾失败，请由原房主操作');
    return data;
  }

  // 仅订阅 3 张公共表的变更事件（私密表永不加入 Realtime）
  subscribeRoom(code, onUpdate) {
    this.unsubscribeRoom();
    this.sb().then((sb) => {
      this.channel = sb.channel('inhouse_v5_' + code)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'inhouse_rooms', filter: 'code=eq.' + code }, () => onUpdate())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'inhouse_members', filter: 'room_code=eq.' + code }, () => onUpdate())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'inhouse_matches', filter: 'room_code=eq.' + code }, () => onUpdate())
        .subscribe();
    }).catch(() => {});
  }

  unsubscribeRoom() {
    if (this.channel) {
      try { this.channel.unsubscribe(); } catch (e) {}
      this.channel = null;
    }
  }
}

export function createInhouseBackend() {
  if (isSandboxEnabled()) {
    return new SandboxBackendAdapter();
  }
  return new SupabaseBackendAdapter();
}

export { SANDBOX_TEST_USERS };
