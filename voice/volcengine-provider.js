// ==========================================================================
// 无畏契约内战房 V5.0 · 火山引擎官方 RTC Web SDK (v4.69.8) 纯音频适配器
// 严格核实自 @volcengine/rtc@4.69.8 官方 index.d.ts：
// 1. 按需懒加载 ./vendor/volcengine-rtc-4.69.8.esm.min.js，未用语音时零加载，加载失败不白屏；
// 2. 纯音频通信：强制 video:false、isAutoSubscribeVideo:false，严禁摄像头/屏幕共享/录制/字幕/转推；
// 3. 绝不在控制台或日志打印 Token / AppKey 等敏感信息；
// 4. 真实 RTT / 丢包率 / 上下行网络质量采集，拿不到时返回 null 显示“暂不可用”，绝不伪造。
// ==========================================================================

import { BaseVoiceProvider } from './voice-provider.js';
import { classifyMediaError } from './voice-permissions.js';

let _sdkModulePromise = null;

async function loadVolcengineSdk() {
  if (!_sdkModulePromise) {
    _sdkModulePromise = import('./vendor/volcengine-rtc-4.69.8.esm.min.js').catch((err) => {
      _sdkModulePromise = null;
      throw new Error('火山引擎 RTC SDK 模块按需加载失败：' + ((err && err.message) || '网络异常'));
    });
  }
  return _sdkModulePromise;
}

export class VolcengineVoiceProvider extends BaseVoiceProvider {
  constructor() {
    super();
    this.providerName = 'volcengine';
    this.isMock = false;

    this._sdk = null;       // 模块整体命名空间
    this._VERTC = null;     // 默认导出 VERTC 实例
    this._engine = null;    // IRTCEngine 单例
    this._appId = null;

    this._currentRtcRoomId = null;
    this._currentUserId = null;
    this._joined = false;
    this._capturing = false;
    this._publishing = false;

    this._micMuted = true;
    this._transmitMuted = false; // 用于 VAD / PTT 瞬时门控，避免频繁重协商 SDP 吞字头
    this._deafened = false;
    this._serverBannedAudio = false;

    this._inputVolume = 100;
    this._masterVolume = 100;
    this._selectedMicId = '';
    this._selectedSpeakerId = '';
    this._audioProfile = 'standard';
    this._audioProcessing = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    };

    this._userVolumes = new Map(); // userId -> 0~200
    this._localMutes = new Set();  // userId
    this._remoteUsers = new Set(); // 当前同频道远端 userId

    this._netStats = {
      uplink: 0,
      downlink: 0,
      rtt: null,
      lossRate: null,
      sendKBitrate: null,
      recvKBitrate: null,
      reconnectCount: 0
    };

    this._isMicTesting = false;
  }

  async initialize(options = {}) {
    const sdk = await loadVolcengineSdk();
    const VERTC = sdk.default || sdk;
    this._sdk = sdk;
    this._VERTC = VERTC;

    const supported = await VERTC.isSupported();
    if (!supported) {
      throw new Error('当前浏览器内核不支持 WebRTC 实时语音，请使用最新版 Chrome、Edge 或 Safari 浏览器。');
    }

    // 严控 SDK 控制台日志等级，杜绝调试信息泄露内部状态
    if (typeof VERTC.setLogConfig === 'function') {
      try {
        VERTC.setLogConfig({ logLevel: 'error' });
      } catch (e) {}
    }

    if (options.microphoneId !== undefined) this._selectedMicId = String(options.microphoneId || '');
    if (options.speakerId !== undefined) this._selectedSpeakerId = String(options.speakerId || '');
    if (options.inputVolume !== undefined) this._inputVolume = Number(options.inputVolume) || 100;
    if (options.masterOutputVolume !== undefined) this._masterVolume = Number(options.masterOutputVolume) ?? 100;
    if (options.audioProfile) this._audioProfile = options.audioProfile;
    if (options.audioProcessing) {
      this._audioProcessing = {
        echoCancellation: options.audioProcessing.echoCancellation !== false,
        noiseSuppression: options.audioProcessing.noiseSuppression !== false,
        autoGainControl: options.audioProcessing.autoProcessing !== false && options.audioProcessing.autoGainControl !== false
      };
    }

    if (options.appId) {
      this._ensureEngine(String(options.appId));
    }

    return {
      ok: true,
      isMock: false,
      sdkVersion: typeof VERTC.getSdkVersion === 'function' ? VERTC.getSdkVersion() : '4.69.8'
    };
  }

  _ensureEngine(appId) {
    if (!appId) throw new Error('缺少火山引擎 RTC AppId');
    if (this._engine && this._appId === appId) {
      return this._engine;
    }
    if (this._engine) {
      this._destroyEngineSafe();
    }
    this._appId = appId;
    const autoPlayPolicy = this._sdk.RTCAutoPlayPolicy ? this._sdk.RTCAutoPlayPolicy.AUTO_PLAY : 0;
    this._engine = this._VERTC.createEngine(appId, { autoPlayPolicy });
    this._bindEngineEvents(this._engine);
    return this._engine;
  }

  _destroyEngineSafe() {
    if (!this._engine) return;
    const eng = this._engine;
    this._engine = null;
    this._appId = null;
    this._joined = false;
    this._capturing = false;
    this._publishing = false;
    try {
      eng.removeAllListeners && eng.removeAllListeners();
    } catch (e) {}
    try {
      this._VERTC.destroyEngine(eng);
    } catch (e) {}
  }

  _bindEngineEvents(engine) {
    const E = this._VERTC.events || {};
    const StreamIndex = this._sdk.StreamIndex || { STREAM_INDEX_MAIN: 0 };
    const ConnectionState = this._sdk.ConnectionState || {};

    // 1. 连接状态与断线重连计数
    engine.on(E.onConnectionStateChanged || 'onConnectionStateChanged', (ev) => {
      const st = ev && ev.state;
      if (st === ConnectionState.CONNECTION_STATE_RECONNECTING || st === 4) {
        this._netStats.reconnectCount += 1;
        this._emit('onConnectionStateChanged', { state: 'reconnecting', reconnectCount: this._netStats.reconnectCount });
      } else if (st === ConnectionState.CONNECTION_STATE_RECONNECTED || st === 5) {
        this._emit('onConnectionStateChanged', { state: 'connected', reconnected: true, reconnectCount: this._netStats.reconnectCount });
      } else if (st === ConnectionState.CONNECTION_STATE_CONNECTED || st === 3) {
        this._emit('onConnectionStateChanged', { state: 'connected', reconnectCount: this._netStats.reconnectCount });
      } else if (st === ConnectionState.CONNECTION_STATE_CONNECTING || st === 2) {
        this._emit('onConnectionStateChanged', { state: 'connecting' });
      } else if (st === ConnectionState.CONNECTION_STATE_LOST || st === 6) {
        this._emit('onConnectionStateChanged', { state: 'reconnecting', lostOver10s: true, reconnectCount: this._netStats.reconnectCount });
      } else if (st === ConnectionState.CONNECTION_STATE_DISCONNECTED || st === 1) {
        if (!this._joined) {
          this._emit('onConnectionStateChanged', { state: 'disconnected' });
        }
      }
    });

    // 2. 远端用户进退房与音频流订阅音量同步
    engine.on(E.onUserJoined || 'onUserJoined', (ev) => {
      const uid = ev && ev.userInfo ? ev.userInfo.userId : (ev && ev.userId);
      if (!uid) return;
      this._remoteUsers.add(String(uid));
      this._applyEffectiveVolumeForUser(String(uid));
      this._emit('onUserJoined', { userId: String(uid) });
    });

    engine.on(E.onUserLeave || 'onUserLeave', (ev) => {
      const uid = ev && ev.userInfo ? ev.userInfo.userId : (ev && ev.userId);
      if (!uid) return;
      this._remoteUsers.delete(String(uid));
      this._emit('onUserLeave', { userId: String(uid), reason: ev && ev.reason });
    });

    engine.on(E.onUserPublishStream || 'onUserPublishStream', (ev) => {
      if (!ev || !ev.userId) return;
      const uid = String(ev.userId);
      this._remoteUsers.add(uid);
      this._applyEffectiveVolumeForUser(uid);
      this._emit('onUserPublishAudio', { userId: uid });
    });

    engine.on(E.onUserUnpublishStream || 'onUserUnpublishStream', (ev) => {
      if (!ev || !ev.userId) return;
      this._emit('onUserUnpublishAudio', { userId: String(ev.userId), reason: ev.reason });
    });

    // 3. 真实本地与远端音频音量回调（不写数据库）
    engine.on(E.onLocalAudioPropertiesReport || 'onLocalAudioPropertiesReport', (list) => {
      if (!Array.isArray(list) || !list.length) return;
      const mainInfo = list.find((item) => !item.streamIndex || item.streamIndex === StreamIndex.STREAM_INDEX_MAIN) || list[0];
      const rawLinear = (mainInfo && mainInfo.audioPropertiesInfo) ? (mainInfo.audioPropertiesInfo.linearVolume || 0) : 0;
      const effectiveLinear = (this._micMuted || this._serverBannedAudio) ? 0 : rawLinear;
      this._emit('onLocalVolume', {
        userId: this._currentUserId,
        rawLinearVolume: rawLinear, // 供 VAD 语音激活检测原始麦克风电平
        linearVolume: this._transmitMuted ? 0 : effectiveLinear,
        normalized: Math.min(100, Math.round((rawLinear / 255) * 100))
      });
    });

    engine.on(E.onRemoteAudioPropertiesReport || 'onRemoteAudioPropertiesReport', (list) => {
      if (!Array.isArray(list)) return;
      const reports = [];
      list.forEach((item) => {
        const uid = item && item.streamKey && item.streamKey.userId;
        if (!uid) return;
        const linear = (item.audioPropertiesInfo && item.audioPropertiesInfo.linearVolume) || 0;
        const mutedForMe = this._deafened || this._localMutes.has(String(uid)) || (this._getEffectiveVolume(String(uid)) === 0);
        const effLinear = mutedForMe ? 0 : linear;
        reports.push({
          userId: String(uid),
          linearVolume: effLinear,
          normalized: Math.min(100, Math.round((effLinear / 255) * 100))
        });
      });
      this._emit('onRemoteVolume', reports);
    });

    // 4. 真实网络质量与音频流统计（RTT 与丢包率）
    engine.on(E.onNetworkQuality || 'onNetworkQuality', (uplink, downlink) => {
      this._netStats.uplink = Number(uplink) || 0;
      this._netStats.downlink = Number(downlink) || 0;
      this._emit('onNetworkQuality', this.getNetworkQuality());
    });

    engine.on(E.onLocalStreamStats || 'onLocalStreamStats', (stats) => {
      if (stats && stats.audioStats) {
        const a = stats.audioStats;
        if (typeof a.rtt === 'number' && a.rtt >= 0) this._netStats.rtt = Math.round(a.rtt);
        if (typeof a.audioLossRate === 'number' && a.audioLossRate >= 0) {
          this._netStats.lossRate = Number((a.audioLossRate * 100).toFixed(1));
        }
        if (typeof a.sendKBitrate === 'number') {
          this._netStats.sendKBitrate = Number(a.sendKBitrate.toFixed(1));
        }
        this._emit('onNetworkQuality', this.getNetworkQuality());
      }
    });

    engine.on(E.onRemoteStreamStats || 'onRemoteStreamStats', (stats) => {
      if (stats && stats.audioStats) {
        const a = stats.audioStats;
        if ((this._netStats.rtt === null || this._netStats.rtt === 0) && typeof a.rtt === 'number' && a.rtt > 0) {
          this._netStats.rtt = Math.round(a.rtt);
        }
        if (this._netStats.lossRate === null && typeof a.audioLossRate === 'number' && a.audioLossRate >= 0) {
          this._netStats.lossRate = Number((a.audioLossRate * 100).toFixed(1));
        }
        if (typeof a.receivedKBitrate === 'number') {
          this._netStats.recvKBitrate = Number(a.receivedKBitrate.toFixed(1));
        }
        this._emit('onNetworkQuality', this.getNetworkQuality());
      }
    });

    // 5. 自动播放策略拦截（Safari / iOS / 移动端未点击页面时）
    engine.on(E.onAutoplayFailed || 'onAutoplayFailed', (ev) => {
      this._emit('onAutoplayFailed', {
        userId: ev && ev.userId,
        kind: (ev && ev.kind) || 'audio'
      });
    });

    // 6. 设备拔插与蓝牙耳机切换恢复（对应第十七节 #4, #5）
    engine.on(E.onAudioDeviceStateChanged || 'onAudioDeviceStateChanged', async (ev) => {
      this._emit('onDeviceChanged', ev);
      if (ev && ev.deviceState === 'inactive' && this._capturing) {
        // 当前采集设备被拔出时，自动回退到可用默认麦克风
        try {
          const devs = await this.enumerateDevices();
          if (devs.microphones.length > 0) {
            const fallbackId = devs.microphones[0].deviceId;
            await this.selectMicrophone(fallbackId);
            this._emit('onDeviceRecovered', { type: 'microphone', label: devs.microphones[0].label });
          }
        } catch (e) {}
      }
    });

    engine.on(E.onTrackEnded || 'onTrackEnded', async (ev) => {
      if (ev && ev.kind === 'audio' && !ev.isScreen && this._joined && !this._micMuted) {
        // 蓝牙耳机断连或物理拔出导致音轨结束，自动尝试重新采集可用麦克风
        this._capturing = false;
        try {
          await this._startCaptureSafe('');
        } catch (e) {}
      }
    });

    // 7. Token 即将过期与权限过期续期事件（对应第十七节 #9, #10）
    const requestTokenRenew = (reason) => {
      this._emit('onTokenWillExpire', { reason, rtcRoomId: this._currentRtcRoomId });
    };
    engine.on(E.onTokenWillExpire || 'onTokenWillExpire', () => requestTokenRenew('token_will_expire'));
    engine.on(E.onTokenPublishPrivilegeWillExpire || 'onTokenPublishPrivilegeWillExpire', () => requestTokenRenew('publish_will_expire'));
    engine.on(E.onTokenSubscribePrivilegeWillExpire || 'onTokenSubscribePrivilegeWillExpire', () => requestTokenRenew('subscribe_will_expire'));

    // 8. 服务端 OpenAPI BanUserStream 音频封禁/解禁事件
    engine.on(E.onAudioStreamBanned || 'onAudioStreamBanned', (ev) => {
      if (!ev) return;
      if (String(ev.uid) === String(this._currentUserId)) {
        this._serverBannedAudio = !!ev.banned;
      }
      this._emit('onAudioStreamBanned', { userId: String(ev.uid), banned: !!ev.banned });
    });

    // 9. 不可逆致命错误（异地同号顶出、服务端踢人、房间解散、Token过期、重连彻底失败）
    engine.on(E.onError || 'onError', (ev) => {
      const code = ev && ev.errorCode;
      this._emit('onFatalError', {
        errorCode: code || 'UNKNOWN_RTC_ERROR',
        forbiddenTime: ev && ev.forbiddenTime
      });
    });
  }

  _getEffectiveVolume(targetUserId) {
    if (this._deafened) return 0;
    if (this._localMutes.has(targetUserId)) return 0;
    const uVol = this._userVolumes.has(targetUserId) ? this._userVolumes.get(targetUserId) : 100;
    return Math.max(0, Math.min(200, Math.round((uVol * this._masterVolume) / 100)));
  }

  _applyEffectiveVolumeForUser(targetUserId) {
    if (!this._engine || !targetUserId) return;
    const StreamIndex = this._sdk.StreamIndex || { STREAM_INDEX_MAIN: 0 };
    const vol = this._getEffectiveVolume(targetUserId);
    try {
      this._engine.setPlaybackVolume(String(targetUserId), StreamIndex.STREAM_INDEX_MAIN, vol);
    } catch (e) {}
  }

  _applyAllRemoteVolumes() {
    this._remoteUsers.forEach((uid) => this._applyEffectiveVolumeForUser(uid));
  }

  async _configureAudioBeforeCapture(engine) {
    const AudioProfileType = this._sdk.AudioProfileType || { standard: 2, fluent: 1 };
    const profileEnum = this._audioProfile === 'fluent' ? AudioProfileType.fluent : AudioProfileType.standard;
    try {
      await engine.setAudioProfile(profileEnum);
    } catch (e) {}

    try {
      await engine.setAudioCaptureConfig({
        echoCancellation: this._audioProcessing.echoCancellation !== false,
        noiseSuppression: this._audioProcessing.noiseSuppression !== false,
        autoGainControl: this._audioProcessing.autoGainControl !== false
      });
    } catch (e) {}
  }

  async _startCaptureSafe(preferredDeviceId) {
    if (!this._engine) return { acquired: false };
    const StreamIndex = this._sdk.StreamIndex || { STREAM_INDEX_MAIN: 0 };
    try {
      if (preferredDeviceId) {
        try {
          await this._engine.startAudioCapture(preferredDeviceId);
        } catch (firstErr) {
          // 指定设备失效（如拔出旧耳机）时，自动回退默认麦克风
          await this._engine.startAudioCapture();
        }
      } else {
        await this._engine.startAudioCapture();
      }
      this._capturing = true;
      this._engine.setCaptureVolume(StreamIndex.STREAM_INDEX_MAIN, this._inputVolume);
      this._syncLocalTrackEnabled();
      return { acquired: true, errorInfo: null };
    } catch (err) {
      this._capturing = false;
      const info = classifyMediaError(err);
      this._emit('onMicError', info);
      return { acquired: false, errorInfo: info };
    }
  }

  _syncLocalTrackEnabled() {
    if (!this._engine || !this._capturing) return;
    const StreamIndex = this._sdk.StreamIndex || { STREAM_INDEX_MAIN: 0 };
    try {
      const track = this._engine.getLocalStreamTrack(StreamIndex.STREAM_INDEX_MAIN, 'audio');
      if (track) {
        track.enabled = !(this._micMuted || this._transmitMuted || this._serverBannedAudio);
      }
    } catch (e) {}
  }

  async joinChannel(params) {
    const {
      appId,
      token,
      rtcRoomId,
      userId,
      initialMicMuted = false,
      deafened = false,
      canPublish = true,
      audioProcessing,
      audioProfile,
      userVolumes,
      locallyMutedUsers,
      masterOutputVolume,
      inputVolume,
      microphoneId,
      speakerId
    } = params;

    if (!appId || !token || !rtcRoomId || !userId) {
      throw new Error('缺少必要的火山引擎语音进房授权参数');
    }

    if (audioProcessing) this._audioProcessing = { ...this._audioProcessing, ...audioProcessing };
    if (audioProfile) this._audioProfile = audioProfile;
    if (masterOutputVolume !== undefined) this._masterVolume = Number(masterOutputVolume) ?? 100;
    if (inputVolume !== undefined) this._inputVolume = Number(inputVolume) ?? 100;
    if (microphoneId !== undefined) this._selectedMicId = String(microphoneId || '');
    if (speakerId !== undefined) this._selectedSpeakerId = String(speakerId || '');

    if (userVolumes && typeof userVolumes === 'object') {
      Object.keys(userVolumes).forEach((uid) => this._userVolumes.set(uid, Number(userVolumes[uid])));
    }
    if (locallyMutedUsers && typeof locallyMutedUsers === 'object') {
      this._localMutes.clear();
      Object.keys(locallyMutedUsers).forEach((uid) => {
        if (locallyMutedUsers[uid]) this._localMutes.add(uid);
      });
    }

    await this.initialize({ appId });
    const engine = this._ensureEngine(String(appId));
    const MediaType = this._sdk.MediaType || { AUDIO: 1 };

    // 确保不会残留任何旧房间连接
    if (this._joined) {
      try { await engine.leaveRoom(); } catch (e) {}
      this._joined = false;
      this._publishing = false;
      this._remoteUsers.clear();
    }

    this._currentRtcRoomId = String(rtcRoomId);
    this._currentUserId = String(userId);
    this._micMuted = !!initialMicMuted || !canPublish;
    this._deafened = !!deafened;
    this._serverBannedAudio = !canPublish;
    this._netStats.rtt = null;
    this._netStats.lossRate = null;

    this._emit('onConnectionStateChanged', { state: 'connecting' });

    // 1. 采集前设置标准游戏音质档位与免费原生 3A 处理
    await this._configureAudioBeforeCapture(engine);

    // 2. 启用音频音量属性周期上报（180ms 间隔，切入无畏契约后台保持启用）
    engine.enableAudioPropertiesReport({
      interval: 180,
      enableInBackground: true
    });

    // 3. 若浏览器支持且用户曾保存扬声器，尝试预设输出设备
    if (this._selectedSpeakerId && typeof engine.setAudioPlaybackDevice === 'function') {
      try {
        await engine.setAudioPlaybackDevice(this._selectedSpeakerId);
      } catch (e) {}
    }

    // 4. 开启麦克风内部采集（若用户无麦克风或拒绝授权，优雅降级为“只听模式”进房，绝不阻断听队友报点！）
    let micRes = { acquired: this._capturing, errorInfo: null };
    if (!this._capturing) {
      micRes = await this._startCaptureSafe(this._selectedMicId);
    }

    // 5. 纯音频模式进房：强制禁止自动订阅视频、禁止自动盲推流
    await engine.joinRoom(
      String(token),
      this._currentRtcRoomId,
      { userId: this._currentUserId },
      {
        isAutoPublish: false,
        isAutoSubscribeAudio: true,
        isAutoSubscribeVideo: false
      }
    );
    this._joined = true;

    // 6. 恢复耳机静音状态
    if (this._deafened) {
      try { await engine.pauseAllSubscribedStream(MediaType.AUDIO); } catch (e) {}
    }

    // 7. 仅当麦克风已获取、未被房主禁言、且用户未闭麦时，发布纯音频流
    if (micRes.acquired && canPublish && !this._micMuted) {
      await engine.publishStream(MediaType.AUDIO);
      this._publishing = true;
      this._syncLocalTrackEnabled();
    } else {
      this._publishing = false;
      this._syncLocalTrackEnabled();
    }

    this._emit('onConnectionStateChanged', { state: 'connected' });
    return {
      ok: true,
      isMock: false,
      rtcRoomId: this._currentRtcRoomId,
      micAcquired: micRes.acquired,
      micError: micRes.errorInfo
    };
  }

  async leaveChannel() {
    if (!this._engine) return;
    const MediaType = this._sdk.MediaType || { AUDIO: 1 };

    if (this._publishing) {
      try { await this._engine.unpublishStream(MediaType.AUDIO); } catch (e) {}
      this._publishing = false;
    }
    if (this._capturing) {
      try { await this._engine.stopAudioCapture(); } catch (e) {}
      this._capturing = false;
    }
    if (this._joined) {
      try { await this._engine.leaveRoom(); } catch (e) {}
      this._joined = false;
    }

    this._remoteUsers.clear();
    this._currentRtcRoomId = null;
    this._netStats.rtt = null;
    this._netStats.lossRate = null;
    this._emit('onConnectionStateChanged', { state: 'disconnected' });
  }

  // 第四节：零串音六步安全频道切换（暂停发流与收听 -> 退旧频道 -> 进新频道 -> 恢复个人设置，失败绝不留旧频道）
  async switchChannel(params) {
    if (!this._engine) {
      return await this.joinChannel(params);
    }
    const MediaType = this._sdk.MediaType || { AUDIO: 1 };
    const keepCapturer = this._capturing;

    this._emit('onConnectionStateChanged', { state: 'switching' });

    // 步骤 1：暂停当前发布与播放
    if (this._publishing) {
      try { await this._engine.unpublishStream(MediaType.AUDIO); } catch (e) {}
      this._publishing = false;
    }
    try { await this._engine.pauseAllSubscribedStream(MediaType.AUDIO); } catch (e) {}

    // 步骤 2：退出旧 RTC 频道（此步完成后已物理脱离旧频道，即便后续报错也绝不会留在旧频道串音！）
    if (this._joined) {
      try { await this._engine.leaveRoom(); } catch (e) {}
      this._joined = false;
    }
    this._remoteUsers.clear();
    this._currentRtcRoomId = null;

    // 步骤 3 & 4 & 5 & 6：使用新频道 Token 加入目标 RTC 频道并恢复个人语音设置
    try {
      const canPublish = params.canPublish !== false;
      const targetMicMuted = params.initialMicMuted !== undefined ? !!params.initialMicMuted : this._micMuted;
      const targetDeafened = params.deafened !== undefined ? !!params.deafened : this._deafened;

      this._currentRtcRoomId = String(params.rtcRoomId);
      this._currentUserId = String(params.userId || this._currentUserId);
      this._micMuted = targetMicMuted || !canPublish;
      this._deafened = targetDeafened;
      this._serverBannedAudio = !canPublish;

      if (!keepCapturer) {
        await this._startCaptureSafe(this._selectedMicId);
      }

      await this._engine.joinRoom(
        String(params.token),
        this._currentRtcRoomId,
        { userId: this._currentUserId },
        {
          isAutoPublish: false,
          isAutoSubscribeAudio: true,
          isAutoSubscribeVideo: false
        }
      );
      this._joined = true;

      if (this._deafened) {
        try { await this._engine.pauseAllSubscribedStream(MediaType.AUDIO); } catch (e) {}
      } else {
        try { await this._engine.resumeAllSubscribedStream(MediaType.AUDIO); } catch (e) {}
      }

      if (this._capturing && canPublish && !this._micMuted) {
        await this._engine.publishStream(MediaType.AUDIO);
        this._publishing = true;
      }
      this._syncLocalTrackEnabled();
      this._applyAllRemoteVolumes();

      this._emit('onConnectionStateChanged', { state: 'connected' });
      return {
        ok: true,
        isMock: false,
        rtcRoomId: this._currentRtcRoomId,
        micAcquired: this._capturing
      };
    } catch (err) {
      // 切换失败安全兜底：确保退出连接并释放麦克风或静音，绝不残留在错误频道
      try { await this.leaveChannel(); } catch (e) {}
      this._emit('onConnectionStateChanged', { state: 'error', error: err });
      throw err;
    }
  }

  async muteMicrophone(muted, options = {}) {
    // options.gateOnly = true 用于 VAD 语音激活与 PTT 按键说话松开时的毫秒级门控
    if (options.gateOnly) {
      this._transmitMuted = !!muted;
      this._syncLocalTrackEnabled();
      return;
    }

    this._micMuted = !!muted;
    this._transmitMuted = false;
    if (!this._engine) return;
    const MediaType = this._sdk.MediaType || { AUDIO: 1 };

    if (this._micMuted) {
      this._syncLocalTrackEnabled();
      if (this._joined && this._publishing) {
        try { await this._engine.unpublishStream(MediaType.AUDIO); } catch (e) {}
        this._publishing = false;
      }
    } else {
      if (this._serverBannedAudio) {
        throw new Error('当前处于房主禁言或静默状态，暂时无法开启麦克风');
      }
      if (!this._capturing) {
        const res = await this._startCaptureSafe(this._selectedMicId);
        if (!res.acquired) {
          this._micMuted = true;
          throw new Error((res.errorInfo && res.errorInfo.userMessage) || '麦克风不可用');
        }
      }
      this._syncLocalTrackEnabled();
      if (this._joined && !this._publishing) {
        await this._engine.publishStream(MediaType.AUDIO);
        this._publishing = true;
      }
    }
  }

  async mutePlayback(deafened) {
    this._deafened = !!deafened;
    if (!this._engine || !this._joined) return;
    const MediaType = this._sdk.MediaType || { AUDIO: 1 };
    if (this._deafened) {
      try { await this._engine.pauseAllSubscribedStream(MediaType.AUDIO); } catch (e) {}
    } else {
      try { await this._engine.resumeAllSubscribedStream(MediaType.AUDIO); } catch (e) {}
    }
    this._applyAllRemoteVolumes();
  }

  async setMasterOutputVolume(volume) {
    this._masterVolume = Math.max(0, Math.min(100, Number(volume) ?? 100));
    this._applyAllRemoteVolumes();
  }

  async setUserVolume(userId, volume) {
    const uid = String(userId || '');
    if (!uid) return;
    this._userVolumes.set(uid, Math.max(0, Math.min(200, Number(volume) ?? 100)));
    this._applyEffectiveVolumeForUser(uid);
  }

  async muteUserLocally(userId, muted) {
    const uid = String(userId || '');
    if (!uid) return;
    if (muted) this._localMutes.add(uid);
    else this._localMutes.delete(uid);
    this._applyEffectiveVolumeForUser(uid);
  }

  async setInputVolume(volume) {
    this._inputVolume = Math.max(0, Math.min(200, Number(volume) ?? 100));
    if (this._engine && this._capturing) {
      const StreamIndex = this._sdk.StreamIndex || { STREAM_INDEX_MAIN: 0 };
      this._engine.setCaptureVolume(StreamIndex.STREAM_INDEX_MAIN, this._inputVolume);
    }
  }

  async selectMicrophone(deviceId) {
    this._selectedMicId = String(deviceId || '');
    if (this._engine) {
      await this._engine.setAudioCaptureDevice(this._selectedMicId);
    }
  }

  async selectSpeaker(deviceId) {
    this._selectedSpeakerId = String(deviceId || '');
    if (!this._engine || typeof this._engine.setAudioPlaybackDevice !== 'function') {
      const err = new Error('当前浏览器不支持网页内切换扬声器，请在操作系统声音设置中切换');
      err.code = 'NOT_SUPPORTED';
      throw err;
    }
    await this._engine.setAudioPlaybackDevice(this._selectedSpeakerId);
  }

  async updateAudioProcessing(config) {
    this._audioProcessing = {
      echoCancellation: config.echoCancellation !== false,
      noiseSuppression: config.noiseSuppression !== false,
      autoGainControl: config.autoGainControl !== false
    };
    if (!this._engine) return;
    const StreamIndex = this._sdk.StreamIndex || { STREAM_INDEX_MAIN: 0 };
    const track = this._capturing ? this._engine.getLocalStreamTrack(StreamIndex.STREAM_INDEX_MAIN, 'audio') : null;
    if (track && typeof track.applyConstraints === 'function') {
      try {
        await track.applyConstraints(this._audioProcessing);
      } catch (e) {}
    } else {
      try {
        await this._engine.setAudioCaptureConfig(this._audioProcessing);
      } catch (e) {}
    }
  }

  async updateToken(token) {
    if (!this._engine || !this._joined || !token) return;
    await this._engine.updateToken(String(token));
  }

  async resumeAutoplay() {
    if (!this._engine) return;
    const MediaType = this._sdk.MediaType || { AUDIO: 1 };
    try {
      await this._engine.play(undefined, MediaType.AUDIO);
    } catch (e) {}
    for (const uid of this._remoteUsers) {
      try {
        await this._engine.play(uid, MediaType.AUDIO);
      } catch (e) {}
    }
  }

  async enumerateDevices() {
    if (!this._VERTC) {
      await this.initialize({});
    }
    const [mics, spks] = await Promise.all([
      this._VERTC.enumerateAudioCaptureDevices().catch(() => []),
      this._VERTC.enumerateAudioPlaybackDevices().catch(() => [])
    ]);
    const speakerSwitchSupported = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
    return {
      microphones: (mics || []).map((d, i) => ({
        deviceId: d.deviceId,
        label: d.label || `麦克风设备 ${i + 1}`
      })),
      speakers: (spks || []).map((d, i) => ({
        deviceId: d.deviceId,
        label: d.label || `扬声器/耳机 ${i + 1}`
      })),
      speakerSwitchSupported
    };
  }

  async startMicTest() {
    if (!this._VERTC) await this.initialize({});
    if (this._joined && this._engine) {
      // 已在房间中时，开启 SDK 原生耳返测试，不打断当前房间连接
      const StreamIndex = this._sdk.StreamIndex || { STREAM_INDEX_MAIN: 0 };
      const EarMonitorPosition = this._sdk.EarMonitorPosition || { AFTER_PROCESS: 2, NONE: 0 };
      if (!this._capturing) {
        const res = await this._startCaptureSafe(this._selectedMicId);
        if (!res.acquired) throw new Error('麦克风不可用，无法进行测试');
      }
      await this._engine.setEarMonitorMode(StreamIndex.STREAM_INDEX_MAIN, EarMonitorPosition.AFTER_PROCESS);
      this._engine.setEarMonitorVolume(StreamIndex.STREAM_INDEX_MAIN, 90);
      this._isMicTesting = true;
      return;
    }
    if (this._engine && typeof this._engine.startAudioDeviceRecordTest === 'function') {
      this._engine.enableAudioPropertiesReport({ interval: 180 });
      await this._engine.startAudioDeviceRecordTest(200);
      this._isMicTesting = true;
    }
  }

  async stopMicTest() {
    if (!this._engine || !this._isMicTesting) return;
    this._isMicTesting = false;
    const StreamIndex = this._sdk.StreamIndex || { STREAM_INDEX_MAIN: 0 };
    const EarMonitorPosition = this._sdk.EarMonitorPosition || { NONE: 0 };
    if (this._joined) {
      try {
        await this._engine.setEarMonitorMode(StreamIndex.STREAM_INDEX_MAIN, EarMonitorPosition.NONE);
      } catch (e) {}
    } else if (typeof this._engine.stopAudioDevicePlayTest === 'function') {
      try { this._engine.stopAudioDevicePlayTest(); } catch (e) {}
    }
  }

  getNetworkQuality() {
    return {
      uplink: this._netStats.uplink,
      downlink: this._netStats.downlink,
      rtt: this._netStats.rtt,
      lossRate: this._netStats.lossRate,
      sendKBitrate: this._netStats.sendKBitrate,
      recvKBitrate: this._netStats.recvKBitrate,
      reconnectCount: this._netStats.reconnectCount,
      isMock: false
    };
  }

  async reconnect(params) {
    this._netStats.reconnectCount += 1;
    return await this.switchChannel(params);
  }

  async destroy() {
    await this.stopMicTest();
    await this.leaveChannel();
    this._destroyEngineSafe();
  }
}
