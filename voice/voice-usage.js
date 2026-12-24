// ==========================================================================
// 无畏契约内战房 V5.0 · 语音费用控制系统、用量统计与防资源浪费守护模块
// 最高优先级原则：
// 1. 默认每月 10,000 分钟免费额度为上限，纯音频参考单价 0.007 元/人/分钟（均支持后台动态配置）；
// 2. 80% 预警、90% 严重告警、95% 硬停止（拒绝新连接 + 主动终止活跃连接 + 锁死重连）；
// 3. 动态计算活跃会话预留分钟数；标注后台计算为“预计用量”，以火山引擎次月官方账单为准；
// 4. 防浪费：单人独处 3 分钟提醒 / 5 分钟自动断开、单次超 4 小时提醒确认、切游戏全屏绝不误断开。
// ==========================================================================

import { VOICE_DEFAULT_QUOTA, voiceBus } from './voice-events.js';

const HEARTBEAT_INTERVAL_MS = 30 * 1000;          // 每 30 秒上报一次服务端心跳并同步额度
const ALONE_WARN_MS = 3 * 60 * 1000;              // 房间仅剩 1 人 3 分钟提醒
const ALONE_CLOSE_MS = 5 * 60 * 1000;             // 房间仅剩 1 人 5 分钟自动关闭语音
const MAX_SINGLE_SESSION_WARN_MS = 4 * 3600 * 1000; // 单次连续语音 4 小时提醒确认
const MAX_SINGLE_SESSION_GRACE_MS = 3 * 60 * 1000;  // 4 小时提醒后 3 分钟未确认自动关闭
const IDLE_CHECK_MS = 90 * 60 * 1000;             // 90 分钟完全无操作且非对局中轻量提醒

export function formatDurationText(totalMinutes) {
  const mins = Math.max(0, Math.floor(Number(totalMinutes) || 0));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h}小时${String(m).padStart(2, '0')}分钟`;
}

export function formatSecondsClock(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export class VoiceUsageTracker {
  constructor() {
    this._config = { ...VOICE_DEFAULT_QUOTA };
    this._summary = this._buildSummary(0, 0, 0, 0, []);
    this._activeSession = null; // { sessionId, roomCode, rtcRoomId, provider, joinedAtMs, lastHeartbeatMs }
    this._heartbeatTimer = null;
    this._guardTimer = null;
    this._aloneSinceMs = null;
    this._aloneWarned = false;
    this._fourHourWarned = false;
    this._fourHourDeadlineMs = null;
    this._lastUserInteractMs = Date.now();
    this._idleWarned = false;
    this._peerCountGetter = () => 1;
    this._inMatchGetter = () => false;
    this._autoDisconnectHandler = null;
    this._heartbeatInvokeHandler = null;

    // 隔离费用沙盒测试状态（供第四阶段费用测试使用，绝不污染真实用量，也不会真实烧分钟数）
    this._sandboxOverride = null;

    this._bindActivityListeners();
  }

  _bindActivityListeners() {
    if (typeof window === 'undefined') return;
    const markActive = () => {
      this._lastUserInteractMs = Date.now();
      this._idleWarned = false;
    };
    ['pointerdown', 'keydown', 'touchstart'].forEach((evt) => {
      window.addEventListener(evt, markActive, { passive: true });
    });
  }

  configureCallbacks({ getPeerCount, isInActiveMatch, onAutoDisconnect, onHeartbeatInvoke }) {
    if (typeof getPeerCount === 'function') this._peerCountGetter = getPeerCount;
    if (typeof isInActiveMatch === 'function') this._inMatchGetter = isInActiveMatch;
    if (typeof onAutoDisconnect === 'function') this._autoDisconnectHandler = onAutoDisconnect;
    if (typeof onHeartbeatInvoke === 'function') this._heartbeatInvokeHandler = onHeartbeatInvoke;
  }

  updateQuotaConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    this._config = {
      ...this._config,
      monthlyFreeMinutes: Number(cfg.monthly_free_minutes ?? cfg.monthlyFreeMinutes ?? this._config.monthlyFreeMinutes) || 10000,
      audioUnitPrice: Number(cfg.audio_unit_price ?? cfg.audioUnitPrice ?? this._config.audioUnitPrice) || 0.007,
      warningThreshold: Number(cfg.warning_threshold ?? cfg.warningThreshold ?? this._config.warningThreshold) || 80,
      criticalThreshold: Number(cfg.critical_threshold ?? cfg.criticalThreshold ?? this._config.criticalThreshold) || 90,
      hardStopThreshold: Number(cfg.hard_stop_threshold ?? cfg.hardStopThreshold ?? this._config.hardStopThreshold) || 95,
      paidBudget: Number(cfg.paid_budget ?? cfg.paidBudget ?? this._config.paidBudget) || 0,
      maxConcurrentRooms: Number(cfg.max_concurrent_rooms ?? cfg.maxConcurrentRooms ?? this._config.maxConcurrentRooms) || 1,
      maxConcurrentUsers: Number(cfg.max_concurrent_users ?? cfg.maxConcurrentUsers ?? this._config.maxConcurrentUsers) || 10,
      serviceEnabled: (cfg.service_enabled ?? cfg.serviceEnabled) !== false,
      whitelistEnforced: (cfg.whitelist_enforced ?? cfg.whitelistEnforced) !== false
    };
  }

  _buildSummary(usedMinutes, todayMinutes, onlineUsers, activeRooms, dailyRecords, reservedMinutes = 0) {
    const cfg = this._sandboxOverride ? this._sandboxOverride.config : this._config;
    const freeTotal = Math.max(1, cfg.monthlyFreeMinutes);
    const estUsed = Math.max(0, Math.ceil(usedMinutes));
    const projectedUsed = estUsed + Math.max(0, Math.ceil(reservedMinutes));
    const remaining = Math.max(0, freeTotal - estUsed);
    const usedPercent = Number(((estUsed / freeTotal) * 100).toFixed(1));
    const projectedPercent = Number(((projectedUsed / freeTotal) * 100).toFixed(1));
    const overMinutes = Math.max(0, estUsed - freeTotal);
    const estCost = Number((overMinutes * cfg.audioUnitPrice).toFixed(2));
    const tenPlayerRemainMinutes = Math.floor(remaining / 10);

    let alertLevel = 'normal'; // 'normal' | 'warning' | 'critical' | 'hard_stop'
    if (projectedPercent >= cfg.hardStopThreshold) {
      alertLevel = 'hard_stop';
    } else if (projectedPercent >= cfg.criticalThreshold) {
      alertLevel = 'critical';
    } else if (projectedPercent >= cfg.warningThreshold) {
      alertLevel = 'warning';
    }

    return {
      month: new Date().toISOString().slice(0, 7),
      monthlyFreeMinutes: freeTotal,
      audioUnitPrice: cfg.audioUnitPrice,
      estimatedUsedMinutes: estUsed,
      reservedBufferMinutes: Math.max(0, Math.ceil(reservedMinutes)),
      projectedUsedMinutes: projectedUsed,
      estimatedRemainingMinutes: remaining,
      usedPercent,
      projectedPercent,
      estimatedCostYuan: estCost.toFixed(2),
      tenPlayerDurationText: formatDurationText(tenPlayerRemainMinutes),
      onlineVoiceUsers: Math.max(0, Number(onlineUsers) || 0),
      activeVoiceRooms: Math.max(0, Number(activeRooms) || 0),
      todayUsedMinutes: Math.max(0, Math.ceil(todayMinutes || 0)),
      warningThreshold: cfg.warningThreshold,
      criticalThreshold: cfg.criticalThreshold,
      hardStopThreshold: cfg.hardStopThreshold,
      maxConcurrentRooms: cfg.maxConcurrentRooms,
      maxConcurrentUsers: cfg.maxConcurrentUsers,
      serviceEnabled: cfg.serviceEnabled,
      alertLevel,
      isSandbox: !!this._sandboxOverride,
      dailyRecords: Array.isArray(dailyRecords) ? dailyRecords : []
    };
  }

  applyServerUsageSnapshot(serverData) {
    if (!serverData || typeof serverData !== 'object') return this.getSummary();
    if (serverData.settings) {
      this.updateQuotaConfig(serverData.settings);
    }
    const usedMinutes = Number(serverData.estimated_minutes ?? serverData.estimatedUsedMinutes ?? 0);
    const reservedMinutes = Number(serverData.reserved_minutes ?? serverData.reservedBufferMinutes ?? 0);
    const todayMinutes = Number(serverData.today_minutes ?? serverData.todayUsedMinutes ?? 0);
    const onlineUsers = Number(serverData.online_users ?? serverData.onlineVoiceUsers ?? 0);
    const activeRooms = Number(serverData.active_rooms ?? serverData.activeVoiceRooms ?? 0);
    const dailyRecords = serverData.daily_records || serverData.dailyRecords || this._summary.dailyRecords;

    this._summary = this._buildSummary(usedMinutes, todayMinutes, onlineUsers, activeRooms, dailyRecords, reservedMinutes);
    voiceBus.emit('usage:updated', this._summary);
    this._checkQuotaThresholds(this._summary);
    return this._summary;
  }

  getSummary() {
    if (this._sandboxOverride) {
      const s = this._sandboxOverride;
      return this._buildSummary(s.usedMinutes, s.todayMinutes, s.onlineUsers, s.activeRooms, s.dailyRecords, s.reservedMinutes);
    }
    return { ...this._summary };
  }

  getCurrentSessionDurationSec() {
    if (!this._activeSession) return 0;
    return Math.max(0, Math.floor((Date.now() - this._activeSession.joinedAtMs) / 1000));
  }

  startSessionTracking({ sessionId, roomCode, rtcRoomId, provider }) {
    this.stopSessionTracking();
    const now = Date.now();
    this._activeSession = {
      sessionId: sessionId || ('local_' + now),
      roomCode,
      rtcRoomId,
      provider: provider || 'mock',
      joinedAtMs: now,
      lastHeartbeatMs: now
    };
    this._aloneSinceMs = null;
    this._aloneWarned = false;
    this._fourHourWarned = false;
    this._fourHourDeadlineMs = null;
    this._lastUserInteractMs = now;
    this._idleWarned = false;

    // 30 秒服务端心跳
    this._heartbeatTimer = setInterval(() => {
      this._runHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);

    // 每 5 秒检查一次防资源浪费规则与本地会话秒表
    this._guardTimer = setInterval(() => {
      this._runWastePreventionTick();
    }, 5000);

    voiceBus.emit('usage:session-started', { ...this._activeSession });
  }

  stopSessionTracking() {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
    if (this._guardTimer) {
      clearInterval(this._guardTimer);
      this._guardTimer = null;
    }
    const prev = this._activeSession;
    this._activeSession = null;
    this._aloneSinceMs = null;
    this._aloneWarned = false;
    this._fourHourWarned = false;
    this._fourHourDeadlineMs = null;
    if (prev) {
      voiceBus.emit('usage:session-stopped', prev);
    }
  }

  confirmContinueStaying() {
    const now = Date.now();
    this._aloneSinceMs = now;
    this._aloneWarned = false;
    this._fourHourWarned = false;
    this._fourHourDeadlineMs = null;
    this._lastUserInteractMs = now;
    this._idleWarned = false;
    // 若已满 4 小时并确认继续，将基准起算点顺延，4 小时后再次提醒
    if (this._activeSession) {
      this._activeSession.fourHourResetAtMs = now;
    }
    voiceBus.emit('usage:stay-confirmed', { ts: now });
  }

  async _runHeartbeat() {
    if (!this._activeSession) return;
    this._activeSession.lastHeartbeatMs = Date.now();
    if (typeof this._heartbeatInvokeHandler === 'function') {
      try {
        const resp = await this._heartbeatInvokeHandler(this._activeSession);
        if (resp && resp.usage) {
          this.applyServerUsageSnapshot(resp.usage);
        }
        if (resp && resp.force_stop) {
          if (typeof this._autoDisconnectHandler === 'function') {
            this._autoDisconnectHandler('quota_hard_stop', resp.reason || '免费语音额度已达到 95% 保护上限，系统已自动断开连接以防产生费用。');
          }
        }
      } catch (e) {
        // 心跳偶发网络抖动不立即踢线，交由下次心跳恢复
      }
    }
  }

  _runWastePreventionTick() {
    if (!this._activeSession) return;
    const now = Date.now();
    const peerCount = Math.max(1, Number(this._peerCountGetter()) || 1);
    const inMatch = !!this._inMatchGetter();

    voiceBus.emit('usage:clock-tick', {
      durationSec: this.getCurrentSessionDurationSec(),
      peerCount
    });

    // 1. 单人独处防浪费：房间内仅剩自己 1 人连接语音（注意：浏览器最小化或切到游戏全屏绝不视为离开，只要有 ≥2 人在频道中永不触发此条）
    if (peerCount <= 1 && !inMatch) {
      if (!this._aloneSinceMs) {
        this._aloneSinceMs = now;
        this._aloneWarned = false;
      } else {
        const aloneElapsed = now - this._aloneSinceMs;
        if (aloneElapsed >= ALONE_CLOSE_MS) {
          if (typeof this._autoDisconnectHandler === 'function') {
            this._autoDisconnectHandler('alone_timeout', '当前房间连续 5 分钟仅剩你 1 人在语音中，为避免空耗每月免费额度，已自动退出语音频道（房间与阵容已保留）。');
          }
          return;
        } else if (aloneElapsed >= ALONE_WARN_MS && !this._aloneWarned) {
          this._aloneWarned = true;
          voiceBus.emit('usage:waste-warning', {
            type: 'alone_3min',
            message: '当前语音频道仅剩你 1 人已满 3 分钟（火山引擎单人在房也会计算时长），2 分钟后将自动退出语音。',
            canConfirmContinue: true
          });
        }
      }
    } else {
      this._aloneSinceMs = null;
      this._aloneWarned = false;
    }

    // 2. 单次连续语音超过 4 小时提醒确认
    const baseStart = this._activeSession.fourHourResetAtMs || this._activeSession.joinedAtMs;
    const continuousElapsed = now - baseStart;
    if (continuousElapsed >= MAX_SINGLE_SESSION_WARN_MS) {
      if (!this._fourHourWarned) {
        this._fourHourWarned = true;
        this._fourHourDeadlineMs = now + MAX_SINGLE_SESSION_GRACE_MS;
        voiceBus.emit('usage:waste-warning', {
          type: 'four_hour_limit',
          message: '本次连续语音已超过 4 小时，请点击“继续使用语音”确认仍在开黑，否则 3 分钟后将自动断开以防忘记关网页消耗额度。',
          canConfirmContinue: true
        });
      } else if (this._fourHourDeadlineMs && now >= this._fourHourDeadlineMs) {
        if (typeof this._autoDisconnectHandler === 'function') {
          this._autoDisconnectHandler('four_hour_timeout', '连续语音超 4 小时未确认继续，已自动断开语音保护免费额度。');
        }
        return;
      }
    }

    // 3. 长时间大厅挂机无操作提示（对局进行中绝不打扰，游戏全屏开黑时在比赛态也不会误触发）
    if (!inMatch && !document.hidden && (now - this._lastUserInteractMs) >= IDLE_CHECK_MS && !this._idleWarned) {
      this._idleWarned = true;
      voiceBus.emit('usage:waste-warning', {
        type: 'long_idle',
        message: '你已在大厅保持语音连接较长时间，若内战已结束请记得退出语音以节省本月免费分钟数。',
        canConfirmContinue: true
      });
    }
  }

  _checkQuotaThresholds(summary) {
    if (summary.alertLevel === 'hard_stop') {
      voiceBus.emit('usage:quota-alert', {
        level: 'hard_stop',
        message: `本月免费语音预计用量已达 ${summary.projectedUsedMinutes}/${summary.monthlyFreeMinutes} 分钟（${summary.projectedPercent}% ≥ ${summary.hardStopThreshold}% 保护线），已停止语音连接，实际费用以服务商账单为准。`
      });
      if (this._activeSession && typeof this._autoDisconnectHandler === 'function') {
        this._autoDisconnectHandler('quota_hard_stop', '免费语音额度即将耗尽（已达 95% 安全硬停线），已自动退出语音频道并禁止自动重连。');
      }
    } else if (summary.alertLevel === 'critical') {
      voiceBus.emit('usage:quota-alert', {
        level: 'critical',
        message: `额度严重预警：本月免费语音已使用 ${summary.usedPercent}%，预计剩余 ${summary.estimatedRemainingMinutes} 分钟（约可供 10 人开黑 ${summary.tenPlayerDurationText}）。`
      });
    } else if (summary.alertLevel === 'warning') {
      voiceBus.emit('usage:quota-alert', {
        level: 'warning',
        message: `额度提醒：本月语音免费额度剩余不足 20%（预计剩余 ${summary.estimatedRemainingMinutes} 分钟）。`
      });
    }
  }

  // ===== 隔离费用沙盒测试工具（供管理员/第四阶段测试验证 80% / 90% / 95% 硬停，不消耗任何真实分钟数）=====
  enableSandboxSimulation({ monthlyFreeMinutes = 100, usedMinutes = 82, reservedMinutes = 0, onlineUsers = 10, activeRooms = 1 } = {}) {
    this._sandboxOverride = {
      config: {
        ...this._config,
        monthlyFreeMinutes
      },
      usedMinutes,
      reservedMinutes,
      todayMinutes: usedMinutes,
      onlineUsers,
      activeRooms,
      dailyRecords: [
        { day: new Date().toISOString().slice(0, 10), estimated_minutes: usedMinutes, peak_concurrent_users: onlineUsers, is_sandbox: true }
      ]
    };
    const summary = this.getSummary();
    voiceBus.emit('usage:updated', summary);
    this._checkQuotaThresholds(summary);
    return summary;
  }

  disableSandboxSimulation() {
    this._sandboxOverride = null;
    const summary = this.getSummary();
    voiceBus.emit('usage:updated', summary);
    return summary;
  }
}

export const voiceUsage = new VoiceUsageTracker();
