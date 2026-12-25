// ==========================================================================
// 无畏契约内战房 V5.0 · Supabase Edge Function: voice-token
// 职责：
// 1. 火山引擎官方 001 AccessToken 纯 Web Crypto 字节级兼容签发（绝不外泄 RTC_APP_KEY）；
// 2. 12 项强制服务端权限、阵营归属、白名单、并发上限与 95% 免费额度硬停核验；
// 3. 会话心跳续期与精确在房人分钟结算；
// 4. 火山引擎服务端 OpenAPI VolcV4 签名调用（BanRoomUser / BanUserStream / UnbanUserStream）。
// 部署命令：supabase functions deploy voice-token
// ==========================================================================

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function jsonResp(payload: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

// ==========================================================================
// 一、火山引擎官方 RTC AccessToken ("001" 版本) 字节级精确实现
// 严格对齐官方 RTC_Token.zip (nodejs-ts/src/AccessToken.ts & BufferWriter.ts)：
// - Little-Endian 小端序 uint16 / uint32
// - 顺序：nonce -> issuedAt -> expireAt -> roomID -> userID -> sorted TreeMap<uint16, uint32>
// - 外层：putBytes(bytesM) + putBytes(hmacSha256RawDigest) -> Base64 -> "001" + appID + base64
// ==========================================================================
const TOKEN_VERSION = '001'

const Privileges = {
  PrivPublishStream: 0,
  privPublishAudioStream: 1,
  privPublishVideoStream: 2,
  privPublishDataStream: 3,
  PrivSubscribeStream: 4,
} as const

class LittleEndianBufferWriter {
  private buf = new Uint8Array(1024)
  private view = new DataView(this.buf.buffer)
  private pos = 0

  private ensure(extra: number) {
    if (this.pos + extra <= this.buf.length) return
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.pos + extra + 256))
    next.set(this.buf)
    this.buf = next
    this.view = new DataView(this.buf.buffer)
  }

  putUint16(v: number): this {
    this.ensure(2)
    this.view.setUint16(this.pos, v >>> 0, true) // true = Little-Endian
    this.pos += 2
    return this
  }

  putUint32(v: number): this {
    this.ensure(4)
    this.view.setUint32(this.pos, v >>> 0, true) // true = Little-Endian
    this.pos += 4
    return this
  }

  putBytes(bytes: Uint8Array): this {
    this.putUint16(bytes.byteLength)
    this.ensure(bytes.byteLength)
    this.buf.set(bytes, this.pos)
    this.pos += bytes.byteLength
    return this
  }

  putString(str: string): this {
    const encoded = new TextEncoder().encode(str)
    return this.putBytes(encoded)
  }

  putTreeMapUInt32(entries: Array<[number, number]>): this {
    const sorted = [...entries].sort((a, b) => a[0] - b[0])
    this.putUint16(sorted.length)
    for (const [k, v] of sorted) {
      this.putUint16(k)
      this.putUint32(v)
    }
    return this
  }

  pack(): Uint8Array {
    return this.buf.slice(0, this.pos)
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

async function hmacSha256Bytes(keyBytes: Uint8Array, msgBytes: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    new Uint8Array(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, new Uint8Array(msgBytes))
  return new Uint8Array(sig)
}

async function generateVolcengineRtcToken(params: {
  appId: string
  appKey: string
  roomId: string
  userId: string
  ttlSeconds: number
  canPublish: boolean
}): Promise<{ token: string; expiresAt: number }> {
  const nowSec = Math.floor(Date.now() / 1000)
  const expireAt = nowSec + Math.max(60, params.ttlSeconds)
  const rand = new Uint32Array(1)
  crypto.getRandomValues(rand)
  const nonce = rand[0] >>> 0

  const privMap = new Map<number, number>()
  privMap.set(Privileges.PrivSubscribeStream, expireAt)
  if (params.canPublish) {
    privMap.set(Privileges.PrivPublishStream, expireAt)
    privMap.set(Privileges.privPublishAudioStream, expireAt)
    privMap.set(Privileges.privPublishVideoStream, expireAt)
    privMap.set(Privileges.privPublishDataStream, expireAt)
  }

  const msgBytes = new LittleEndianBufferWriter()
    .putUint32(nonce)
    .putUint32(nowSec)
    .putUint32(expireAt)
    .putString(params.roomId)
    .putString(params.userId)
    .putTreeMapUInt32([...privMap.entries()])
    .pack()

  const keyBytes = new TextEncoder().encode(params.appKey)
  const sigBytes = await hmacSha256Bytes(keyBytes, msgBytes)

  const contentBytes = new LittleEndianBufferWriter()
    .putBytes(msgBytes)
    .putBytes(sigBytes)
    .pack()

  return {
    token: TOKEN_VERSION + params.appId + uint8ToBase64(contentBytes),
    expiresAt: expireAt,
  }
}

// ==========================================================================
// 二、火山引擎 OpenAPI VolcV4 签名调用器（用于服务端强制踢人、禁麦、解散房间）
// ==========================================================================
async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function callVolcRtcOpenApi(action: 'BanRoomUser' | 'BanUserStream' | 'UnbanUserStream', bodyObj: Record<string, unknown>) {
  const ak = Deno.env.get('VOLC_ACCESS_KEY_ID')
  const sk = Deno.env.get('VOLC_SECRET_ACCESS_KEY')
  if (!ak || !sk) {
    return { skipped: true, reason: 'VOLC_ACCESS_KEY_ID/VOLC_SECRET_ACCESS_KEY not configured' }
  }

  const host = 'rtc.volcengineapi.com'
  const region = 'cn-north-1'
  const service = 'rtc'
  const version = '2023-11-01'
  const query = `Action=${encodeURIComponent(action)}&Version=${encodeURIComponent(version)}`
  const bodyStr = JSON.stringify(bodyObj)
  const bodyHash = await sha256Hex(bodyStr)

  const now = new Date()
  const xDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '') // YYYYMMDDTHHMMSSZ
  const shortDate = xDate.slice(0, 8)

  const canonicalHeaders = `content-type:application/json\nhost:${host}\nx-content-sha256:${bodyHash}\nx-date:${xDate}\n`
  const signedHeaders = 'content-type;host;x-content-sha256;x-date'
  const canonicalRequest = ['POST', '/', query, canonicalHeaders, signedHeaders, bodyHash].join('\n')

  const credentialScope = `${shortDate}/${region}/${service}/request`
  const stringToSign = ['HMAC-SHA256', xDate, credentialScope, await sha256Hex(canonicalRequest)].join('\n')

  const kDate = await hmacSha256Bytes(new TextEncoder().encode(sk), new TextEncoder().encode(shortDate))
  const kRegion = await hmacSha256Bytes(kDate, new TextEncoder().encode(region))
  const kService = await hmacSha256Bytes(kRegion, new TextEncoder().encode(service))
  const kSigning = await hmacSha256Bytes(kService, new TextEncoder().encode('request'))
  const signature = toHex(await hmacSha256Bytes(kSigning, new TextEncoder().encode(stringToSign)))

  const authorization = `HMAC-SHA256 Credential=${ak}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

  const resp = await fetch(`https://${host}/?${query}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Host': host,
      'X-Date': xDate,
      'X-Content-Sha256': bodyHash,
      'Authorization': authorization,
    },
    body: bodyStr,
  })
  const json = await resp.json().catch(() => ({}))
  return { skipped: false, status: resp.status, data: json }
}

// ==========================================================================
// 三、服务端权威阵营与目标频道判定（绝不信任前端传入的阵营与目标频道）
// ==========================================================================
function resolveAuthoritativeChannel(roomRow: Record<string, any>, voiceRoomRow: Record<string, any>, userId: string): {
  isMember: boolean
  team: 'A' | 'B' | 'REF' | null
  logicalChannel: 'ALL' | 'TEAM_A' | 'TEAM_B' | 'SPECTATOR'
} {
  const spyState = roomRow.spy_state || {}
  const isHost = String(roomRow.host_user_id || '') === userId
  let isMember = isHost
  let team: 'A' | 'B' | 'REF' | null = null

  if (roomRow.status === 'lobby') {
    const players = Array.isArray(spyState.players) ? spyState.players : []
    const me = players.find((p: any) => String(p?.user_id || '') === userId)
    if (me) {
      isMember = true
      if (me.team === 'A' || me.team === 'B' || me.team === 'REF') {
        team = me.team
      }
    }
  } else {
    const split = spyState.split || {}
    const teamA = Array.isArray(split.teamA) ? split.teamA : []
    const teamB = Array.isArray(split.teamB) ? split.teamB : []
    if (teamA.some((p: any) => String(p?.user_id || '') === userId)) {
      isMember = true
      team = 'A'
    } else if (teamB.some((p: any) => String(p?.user_id || '') === userId)) {
      isMember = true
      team = 'B'
    }
  }

  let logicalChannel: 'ALL' | 'TEAM_A' | 'TEAM_B' | 'SPECTATOR' = 'ALL'
  if (voiceRoomRow.voice_mode === 'TEAM_SPLIT') {
    if (team === 'A') logicalChannel = 'TEAM_A'
    else if (team === 'B') logicalChannel = 'TEAM_B'
    else if (team === 'REF') logicalChannel = 'SPECTATOR'
  }

  return { isMember, team, logicalChannel }
}

function sanitizeRtcIdSegment(s: string): string {
  return String(s || '').replace(/[^a-zA-Z0-9_@\-.]/g, '_').slice(0, 64)
}

// ==========================================================================
// 四、主服务入口
// ==========================================================================
serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResp({ success: false, error: '服务端缺少 Supabase 基础环境变量' }, 500)
    }

    // 1. 验证网站登录状态与真实用户身份
    const authHeader = req.headers.get('Authorization') || ''
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResp({ success: false, error: '未登录或登录凭证缺失' }, 401)
    }

    const userClient = createClient(supabaseUrl, anonKey || serviceRoleKey, {
      global: { headers: { Authorization: authHeader } },
    })
    const { data: userData, error: userErr } = await userClient.auth.getUser()
    if (userErr || !userData?.user) {
      return jsonResp({ success: false, error: '登录状态已失效，请重新登录' }, 401)
    }
    const authUser = userData.user
    const userId = authUser.id

    // 拒绝模拟假人 ID 请求任何 RTC 凭证
    if (userId.startsWith('00000000-0000-4b07-8000-')) {
      return jsonResp({ success: false, error: '模拟假人禁止申请真实语音凭证' }, 403)
    }

    const adminDb = createClient(supabaseUrl, serviceRoleKey)
    const body = await req.json().catch(() => ({}))
    const action = String(body.action || '')

    const rtcAppId = Deno.env.get('RTC_APP_ID') || ''
    const rtcAppKey = Deno.env.get('RTC_APP_KEY') || ''
    const hasVolcCredentials = Boolean(rtcAppId && rtcAppKey && rtcAppId.length === 24)

    // ----------------------------------------------------------------------
    // 动作 A：会话离开结算 (leave)
    // ----------------------------------------------------------------------
    if (action === 'leave') {
      const sessionId = String(body.sessionId || '')
      if (sessionId) {
        const { data: sess } = await adminDb
          .from('voice_sessions')
          .select('id, joined_at, status')
          .eq('id', sessionId)
          .eq('user_id', userId)
          .maybeSingle()
        if (sess && sess.status === 'active') {
          const dur = Math.max(0, Math.floor((Date.now() - new Date(sess.joined_at).getTime()) / 1000))
          await adminDb
            .from('voice_sessions')
            .update({ left_at: new Date().toISOString(), last_seen_at: new Date().toISOString(), status: 'closed', duration_seconds: dur })
            .eq('id', sess.id)
          await adminDb.rpc('voice_reconcile_usage')
        }
      }
      return jsonResp({ success: true })
    }

    // ----------------------------------------------------------------------
    // 动作 B：会话心跳与实时额度硬停巡检 (heartbeat)
    // ----------------------------------------------------------------------
    if (action === 'heartbeat') {
      const sessionId = String(body.sessionId || '')
      if (sessionId) {
        const { data: sess } = await adminDb
          .from('voice_sessions')
          .select('id, joined_at, status, rtc_room_id')
          .eq('id', sessionId)
          .eq('user_id', userId)
          .maybeSingle()
        if (sess && sess.status === 'active') {
          const dur = Math.max(0, Math.floor((Date.now() - new Date(sess.joined_at).getTime()) / 1000))
          await adminDb
            .from('voice_sessions')
            .update({ last_seen_at: new Date().toISOString(), duration_seconds: dur })
            .eq('id', sess.id)
        }
      }

      const { data: usage } = await adminDb.rpc('voice_reconcile_usage')
      const cfg = usage?.settings || {}
      const projected = Number(usage?.estimated_minutes || 0) + Number(usage?.reserved_minutes || 0)
      const freeLimit = Math.max(1, Number(cfg.monthly_free_minutes || 10000))
      const hardStopMin = Math.floor((freeLimit * Number(cfg.hard_stop_threshold || 95)) / 100)

      if (!cfg.service_enabled || projected >= hardStopMin) {
        // 触发 95% 硬停：关闭所有活跃会话并尝试通过火山 OpenAPI 踢出房间终止计费
        const { data: activeRows } = await adminDb.from('voice_sessions').select('id, joined_at, rtc_room_id, provider').eq('status', 'active')
        if (Array.isArray(activeRows)) {
          const distinctRooms = new Set<string>()
          for (const r of activeRows) {
            const dur = Math.max(0, Math.floor((Date.now() - new Date(r.joined_at).getTime()) / 1000))
            await adminDb.from('voice_sessions').update({
              left_at: new Date().toISOString(),
              status: 'quota_stopped',
              duration_seconds: dur,
            }).eq('id', r.id)
            if (r.provider === 'volcengine' && r.rtc_room_id) distinctRooms.add(r.rtc_room_id)
          }
          if (hasVolcCredentials) {
            for (const rid of distinctRooms) {
              await callVolcRtcOpenApi('BanRoomUser', { AppId: rtcAppId, RoomId: rid, ForbiddenInterval: 60 }).catch(() => {})
            }
          }
        }
        return jsonResp({
          success: true,
          force_stop: true,
          reason: !cfg.service_enabled ? '管理员已关闭全站语音服务' : '本月免费语音额度已触及 95% 安全硬停上限，已自动断开连接，实际用量以云端账单为准',
          usage,
        })
      }

      return jsonResp({ success: true, force_stop: false, usage })
    }

    // ----------------------------------------------------------------------
    // 动作 C：房主与管理员服务端管控动作（OpenAPI 踢人 / 禁麦 / 关房 / 全站急停）
    // ----------------------------------------------------------------------
    if (['host_ban_audio', 'host_unban_audio', 'host_kick_user', 'host_shutdown_room', 'admin_force_close_session', 'admin_emergency_stop_all'].includes(action)) {
      const { data: adminPerm } = await adminDb.from('voice_permissions').select('role').eq('user_id', userId).maybeSingle()
      const isSiteAdmin = adminPerm?.role === 'super_admin' || adminPerm?.role === 'admin'

      if (action === 'admin_emergency_stop_all') {
        if (!isSiteAdmin) return jsonResp({ success: false, error: '无管理员权限' }, 403)
        const { data: activeRows } = await adminDb.from('voice_sessions').select('id, joined_at, rtc_room_id, provider').eq('status', 'active')
        const distinctRooms = new Set<string>()
        for (const r of (activeRows || [])) {
          const dur = Math.max(0, Math.floor((Date.now() - new Date(r.joined_at).getTime()) / 1000))
          await adminDb.from('voice_sessions').update({ left_at: new Date().toISOString(), status: 'closed', duration_seconds: dur }).eq('id', r.id)
          if (r.provider === 'volcengine' && r.rtc_room_id) distinctRooms.add(r.rtc_room_id)
        }
        if (hasVolcCredentials) {
          for (const rid of distinctRooms) {
            await callVolcRtcOpenApi('BanRoomUser', { AppId: rtcAppId, RoomId: rid, ForbiddenInterval: 0 }).catch(() => {})
          }
        }
        await adminDb.rpc('voice_reconcile_usage')
        return jsonResp({ success: true })
      }

      if (action === 'admin_force_close_session') {
        if (!isSiteAdmin) return jsonResp({ success: false, error: '无管理员权限' }, 403)
        const sid = String(body.sessionId || '')
        const { data: sess } = await adminDb.from('voice_sessions').select('*').eq('id', sid).maybeSingle()
        if (sess && sess.status === 'active') {
          const dur = Math.max(0, Math.floor((Date.now() - new Date(sess.joined_at).getTime()) / 1000))
          await adminDb.from('voice_sessions').update({ left_at: new Date().toISOString(), status: 'kicked', duration_seconds: dur }).eq('id', sid)
          if (hasVolcCredentials && sess.provider === 'volcengine') {
            await callVolcRtcOpenApi('BanRoomUser', { AppId: rtcAppId, RoomId: sess.rtc_room_id, UserId: sanitizeRtcIdSegment(sess.user_id), ForbiddenInterval: 0 }).catch(() => {})
          }
        }
        await adminDb.rpc('voice_reconcile_usage')
        return jsonResp({ success: true })
      }

      // 房主级操作：校验房主身份
      const roomCode = String(body.roomCode || '').toUpperCase()
      const { data: roomRow } = await adminDb.from('rooms').select('id, code, host_user_id').eq('code', roomCode).maybeSingle()
      if (!roomRow || (String(roomRow.host_user_id) !== userId && !isSiteAdmin)) {
        return jsonResp({ success: false, error: '仅房主或管理员可执行该语音管控操作' }, 403)
      }

      const targetUid = String(body.targetUserId || '')
      if (action === 'host_shutdown_room') {
        const { data: activeRows } = await adminDb.from('voice_sessions').select('*').eq('room_code', roomCode).eq('status', 'active')
        const distinctRooms = new Set<string>()
        for (const r of (activeRows || [])) {
          const dur = Math.max(0, Math.floor((Date.now() - new Date(r.joined_at).getTime()) / 1000))
          await adminDb.from('voice_sessions').update({ left_at: new Date().toISOString(), status: 'closed', duration_seconds: dur }).eq('id', r.id)
          if (r.provider === 'volcengine' && r.rtc_room_id) distinctRooms.add(r.rtc_room_id)
        }
        if (hasVolcCredentials) {
          for (const rid of distinctRooms) {
            await callVolcRtcOpenApi('BanRoomUser', { AppId: rtcAppId, RoomId: rid, ForbiddenInterval: 0 }).catch(() => {})
          }
        }
        await adminDb.rpc('voice_reconcile_usage')
        return jsonResp({ success: true })
      }

      if (targetUid) {
        const { data: targetSessions } = await adminDb
          .from('voice_sessions')
          .select('*')
          .eq('room_code', roomCode)
          .eq('user_id', targetUid)
          .eq('status', 'active')

        for (const s of (targetSessions || [])) {
          if (action === 'host_kick_user') {
            const dur = Math.max(0, Math.floor((Date.now() - new Date(s.joined_at).getTime()) / 1000))
            await adminDb.from('voice_sessions').update({ left_at: new Date().toISOString(), status: 'kicked', duration_seconds: dur }).eq('id', s.id)
            if (hasVolcCredentials && s.provider === 'volcengine') {
              await callVolcRtcOpenApi('BanRoomUser', { AppId: rtcAppId, RoomId: s.rtc_room_id, UserId: sanitizeRtcIdSegment(targetUid), ForbiddenInterval: 30 }).catch(() => {})
            }
          } else if (hasVolcCredentials && s.provider === 'volcengine') {
            const { token: opToken } = await generateVolcengineRtcToken({
              appId: rtcAppId,
              appKey: rtcAppKey,
              roomId: s.rtc_room_id,
              userId: sanitizeRtcIdSegment(targetUid),
              ttlSeconds: 120,
              canPublish: action === 'host_unban_audio',
            })
            await callVolcRtcOpenApi(action === 'host_ban_audio' ? 'BanUserStream' : 'UnbanUserStream', {
              AppId: rtcAppId,
              RoomId: s.rtc_room_id,
              UserId: sanitizeRtcIdSegment(targetUid),
              Token: opToken,
              Audio: true,
              ...(action === 'host_ban_audio' ? { ForbiddenInterval: 0 } : {}),
            }).catch(() => {})
          }
        }
      }
      return jsonResp({ success: true })
    }

    // ----------------------------------------------------------------------
    // 动作 D：申请 / 切换 / 续期 RTC 频道短期凭证 (join | switch | renew) —— 12 项强制核验
    // ----------------------------------------------------------------------
    if (!['join', 'switch', 'renew'].includes(action)) {
      return jsonResp({ success: false, error: '未知的操作类型' }, 400)
    }

    const roomCode = String(body.roomCode || '').trim().toUpperCase()
    const tabInstanceId = String(body.tabInstanceId || '')
    if (!roomCode) {
      return jsonResp({ success: false, error: '缺少房间码参数' }, 400)
    }

    // 核验 3 & 8(全局)：检查全局配置与用户语音白名单
    const { data: usage } = await adminDb.rpc('voice_reconcile_usage')
    if (!usage?.settings) return jsonResp({ success: false, error: '额度校验暂不可用' }, 503)
    const cfg = usage.settings

    if (!cfg.service_enabled) {
      return jsonResp({ success: false, error: '网站管理员已临时关闭全站语音服务' }, 403)
    }

    const { data: permRow } = await adminDb.from('voice_permissions').select('*').eq('user_id', userId).maybeSingle()
    const isSiteAdmin = permRow?.role === 'super_admin' || permRow?.role === 'admin'
    if (!isSiteAdmin) {
      if (permRow?.suspended_until && new Date(permRow.suspended_until).getTime() > Date.now()) {
        return jsonResp({ success: false, error: '你的账号语音权限已被管理员暂停' }, 403)
      }
      if (cfg.whitelist_enforced && !permRow?.allowed) {
        return jsonResp({ success: false, error: '当前账号未在语音白名单内，请联系管理员授权后再使用语音' }, 403)
      }
    }

    // 核验 4 & 5：校验房间是否真实有效且调用者属于该房间成员
    const { data: roomRow } = await adminDb.from('rooms').select('*').eq('code', roomCode).maybeSingle()
    if (!roomRow) {
      return jsonResp({ success: false, error: '目标内战房间不存在或已解散' }, 404)
    }
    const spyPhase = roomRow.spy_state?.phase
    if (spyPhase === 'closed' || (roomRow.status === 'done' && !roomRow.spy_state?.split)) {
      return jsonResp({ success: false, error: '该房间已关闭，无法连接语音' }, 403)
    }

    // 确保房间语音设置与内部随机盐存在
    await adminDb.from('voice_room_secrets').upsert({ room_code: roomCode }, { onConflict: 'room_code', ignoreDuplicates: true })
    await adminDb.from('voice_room_settings').upsert({ room_code: roomCode, room_id: roomRow.id }, { onConflict: 'room_code', ignoreDuplicates: true })

    const [{ data: secretRow }, { data: vRoom }] = await Promise.all([
      adminDb.from('voice_room_secrets').select('channel_salt').eq('room_code', roomCode).single(),
      adminDb.from('voice_room_settings').select('*').eq('room_code', roomCode).single(),
    ])

    // 核验 8(房间级)：房间语音是否被房主关闭
    if (!vRoom || !vRoom.voice_enabled) {
      return jsonResp({ success: false, error: '房主已关闭本房间的语音功能' }, 403)
    }

    // 核验 6 & 7：服务端权威判定当前比赛阶段、玩家真实阵营与唯一合法目标频道
    let { isMember, logicalChannel } = resolveAuthoritativeChannel(roomRow, vRoom, userId)
    if (!isMember && roomRow.status !== 'lobby') {
      const { data: plRow } = await adminDb
        .from('players')
        .select('id')
        .eq('room_code', roomCode)
        .eq('user_id', userId)
        .maybeSingle()
      if (plRow) isMember = true
    }
    if (!isMember) {
      return jsonResp({ success: false, error: '你不是该内战房间的成员，无法申请该房间语音凭证' }, 403)
    }

    // 核验 11：检查房主踢出冷却期与房主禁言状态
    const kickedMap = (vRoom.kicked_voice_users && typeof vRoom.kicked_voice_users === 'object') ? vRoom.kicked_voice_users : {}
    if (kickedMap[userId] && Number(kickedMap[userId]) > Date.now()) {
      return jsonResp({ success: false, error: '你已被房主暂时移出语音频道，请稍后再试' }, 403)
    }
    const mutedIds = Array.isArray(vRoom.muted_user_ids) ? vRoom.muted_user_ids : []
    const isHostMuted = Boolean(
      vRoom.voice_paused ||
      (vRoom.match_phase === 'spy_vote' && vRoom.vote_silent_mode) ||
      mutedIds.includes(userId)
    )
    const canPublish = !isHostMuted

    // 核验 9：免费额度 95% 动态硬停止检查（含活跃会话预留缓冲分钟数）
    const projectedMin = Number(usage?.estimated_minutes || 0) + Number(usage?.reserved_minutes || 0)
    const freeLimit = Math.max(1, Number(cfg.monthly_free_minutes || 10000))
    const hardStopMin = Math.floor((freeLimit * Number(cfg.hard_stop_threshold || 95)) / 100)
    if (hasVolcCredentials && projectedMin >= hardStopMin) {
      return jsonResp({
        success: false,
        errorCode: 'QUOTA_HARD_STOP',
        error: `本月免费语音额度已达 ${cfg.hard_stop_threshold}% 安全保护线（预计已用 ${projectedMin}/${freeLimit} 分钟），已停止签发新凭证，实际用量以云端账单为准`,
        usage,
      }, 403)
    }

    // 核验 10：并发活跃逻辑房间数上限（默认 3 个网站房间）与并发在线语音人数上限（默认 15 人）
    const { data: allActive } = await adminDb
      .from('voice_sessions')
      .select('id, room_code, user_id, joined_at')
      .eq('status', 'active')

    const activeOtherRooms = new Set<string>()
    const activeOtherUsers = new Set<string>()
    for (const s of (allActive || [])) {
      if (s.room_code !== roomCode && s.user_id !== userId) activeOtherRooms.add(s.room_code)
      if (s.user_id !== userId) activeOtherUsers.add(s.user_id)
    }

    if (activeOtherRooms.size >= Number(cfg.max_concurrent_rooms || 3)) {
      return jsonResp({
        success: false,
        error: `当前已有 ${activeOtherRooms.size} 个活跃内战语音房间正在使用（达到全站并发房间上限 ${cfg.max_concurrent_rooms}），请等待对方结束后开启`,
      }, 429)
    }
    if (activeOtherUsers.size >= Number(cfg.max_concurrent_users || 15)) {
      return jsonResp({
        success: false,
        error: `当前在线语音人数已满 ${cfg.max_concurrent_users} 人上限`,
      }, 429)
    }

    // 拼装带内部房间 ID、会话版本与机密随机盐的物理 RTC 房间 ID（绝对不用公开 6 位房间码直连！）
    const salt = sanitizeRtcIdSegment(secretRow?.channel_salt || 's0')
    const sessionVersion = Number(vRoom.session_version || 1)
    const rtcRoomId = `vih_r${roomRow.id}_v${sessionVersion}_${salt}_${logicalChannel}`
    const rtcUserId = sanitizeRtcIdSegment(userId)

    // 核验 12：清理并结算同一用户已存在的旧活跃语音会话（防切频道或刷新产生双会话叠加计费）
    const existingMine = (allActive || []).filter((s: any) => s.user_id === userId)
    let reusedSessionId: string | null = null
    for (const oldS of existingMine) {
      if (action === 'renew' && !reusedSessionId) {
        reusedSessionId = oldS.id
        const dur = Math.max(0, Math.floor((Date.now() - new Date(oldS.joined_at).getTime()) / 1000))
        await adminDb.from('voice_sessions').update({ last_seen_at: new Date().toISOString(), duration_seconds: dur }).eq('id', oldS.id)
      } else {
        const dur = Math.max(0, Math.floor((Date.now() - new Date(oldS.joined_at).getTime()) / 1000))
        await adminDb.from('voice_sessions').update({
          left_at: new Date().toISOString(),
          last_seen_at: new Date().toISOString(),
          status: 'closed',
          duration_seconds: dur,
        }).eq('id', oldS.id)
      }
    }

    const providerMode = hasVolcCredentials ? 'volcengine' : 'mock'
    if (!hasVolcCredentials && !cfg.allow_mock_fallback) {
      return jsonResp({ success: false, error: '服务端尚未配置火山引擎 RTC 凭据，且已禁用模拟模式' }, 503)
    }

    let sessionId = reusedSessionId
    if (!sessionId) {
      const { data: inserted, error: insErr } = await adminDb
        .from('voice_sessions')
        .insert({
          room_code: roomCode,
          room_id: roomRow.id,
          user_id: userId,
          logical_channel: logicalChannel,
          rtc_room_id: rtcRoomId,
          session_version: sessionVersion,
          provider: providerMode,
          tab_instance_id: tabInstanceId || null,
        })
        .select('id')
        .single()
      if (insErr) throw insErr
      sessionId = inserted.id
    }

    if (!hasVolcCredentials) {
      return jsonResp({
        success: true,
        mode: 'mock',
        mockReason: '未配置语音凭据，已安全运行于模拟模式',
        rtcRoomId,
        logicalChannel,
        sessionId,
        sessionVersion,
        canPublish,
        usage,
      })
    }

    const ttlSeconds = Number(cfg.token_ttl_seconds || 600)
    const { token, expiresAt } = await generateVolcengineRtcToken({
      appId: rtcAppId,
      appKey: rtcAppKey,
      roomId: rtcRoomId,
      userId: rtcUserId,
      ttlSeconds,
      canPublish,
    })

    return jsonResp({
      success: true,
      mode: 'volcengine',
      appId: rtcAppId,
      token,
      rtcRoomId,
      logicalChannel,
      sessionId,
      sessionVersion,
      canPublish,
      expiresAt,
      usage,
    })
  } catch (err: any) {
    return jsonResp({
      success: false,
      error: (err && err.message) || '语音鉴权服务内部异常',
    }, 500)
  }
})
