// ==========================================================================
// 无畏契约内战房 V5.0 · 统一抽象语音服务接口 + 独立模拟语音适配器 (MockVoiceProvider)
// 架构目标：
// 1. 业务层只面向 BaseVoiceProvider 编程，彻底解耦底层厂商（当前火山引擎 RTC，未来可无缝替换 LiveKit / TRTC / 原生 WebRTC）；
// 2. MockVoiceProvider 明确标记 isMock = true（界面强制展示“模拟模式”），绝不冒充真实远端语音；
// 3. MockVoiceProvider 支持本地 Web Audio 真实麦克风电平测试 + BroadcastChannel 跨标签页频道隔离仿真。
// ==========================================================================

import { classifyMediaError } from './voice-permissions.js';

export class BaseVoiceProvider {
  constructor() {
    this.providerName = 'base';
    this.isMock = false;
    this._callbacks = {};
  }

  setCallbacks(callbacks) {
    this._callbacks = callbacks || {};
  }

  _emit(name, payload) {
    const fn = this._callbacks && this._callbacks[name];
    if (typeof fn === 'function') {
      try {
        fn(payload);
      } catch (err) {
        console.error(`[VoiceProvider:${this.providerName}] callback error (${name}):`, err);
      }
    }
  }

  // 13 个标准统一抽象接口（对应第十八节规范）
  async initialize(_options) { throw new Error('Not implemented: initialize'); }
  async joinChannel(_params) { throw new Error('Not implemented: joinChannel'); }
  async leaveChannel() { throw new Error('Not implemented: leaveChannel'); }
  async switchChannel(_params) { throw new Error('Not implemented: switchChannel'); }
  async muteMicrophone(_muted) { throw new Error('Not implemented: muteMicrophone'); }
  async mutePlayback(_deafened) { throw new Error('Not implemented: mutePlayback'); }
  async setUserVolume(_userId, _volume) { throw new Error('Not implemented: setUserVolume'); }
  async muteUserLocally(_userId, _muted) { throw new Error('Not implemented: muteUserLocally'); }
  async selectMicrophone(_deviceId) { throw new Error('Not implemented: selectMicrophone'); }
  async selectSpeaker(_deviceId) { throw new Error('Not implemented: selectSpeaker'); }
  getNetworkQuality() { return { uplink: 0, downlink: 0, rtt: null, lossRate: null }; }
  async reconnect(_params) { throw new Error('Not implemented: reconnect'); }
  async destroy() {}

  // 扩展通用辅助能力（设备枚举、采集音量、3A 更新、Token 续期、本地麦克风回路测试）
  async enumerateDevices() { return { microphones: [], speakers: [], speakerSwitchSupported: false }; }
  async setInputVolume(_volume) {}
  async updateAudioProcessing(_config) {}
  async updateToken(_token) {}
  async resumeAutoplay() {}
  async startMicTest() {}
  async stopMicTest() {}
}

// ==========================================================================
// 独立模拟语音适配器（用于离线逻辑测试、无火山凭据时的完整交互验证与跨标签页频道隔离测试）
// ==========================================================================
const MOCK_BUS_NAME = 'val_v5_mock_rtc_channel_bus';

export class MockVoiceProvider extends BaseVoiceProvider {
  constructor() {
    super();
    this.providerName = 'mock';
    this.isMock = true;

    this._initialized = false;
    this._currentRtcRoomId = null;
    this._currentUserId = null;
    this._micMuted = true;
    this._deafened = false;
    this._inputVolume = 100;
    this._selectedMicId = '';
    this._selectedSpeakerId = '';
    this._userVolumes = new Map();
    this._localMutes = new Set();
    this._remotePeers = new Map(); // userId -> { userId, rtcRoomId, micMuted, lastSeen }

    this._mediaStream = null;
    this._audioCtx = null;
    this._analyser = null;
    this._gainNode = null;
    this._loopbackEl = null;
    this._isMicTesting = false;
    this._levelTimer = null;
    this._simulatedPulseUntil = 0;
    this._bc = null;
    this._peerPruneTimer = null;
  }

  async initialize(options = {}) {
    this._initialized = true;
    this._selectedMicId = options.microphoneId || '';
    this._selectedSpeakerId = options.speakerId || '';
    this._inputVolume = options.inputVolume ?? 100;

    if (typeof BroadcastChannel !== 'undefined' && !this._bc) {
      try {
        this._bc = new BroadcastChannel(MOCK_BUS_NAME);
        this._bc.onmessage = (ev) => this._handleMockBusMessage(ev.data);
      } catch (e) {
        this._bc = null;
      }
    }
    return { ok: true, isMock: true };
  }

  async _acquireOptionalLocalMic(deviceId, audioProcessing = {}) {
    this._releaseLocalMic();
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      return { acquired: false, fallbackSilent: true };
    }
    try {
      const constraints = {
        video: false,
        audio: {
          echoCancellation: audioProcessing.echoCancellation !== false,
          noiseSuppression: audioProcessing.noiseSuppression !== false,
          autoGainControl: audioProcessing.autoGainControl !== false,
          ...(deviceId ? { deviceId: { exact: deviceId } } : {})
        }
      };
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch (firstErr) {
        if (deviceId && firstErr && firstErr.name === 'OverconstrainedError') {
          this._emit('onWarning', classifyMediaError(firstErr));
          stream = await navigator.mediaDevices.getUserMedia({
            video: false,
            audio: {
              echoCancellation: audioProcessing.echoCancellation !== false,
              noiseSuppression: audioProcessing.noiseSuppression !== false,
              autoGainControl: audioProcessing.autoGainControl !== false
            }
          });
        } else {
          throw firstErr;
        }
      }

      this._mediaStream = stream;
      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      if (AudioContextCtor) {
        this._audioCtx = new AudioContextCtor();
        const source = this._audioCtx.createMediaStreamSource(stream);
        this._gainNode = this._audioCtx.createGain();
        this._gainNode.gain.value = Math.max(0, Math.min(2, this._inputVolume / 100));
        this._analyser = this._audioCtx.createAnalyser();
        this._analyser.fftSize = 256;
        source.connect(this._gainNode);
        this._gainNode.connect(this._analyser);
      }
      return { acquired: true, fallbackSilent: false };
    } catch (err) {
      const info = classifyMediaError(err);
      this._emit('onMicError', info);
      // 模拟模式下允许无物理麦克风继续以静默状态完成全部分队/隔离逻辑测试
      return { acquired: false, fallbackSilent: true, errorInfo: info };
    }
  }

  _releaseLocalMic() {
    this._stopLoopback();
    if (this._mediaStream) {
      try {
        this._mediaStream.getTracks().forEach((t) => t.stop());
      } catch (e) {}
      this._mediaStream = null;
    }
    this._analyser = null;
    this._gainNode = null;
    if (this._audioCtx) {
      try { this._audioCtx.close(); } catch (e) {}
      this._audioCtx = null;
    }
  }

  _startLevelLoop() {
    this._stopLevelLoop();
    const dataArr = new Uint8Array(64);
    this._levelTimer = setInterval(() => {
      let linearVolume = 0; // 0 ~ 255，与火山引擎 SDK AudioPropertiesInfo 对齐
      if (Date.now() < this._simulatedPulseUntil && !this._micMuted) {
        linearVolume = Math.round(95 + Math.sin(Date.now() / 90) * 55);
      } else if (this._analyser && !this._micMuted) {
        try {
          this._analyser.getByteFrequencyData(dataArr);
          let sum = 0;
          for (let i = 0; i < dataArr.length; i++) sum += dataArr[i];
          const avg = sum / dataArr.length;
          linearVolume = Math.min(255, Math.round(avg * 2.1));
        } catch (e) {
          linearVolume = 0;
        }
      }

      this._emit('onLocalVolume', {
        userId: this._currentUserId,
        linearVolume,
        normalized: Math.min(100, Math.round((linearVolume / 255) * 100))
      });

      if (this._currentRtcRoomId && this._bc) {
        try {
          this._bc.postMessage({
            type: 'MOCK_HEARTBEAT',
            rtcRoomId: this._currentRtcRoomId,
            userId: this._currentUserId,
            micMuted: this._micMuted,
            linearVolume: this._micMuted ? 0 : linearVolume,
            ts: Date.now()
          });
        } catch (e) {}
      }
    }, 180);

    this._peerPruneTimer = setInterval(() => {
      const now = Date.now();
      this._remotePeers.forEach((peer, uid) => {
        if (now - peer.lastSeen > 3500) {
          this._remotePeers.delete(uid);
          this._emit('onUserLeave', { userId: uid, reason: 'QUIT' });
        }
      });
    }, 1500);
  }

  _stopLevelLoop() {
    if (this._levelTimer) {
      clearInterval(this._levelTimer);
      this._levelTimer = null;
    }
    if (this._peerPruneTimer) {
      clearInterval(this._peerPruneTimer);
      this._peerPruneTimer = null;
    }
  }

  // 供离线/自动化测试触发 2.5 秒真实模拟声波脉冲（仅模拟模式下可用，且受闭麦状态严格约束）
  triggerMockSpeakPulse(durationMs = 2400) {
    if (this._micMuted) return false;
    this._simulatedPulseUntil = Date.now() + durationMs;
    return true;
  }

  _handleMockBusMessage(msg) {
    if (!msg || !this._currentRtcRoomId) return;
    if (msg.userId === this._currentUserId) return;

    // 关键物理隔离验证：只有相同 rtcRoomId 的远端标签页才能收到彼此的模拟进房与音量回调！
    if (msg.rtcRoomId !== this._currentRtcRoomId) {
      if (this._remotePeers.has(msg.userId)) {
        this._remotePeers.delete(msg.userId);
        this._emit('onUserLeave', { userId: msg.userId, reason: 'CHANNEL_ISOLATED' });
      }
      return;
    }

    if (msg.type === 'MOCK_JOIN' || msg.type === 'MOCK_HEARTBEAT') {
      const existed = this._remotePeers.has(msg.userId);
      this._remotePeers.set(msg.userId, {
        userId: msg.userId,
        rtcRoomId: msg.rtcRoomId,
        micMuted: !!msg.micMuted,
        lastSeen: Date.now()
      });
      if (!existed) {
        this._emit('onUserJoined', { userId: msg.userId });
      }
      const isMutedLocally = this._deafened || this._localMutes.has(msg.userId) || (this._userVolumes.get(msg.userId) === 0);
      const vol = isMutedLocally ? 0 : (msg.linearVolume || 0);
      this._emit('onRemoteVolume', [
        {
          userId: msg.userId,
          linearVolume: vol,
          normalized: Math.min(100, Math.round((vol / 255) * 100))
        }
      ]);
    } else if (msg.type === 'MOCK_LEAVE') {
      if (this._remotePeers.has(msg.userId)) {
        this._remotePeers.delete(msg.userId);
        this._emit('onUserLeave', { userId: msg.userId, reason: 'QUIT' });
      }
    }
  }

  async joinChannel(params) {
    if (!this._initialized) await this.initialize(params);
    const { rtcRoomId, userId, initialMicMuted = false, deafened = false, audioProcessing = {}, skipMicPrompt = false } = params;

    this._currentRtcRoomId = String(rtcRoomId);
    this._currentUserId = String(userId);
    this._micMuted = !!initialMicMuted;
    this._deafened = !!deafened;
    this._remotePeers.clear();

    this._emit('onConnectionStateChanged', { state: 'connecting', isMock: true });

    let micInfo = { acquired: false, fallbackSilent: true };
    if (!skipMicPrompt) {
      micInfo = await this._acquireOptionalLocalMic(this._selectedMicId, audioProcessing);
    }

    if (this._mediaStream) {
      this._mediaStream.getAudioTracks().forEach((t) => {
        t.enabled = !this._micMuted;
      });
    }

    this._startLevelLoop();
    if (this._bc) {
      try {
        this._bc.postMessage({
          type: 'MOCK_JOIN',
          rtcRoomId: this._currentRtcRoomId,
          userId: this._currentUserId,
          micMuted: this._micMuted,
          linearVolume: 0,
          ts: Date.now()
        });
      } catch (e) {}
    }

    this._emit('onConnectionStateChanged', { state: 'connected', isMock: true });
    return {
      ok: true,
      isMock: true,
      rtcRoomId: this._currentRtcRoomId,
      micAcquired: micInfo.acquired,
      micError: micInfo.errorInfo || null
    };
  }

  async leaveChannel() {
    const prevRoom = this._currentRtcRoomId;
    const prevUser = this._currentUserId;
    this._stopLevelLoop();
    this._remotePeers.clear();
    this._currentRtcRoomId = null;

    if (prevRoom && prevUser && this._bc) {
      try {
        this._bc.postMessage({
          type: 'MOCK_LEAVE',
          rtcRoomId: prevRoom,
          userId: prevUser,
          ts: Date.now()
        });
      } catch (e) {}
    }

    this._releaseLocalMic();
    this._emit('onConnectionStateChanged', { state: 'disconnected', isMock: true });
  }

  async switchChannel(params) {
    // 严格遵守六步切换协议：先暂停并退旧频道，再进新频道，失败则保持安全断开绝不留在旧频道
    const prevMicMuted = this._micMuted;
    const prevDeafened = this._deafened;
    await this.leaveChannel();
    return await this.joinChannel({
      ...params,
      initialMicMuted: params.initialMicMuted !== undefined ? params.initialMicMuted : prevMicMuted,
      deafened: params.deafened !== undefined ? params.deafened : prevDeafened
    });
  }

  async muteMicrophone(muted) {
    this._micMuted = !!muted;
    if (this._mediaStream) {
      this._mediaStream.getAudioTracks().forEach((t) => {
        t.enabled = !this._micMuted;
      });
    }
    if (this._micMuted) {
      this._simulatedPulseUntil = 0;
      this._emit('onLocalVolume', { userId: this._currentUserId, linearVolume: 0, normalized: 0 });
    }
  }

  async mutePlayback(deafened) {
    this._deafened = !!deafened;
  }

  async setUserVolume(userId, volume) {
    this._userVolumes.set(String(userId), Number(volume));
  }

  async muteUserLocally(userId, muted) {
    const uid = String(userId);
    if (muted) this._localMutes.add(uid);
    else this._localMutes.delete(uid);
  }

  async setInputVolume(volume) {
    this._inputVolume = Number(volume) || 100;
    if (this._gainNode) {
      this._gainNode.gain.value = Math.max(0, Math.min(2, this._inputVolume / 100));
    }
  }

  async selectMicrophone(deviceId) {
    this._selectedMicId = String(deviceId || '');
    if (this._currentRtcRoomId) {
      await this._acquireOptionalLocalMic(this._selectedMicId);
    }
  }

  async selectSpeaker(deviceId) {
    this._selectedSpeakerId = String(deviceId || '');
    const testEl = typeof Audio !== 'undefined' ? new Audio() : null;
    if (!testEl || typeof testEl.setSinkId !== 'function') {
      const err = new Error('当前浏览器不支持通过网页切换扬声器，请在系统音量面板中切换输出设备');
      err.code = 'NOT_SUPPORTED';
      throw err;
    }
    if (this._loopbackEl && typeof this._loopbackEl.setSinkId === 'function' && this._selectedSpeakerId) {
      await this._loopbackEl.setSinkId(this._selectedSpeakerId);
    }
  }

  async updateAudioProcessing(config) {
    if (this._currentRtcRoomId && this._mediaStream) {
      const track = this._mediaStream.getAudioTracks()[0];
      if (track && typeof track.applyConstraints === 'function') {
        try {
          await track.applyConstraints({
            echoCancellation: config.echoCancellation !== false,
            noiseSuppression: config.noiseSuppression !== false,
            autoGainControl: config.autoGainControl !== false
          });
        } catch (e) {}
      }
    }
  }

  async enumerateDevices() {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') {
      return { microphones: [], speakers: [], speakerSwitchSupported: false };
    }
    const list = await navigator.mediaDevices.enumerateDevices();
    const microphones = list
      .filter((d) => d.kind === 'audioinput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `麦克风设备 ${idx + 1}`
      }));
    const speakers = list
      .filter((d) => d.kind === 'audiooutput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `扬声器/耳机 ${idx + 1}`
      }));
    const speakerSwitchSupported = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
    return { microphones, speakers, speakerSwitchSupported };
  }

  // 模拟模式下严格禁止伪造网络延迟数字！全部如实返回 null（UI 显示“暂不可用（模拟模式）”）
  getNetworkQuality() {
    return {
      uplink: 0,
      downlink: 0,
      rtt: null,
      lossRate: null,
      isMock: true
    };
  }

  async startMicTest() {
    if (!this._mediaStream) {
      const res = await this._acquireOptionalLocalMic(this._selectedMicId);
      if (!res.acquired) {
        throw new Error('未能打开麦克风设备进行回路测试，请检查浏览器麦克风权限');
      }
      this._startLevelLoop();
    }
    if (this._mediaStream && typeof Audio !== 'undefined') {
      this.stopMicTest();
      const audio = new Audio();
      audio.srcObject = this._mediaStream;
      audio.volume = 0.85;
      if (this._selectedSpeakerId && typeof audio.setSinkId === 'function') {
        try { await audio.setSinkId(this._selectedSpeakerId); } catch (e) {}
      }
      await audio.play();
      this._loopbackEl = audio;
      this._isMicTesting = true;
    }
  }

  _stopLoopback() {
    this._isMicTesting = false;
    if (this._loopbackEl) {
      try {
        this._loopbackEl.pause();
        this._loopbackEl.srcObject = null;
      } catch (e) {}
      this._loopbackEl = null;
    }
  }

  async stopMicTest() {
    this._stopLoopback();
    if (!this._currentRtcRoomId && this._mediaStream) {
      this._stopLevelLoop();
      this._releaseLocalMic();
    }
  }

  async reconnect(params) {
    return await this.switchChannel(params);
  }

  async destroy() {
    await this.leaveChannel();
    if (this._bc) {
      try { this._bc.close(); } catch (e) {}
      this._bc = null;
    }
    this._initialized = false;
  }
}
