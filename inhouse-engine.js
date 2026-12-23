// ========== 无畏契约内战房 V5.0.0 · 核心纯函数计算引擎 ==========
// 负责：
//   1. 10 人 126 种无序分法精确枚举（及小人数试分精确枚举）
//   2. 同队 / 分开约束验证与无解冲突诊断（绝不私自解除约束）
//   3. 段位平衡多级排序（总分差 → 头两名合计差 → 近三场重复队友对数 → 同分均匀随机）
//   4. 实际段位分布与差异说明（禁止编造胜率）
//   5. 内鬼历史降权抽选、同难度不同任务池避重/放宽/回退
//   6. 队内匿名投票 / 平票加投 / 30s 证据审核与独立胜负结算
//   7. 旧链接与邀请路由解析

import { SPY_TASKS } from './inhouse-rules.js';

export const RANK_NAMES = ['', '黑铁', '青铜', '白银', '黄金', '铂金', '钻石', '超凡', '神话', '赋能'];

export function getRankWeight(rank) {
  const n = parseInt(rank, 10);
  return (Number.isFinite(n) && n >= 1 && n <= 9) ? n : null;
}

export function getRankLabel(rank) {
  const w = getRankWeight(rank);
  return w ? RANK_NAMES[w] : '未定级';
}

// 加密级随机整数 [0, max)
export function cryptoRandomInt(max) {
  if (max <= 1) return 0;
  const g = typeof globalThis !== 'undefined' ? globalThis : window;
  if (g.crypto && typeof g.crypto.getRandomValues === 'function') {
    const limit = Math.floor(0x100000000 / max) * max;
    const buf = new Uint32Array(1);
    let val = 0;
    do {
      g.crypto.getRandomValues(buf);
      val = buf[0];
    } while (val >= limit);
    return val % max;
  }
  return Math.floor(Math.random() * max);
}

export function cryptoRandomFloat() {
  const g = typeof globalThis !== 'undefined' ? globalThis : window;
  if (g.crypto && typeof g.crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    g.crypto.getRandomValues(buf);
    return (buf[0] + 0.5) / 0x100000000;
  }
  return Math.random();
}

export function cryptoShuffle(list) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = cryptoRandomInt(i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) out += chars[cryptoRandomInt(chars.length)];
  return out;
}

// 统计近三场已确认战绩中的重复队友对数映射
export function buildRecentTeammateMap(recentMatches) {
  const counts = new Map();
  const valid = (recentMatches || [])
    .filter(m => m && m.status === 'completed' && m.roster)
    .slice(0, 3);

  for (const match of valid) {
    for (const key of ['teamA', 'teamB']) {
      const team = Array.isArray(match.roster[key]) ? match.roster[key] : [];
      const uids = team.map(p => String(p.user_id || '')).filter(Boolean);
      for (let i = 0; i < uids.length; i++) {
        for (let j = i + 1; j < uids.length; j++) {
          const pair = uids[i] < uids[j] ? `${uids[i]}|${uids[j]}` : `${uids[j]}|${uids[i]}`;
          counts.set(pair, (counts.get(pair) || 0) + 1);
        }
      }
    }
  }
  return counts;
}

function countRepeatPairs(teamUids, recentMap) {
  let total = 0;
  for (let i = 0; i < teamUids.length; i++) {
    for (let j = i + 1; j < teamUids.length; j++) {
      const a = teamUids[i];
      const b = teamUids[j];
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      total += recentMap.get(key) || 0;
    }
  }
  return total;
}

// 清洗并标准化约束列表
export function normalizeConstraints(constraints, validUidSet) {
  const rawTogether = (constraints && Array.isArray(constraints.together)) ? constraints.together : [];
  const rawApart = (constraints && Array.isArray(constraints.apart)) ? constraints.apart : [];
  const dedup = (pairs) => {
    const seen = new Set();
    const out = [];
    for (const pair of pairs) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const a = String(pair[0] || '');
      const b = String(pair[1] || '');
      if (!a || !b || a === b) continue;
      if (validUidSet && (!validUidSet.has(a) || !validUidSet.has(b))) continue;
      const k = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(a < b ? [a, b] : [b, a]);
      }
    }
    return out;
  };
  return { together: dedup(rawTogether), apart: dedup(rawApart) };
}

// 诊断约束冲突明细（绝不私自解除约束）
export function diagnoseConstraintConflicts(members, constraints, sizeA, sizeB) {
  const conflicts = [];
  const nameOf = new Map(members.map(m => [String(m.user_id), m.display_name || m.name || String(m.user_id)]));
  const uids = members.map(m => String(m.user_id));

  // 1. 直接同队+分开冲突
  const apartSet = new Set(constraints.apart.map(([a, b]) => `${a}|${b}`));
  for (const [a, b] of constraints.together) {
    if (apartSet.has(`${a}|${b}`)) {
      conflicts.push(`直接冲突：「${nameOf.get(a)}」与「${nameOf.get(b)}」同时设置了同队与分开约束。`);
    }
  }

  // 2. 并查集聚合必须同队的连通分量
  const parent = new Map(uids.map(u => [u, u]));
  const find = (x) => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const [a, b] of constraints.together) union(a, b);

  const compMembers = new Map();
  for (const u of uids) {
    const r = find(u);
    if (!compMembers.has(r)) compMembers.set(r, []);
    compMembers.get(r).push(u);
  }

  // 2a. 检查某同队组人数是否超过最大单队人数
  const maxTeamSize = Math.max(sizeA, sizeB);
  for (const [, list] of compMembers.entries()) {
    if (list.length > maxTeamSize) {
      const names = list.map(u => nameOf.get(u)).join('、');
      conflicts.push(`人数超限：同队组（${names}，共 ${list.length} 人）超过了单队上限 ${maxTeamSize} 人。`);
    }
  }

  // 2b. 检查分开约束是否落在同一同队组内
  for (const [a, b] of constraints.apart) {
    if (find(a) === find(b)) {
      conflicts.push(`传递冲突：「${nameOf.get(a)}」与「${nameOf.get(b)}」通过同队约束被绑定在同组，无法同时满足分开约束。`);
    }
  }

  // 3. 在同队组构成的图上做二分图 2-染色，检查分开约束奇数环
  const adj = new Map();
  for (const r of compMembers.keys()) adj.set(r, []);
  for (const [a, b] of constraints.apart) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      adj.get(ra).push({ to: rb, edge: [a, b] });
      adj.get(rb).push({ to: ra, edge: [a, b] });
    }
  }
  const color = new Map();
  for (const root of compMembers.keys()) {
    if (color.has(root)) continue;
    color.set(root, 0);
    const q = [root];
    let hasOddCycle = false;
    while (q.length && !hasOddCycle) {
      const cur = q.shift();
      for (const nxt of (adj.get(cur) || [])) {
        if (!color.has(nxt.to)) {
          color.set(nxt.to, 1 - color.get(cur));
          q.push(nxt.to);
        } else if (color.get(nxt.to) === color.get(cur)) {
          hasOddCycle = true;
          const [ea, eb] = nxt.edge;
          conflicts.push(`分开闭环冲突：「${nameOf.get(ea)}」与「${nameOf.get(eb)}」所在分开关系形成奇数环，两队架构下无可行分法。`);
          break;
        }
      }
    }
  }

  if (conflicts.length === 0) {
    conflicts.push(`人数配比无解：当前同队与分开约束组合后，无法凑出 ${sizeA}v${sizeB} 的两队人数配比，请检查并手动调整约束。`);
  }
  return conflicts;
}

// 计算某一分队方案的完整段位分布与可读差异说明（绝不编造胜率）
export function evaluateSplitMetrics(teamAMembers, teamBMembers, recentMap) {
  const rankA = teamAMembers.map(m => getRankWeight(m.rank)).filter(w => w !== null);
  const rankB = teamBMembers.map(m => getRankWeight(m.rank)).filter(w => w !== null);
  const unrankedCount = (teamAMembers.length - rankA.length) + (teamBMembers.length - rankB.length);

  const sumA = rankA.reduce((s, v) => s + v, 0);
  const sumB = rankB.reduce((s, v) => s + v, 0);
  const sortedA = rankA.slice().sort((a, b) => b - a);
  const sortedB = rankB.slice().sort((a, b) => b - a);
  const top2A = (sortedA[0] || 0) + (sortedA[1] || 0);
  const top2B = (sortedB[0] || 0) + (sortedB[1] || 0);

  const totalDiff = Math.abs(sumA - sumB);
  const top2Diff = Math.abs(top2A - top2B);
  const uidsA = teamAMembers.map(m => String(m.user_id));
  const uidsB = teamBMembers.map(m => String(m.user_id));
  const repeatPairs = recentMap ? (countRepeatPairs(uidsA, recentMap) + countRepeatPairs(uidsB, recentMap)) : 0;

  const distText = (arr) => {
    const map = new Map();
    for (const m of arr) {
      const label = getRankLabel(m.rank);
      map.set(label, (map.get(label) || 0) + 1);
    }
    return Array.from(map.entries())
      .map(([k, v]) => `${k}×${v}`)
      .join(' · ');
  };

  const avgA = rankA.length ? (sumA / rankA.length).toFixed(1) : '-';
  const avgB = rankB.length ? (sumB / rankB.length).toFixed(1) : '-';

  let summary = '';
  if (unrankedCount > 0) {
    summary = `含 ${unrankedCount} 名未定级玩家 · 两队人数 ${teamAMembers.length}v${teamBMembers.length} · 近三场重复队友 ${repeatPairs} 对`;
  } else {
    summary = `段位总分 ${sumA} vs ${sumB}（差 ${totalDiff}） · 头两名合计 ${top2A} vs ${top2B}（差 ${top2Diff}） · 近三场重复队友 ${repeatPairs} 对`;
  }

  return {
    sumA,
    sumB,
    avgA,
    avgB,
    top2A,
    top2B,
    totalDiff,
    top2Diff,
    repeatPairs,
    unrankedCount,
    distA: distText(teamAMembers),
    distB: distText(teamBMembers),
    summary
  };
}

// 核心：枚举所有无序分法（10人精准126种）并按模式返回全部有序候选方案
export function computeSplitSolutions(members, options = {}) {
  const mode = options.mode === 'random' ? 'random' : 'balanced';
  const recentMatches = options.recentMatches || [];
  const n = members.length;

  if (n < 2) {
    return { ok: false, reason: 'insufficient_players', message: '至少需要 2 名玩家才能生成分队方案。' };
  }

  // 稳定排序，固定第 0 人在 A 队以实现无序分法不重复枚举（10人 = C(9,4) = 126）
  const ordered = members.slice().sort((a, b) => String(a.user_id).localeCompare(String(b.user_id)));
  const uidSet = new Set(ordered.map(m => String(m.user_id)));
  const constraints = normalizeConstraints(options.constraints, uidSet);

  // 平衡模式下检查未定级成员（绝不把未定级当黑铁 1 分）
  const unrankedMembers = ordered.filter(m => getRankWeight(m.rank) === null);
  if (mode === 'balanced' && unrankedMembers.length > 0) {
    return {
      ok: false,
      reason: 'unranked_members',
      unrankedMembers: unrankedMembers.map(m => ({ user_id: m.user_id, display_name: m.display_name || m.name })),
      message: `以下玩家尚未设置段位：${unrankedMembers.map(m => m.display_name || m.name).join('、')}。请提醒补填段位，或切换为“完全随机”分队。`
    };
  }

  const sizeA = Math.ceil(n / 2);
  const sizeB = n - sizeA;
  const needFromRest = sizeA - 1;

  // 精确枚举 C(n-1, sizeA-1) 种组合（10人时严格 C(9,4)=126）
  const allCombos = [];
  const chosen = [0];
  function backtrack(start) {
    if (chosen.length === sizeA) {
      allCombos.push(chosen.slice());
      return;
    }
    const remainingNeed = sizeA - chosen.length;
    for (let i = start; i <= n - remainingNeed; i++) {
      chosen.push(i);
      backtrack(i + 1);
      chosen.pop();
    }
  }
  if (needFromRest === 0) {
    allCombos.push([0]);
  } else {
    backtrack(1);
  }

  // 过滤所有满足约束的可行解
  const feasibleCombos = [];
  for (const idxList of allCombos) {
    const inA = new Set(idxList.map(i => String(ordered[i].user_id)));
    let ok = true;
    for (const [a, b] of constraints.together) {
      if (inA.has(a) !== inA.has(b)) { ok = false; break; }
    }
    if (!ok) continue;
    for (const [a, b] of constraints.apart) {
      if (inA.has(a) === inA.has(b)) { ok = false; break; }
    }
    if (!ok) continue;
    feasibleCombos.push(idxList);
  }

  if (feasibleCombos.length === 0) {
    const conflicts = diagnoseConstraintConflicts(ordered, constraints, sizeA, sizeB);
    return {
      ok: false,
      reason: 'unsatisfiable_constraints',
      totalEnumerated: allCombos.length,
      conflicts,
      message: '当前同队/分开约束无可行分法，请调整冲突约束（系统不会私自解除约束）。'
    };
  }

  const recentMap = buildRecentTeammateMap(recentMatches);
  const evaluated = feasibleCombos.map((idxList) => {
    const setA = new Set(idxList);
    const teamAMembers = [];
    const teamBMembers = [];
    for (let i = 0; i < n; i++) {
      if (setA.has(i)) teamAMembers.push(ordered[i]);
      else teamBMembers.push(ordered[i]);
    }
    // 队内按段位高→低展示更清晰
    teamAMembers.sort((a, b) => (getRankWeight(b.rank) || 0) - (getRankWeight(a.rank) || 0));
    teamBMembers.sort((a, b) => (getRankWeight(b.rank) || 0) - (getRankWeight(a.rank) || 0));
    const metrics = evaluateSplitMetrics(teamAMembers, teamBMembers, recentMap);
    return {
      teamA: teamAMembers.map(m => String(m.user_id)),
      teamB: teamBMembers.map(m => String(m.user_id)),
      metrics,
      summary: metrics.summary,
      mode
    };
  });

  let solutions;
  if (mode === 'random') {
    solutions = cryptoShuffle(evaluated);
  } else {
    // 先按三级分数分组，组内用加密随机均匀打乱，保证同分随机
    const groups = new Map();
    for (const sol of evaluated) {
      const key = `${sol.metrics.totalDiff}|${sol.metrics.top2Diff}|${sol.metrics.repeatPairs}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(sol);
    }
    const sortedKeys = Array.from(groups.keys()).sort((k1, k2) => {
      const a = k1.split('|').map(Number);
      const b = k2.split('|').map(Number);
      return (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
    });
    solutions = [];
    for (const k of sortedKeys) {
      solutions.push(...cryptoShuffle(groups.get(k)));
    }
  }

  return {
    ok: true,
    mode,
    totalEnumerated: allCombos.length,
    feasibleCount: solutions.length,
    solutions
  };
}

// 手动互换两名玩家位置（支持撤销栈），并核验是否触碰已设约束
export function swapPlayersInSplit(draftSplit, uid1, uid2, members, constraints, recentMatches) {
  const a1 = String(uid1);
  const a2 = String(uid2);
  if (!draftSplit || a1 === a2) return null;

  const teamA = (draftSplit.teamA || []).map(String);
  const teamB = (draftSplit.teamB || []).map(String);
  const idxA1 = teamA.indexOf(a1);
  const idxB1 = teamB.indexOf(a1);
  const idxA2 = teamA.indexOf(a2);
  const idxB2 = teamB.indexOf(a2);

  if (idxA1 >= 0 && idxB2 >= 0) {
    teamA[idxA1] = a2;
    teamB[idxB2] = a1;
  } else if (idxB1 >= 0 && idxA2 >= 0) {
    teamB[idxB1] = a2;
    teamA[idxA2] = a1;
  } else if (idxA1 >= 0 && idxA2 >= 0) {
    [teamA[idxA1], teamA[idxA2]] = [teamA[idxA2], teamA[idxA1]];
  } else if (idxB1 >= 0 && idxB2 >= 0) {
    [teamB[idxB1], teamB[idxB2]] = [teamB[idxB2], teamB[idxB1]];
  } else {
    return null;
  }

  const byId = new Map(members.map(m => [String(m.user_id), m]));
  const teamAMembers = teamA.map(id => byId.get(id)).filter(Boolean);
  const teamBMembers = teamB.map(id => byId.get(id)).filter(Boolean);
  const recentMap = buildRecentTeammateMap(recentMatches || []);
  const metrics = evaluateSplitMetrics(teamAMembers, teamBMembers, recentMap);

  const inA = new Set(teamA);
  const norm = normalizeConstraints(constraints, new Set(byId.keys()));
  const violated = [];
  for (const [u, v] of norm.together) {
    if (inA.has(u) !== inA.has(v)) {
      violated.push(`未满足同队约束：${byId.get(u)?.display_name || u} 与 ${byId.get(v)?.display_name || v}`);
    }
  }
  for (const [u, v] of norm.apart) {
    if (inA.has(u) === inA.has(v)) {
      violated.push(`未满足分开约束：${byId.get(u)?.display_name || u} 与 ${byId.get(v)?.display_name || v}`);
    }
  }

  return {
    teamA,
    teamB,
    mode: 'manual',
    metrics,
    summary: metrics.summary,
    violatedConstraints: violated
  };
}

// 格式化复制名单文本
export function formatRosterForCopy({ roomCode, mode, teamA, teamB, sideMap, summary }) {
  const sideA = sideMap && sideMap.A === 'defense' ? '防守方' : '进攻方';
  const sideB = sideMap && sideMap.B === 'attack' ? '进攻方' : '防守方';
  const fmtTeam = (list) => list.map((p, i) => `  0${i + 1}. ${p.display_name || p.name} (${getRankLabel(p.rank)})`).join('\n');
  return [
    `【无畏契约内战房】房间码：${roomCode} · ${mode === 'spy' ? '内鬼内战' : '标准 5v5'}`,
    summary ? `平衡参考：${summary}` : '',
    `TEAM A（${sideA}）:`,
    fmtTeam(teamA),
    `TEAM B（${sideB}）:`,
    fmtTeam(teamB),
    '※ 本工具负责组队与发牌结算，请大家自行进入游戏自定义房间开局。'
  ].filter(Boolean).join('\n');
}

// ========== 内鬼模式纯函数引擎（同步验证服务端逻辑） ==========

// 最近一场内鬼降权（0.35 vs 1.0），仍保留连任概率
export function pickWeightedSpy(teamMembers, prevSpyUidSet) {
  if (!teamMembers || teamMembers.length === 0) return null;
  const weighted = teamMembers.map(m => {
    const uid = String(m.user_id);
    const weight = (prevSpyUidSet && prevSpyUidSet.has(uid)) ? 0.35 : 1.0;
    return { member: m, weight };
  });
  const total = weighted.reduce((s, x) => s + x.weight, 0);
  let r = cryptoRandomFloat() * total;
  for (const item of weighted) {
    r -= item.weight;
    if (r <= 0) return item.member;
  }
  return weighted[weighted.length - 1].member;
}

// 同难度不同任务抽取：排除 requires → 避开近3场 → 放宽历史 → 回退基础 → 不足两条报错
export function pickSpyTaskPair(options = {}) {
  const catalog = options.catalog || SPY_TASKS;
  const channel = options.channel === 'action' ? 'action' : 'mixed';
  const difficulty = options.difficulty === '互动' ? '互动' : '基础';
  const disabledRequires = new Set(options.disabledRequires || []);
  const recentTaskIds = new Set(options.recentTaskIds || []);

  const baseFilter = (t, targetDiff, avoidRecent) => {
    if (channel === 'action' && t.channel !== 'action') return false;
    if (t.requires && disabledRequires.has(t.requires)) return false;
    if (t.difficulty !== targetDiff) return false;
    if (avoidRecent && recentTaskIds.has(t.id)) return false;
    return true;
  };

  let fallbackNote = null;
  let pool = catalog.filter(t => baseFilter(t, difficulty, true));
  if (pool.length < 2) {
    pool = catalog.filter(t => baseFilter(t, difficulty, false));
    if (pool.length >= 2) fallbackNote = '同难度未用任务不足，已放宽近三场避重。';
  }
  if (pool.length < 2 && difficulty !== '基础') {
    pool = catalog.filter(t => baseFilter(t, '基础', true));
    if (pool.length < 2) pool = catalog.filter(t => baseFilter(t, '基础', false));
    if (pool.length >= 2) fallbackNote = '互动池任务不足两条，已自动回退基础池。';
  }
  if (pool.length < 2) {
    return {
      ok: false,
      message: '当前频道与条件组合下可用任务不足两条，请放宽任务条件或开启语音混合池后重试。'
    };
  }

  const shuffled = cryptoShuffle(pool);
  return {
    ok: true,
    taskA: shuffled[0],
    taskB: shuffled[1],
    effectiveDifficulty: shuffled[0].difficulty,
    fallbackNote
  };
}

// 队内匿名投票结算（严格落实：至少3张有效人名票、唯一最高抓获、初投平票进30s加投、再平视作逃脱）
export function evaluateTeamVote(votes, spyUserId, roundNo = 1) {
  const tallyMap = new Map();
  let validVotes = 0;

  for (const v of (votes || [])) {
    if (!v || !v.target_user_id) continue;
    const tid = String(v.target_user_id);
    if (String(v.voter_user_id) === tid) continue; // 绝对禁自投
    validVotes++;
    tallyMap.set(tid, (tallyMap.get(tid) || 0) + 1);
  }

  const tally = Array.from(tallyMap.entries())
    .map(([user_id, count]) => ({ user_id, votes: count }))
    .sort((a, b) => (b.votes - a.votes) || a.user_id.localeCompare(b.user_id));

  const maxVotes = tally.length ? tally[0].votes : 0;
  const leaders = maxVotes > 0 ? tally.filter(x => x.votes === maxVotes).map(x => x.user_id) : [];

  let outcome;
  if (validVotes < 3) {
    outcome = 'insufficient_votes';
  } else if (leaders.length > 1) {
    outcome = roundNo === 1 ? 'tie_runoff' : 'escaped_after_tie';
  } else if (leaders[0] === String(spyUserId)) {
    outcome = 'caught';
  } else {
    outcome = 'escaped';
  }

  return {
    round_no: roundNo,
    valid_votes: validVotes,
    abstain_votes: Math.max(0, 5 - validVotes),
    tally,
    leaders,
    outcome
  };
}

// 4名调查员证据认可与最终独立推理胜负判定
export function evaluateEvidenceOutcome(voteOutcome, selfClaim, reviews) {
  let approve = 0;
  let reject = 0;
  let unsure = 0;
  for (const r of (reviews || [])) {
    if (r.verdict === 'approve') approve++;
    else if (r.verdict === 'reject') reject++;
    else unsure++;
  }

  let reviewStatus;
  if (selfClaim !== 'completed') {
    reviewStatus = 'failed';
  } else if (approve >= 3) {
    reviewStatus = 'completed';
  } else if (reject >= 3) {
    reviewStatus = 'failed';
  } else {
    reviewStatus = 'pending_verdict';
  }

  let finalResult;
  if (voteOutcome === 'insufficient_votes') {
    finalResult = 'no_contest';
  } else if (voteOutcome === 'caught') {
    finalResult = 'investigators_win';
  } else if (reviewStatus === 'completed') {
    finalResult = 'spy_win';
  } else if (reviewStatus === 'failed') {
    finalResult = 'task_failed_draw';
  } else {
    finalResult = 'no_contest';
  }

  const labelMap = {
    investigators_win: '调查员获胜（内鬼被抓获）',
    spy_win: '内鬼潜伏成功',
    task_failed_draw: '任务失败 · 双方无胜',
    no_contest: voteOutcome === 'insufficient_votes' ? '有效票不足 3 票 · 不计推理胜负' : '证据待定 · 不计推理胜负'
  };

  return {
    review: { approve, reject, unsure, status: reviewStatus },
    final_result: finalResult,
    label: labelMap[finalResult]
  };
}

// 生成比分与内鬼独立联合展示标题
export function buildCombinedHeadline(scoreA, scoreB, scoreStatus, summary) {
  let matchPart = '对局已完成';
  if (scoreStatus === 'confirmed' && scoreA != null && scoreB != null) {
    if (scoreA > scoreB) matchPart = `TEAM A ${scoreA}∶${scoreB} 赢下比赛`;
    else if (scoreB > scoreA) matchPart = `TEAM B ${scoreB}∶${scoreA} 赢下比赛`;
    else matchPart = `双方 ${scoreA}∶${scoreB} 战平`;
  } else if (scoreStatus === 'skipped') {
    matchPart = '双方确认跳过比分';
  }

  if (!summary) return matchPart;
  if (summary.reasoning_voided) return `${matchPart} · 本场推理已作废`;

  const tags = [];
  for (const tk of ['A', 'B']) {
    const s = summary[tk];
    if (!s) continue;
    if (s.final_result === 'spy_win') tags.push(`TEAM ${tk} 内鬼潜伏成功`);
    else if (s.final_result === 'investigators_win') tags.push(`TEAM ${tk} 调查员抓获内鬼`);
    else if (s.final_result === 'task_failed_draw') tags.push(`TEAM ${tk} 内鬼逃脱但任务失败`);
    else tags.push(`TEAM ${tk} 推理无胜负`);
  }
  return tags.length ? `${matchPart} · ${tags.join(' / ')}` : matchPart;
}

// 解析旧链接与邀请链接
export function parseIncomingRoute(searchStr, hashStr) {
  const params = new URLSearchParams(searchStr || '');
  const hash = String(hashStr || '').replace(/^#\/?/, '').trim().toLowerCase();
  const mod = (params.get('module') || params.get('tab') || hash || '').toLowerCase();
  const room = (params.get('room') || params.get('join') || params.get('code') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  const mode = (params.get('mode') || '').toLowerCase();
  const isTest = params.get('test') === '1' || params.get('sandbox') === '1';

  const removedModules = new Set(['wheel', 'map', 'maps', 'agent', 'agents', 'stats', 'challenge', 'challenges']);
  if (removedModules.has(mod)) {
    return {
      action: 'redirect_lobby',
      notice: '已聚焦朋友 5v5 内战房，随机选图、随机特工与独立挑战模块已下线。',
      roomCode: '',
      presetMode: 'standard',
      isTest
    };
  }
  if (room && room.length === 6) {
    return {
      action: 'join_room',
      notice: '',
      roomCode: room,
      presetMode: mode === 'spy' || mod === 'spy' ? 'spy' : 'standard',
      isTest
    };
  }
  if (mod === 'spy' || mode === 'spy') {
    return {
      action: 'lobby_spy_preset',
      notice: '内鬼模式已并入统一内战房，可在此直接创建或加入内鬼房间。',
      roomCode: '',
      presetMode: 'spy',
      isTest
    };
  }
  if (mod === 'teamsplit' || mod === 'room') {
    return { action: 'open_lobby', notice: '', roomCode: '', presetMode: 'standard', isTest };
  }
  if (mod === 'history' || mod === 'matches') {
    return { action: 'open_history', notice: '', roomCode: '', presetMode: 'standard', isTest };
  }
  return { action: 'open_lobby', notice: '', roomCode: '', presetMode: 'standard', isTest };
}

if (typeof window !== 'undefined') {
  window.InhouseEngine = {
    RANK_NAMES,
    getRankWeight,
    getRankLabel,
    cryptoRandomInt,
    cryptoShuffle,
    generateRoomCode,
    buildRecentTeammateMap,
    normalizeConstraints,
    diagnoseConstraintConflicts,
    evaluateSplitMetrics,
    computeSplitSolutions,
    swapPlayersInSplit,
    formatRosterForCopy,
    pickWeightedSpy,
    pickSpyTaskPair,
    evaluateTeamVote,
    evaluateEvidenceOutcome,
    buildCombinedHeadline,
    parseIncomingRoute
  };
}
