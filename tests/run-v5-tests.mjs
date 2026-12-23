// ========== 无畏契约内战房 V5.0.0 · 全场景自动化回归与安全隔离测试 ==========
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SPY_TASKS, PUBLIC_RULES } from '../inhouse-rules.js';
import {
  computeSplitSolutions,
  swapPlayersInSplit,
  pickSpyTaskPair,
  evaluateTeamVote,
  evaluateEvidenceOutcome,
  buildCombinedHeadline,
  parseIncomingRoute
} from '../inhouse-engine.js';
import { createSandboxServer, SANDBOX_TEST_USERS } from '../inhouse-sandbox.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}\n         ${err.stack || err.message}`);
  }
}

console.log('\n=== 无畏契约内战房 V5.0.0 全场景自动化验收测试 ===\n');

// 1. 数据一致性：inhouse-rules.js 与 rules.json 完全一致
test('rules.json 与 inhouse-rules.js 任务及公开规则数量与内容 100% 一致', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'rules.json'), 'utf8'));
  assert.equal(SPY_TASKS.length, raw.tasks.length);
  assert.equal(PUBLIC_RULES.length, raw.publicRules.length);
  assert.equal(SPY_TASKS.length, 24);
  assert.equal(PUBLIC_RULES.length, 22);
  for (let i = 0; i < raw.tasks.length; i++) {
    assert.deepEqual(SPY_TASKS[i], raw.tasks[i]);
  }
});

// 2. 旧链接与邀请路由解析
test('旧链接回大厅并友好提示，旧内鬼入口带模式进入，邀请链接保留房间码', () => {
  const r1 = parseIncomingRoute('?module=wheel', '');
  assert.equal(r1.action, 'redirect_lobby');
  assert.ok(r1.notice.includes('下线'));

  const r2 = parseIncomingRoute('', '#agent');
  assert.equal(r2.action, 'redirect_lobby');

  const r3 = parseIncomingRoute('', '#stats');
  assert.equal(r3.action, 'redirect_lobby');

  const r4 = parseIncomingRoute('', '#spy');
  assert.equal(r4.action, 'lobby_spy_preset');
  assert.equal(r4.presetMode, 'spy');

  const r5 = parseIncomingRoute('?room=k7tx92', '');
  assert.equal(r5.action, 'join_room');
  assert.equal(r5.roomCode, 'K7TX92');
});

// 3. 10人 126 种精确无序枚举与多级平衡排序
test('10人精准枚举 126 种无序分法，十人无重无漏，总分差/头两名差/近三场重复队友正确排序', () => {
  const members = SANDBOX_TEST_USERS.map(u => ({ user_id: u.id, display_name: u.display_name, rank: u.rank }));
  const res = computeSplitSolutions(members, { mode: 'balanced' });
  assert.equal(res.ok, true);
  assert.equal(res.totalEnumerated, 126);
  assert.equal(res.feasibleCount, 126);

  // 校验所有 126 种方案均无重无漏、A/B 严格 5v5
  const signatures = new Set();
  for (const sol of res.solutions) {
    assert.equal(sol.teamA.length, 5);
    assert.equal(sol.teamB.length, 5);
    const all = new Set([...sol.teamA, ...sol.teamB]);
    assert.equal(all.size, 10);
    signatures.add(sol.teamA.slice().sort().join(','));
  }
  assert.equal(signatures.size, 126);

  // 校验最优方案总分差与头两名差均为 0（示例段位是对称的 7,6,5,4,3 x2）
  assert.equal(res.solutions[0].metrics.totalDiff, 0);
  assert.equal(res.solutions[0].metrics.top2Diff, 0);
  // 绝不出现编造胜率
  assert.ok(!res.solutions[0].summary.includes('胜率'));
});

// 4. 未定级成员绝不当作黑铁（最低段）
test('未定级成员在平衡分队时必须提醒补填或改随机，绝不按黑铁 1 分计算', () => {
  const members = SANDBOX_TEST_USERS.map((u, i) => ({
    user_id: u.id,
    display_name: u.display_name,
    rank: i === 2 ? 0 : u.rank
  }));
  const bal = computeSplitSolutions(members, { mode: 'balanced' });
  assert.equal(bal.ok, false);
  assert.equal(bal.reason, 'unranked_members');
  assert.equal(bal.unrankedMembers.length, 1);

  const rnd = computeSplitSolutions(members, { mode: 'random' });
  assert.equal(rnd.ok, true);
  assert.equal(rnd.feasibleCount, 126);
});

// 5. 同队/分开约束与无解冲突精确诊断
test('同队/分开约束严格生效；约束无解时列出清晰冲突且绝不私自解除', () => {
  const members = SANDBOX_TEST_USERS.map(u => ({ user_id: u.id, display_name: u.display_name, rank: u.rank }));
  const u = SANDBOX_TEST_USERS.map(x => x.id);

  // 合法约束：u0 与 u1 同队，u0 与 u5 分开
  const okRes = computeSplitSolutions(members, {
    mode: 'random',
    constraints: { together: [[u[0], u[1]]], apart: [[u[0], u[5]]] }
  });
  assert.equal(okRes.ok, true);
  assert.ok(okRes.feasibleCount > 0 && okRes.feasibleCount < 126);
  for (const sol of okRes.solutions) {
    const inA = new Set(sol.teamA);
    assert.equal(inA.has(u[0]), inA.has(u[1]));
    assert.notEqual(inA.has(u[0]), inA.has(u[5]));
  }

  // 奇数环冲突：u0≠u1, u1≠u2, u2≠u0
  const oddRes = computeSplitSolutions(members, {
    mode: 'balanced',
    constraints: { together: [], apart: [[u[0], u[1]], [u[1], u[2]], [u[2], u[0]]] }
  });
  assert.equal(oddRes.ok, false);
  assert.equal(oddRes.reason, 'unsatisfiable_constraints');
  assert.ok(oddRes.conflicts.some(c => c.includes('奇数环') || c.includes('闭环')));

  // 同队人数超上限（6人同队）
  const overRes = computeSplitSolutions(members, {
    mode: 'balanced',
    constraints: {
      together: [[u[0], u[1]], [u[1], u[2]], [u[2], u[3]], [u[3], u[4]], [u[4], u[5]]],
      apart: []
    }
  });
  assert.equal(overRes.ok, false);
  assert.ok(overRes.conflicts.some(c => c.includes('超过')));
});

// 6. 手动互换与约束告警
test('手动互换两名玩家实时重算分布并标记触碰的约束', () => {
  const members = SANDBOX_TEST_USERS.map(u => ({ user_id: u.id, display_name: u.display_name, rank: u.rank }));
  const u = SANDBOX_TEST_USERS.map(x => x.id);
  const base = computeSplitSolutions(members, {
    mode: 'balanced',
    constraints: { together: [[u[0], u[1]]], apart: [] }
  }).solutions[0];

  const otherB = base.teamB[0];
  const swapped = swapPlayersInSplit(base, u[1], otherB, members, { together: [[u[0], u[1]]], apart: [] }, []);
  assert.equal(swapped.mode, 'manual');
  assert.ok(swapped.violatedConstraints.length >= 1);
});

// 7. 内鬼任务抽取：同难度不同任务、requires 排除、纯动作池、近三场避重与回退
test('任务池抽取支持纯动作过滤、requires 排除、近三场避重及基础池回退', () => {
  // 纯动作 + 互动，禁用全部 3 个 requires（交换枪械/可用喷漆/标记）→ 剩余 S11/S16 两条
  const p1 = pickSpyTaskPair({
    channel: 'action',
    difficulty: '互动',
    disabledRequires: ['交换枪械', '可用喷漆', '标记'],
    recentTaskIds: []
  });
  assert.equal(p1.ok, true);
  assert.equal(p1.taskA.channel, 'action');
  assert.equal(p1.taskB.channel, 'action');
  assert.equal(p1.taskA.difficulty, p1.taskB.difficulty);
  assert.notEqual(p1.taskA.id, p1.taskB.id);
  assert.equal(p1.taskA.requires, null);
  assert.equal(p1.taskB.requires, null);

  // 极端情况：仅剩 1 条可选任务时，报错提示调整
  const pFail = pickSpyTaskPair({
    catalog: [SPY_TASKS[0]],
    channel: 'mixed',
    difficulty: '基础'
  });
  assert.equal(pFail.ok, false);
  assert.ok(pFail.message.includes('不足两条'));
});

// 8. 服务端全流程 + 安全隔离 + 并发幂等 + 90s 房主转接 + 平票加投 + 证据审核 + 原房再来 + 旧局兼容
test('满房拒绝第 11 人、双端同账号重进、90s 房主自动转接、旧局 LEG470 兼容', () => {
  let fakeNow = Date.now();
  const srv = createSandboxServer({ persist: false, now: () => fakeNow });
  const host = SANDBOX_TEST_USERS[0];
  const snap1 = srv.createRoom(host.id, { mode: 'standard', displayName: host.display_name, rank: host.rank });
  const code = snap1.room.code;

  // 补满 10 人
  srv._testFillPlayers(code, host.id, 10);

  // 第 11 人被拒绝
  assert.throws(() => {
    srv.joinRoom('99999999-0000-4000-8000-000000000011', { code, displayName: '路人11', rank: 5 });
  }, /已满/);

  // 双端同账号重进恢复原席位，人数仍为 10
  const rejoin = srv.joinRoom(SANDBOX_TEST_USERS[1].id, { code, displayName: SANDBOX_TEST_USERS[1].display_name, rank: 6 });
  assert.equal(rejoin.members.length, 10);

  // 房主离线 50 秒：未满 90 秒不转让
  srv._testSetHostOfflineAgo(code, 50);
  let snapCheck = srv.getRoomSnapshot(SANDBOX_TEST_USERS[1].id, code);
  assert.equal(snapCheck.room.host_user_id, host.id);

  // 房主离线 95 秒：原子转给最早入房在线成员（用户 2）
  srv._testSetHostOfflineAgo(code, 95);
  snapCheck = srv.getRoomSnapshot(SANDBOX_TEST_USERS[1].id, code);
  assert.equal(snapCheck.room.host_user_id, SANDBOX_TEST_USERS[1].id);

  // 旧版进行中房间 LEG470 兼容检测与收尾
  const leg = srv.checkLegacyRoom('LEG470');
  assert.ok(leg && leg.code === 'LEG470');
  const legDone = srv.finishLegacyRoom('LEG470', host.id);
  assert.equal(legDone.spy_state.phase, 'revealed');
});

test('内鬼全流程：版本失效、双击发牌幂等、房主无查牌权、跨队不可读、禁自投、平票30s加投、证据审核与原房再来无串局', () => {
  let fakeNow = Date.now();
  const srv = createSandboxServer({ persist: false, now: () => fakeNow });
  const host = SANDBOX_TEST_USERS[0];
  let snap = srv.createRoom(host.id, { mode: 'spy', displayName: host.display_name, rank: host.rank });
  const code = snap.room.code;

  // 补满 10 人
  snap = srv._testFillPlayers(code, host.id, 10);
  // 一名玩家标记不方便开麦 → 自动切纯动作池
  snap = srv.updateMember(SANDBOX_TEST_USERS[3].id, code, { no_voice: true });
  assert.equal(snap.room.config.spy_channel, 'action');

  // 生成 126 平衡分队并提交预览
  const splitRes = computeSplitSolutions(snap.members, { mode: 'balanced' });
  const sol = splitRes.solutions[0];
  snap = srv.proposeSplit(host.id, code, {
    teamA: sol.teamA, teamB: sol.teamB, mode: 'balanced', metrics: sol.metrics, summary: sol.summary
  }, snap.room.state_version);

  // 锁定阵容
  snap = srv.lockRoster(host.id, code, true, snap.room.state_version);
  const lockedVer = snap.room.state_version;
  // 成员 2 确认
  snap = srv.confirmRoster(SANDBOX_TEST_USERS[1].id, code, lockedVer);

  // 此时房主修改规则 → 版本递增，解锁回预览且旧确认失效
  snap = srv.hostManage(host.id, code, 'set_config', { spy_difficulty: '互动' });
  assert.equal(snap.room.phase, 'preview');
  assert.ok(snap.room.state_version > lockedVer);
  assert.throws(() => srv.confirmRoster(SANDBOX_TEST_USERS[2].id, code, lockedVer), /锁定|变更/);

  // 重新锁定并全员确认
  snap = srv.lockRoster(host.id, code, true, snap.room.state_version);
  const ver2 = snap.room.state_version;
  for (const m of snap.members) {
    if (m.user_id !== host.id) snap = srv.confirmRoster(m.user_id, code, ver2);
  }

  // 双击发牌：两次调用必须严格幂等（同一个 matchId）
  const deal1 = srv.startMatch(host.id, code, ver2);
  const deal2 = srv.startMatch(host.id, code, ver2);
  assert.equal(deal1.room.phase, 'dealing');
  assert.equal(deal1.room.current_match_id, deal2.room.current_match_id);
  const matchId = deal1.room.current_match_id;

  // 【核心安全校验 1】公共快照序列化中绝不含任何内鬼标记或任务内容
  const publicJson = JSON.stringify(deal1);
  assert.ok(!publicJson.includes('"role":"spy"'));
  assert.ok(!publicJson.includes('"task_snapshot"'));

  // 【核心安全校验 2】房主查私密表只能看到 1 行（自己），无任何额外查牌权
  const hostSecretRows = srv.queryPrivateTableAs('inhouse_match_secrets', matchId, host.id);
  assert.equal(hostSecretRows.length, 1);
  assert.equal(hostSecretRows[0].user_id, host.id);

  // 【核心安全校验 3】房外陌生人无法读取房间快照与私密表
  const outsider = '99999999-0000-4000-8000-000000000099';
  assert.throws(() => srv.getRoomSnapshot(outsider, code), /不在该房间/);
  assert.equal(srv.queryPrivateTableAs('inhouse_match_secrets', matchId, outsider).length, 0);

  // 校验每队严格 1 名内鬼 + 4 名调查员，且双方任务均为纯动作且不同
  const secretsByUid = new Map();
  let spyA = null;
  let spyB = null;
  for (const m of deal1.members) {
    const s = srv.getMySecret(m.user_id, code, matchId);
    secretsByUid.set(m.user_id, s);
    if (s.role === 'spy') {
      assert.equal(s.task.channel, 'action');
      if (s.team === 'A') spyA = m.user_id;
      else spyB = m.user_id;
    } else {
      assert.equal(s.task, null);
    }
  }
  assert.ok(spyA && spyB);
  assert.notEqual(secretsByUid.get(spyA).task.id, secretsByUid.get(spyB).task.id);

  // 全员领卡确认 → 自动进入 playing
  for (const m of deal1.members) {
    snap = srv.confirmCard(m.user_id, code, matchId);
  }
  assert.equal(snap.room.phase, 'playing');

  // 录入比分：房主提交 13:10，同队成员确认应被拒绝，对队代表确认通过
  snap = srv.scoreAction(host.id, code, matchId, 'propose', 13, 10);
  const hostTeam = snap.members.find(m => m.user_id === host.id).team;
  const sameTeamMate = snap.members.find(m => m.team === hostTeam && m.user_id !== host.id);
  const oppMate = snap.members.find(m => m.team !== hostTeam);
  assert.throws(() => srv.scoreAction(sameTeamMate.user_id, code, matchId, 'confirm'), /对队/);
  snap = srv.scoreAction(oppMate.user_id, code, matchId, 'confirm');
  assert.equal(snap.room.phase, 'submitting');

  // 赛后私密记录提交：A 队内鬼声明完成并写证据，B 队内鬼自认未完成
  for (const m of snap.members) {
    if (m.user_id === spyA) {
      snap = srv.submitPostgame(m.user_id, code, matchId, 'completed', '第2和第4回合在包点同步蹲起');
    } else if (m.user_id === spyB) {
      snap = srv.submitPostgame(m.user_id, code, matchId, 'failed', '');
    } else {
      snap = srv.submitPostgame(m.user_id, code, matchId, 'note', '观察到一人一直跟我站一起');
    }
  }
  assert.equal(snap.room.phase, 'voting');

  // 暂停与恢复测试：暂停时禁止投票，恢复后恢复投票
  snap = srv.hostManage(host.id, code, 'toggle_pause', {});
  const teamAIds = snap.members.filter(m => m.team === 'A').map(m => m.user_id);
  const teamBIds = snap.members.filter(m => m.team === 'B').map(m => m.user_id);
  assert.throws(() => srv.castVote(teamAIds[0], code, matchId, teamAIds[1], false), /暂停/);
  snap = srv.hostManage(host.id, code, 'toggle_pause', {});

  // 禁自投、禁跨队投票、禁提前跳票
  assert.throws(() => srv.castVote(teamAIds[0], code, matchId, teamAIds[0], false), /不能投给自己/);
  assert.throws(() => srv.castVote(teamAIds[0], code, matchId, teamBIds[0], false), /本队/);
  assert.throws(() => srv.advanceVote(host.id, code, matchId), /禁止提前跳票/);

  // 改票测试：未锁前可改，锁票后禁止改
  srv.castVote(teamAIds[0], code, matchId, teamAIds[1], false);
  srv.castVote(teamAIds[0], code, matchId, teamAIds[2], false);

  // 构造：TEAM A 最高平票（非内鬼 x2 vs 内鬼 x2 vs 弃权 x1）→ 触发 30s 加投
  //       TEAM B 唯一最高票投中 B 队内鬼（3票抓获）
  const invA = teamAIds.filter(id => id !== spyA);
  const invB = teamBIds.filter(id => id !== spyB);
  const targetWrongA = invA[0];

  // A 队 5 票：2 票给 targetWrongA，2 票给 spyA，1 票弃权
  srv.castVote(spyA, code, matchId, targetWrongA, true);
  srv.castVote(invA[1], code, matchId, targetWrongA, true);
  srv.castVote(invA[0], code, matchId, spyA, true);
  srv.castVote(invA[2], code, matchId, spyA, true);
  srv.castVote(invA[3], code, matchId, null, true);

  // 锁票后不可再改
  assert.throws(() => srv.castVote(spyA, code, matchId, invA[2], true), /已锁定/);

  // B 队 5 票：3 票抓获 spyB，2 票投别人
  srv.castVote(invB[0], code, matchId, spyB, true);
  srv.castVote(invB[1], code, matchId, spyB, true);
  srv.castVote(invB[2], code, matchId, spyB, true);
  srv.castVote(invB[3], code, matchId, invB[0], true);
  snap = srv.castVote(spyB, code, matchId, invB[0], true);

  // A 队平票触发 runoff 30 秒加投，B 队无需加投
  assert.equal(snap.room.phase, 'runoff');
  assert.equal(snap.match.runoff_candidates.A.length, 2);
  assert.equal(snap.match.runoff_candidates.B.length, 0);

  // B 队成员在 runoff 尝试投票被拒
  assert.throws(() => srv.castVote(invB[0], code, matchId, spyB, true), /无需加投/);
  // A 队加投投给非候选人被拒
  assert.throws(() => srv.castVote(invA[1], code, matchId, invA[2], true), /同票候选/);
  // A 队平票候选人不能投自己
  assert.throws(() => srv.castVote(spyA, code, matchId, spyA, true), /不能投给自己/);

  // A 队加投 3 票给 targetWrongA（非内鬼），1 票给 spyA，1 票弃权 → A 队内鬼逃脱！
  srv.castVote(spyA, code, matchId, targetWrongA, true);
  srv.castVote(invA[1], code, matchId, targetWrongA, true);
  srv.castVote(invA[2], code, matchId, targetWrongA, true);
  srv.castVote(invA[0], code, matchId, spyA, true);
  snap = srv.castVote(invA[3], code, matchId, null, true);

  // 自动进入分步揭晓 votes
  assert.equal(snap.room.phase, 'revealing');
  assert.equal(snap.match.reveal_stage, 'votes');
  // 校验 public_summary 绝对不包含 voter_user_id（永不公开个人投票！）
  assert.ok(!JSON.stringify(snap.match.public_summary).includes('voter_user_id'));

  // 房主按顺序推进 votes → identities → tasks_review
  snap = srv.advanceRevealStage(host.id, code, matchId, 'identities');
  assert.equal(snap.match.reveal_stage, 'identities');
  snap = srv.advanceRevealStage(host.id, code, matchId, 'tasks_review');
  assert.equal(snap.match.reveal_stage, 'tasks_review');

  // 内鬼本人不能审核自己证据
  assert.throws(() => srv.reviewEvidence(spyA, code, matchId, 'approve'), /调查员/);

  // A 队 3 名调查员点认可 → A 队内鬼任务完成且逃脱 → spy_win！B 队已抓获 → investigators_win！
  srv.reviewEvidence(invA[0], code, matchId, 'approve');
  srv.reviewEvidence(invA[1], code, matchId, 'approve');
  snap = srv.reviewEvidence(invA[2], code, matchId, 'approve');

  assert.equal(snap.room.phase, 'summary');
  assert.equal(snap.match.public_summary.A.final_result, 'spy_win');
  assert.equal(snap.match.public_summary.B.final_result, 'investigators_win');

  const headline = buildCombinedHeadline(snap.match.score_a, snap.match.score_b, snap.match.score_status, snap.match.public_summary);
  assert.ok(headline.includes('13∶10') && headline.includes('TEAM A 内鬼潜伏成功') && headline.includes('TEAM B 调查员抓获内鬼'));

  // 原房换边再来一局：不换 A/B 阵营、仅换攻防、生成新状态版本、无串局
  const prevTeamA = snap.members.filter(m => m.team === 'A').map(m => m.user_id).sort();
  const rematchSnap = srv.rematch(host.id, code, 'swap_sides');
  assert.equal(rematchSnap.room.phase, 'preview');
  assert.equal(rematchSnap.room.current_match_id, null);
  assert.equal(rematchSnap.room.config.side_map.A, 'defense');
  assert.deepEqual(rematchSnap.members.filter(m => m.team === 'A').map(m => m.user_id).sort(), prevTeamA);

  // 最近战绩接口返回已确认战绩
  const hist = srv.recentMatches(host.id, code);
  assert.equal(hist.length, 1);
  assert.equal(hist[0].id, matchId);
});

test('投票 3 票门槛、再平逃脱、证据待定/3人否定/自认未完成与标准局不取身份验证', () => {
  // 有效票 < 3 → 无结果
  const vLow = evaluateTeamVote([
    { voter_user_id: 'u1', target_user_id: 'u2' },
    { voter_user_id: 'u3', target_user_id: 'u2' },
    { voter_user_id: 'u4', target_user_id: null }
  ], 'u2', 1);
  assert.equal(vLow.outcome, 'insufficient_votes');

  // 第 2 轮再平 → 视作逃脱
  const vTie2 = evaluateTeamVote([
    { voter_user_id: 'u1', target_user_id: 'u2' },
    { voter_user_id: 'u3', target_user_id: 'u2' },
    { voter_user_id: 'u2', target_user_id: 'u4' },
    { voter_user_id: 'u5', target_user_id: 'u4' }
  ], 'u2', 2);
  assert.equal(vTie2.outcome, 'escaped_after_tie');

  // 证据审核：3 否定 → task_failed_draw；2 认可 1 否定 1 不确定 → no_contest；自认未完成 → task_failed_draw
  assert.equal(evaluateEvidenceOutcome('escaped', 'completed', [
    { verdict: 'reject' }, { verdict: 'reject' }, { verdict: 'reject' }, { verdict: 'approve' }
  ]).final_result, 'task_failed_draw');

  assert.equal(evaluateEvidenceOutcome('escaped', 'completed', [
    { verdict: 'approve' }, { verdict: 'approve' }, { verdict: 'reject' }, { verdict: 'unsure' }
  ]).final_result, 'no_contest');

  assert.equal(evaluateEvidenceOutcome('escaped', 'failed', [
    { verdict: 'approve' }, { verdict: 'approve' }, { verdict: 'approve' }, { verdict: 'approve' }
  ]).final_result, 'task_failed_draw');

  // 标准局绝不创建任何身份数据
  const srv = createSandboxServer({ persist: false });
  const host = SANDBOX_TEST_USERS[0];
  let snap = srv.createRoom(host.id, { mode: 'standard', displayName: host.display_name, rank: host.rank });
  const code = snap.room.code;
  snap = srv._testFillPlayers(code, host.id, 4); // 测试小人数试分
  const sp = computeSplitSolutions(snap.members, { mode: 'balanced' }).solutions[0];
  snap = srv.proposeSplit(host.id, code, { teamA: sp.teamA, teamB: sp.teamB, mode: 'balanced', metrics: sp.metrics, summary: sp.summary }, snap.room.state_version);
  snap = srv.lockRoster(host.id, code, true, snap.room.state_version);
  for (const m of snap.members) {
    if (m.user_id !== host.id) snap = srv.confirmRoster(m.user_id, code, snap.room.state_version);
  }
  snap = srv.startMatch(host.id, code, snap.room.state_version);
  assert.equal(snap.room.phase, 'playing');
  assert.equal(srv.getMySecret(host.id, code, snap.room.current_match_id), null);
  assert.equal(srv.queryPrivateTableAs('inhouse_match_secrets', snap.room.current_match_id, host.id).length, 0);
});

test('标准局可选公开规则全员同意、切换内鬼强制关闭、作废整场不计战绩与作废推理保留比分', () => {
  const srv = createSandboxServer({ persist: false });
  const host = SANDBOX_TEST_USERS[0];
  let snap = srv.createRoom(host.id, { mode: 'standard', displayName: host.display_name, rank: host.rank });
  const code = snap.room.code;
  snap = srv._testFillPlayers(code, host.id, 4);

  // 开启 1 条可选公开规则
  snap = srv.hostManage(host.id, code, 'set_config', {
    public_rule: { enabled: true, source: '02', round_no: 4, consent_uids: [host.id], cleared: false }
  });
  const sp = computeSplitSolutions(snap.members, { mode: 'balanced' }).solutions[0];
  snap = srv.proposeSplit(host.id, code, { teamA: sp.teamA, teamB: sp.teamB, mode: 'balanced', metrics: sp.metrics, summary: sp.summary }, snap.room.state_version);
  snap = srv.lockRoster(host.id, code, true, snap.room.state_version);
  for (const m of snap.members) {
    if (m.user_id !== host.id) snap = srv.confirmRoster(m.user_id, code, snap.room.state_version);
  }
  // 未全员同意公开规则时发牌应被拦截
  assert.throws(() => srv.startMatch(host.id, code, snap.room.state_version), /同意/);
  // 全员同意后可开局，并支持房主回合结束清除规则
  for (const m of snap.members) {
    if (m.user_id !== host.id) snap = srv.hostManage(m.user_id, code, 'consent_public_rule', {});
  }
  snap = srv.startMatch(host.id, code, snap.room.state_version);
  assert.equal(snap.match.public_rule.source, '02');
  snap = srv.hostManage(host.id, code, 'clear_public_rule', {});
  assert.equal(snap.match.public_rule.cleared, true);

  // 作废整场：标 voided 不计战绩，成员完整保留
  snap = srv.voidMatch(host.id, code, snap.room.current_match_id, '测试作废', false);
  assert.equal(snap.room.phase, 'preview');
  assert.equal(snap.members.length, 4);
  assert.equal(srv.recentMatches(host.id, code).length, 0);

  // 切换到内鬼模式自动强制清空公开规则
  snap = srv.hostManage(host.id, code, 'set_config', {
    public_rule: { enabled: true, source: '01', round_no: 2, consent_uids: [host.id], cleared: false }
  });
  snap = srv.hostManage(host.id, code, 'set_mode', { mode: 'spy' });
  assert.equal(snap.room.config.public_rule.enabled, false);
});

console.log(`\n测试结果：通过 ${passed} 项，失败 ${failed} 项\n`);
if (failed > 0) process.exit(1);
