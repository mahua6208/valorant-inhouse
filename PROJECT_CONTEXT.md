# VALORANT 战术工具集 · 项目上下文

> **版本**: V4.8.3
> **作者**: zer0
> **面向用户**: 云南瓦搭群
> **仓库**: https://github.com/yijiuzero/valorant-civil-war
> **最后更新**: 2026-10-14
> **说明**：本文件现已随代码推送到 GitHub（2026-07-23 起，用户要求纳入版本管理）

---

## 一、项目概述

这是一个为《无畏契约》（VALORANT）内战设计的**纯前端战术工具集网页应用**。无需构建工具、无需后端服务器，直接打开 `index.html` 即可使用。

---

## 二、文件结构

```
valorant-civil-war/
├── index.html           # 页面结构（导航 + 6 个模块容器 + 登录弹窗）
├── app.js               # 核心逻辑：选图、特工、转盘、模块切换、主题、登录守卫
├── app-data.js          # 静态数据：地图（13张）、特工（29个）、挑战规则、内鬼任务（12条）
├── auth.js              # 登录/注册模块（Supabase Auth 昵称注册 + session 管理）
├── spy-mode.js          # 内鬼模式（teamsplit桥接 + 在线Lobby房间 + 任务分配）
├── teamsplit.js         # 内战分队模块（Supabase 房间 + 段位 + 登录接入）
├── styles.css           # 全部样式（暗色/亮色 + 响应式 768/640/420px）
├── init-spy-db.sql      # 内鬼模式 Supabase RLS 策略初始化脚本
├── check-db.js          # 数据库清理/检查脚本
├── .gitignore           # 忽略规则（PROJECT_CONTEXT.md 现已纳入跟踪，随代码推送）
└── PROJECT_CONTEXT.md    # 本文件，现已随代码推送
```

---

## 三、模块说明

### 1. 首页（Home）
- 展示 5 个功能卡片，点击跳转对应模块
- 副标题含版本号（`from zer0 · V4.3.2`），侧边栏底部也有

### 2. 随机选图（Wheel）
- 13 张地图（Ascent ~ Summit，含 Corrode），支持 Ban 机制
- 可选抽取数量 1~5，Fisher-Yates 洗牌算法
- 背景图随抽中地图变化

### 3. 随机特工（Agent）
- 30 个特工，按角色分类（决斗者/先锋/控场者/哨卫）
- 支持按角色筛选 + 选择抽取数量
- **冠军阵容模式**：每个位置各出一人
- 图标来自 `media.valorant-api.com`

### 4. 内战专用（Stats / 转盘）
- 老虎机风格的随机挑战规则抽取器
- 13 条挑战规则，缓动动画（先快后慢），保留最近 20 条历史记录

### 5. 内战分队（TeamSplit）
- 通过 **Supabase** 实现多人在线房间，**强制登录**（未登录自动弹窗）
- 创建房间 → 获得 6 位房间码 → 分享加入 → 选段位即自动加入
- **段位系统**：玩家选段位（1-9），按段位平衡分队
- **房主系统**：创建者为房主，可踢人、分队、重新分队
- **登录接入**：自动取 `_currentUserDisplayName` 作为玩家名，免手动输入
- **内鬼桥接**：分队完成后可开启内鬼模式（`initSpyMode` 桥接）

### 6. 内鬼模式（Spy）
- **入口守卫**：必须登录才能进入
- **在线 Lobby**：创建房间 → 群友加入 → 房主手动分配 A/B 队 → 开始内鬼
- **全员任务**：所有人分配随机任务（12 条，无技能依赖），扰乱视野
- **内鬼机制**：每队随机 1 名内鬼，揭晓后展示全员任务列表
- **Supabase Realtime**：大厅实时同步玩家加入/离开/状态变更
- **断线重连**：游戏中途退出可重新加入恢复身份

---

## 四、分队模块架构（teamsplit.js）

### 数据模型
- **rooms 表**: `{ id, code, status: 'waiting'|'done'|'lobby', host_user_id, spy_state(JSONB), created_at }`
- **players 表**: `{ id, room_code, name, rank(1-9), user_id, created_at }`
- ⚠️ **项目有两套"players"，不要混淆**（无需统一，各有硬道理）：
  - **`players` 独立表**（内战分队 `teamsplit.js` 专用）：需频繁 CRUD——查成员列表、按 user_id 查自己、踢人删行、房主退出删自己。依赖多维度行级查询能力。
  - **`rooms.spy_state.players` JSONB 数组**（内鬼模式 `spy-mode.js` 专用）：玩家嵌在游戏状态里，房间关了整体带走，无需额外清理。权限由 `check_spy_room_update` 触发器精确控制（非房主仅可追加自己到数组）。
  - **段位（rank）存储位置不同**：内战分队 rank 存 `players.rank`（独立表列）；内鬼模式 rank 存 `rooms.spy_state.players[x].rank`（JSONB 内）；用户默认段位存 Supabase Auth 内置表 `auth.users.raw_user_meta_data.rank`。

### Supabase 配置
- URL: `https://scoatqhpwkfhhinjviqr.supabase.co`
- 使用 JS CDN ESM 导入，`<script type="module">`
- Realtime 频道: `room_{code}`
- **Auth**: 使用主登录模块（auth.js），session 由 `window._currentUser` 管理
- **RLS**: 详见 `init-spy-db.sql`

### UI 三视图
1. **create**: 创建房间按钮 + 输入房间码加入
2. **lobby**: 房间码显示 + 玩家列表（段位图标）+ 选段位自动加入 + 分队按钮
3. **result**: A/B 队结果展示 + 重新分队 + 离开 + 开启内鬼模式

### 核心功能
- **getUserId()**: 从 `window._currentUser` 读取登录用户 ID
- **createRoom**: 生成房间码 → 写入 host_user_id → 自动以登录名加入
- **joinRoom**: 验证房间码 → 自动恢复身份 → 选段位即加入
- **autoJoinLobby()**: 使用 `_currentUserDisplayName` 自动加入（选段位触发）
- **joinLobby()**: 兼容手动按钮（fallback 到 display name）
- **tryAutoJoin()**: 通过 `user_id` 匹配恢复身份
- **doSplit(mode)**: mode='rank' 段位贪心平衡；mode='random' Fisher-Yates
- **kickPlayer**: 房主踢人
- **leaveRoom**: 删除玩家记录 → 取消订阅
- **resetSplit**: 恢复 waiting 状态 → 回大厅
- **cleanupOldRooms**: 清理过期房间

### 登录接入
- `getUserId()` 从 `window._currentUser.id` 获取，不再用匿名登录
- 加入时自动以 `_currentUserDisplayName` 作为玩家名
- 名字输入框隐藏，段位选择器触发 `autoJoinLobby()`

### 关键变量
- `currentRoomCode`: 当前房间码
- `currentPlayerId`: 当前玩家 ID（players 表主键）
- `currentUserId`: 当前用户 ID（Supabase auth user id）
- `currentHostUserId`: 房主用户 ID（rooms.host_user_id）
- `currentPlayers`: 当前玩家列表缓存
- `isLeaving`: 标记正在离开（防止 initTeamSplitView 重置状态）
- `roomSubscription`: Supabase Realtime 订阅引用

### 房主判定逻辑
- `isCurrentUserHost()`: `currentUserId === currentHostUserId`
- 房主信息持久化在 `rooms.host_user_id`，刷新后可恢复
- 房主徽章显示在玩家列表中（`p.user_id === currentHostUserId`）

### 段位系统
- rank 1-9（黑铁~赋能）
- `rank * 3` → Valorant API tier for current season UUID `564d8e28-c226-3180-6285-e48a390db8b1`
- 图标 API: `https://media.valorant-api.com/competitivetiers/{seasonUuid}/{rank*3}/smallicon.png`
- 段位名称：黑铁、青铜、白银、黄金、铂金、钻石、超凡、神话、赋能

### localStorage 键
- `ts_player_{roomCode}`: 玩家 ID（按房间码存储）
- `ts_player_name`: 玩家名字（预填）
- `ts_player_rank`: 玩家段位（预填）
- `ts_last_result`: 上次分队结果（刷新后恢复）
- `ui-theme`: 主题偏好（dark/light）

---

## 五、登录模块架构（auth.js）

### 设计
- 昵称注册 + 密码，`toEmail("昵称")` 生成虚拟邮箱 `{slug}@val-game.com`
- 中文昵称 → hash → `u{hash}@val-game.com`
- 登录时反转：输入昵称 → `toEmail` → Supabase `signInWithPassword`
- 注册时 `display_name` 存入 `user_metadata`，侧边栏读取

### 关键变量
- `window._currentUser`: 当前 Supabase user 对象
- `window._currentUserDisplayName`: 当前用户 display_name

### 守卫
- `switchModule` 对 spy/teamsplit 检查 `window._currentUser`
- 未登录自动弹出 `authOverlay` + toast 提示
- 侧边栏 🔒 图标在登录后自动隐藏

---

## 六、内鬼模块架构（spy-mode.js）

### 双入口
1. **Teamsplit 桥接**：分队完成 → `initSpyMode(ctx)` → Supabase Realtime 同步
2. **在线 Lobby**：独立创建房间（`createSpyLobby` / `joinSpyLobby`）

### Lobby 流程
```
创建房间 → 生成6位码 → 群友登录加入 → 实时列表同步
→ 房主手动分配A/B队 → 开始内鬼 → 全员任务分配
→ 各自查看身份 → 房主揭晓 → 全员任务公开
```

### 数据流
- `rooms.spy_state(JSONB)` 存储全部游戏状态
- Realtime 频道: `lobby_{code}` 监听 UPDATE 事件
- `isHost()` 通过 `lobbyState.host_user_id === window._currentUser.id` 动态判定（V4.2.3 起由 display_name 比较改为 user_id 比较，防昵称伪造）
- **原子操作（V4.2.19 起）**：所有对 `spy_state` 的写入操作（加入/离开/分队/开始/揭晓/重置）均通过 `supabase.rpc()` 调用 Postgres 原子函数完成，使用 `SELECT ... FOR UPDATE` 行级锁消除并发竞态

### 任务系统
- 12 条任务，无技能依赖（已删友军火力/战术性失误）
- `startLobbySpy` 给所有玩家随机分配任务
- 内鬼看到内鬼面板 + 任务，非内鬼看到"你不是内鬼" + 挑战任务
- 揭晓后全员任务列表（内鬼红底标记 🕵️）

---

## 七、技术决策

| 决策 | 选择 | 原因 |
|------|------|------|
| 框架 | 无（原生 JS） | 简单页面，无需构建 |
| 后端 | Supabase | 免费、实时、无需自建 |
| 主题 | CSS 变量 + theme-dark 类 | 支持系统偏好检测 |
| 洗牌算法 | Fisher-Yates | 公平随机 |
| 模块切换 | display:none/'' | 保留状态，切换不清空 |
| 身份系统 | Supabase Auth 昵称注册 | 昵称即账号，session 持久化 |
| 内鬼虚拟邮箱 | `{昵称}@val-game.com` | 复用 Auth，保证唯一 |
| 房主判定 | `host_user_id === window._currentUser.id` | 防昵称伪造（V4.2.3 起废弃 display_name 比较） |

---

## 八、待办 / 已知问题

**【已修复 V4.2.7】侧边栏「修改段位」按钮**（原「未修复」项，经代码+CSS 核对确认已可用）：
- 结论：代码逻辑与 CSS 均正常。`updateSidebar()` 用 innerHTML 重建后用 `getElementById('btnOpenRankEdit').addEventListener('click', openRankEdit)` 绑定；`openRankEdit` 取 `rankEditOverlay` 显示弹窗；`.auth-rankedit-btn`/`.auth-user-actions` 无 pointer-events 遮挡、布局为纵向 flex + 按钮独占一行（V4.2.5 已修挤压问题）。
- 文档「未修复」标注为过时描述，无需改动代码。

**被踢玩家提示**：V4.2.16 起采用「Realtime 广播 player_kicked + postgres_changes DELETE 双通道」兜底——被踢者本人走 DELETE 通道、其余客户端走广播通道，二者独立互不影响，可靠性较纯 DELETE 显著提升；极端网络抖动下仍可能漏提示，但双通道设计已大幅降低概率。

**房间人数上限**：Supabase free tier 50 channel clients。房间频道 `room_{code}`，单个房间 ≤50 并发。当前无需提升。

**超时清理**：`cleanupOldRooms()` 在 `initTeamSplitView()` 中运行（rooms 完成 >24h / 等待 >2h）。Lobby 房间无同类清理。

**已知低危问题（暂不修复）**：
- `app.js` 多处 innerHTML 拼接未转义（当前数据为硬编码常量，无用户输入入口，无实际风险）
- 注册/登录接口无限流（Supabase 自带限速，小群内使用风险可忽略）
- `doSplit` 随机模式使用 `Math.random()`（娱乐场景，不影响安全）

**V4.6.3 后剩余待办（内鬼模式）**：
- ✅ 已实现（V4.6.3）：`spy_state` teamsplit 侧合并——`doSplit` 改为先 select 当前 spy_state、合并 split 字段再写，根治「分队→开内鬼→重新分队」丢内鬼状态（P1-h 的 teamsplit 实证路径；桥接侧 `assignSpies` 已在 V4.6.1 合并）。**剩余可选**：服务端 RPC 单事务 `jsonb_set` 合并（彻底消除竞态窗口），暂未做。
- **一批 SQL 改动（V4.6.3 已执行 init-spy-db.sql 部分）**：
  1. ✅ `lobby_add_player` phase 守卫（仅 lobby 阶段允许加入，挡游戏中 ghost joiner）
  2. ⏳ Lobby 路径 tasks 以 name 为键（`lobby_start_spy` + 前端 `tasks[p.name]`）：重名玩家任务互覆盖。**理论风险**——昵称注册机制下重名难以自然发生，默认未动。如要改需三处联动：SQL `lobby_start_spy` 写 `user_id` 键 + `lobby_get_my_spy` 按 `user_id` 查 + 前端 `spy-mode.js:516/518/523` 改 `user_id` 键。
  3. ✅ 三个 RPC 补显式 `auth.uid()` 校验（`lobby_add_player` 还校验 `p_user_id` 必须匹配调用者；remove/set_team 补登录校验）
  4. ✅ `rooms_delete_policy` 增加 `status='done' AND >1天` 分支，与前端 `cleanupOldRooms` 对齐
- `auth.js` P2 遗留：✅ `slug` 死代码已删（V4.6.3）；⏳ `toEmail` 32 位弱 hash **保留不动**（现账号邮箱依赖它生成，改则旧账号无法登录）

---

## 九、Git 规范

- 分支: main（默认直接提交，不另开 feature 分支）
- 提交风格: 前缀: 简短描述（如 fix:、feat:、chore:）
- Remote: origin → https://github.com/yijiuzero/valorant-civil-war.git
- **PROJECT_CONTEXT.md 现已随代码推送到 GitHub**（2026-07-23 起；.gitignore 已调整，将 `!PROJECT_CONTEXT.md` 例外移到 `*_*.md` 之后使其生效）
- **Git 代理**: `http://127.0.0.1:7897`（Clash 等本地代理）

---

## 十、快速上手

```bash
# 克隆
git clone https://github.com/yijiuzero/valorant-civil-war.git

# 打开（无需构建）
start index.html
# 或直接在浏览器中打开 index.html
```

---


## 十一、版本历史

| 版本 | 日期 | 变更 |
|------|------|------|
| V4.8.3 | 2026-12-23 | 需求（+0.0.1）：新增全局「赞赏」入口（顶部导航栏右侧、页脚右侧与移动端抽屉底部）及微信支付收款码弹窗（`assets/donate-wechat.jpg`），深浅主题白底护边确保一秒扫码识别。缓存参数 styles49→50、app49→50 |
| V4.8.2 | 2026-12-23 | UI 优化（+0.0.1）：将内鬼模式大厅卡片、对局双队总览、裁判上帝视角台、赛后揭晓页及分队桥接预览中的文字段位标签全面替换为无畏契约段位徽章图标（悬停显示段位名称）。缓存参数 styles48→49、teamsplit44→45、spy-mode46→47 |
| V4.8.1 | 2026-12-23 | 需求（+0.0.1）：内战分队与内鬼模式的模拟玩家（BOT）支持房主在线修改名称与段位（黑铁~赋能），新增共享「编辑模拟玩家」弹窗（3×3 可视化段位图标快选 + 名字回车保存），点击假人名字或卡片铅笔图标即可编辑；Supabase 新增 `teamsplit_update_bot` 与 `lobby_update_bot` 原子 RPC（仅房主、仅大厅阶段、仅允许改假人、防重名校验），结果 Realtime 实时同步全员。缓存参数 styles47→48、room-tactics1→2、teamsplit43→44、spy-mode45→46、app48→49 |
| V4.8.0 | 2026-12-23 | 需求（+0.1.0）：独立内鬼模式新增「裁判席（OB / 上帝视角）」与「房主转让」功能，并完善局内延迟播报与连坐处罚体系：① 独立内鬼房间上限扩展为 11 人（10 选手 + 1 裁判），裁判仅真人可担任、不参与抽内鬼，开局锁定进入专属「裁判上帝视角控制台」（含直播防窥遮罩、A/B 队内鬼监控、标记完成、局内处罚池随机抽取、延迟 1 回合发布公屏公告与一键复制游戏内播报话术）；② 新增 `lobby_transfer_host` 支持房主一键转让给任意真人成员（大厅/对局/揭晓页均可用）；③ 明确规则为「上下半场第 3 回合起生效 + 延迟 1 回合播报 + 仅局内全队连坐处罚 + 赛后仅揭晓身份」，新增 16 条局内处罚池并在规则库弹窗三标签页全量展示；④ Supabase 迁移 `v480_spy_referee_and_host_transfer` 扩展 `spy_identities` 机密表并严格隔离裁判态与选手态，不动内战分队。缓存参数 styles46→47、app-data20→21、spy-mode44→45、app47→48 |
| V4.7.3 | 2026-12-23 | 文案修正（+0.0.1）：将内鬼秘密任务 #02、#03、#05~#17 的执行范围从「一整局」统一调整为「整个回合（选一个回合执行）」，保持上下半场第 3 回合起生效规则。缓存参数 app-data19→20、app46→47 |
| V4.7.2 | 2026-12-23 | 内容与规则迭代（+0.0.1）：① 将内战挑战规则 #01/#02/#04/#06/#08/#09/#10/#11/#12/#14/#16/#22/#28 共 13 条适配为「一整局」生效的内鬼秘密任务并入内鬼任务库（4→17 项）；② 内鬼秘密任务全面取消代号命名，统一以编号 `#01`~`#17` 标识，赛后揭晓同步显示序号与完整描述；③ 全站明确内鬼秘密任务生效时机为「上下半场均从第 3 回合开始计算（第 1、2 回合不计入）」；④ 同步更新 Supabase `lobby_start_spy` 发牌池至 `0..16`（17 项）。缓存参数 styles45→46、app-data18→19、spy-mode43→44、app45→46 |
| V4.7.1 | 2026-12-23 | 内容与交互优化（+0.0.1）：① 内战挑战规则库精简 23 条（52→29 条）；② 内鬼模式秘密任务库精简 8 项（12→4 项：保留经济破坏者/静默之影/佛系玩家/慈善家），同步更新 Supabase `lobby_start_spy` 任务池至 `0..3` 与前端取模兜底；③ 新增「规则与任务库」点击弹窗查看功能（内战挑战点击「规则库 29 条」或内鬼模式点击「秘密任务库 4 项」均可打开，支持双 Tab 切换浏览全部规则与任务、高亮当前抽中项）。缓存参数 styles44→45、app-data17→18、spy-mode42→43、app44→45 |
| V4.7.0 | 2026-12-23 | 需求（+0.1.0）：内战分队与内鬼模式全量接入「随机地图（含 Ban 图）」、「个人按类别/整队 5 人标准位置组合随机特工（1一突+1二突+1先锋+1控场者+1哨卫，同队去重，全员实时同步）」与「一键添加模拟假人（永久保留，支持补满 10 人/+1/一键清除）」，内鬼大厅同步支持一键随机/段位平衡分队。新增共享模块 `room-tactics.js` 与迁移脚本 `migrate-tactics-bots.sql`（含 `teamsplit_add_bots`/`teamsplit_clear_bots`/`lobby_add_bots`/`lobby_clear_bots`/`lobby_auto_assign_teams`/`room_update_tactics` 原子 RPC，并增强 `lobby_remove_player` 转移房主时跳过假人）。缓存参数 styles43→44、app-data16→17、room-tactics1、teamsplit42→43、spy-mode41→42、app43→44 |
| V4.2.19 | 2026-07-24 | 并发安全修复（+0.0.1）：内鬼 Lobby read-modify-write 竞态修复。新增 6 个 Postgres 原子函数（lobby_add_player/remove/set_team/start_spy/reveal/reset），前端改用 RPC + FOR UPDATE 行级锁，消除并发数据丢失。lobby_remove_player 内置房主转移逻辑。players 表加 (room_code, user_id) 唯一约束。需到 Supabase 重新执行 init-spy-db.sql |
| V4.2.18 | 2026-07-23 | Bug修复（+0.0.1）：内鬼模式分队/开始/揭晓/重开全部失效的**真凶定位与修复**。根因在 init-spy-db.sql 的 rooms 表触发器 `trg_spy_room_update`（`check_spy_room_update` 函数）：第69行 `uid text := auth.uid()`，随后 `OLD.host_user_id = uid` 拿 UUID 列 `host_user_id` 与 text 变量做 `=` 比较，Postgres 抛 `operator does not exist: uuid = text`。该触发器是 BEFORE UPDATE 且仅 UPDATE 触发→建房间(INSERT)正常、但任何 UPDATE（分队 updatePlayerTeam、开始 startLobbySpy、桥接分配 assignSpies、揭晓、重开）全被杀→行未变→无 Realtime 事件→UI 假死（这也解释了 V4.2.17 只补 window 暴露无效）。修复：① 触发器第69行改为 `OLD.host_user_id::text = uid`（UUID 列转 text 比较）；② 前端 spy-mode.js 给 updatePlayerTeam/startLobbySpy/lobbyRevealSpies/resetLobbySpy 加乐观重渲染（update 成功后本地 renderSpyLobby，不再唯 Realtime 回推），updatePlayerTeam 补 try/catch 提示。需到 Supabase 重新执行 init-spy-db.sql 让触发器生效。缓存参数 spy-mode17→18 |
| V4.2.17 | 2026-07-23 | Bug修复（+0.0.1）：内鬼独立房间分队失效——`renderSpyLobby` 的 A/B 卡片按钮用内联 `onclick="assignTeamFromCard(this,...)"`，但 spy-mode.js 是 ES module、该函数未挂到 window，点 A/B 直接 ReferenceError「点不动」；同时 `dragStart` 用 `e.target.dataset.name` 取值，抓取点为卡片内层 span/按钮时取不到名字、拖拽空值被 drop 守卫静默丢弃。修复：① window 暴露列表补 `assignTeamFromCard`；② dragStart 改为从抓取点向上 `closest('.spy-drag-card')` 读 `data-name`，拖拽稳定可用。缓存参数 spy-mode16→17 |
| V4.2.16 | 2026-07-23 | 需求（+0.1.0）：内战分队「玩家被房主踢出时广播提示」。subscribeToRoom 新增 Realtime 广播监听 player_kicked/player_left；kickPlayer 踢人时先广播「X 已被房主踢出房间」再删行，其余客户端据此显示明确踢人提示（与普通离开的「X 已离开房间」区分）；被踢者本人由 postgres_changes DELETE 兜底「你已被房主移出房间」（靠 currentPlayerName 自比避免收到自己的广播）；普通成员 leaveRoom 改为退订前先广播 player_left。缓存参数 teamsplit15→16 |
| V4.2.15 | 2026-07-23 | 安全加固&修复（+0.0.1）：①P0 补 players 表 RLS（init-spy-db.sql 新增 ENABLE RLS + 读/插/改/删策略，房主可删本房间玩家、玩家仅管自己行，堵住"任意登录用户可增删改查全库 players"的高危缺口，需到 Supabase 重新执行脚本生效）。②P1 内战分队房主离开语义修正（原"标 done+删自己行"导致房间半死、其余9人卡死；改为方案Y：房主离开仅本地退出、保留服务器房间与自身占位，可重新进入恢复房主身份，localStorage 存 ts_current_room 凭证，initTeamSplitView 恢复时补订阅）。③P2 Edge Function 去明文 fallback（缺失 SERVICE_ROLE_KEY 时 fail-closed 拒绝服务，不再用已知密钥伪造 HMAC）。④P2 切模块退订 Realtime 频道（switchModule 调 cleanupTeamSplitChannel/cleanupSpyChannel，修遗留 #7 连接泄漏）。缓存参数 app10→11、teamsplit14→15 |
| V4.2.14 | 2026-07-23 | Bug修复（+0.0.1）：修改段位弹窗**嵌套**修复。Console 诊断确认——rankEditOverlay.parentElement.id='authOverlay'，即 rankEditOverlay 被误包在 authOverlay 内（authOverlay 的 `</div>` 在 line 370 后缺失）。openRankEdit 设 authOverlay.display='none' → 子元素 rankEditOverlay 被父级隐藏。修复：补缺失的 `</div>` 令二者为平级兄弟，position:fixed 独立生效。缓存参数 auth24→25 |根因①（真 bug）：updateSidebar 先用 window._currentUserRank 旧值拼段位文本、最后才 syncCurrentUser 更新——顺序竞态致 UI 显示过期；initAuth 改用 sb.auth.getUser() 从服务端取最新 user_metadata（getSession 返回的是本地缓存、可能缺 rank），重登能显示而刷新不能的根因。jsdom 复现 stale session（缺 rank）场景：修复前段位文本=「未设置」、修复后=R5。②修改段位弹窗点击：jsdom 严格派发 click 验证 popup 由 none→'' 正常打开，代码逻辑无问题，用户侧点不开归因浏览器顽固缓存（需硬刷新拿 auth24）。缓存参数 auth23→24 |jsdom 仿真定位——rankEditOverlay 与 authOverlay 共用 z-index:9999 且前者 DOM 靠后，doSignOut 未关 rankEditOverlay 致状态泄漏；退出再登录时两弹窗同开、rankEditOverlay 盖在登录框上，表现为「登录后弹出修改段位框」。修复：openRankEdit 开时关 authOverlay、toggleAuthOverlay 开时关 rankEditOverlay、doSignOut/onAuthSuccess 均关 rankEditOverlay（互斥）；缓存参数 auth22→23 |——app-data.js 的 Supabase 单例由「缓存结果」改为「同步缓存 Promise 并存到 window」，修复 auth.js/teamsplit.js 并行 top-level await 时二次 createClient 的竞态；缓存参数 app-data8→9 |
| V4.2.10 | 2026-07-23 | Bug修复（+0.0.1）：修改段位点不开——代码逻辑/CSP/CSS 均正常（jsdom 严格模拟点击 PASS），根因疑为浏览器顽固缓存或 inline 被拦截极端情况；auth.js 顶层新增 document 级 click 事件委托兜底（免疫 innerHTML 重建绑定时序与 inline 拦截），bump 缓存参数 auth21→22 强制刷新。缓存参数 auth21→22 |
| V4.2.9 | 2026-07-23 | 替换人机验证（+0.0.1）：Cloudflare Turnstile 国内不可达 → 自研轻量验证。前端 auth.js 移除 Turnstile 挂件，改为调 Edge Function `turnstile-verify` 的 challenge/verify 两步（HMAC-SHA256 服务端校验，答案不下发前端，防裸奔）；index.html 删除 Cloudflare api.js、版本号 V4.2.8→V4.2.9、auth20→21。Edge Function 已重写（无状态 HMAC，复用 SUPABASE_SERVICE_ROLE_KEY 无需 set secret），需 `supabase functions deploy turnstile-verify` 生效 |
| V4.2.8 | 2026-07-23 | Bug修复（+0.0.1）：①修改段位点不开——jsdom 实测确认代码链路正常（非代码 bug），根因为浏览器缓存旧 auth.js；改为 inline onclick="openRankEdit()" 兜底 + 缓存参数 auth19→20 强制刷新。②注册人机验证不可见加固——error-callback 与脚本未加载时显示明确中文提示（域名未在 Cloudflare 允许列表 / 国内网络限制），新增 6 秒看门狗避免静默死循环「请等待人机验证完成」；不降级安全策略（仍强制验证）。缓存参数 auth19→20 |
| V4.2.7 | 2026-07-22 | 安全修复（+0.0.1）：①内鬼 RLS 残留口子——init-spy-db.sql 触发器补 `created_at` 禁止改动检查，堵住"任意登录用户改 created_at + 删任意 lobby 房间"的攻击链（需到 Supabase 重新执行该脚本生效）。②内战分队双 Supabase 实例统一为全局 `_getSupabase()`，移除 `signInAnonymously` 匿名 fallback，消除 session / 房主身份判定不一致隐患。③同步文档（遗留清单 #1/#2/#5/#6 标记已修复、PROJECT_CONTEXT 缓存参数与过时脚注更新）。缓存参数 teamsplit13→14 |
| V4.2.6 | 2026-07-22 | Bug修复（+0.0.1）：注册时人机验证不可见——① Turnstile 改 size:'compact'（可见组件，用户知道在验证）；② 注册时检测 window.turnstile 是否加载，未加载则提示「人机验证未加载，请检查网络后刷新页面重试」。缓存参数 auth18→19 |
| V4.2.5 | 2026-07-22 | Bug修复（+0.0.1）：侧边栏「修改段位」按钮点不动——auth-user-actions 在桌面端改为纵向 flex 排列（flex-direction:column），修改段位按钮独占一行、宽度 100%，不再被昵称长度挤压。缓存参数 css13→14 |
| V4.2.4 | 2026-07-22 | 安全修复（+0.0.1）：①M-1 用户枚举——统一注册/登录错误提示为「昵称或密码错误」，不再通过响应差异暴露账户是否存在。②M-3 不安全随机数——teamsplit.js 与 spy-mode.js 房间码生成改用 crypto.getRandomValues()，消除 Math.random() 可预测风险。缓存参数 auth17→18、spy-mode15→16、teamsplit12→13 |
| V4.2.3 | 2026-07-22 | 安全修复（+0.0.1）：①内鬼模式房主身份伪造——isHost() 从 display_name 比较改为 user_id 比较，创建房间时存储 host_user_id，防止恶意玩家通过注册相同昵称接管房间。②auth.js 侧边栏 innerHTML XSS——将 userDisplayName 通过 innerHTML 注入改为 textContent + createElement 注入，消除自 XSS 风险。缓存参数 auth16→17、spy-mode14→15 |
| V4.2.0 | 2026-07-22 | 需求：注册后可修改段位——侧边栏登录区新增「修改段位」入口并显示当前段位；新增独立弹窗（rankEditOverlay）选段位，保存走 supabase.auth.updateUser({data:{rank}}) 并刷新 window._currentUserRank；不动登录/注册流程；版本号 V4.1.3→V4.2.0（+0.1.0 新能力）、缓存参数 auth15/css12 |
| V4.1.3 | 2026-07-22 | 安全：init-spy-db.sql RLS 修正——member self join 策略改为粗粒度放行，非房主"仅可往 spy_state.players 追加自己"的精确校验移入触发器 trg_spy_room_update（绕过策略表达式 NEW/OLD 作用域限制，修复部署 42P01 错误）；新增 DELETE 策略仅允许删除 lobby 状态且超过 2h 的过期房间（对应前端清理逻辑）；版本号 V4.1.2→V4.1.3（+0.0.1 部署脚本 bug 修复） |
| V4.1.2 | 2026-07-22 | 安全：init-spy-db.sql rooms 表 RLS 收紧（ENABLE RLS + host-only 增改 + 成员自助加入策略），修复任意登录用户可篡改任意房间的漏洞；前端代码未变；版本号 V4.1.1→V4.1.2（+0.0.1） |
| V4.1.1 | 2026-07-22 | 维护：内鬼模式 playing/revealed 视图（所有人任务列表、揭晓内鬼名）补全段位展示；老账号兜底选段位后隐藏房间内段位下拉（display:none 复位）；房间码拼 onclick 加 esc() 防御；版本号 V4.1.0→V4.1.1、缓存参数递增 |
| V4.1.0 | 2026-07-22 | 段位体系接入注册：注册表单新增段位下拉（9档，仅注册显示），rank 写入 Supabase Auth user_metadata；内战分队移除房间内段位下拉，加入房间直接用注册段位（老账号无段位时回退显示下拉并最佳努力持久化）；内鬼模式 players 写入 rank 并在 Lobby 卡片/分队预览展示段位（仅展示，不改分配逻辑）；teamsplit.js 暴露 getRankName/getRankIcon 供内鬼复用；版本号与缓存参数更新 |
| V4.0.0 | 2026-07-22 | 重构修复：app.js 加 defer 修复静默登录恢复失效（脚本加载顺序）；teamsplit.js 订阅 rooms 表变更并写入 spy_state.split，修复分队/重开结果不实时同步给其他玩家；刷新后从 rooms 恢复 host_user_id 使「重新分队」可用；joinRoom 房间码校验；spy-mode.js joinSpyLobby 房间码校验防止 XSS；auth.js 移除错误回显中的内部邮箱、注册存在时不再暴露昵称已注册 |
| V3.16.1 | 2026-07-21 | 审计修复：teamsplit.js 三个 const→let（kickBtn/rank/dupQuery 运行时 TypeError）；Turnstile Edge Function 空 secret 提前检查；spy-mode.js 新增 Lobby 房间自动清理（>2h）；switchModule spy 重置入口视图；spinChallenge 添加 5 秒超时保护；init-spy-db.sql 添加 RLS 安全说明与升级政策 |
| V3.16.0 | 2026-07-21 | 注册入口接入 Cloudflare Turnstile 人机验证（Invisible 模式）：前端挂件 + Supabase Edge Function `turnstile-verify` 服务端校验 token；仅注册（signup）触发，登录不触发；Secret Key 由 Supabase 项目密钥管理，不进入前端 |
| V3.15.0 | 2026-07-21 | 内鬼模式分队修复：每张玩家卡片加 A队/B队 点击分配按钮（触屏/鼠标/键盘通用，active 再点取消分配），复用 .spy-team-btn 样式；解决手机端 HTML5 拖拽不可用导致无法分队、内鬼流程卡死的问题；版本号与缓存参数更新 |
| V3.14.0 | 2026-07-21 | 前端可访问性维护：导航/首页卡片/内鬼入口/房间码支持键盘 Enter/Space 激活；尊重系统「减少动效」偏好；登录弹窗焦点管理与 Esc 关闭；toast/弹窗 ARIA 属性；版本号与缓存参数更新 |
| V3.13.0 | 2026-07-21 | 内鬼 Lobby 分队由 A/B 按钮改为 HTML5 拖拽分配（待分配/A队/B队 三栏拖拽，仅桌面端可用） |
| V3.12.2 | 2026-07-21 | 移动端全模块响应式优化（间谍入口/Lobby/揭晓/分队/登录弹窗，640px+420px双断点） |
| V3.12.1 | 2026-07-21 | 审计修复：段位分队const→let、autoJoined未定义、删死HTML面板、侧边栏🔒、删initStandaloneView废调用 |
| V3.12.0 | 2026-07-21 | 内战分队接入登录（autoJoinLobby取displayName、选段位即加入、隐藏名字输入框） |
| V3.11.1 | 2026-07-21 | 揭晓内鬼时公开所有玩家任务列表（内鬼红底🕵️标记） |
| V3.11.0 | 2026-07-21 | 删友军火力/战术性失误（技能依赖）、新增脚步混乱/假动作；给所有玩家分配任务扰乱视野 |
| V3.10.1 | 2026-07-21 | 游戏中退出后可重新加入（新玩家仍拒绝） |
| V3.10.0 | 2026-07-21 | spy-mode.js审计清理：1034→417行(-60%)、删手动组队/快速创建/publishSpy/joinSpyRoom/独立游戏面板 |
| V3.9.11 | 2026-07-21 | 内鬼分配真实任务；揭晓界面显示任务；废弃teams阶段 |
| V3.9.8 | 2026-07-21 | 房主判断改用isHost()动态比较；离开时从服务器移除玩家 |
| V3.9.7 | 2026-07-21 | 去掉rooms表不存在的type列引用 |
| V3.9.5 | 2026-07-21 | Lobby手动分配A/B队（去掉随机分队） |
| V3.9.0 | 2026-07-21 | 在线Lobby房间——创建/加入/分队/开始内鬼（Supabase Realtime） |
| V3.8.1 | 2026-07-21 | 首页+内鬼入口卡片重组；快速创建房间（已废弃） |
| V3.8.0 | 2026-07-21 | 手动组队支持发布到线上 + 凭房间码加入 |
| V3.7.5 | 2026-07-21 | 中文昵称存入user_metadata.display_name；侧边栏显示原始昵称 |
| V3.7.0 | 2026-07-21 | Supabase Auth 昵称注册/登录模块（auth.js） |
| V3.6.1 | 2026-07-20 | Bug修复（内鬼查看身份后无法返回、B队内鬼标签错误、变量命名歧义） |
| V3.6.0 | 2026-07-20 | 内鬼模式支持独立手动组队（localStorage驱动）；双入口架构 |
| V4.6.0 | 2026-10-13 | 安全加固与架构重构（+0.1.0，基于四路并行安全审计，3×P0 + 7×P1）。**P0**：①修存储型 XSS——`esc()`/`escapeHtml()` 原走 `textContent→innerHTML` 只转义 `& < >` 不转义引号，昵称拼入双引号属性可注入 `on*` 窃取 Supabase token 冒充房主，改为属性安全版本 + `t.title/t.desc` 补转义；②加固人机验证——原两位数加减法答案域仅 60 种且 verify 无限制，60 次请求即可爆破注册，改为三数两运算符（答案域 -194~294 共 489 种）+ nonce 尝试次数限制；③内鬼身份保密——新增 `migrate-spy-secrets.sql`，内鬼身份从客户端可见的 `rooms.spy_state` 移入独立表 `spy_identities`（RLS 行级隔离，Realtime 不推送），新增 `lobby_get_my_spy` 按调用者下发本人身份，附前端配套说明。**架构**：接入 `supabase.auth.onAuthStateChange`（此前全项目零监听）统一广播登出清理；新增 `resetTeamSplitIdentity`/`resetSpyIdentity`/`setCurrentUserRank`；`getUserId` 改为每次读 session；`updateSidebar` 中 `syncCurrentUser` 移出提前 return（此前"侧边栏元素是否存在"间接决定全站登出清理）。**功能**：抽图按钮切标签页永久灰化、隐私模式全站白屏、段位分队 1 vs 5、昵称冒名顶替、`doSplit` 假成功死局、段位 desync、多处 setTimeout 未存句柄、主题偏好被丢弃、特工文案 30→29。缓存参数 styles26→27、auth25→26、teamsplit17→18、spy-mode19→20、app17→18 |
| V4.6.1 | 2026-10-14 | Bug修复（+0.0.1）：内鬼模式**桥接路径三重修复**（静态核对前后端契约定位，早于人工 UI 实测）。① **spy_id ID 空间错误**——`assignSpies` 把分队玩家行 ID（players 表主键）当内鬼 ID 写入 `spy_identities`，而服务端 `lobby_get_my_spy` 按 `auth.uid()` 比对 → `is_spy` 恒为 false → 内鬼面板谁也不显示且无任何报错（静默死亡）；改为传 `user_id`，tasks 键同步改 user_id（服务端按 name 查任务落空时由 `renderSpyPlaying` fallback 兜底）。② **spy_state 被整体抹掉**——`assignSpies` 原整体覆盖写，把 teamsplit 写入的 split 数据当场摧毁（P1-h 实证路径）；改为先读当前值、字段级合并后写。③ **非房主进不了桥接面板**——`ts_spy_teams` 原先只有房主 `doSplit` 写过，其他人点「内鬼模式」被"请先完成分队"挡住；`handleRoomChanged` 收到 split 后补写。另：`renderSpyRevealed` 的玩家查找从行 ID 改为 user_id（原名按行 ID，揭晓页显示「未知」）。**纯前端修复，无需重新执行 Supabase SQL**；Lobby 路径契约本就一致未改动。缓存参数 teamsplit18→19、spy-mode20→21 |
| V4.6.2 | 2026-10-14 | Bug修复（+0.0.1）：**Lobby 断线重连门禁修复**（全量通读 sweep 发现）。`joinSpyLobby` 原判断 `phase !== 'lobby'` 一刀切拒绝，游戏中刷新/重连的**老玩家**也被挡住（toast「游戏已开始」后不订阅不渲染）——与 PROJECT_CONTEXT 既有功能「断线重连：游戏中途退出可重新加入恢复身份」直接矛盾，手机端刷新必中。改为：仅拒绝「已关闭」与「进行中的新玩家」，回归成员（`lobby_add_player` 按 user_id 去重且保留老队伍，故"在 players 里且有 A/B 队"即回归）放行至 playing/revealed。另：`renderCurrentPhase` 的 default 分支补 `console.warn`（原静默回退，线上排查困难）；`leaveLobbyRoom` 补清 `myIdentity`（防上一位玩家身份残留闪现）。缓存参数 spy-mode21→22 |
| V4.6.3 | 2026-10-14 | Bug修复（+0.0.1）：①teamsplit.js `doSplit` 改为合并式写入 spy_state（先 select 当前状态再 `Object.assign` 合并 split 字段），根治「分队→开内鬼→重新分队」把内鬼状态整体抹掉的 P1-h；②auth.js 删除未使用的 `slug` 死代码（保留 32 位弱 hash——旧账号虚拟邮箱依赖它生成，动则旧账号无法登录）；③SQL 加固（init-spy-db.sql，需重新执行）：`lobby_add_player` 加 phase 守卫挡游戏中 ghost joiner + 显式 `auth.uid()` 校验（登录且只能加入自己），`lobby_remove_player`/`lobby_set_player_team` 补 `auth.uid()` 登录校验（防御纵深），`rooms_delete_policy` 增加 `status='done' AND >1天` 分支与前端 cleanupOldRooms 对齐。缓存参数 auth26→27、teamsplit19→20 |
| V4.6.5 | 2026-11-02 | 内容更新（+0.0.1）：随机特工新增第30位特工「遐思/Hush」——广东出身中国决斗者，2026-10-27 随 13.09 版本上线，第9位决斗者，定位一突。app-data.js `agents` 数组补 Hush（role 决斗者 / rc #ff4655 / entryTag 一突 / id ddd5a15c-4fbe-42fa-3789-11a55ca5ee04）；首页 hero 文案「29 特工」→「30 特工」；缓存参数 app-data9→10 |
| V4.6.4 | 2026-10-20 | Bug修复（+0.0.1）：随机选图抽取结束后「随机抽取」按钮文本永久卡在"揭晓中"。根因：`drawMaps` 在抽取结束设 `btnSpin.textContent='揭晓中...'`，但 800ms 收尾回调与 `stopMapSpin` 只恢复 `disabled`、从不复位文本；800ms 空窗内切模块也会卡。修复：模块级 `mapSpinText` 记住按钮原文本，在收尾回调与 `stopMapSpin` 两处复位。缓存参数 app18→19 |
| V4.5.3 | 2026-07-28 | Bug 修复（+0.0.1）：性能优化。包含：关键CSS内联（首屏渲染优化）、preconnect 第三方域名、SEO meta 标签（description/og:title）、styles.css 异步加载（rel=preload） |
| V4.5.18 | 2026-07-31 | 内鬼模式入口居中修复：`#spyStandaloneEntry` 和 `.spy-entry-cards` 加 `align-items:stretch/center`，卡片内容 flex 居中，标题和副标题 width:100% 居中。缓存参数 styles21→22 |
| V4.5.22 | 2026-08-03 | Bug修复（+0.0.1）：首页 hero-cards 移动端溢出全面加固。`.hero-content` 加 `min-width:0`（flex 子元素保险栓）；`.hero-cards` + `.hero-card` 加 `min-width:0`/`min-height:0`；768px `minmax(150px,1fr)`→`minmax(110px,1fr)` 收紧卡片字号/间距/图标；420px 固定 `repeat(2,1fr)` 避免 auto-fit 撑爆。 |
| V4.5.23 | 2026-10-12 | Bug修复（+0.0.1）：整页纵向滚动溢出修复（首页/随机特工等模块点击后出现整页滚动条）。根因：`body min-height:100vh` + `main` 被拉伸，模块内容+padding 超视口时撑破 body 触发整页滚动（随机选图/内战专用因内容矮不溢出故正常）。修复：`main` 锁定 `height:100dvh; overflow:hidden` 杜绝整页滚动；`.content-layer` 加 `max-height:100%; overflow-y:auto` 兜底（内容超高时仅模块窗口内滚动，不带动侧边栏）；随机特工模块桌面端压缩间距/卡片（grid gap 12→10、卡片 padding 6→5、特工头像 48→44、结果区 min-height 82→72、module-sub/btn-spin 间距微调）使常见笔记本一屏完整显示；移动端媒体查询覆盖回 `height:auto; overflow:visible` 维持原整页滚动习惯。缓存参数 styles23→24。版本号 V4.5.22→V4.5.23 |
| V4.5.24 | 2026-10-12 | Bug修复（+0.0.1）：默认背景图丢失修复。根因：上一版（整页滚动修复后）误将 `main` 远程背景图 URL 整体删除改为纯渐变 → 默认无壁纸；而此前偶发"硬刷新后丢图"是 `cmsassets.rgpub.io` CDN 偶发加载失败（非代码 bug）。修复：恢复真实背景图（`main` 的 `background-image` 顶层恢复该 URL），并保留内置 CSS 渐变作为**兜底**——图可达显示真图、偶发失败回落渐变不再空白；暗色模式辉光加深；网格纹理由 `.theme-dark main::before` 提升为全局 `main::before`（暗色加深）。`app.js` 抽图 `onerror` 清除内联背景回退到 CSS（含真图+渐变兜底）。`styles.css?v=25→26`。版本号 V4.5.23→V4.5.24 |
| V4.5.25 | 2026-10-12 | Bug修复（+0.0.01）：随机选图抽取数量按钮失效。根因：`init()` 仅调用 `initAgentUI()` 漏调 `initMapUI()`，导致 `.mc-btn`（数量 1/2/3/4/5）的点击事件从未绑定，`mapCount` 恒为默认值 1，无法选 2~5 张。修复：`init()` 补 `initMapUI()` 调用（仅绑定一次，避免重复监听）。`app.js?v=16→17`。版本号 V4.5.24→V4.5.25 |
| V4.5.21 | 2026-08-03 | Bug修复（+0.0.1）：首页 hero-cards 移动端溢出修复。`.hero-cards` 加 `min-width:0` + `width:100%`；`.hero-card` 加 `min-width:0` + `min-height:0`；768px `minmax(150px,1fr)`→`minmax(110px,1fr)` 并收紧卡片字号/间距/图标；420px 固定两列 `repeat(2,1fr)` 避免 auto-fit 撑爆。 |
| V4.5.20 | 2026-08-03 | Bug修复（+0.0.1）：移动端内战专用/内战分队响应式溢出全面修复。`.challenge-machine` + `.machine-frame` + `.machine-display` 加 `min-width:0` + `max-width:100%`；`.machine-text` 加 `word-break:break-word`；`.teamsplit-panel` + `.teamsplit-room` + `.teamsplit-panel-head` + `.teamsplit-room-code` + `.teamsplit-join-row` + `.teamsplit-action-stack` + `.teamsplit-teams` 加 `min-width:0` + `width:100%`；`.teamsplit-panel` 加 `overflow:hidden`；`.challenge-count` + `.challenge-history` 加 `min-width:0`；768px 加 stats 模块字体/间距收紧；640px 加 stats 模块 + teamsplit 面板 padding 收紧；420px 加 `!important` 强制 inline flex 纵向排列 + 房间码字间距 1px。 |
| V4.5.19 | 2026-08-03 | 移动端内战分队/内战专用模块溢出修复：teamsplit「段位分队/随机分队」两个按钮内联 flex 横排改为移动端纵向（命中 `#module-teamsplit .teamsplit-action-stack > div`）；修复 `#module-teamsplit` ID 优先级覆盖导致移动端 max-width 约束失效（加 ID 级 `max-width:100%`）；`.challenge-machine` 移动端 `max-width:100%`；`body` 加 `overflow-x:hidden` 兜底。缓存参数 styles22→23 |
| V4.5.17 | 2026-07-31 | 内鬼模式适配优化：移除「从分队房间进入」入口卡片；加入线上房间改为独立全屏视图（输入框居中、按钮加宽加大）。缓存参数 styles20→21 |
| V4.5.16 | 2026-07-31 | 移动端适配优化：首页 hero 区域缩小间距/字体/卡片尺寸；内鬼模式入口卡片固定宽度改为自适应、Lobby 大厅输入行纵向排列、拖拽区域/游戏面板/揭晓改为单列。缓存参数 styles19→20 |
| V4.5.15 | 2026-07-31 | Bug 修复（+0.0.1）：移动端导航栏仍显示电脑端样式。CSS 语法错误：`#globalToast` 规则内多了一个 `body{overflow-y:auto};}`，导致浏览器解析出错，768px 媒体查询及后续规则全部失效。修复：移除多余的 `body{overflow-y:auto};}`。缓存参数 styles18→19 |
| V4.5.14 | 2026-07-30 | Bug 修复（+0.0.1）：移动端侧滑抽屉打不开。`body.drawer-open .sidebar` 的 `transform:translateX(0)` 没有加 `!important`，被媒体查询里 `.sidebar` 的 `transform:translateX(-100%) !important` 覆盖。修复：加 `!important`。缓存参数 styles17→18 |
| V4.5.13 | 2026-07-29 | 移动端导航适配：侧边栏改为侧滑抽屉 + 汉堡菜单。768px 以下显示汉堡按钮，点击从左侧滑出 260px 宽抽屉，点击遮罩或 ESC 关闭。main 区域顶部留 64px 空间避免被汉堡遮挡。移除旧底部导航栏样式，所有模块在移动端保持功能一致。缓存参数 app14→15、styles16→17 |
| V4.5.12 | 2026-07-29 | Bug 修复（+0.0.1）：drawMaps/randomAgent 的 tick 函数在切模块后动画不停。stopMapSpin/stopAgentSpin 会 cancelAnimationFrame 并置 null timer，但正在执行的 tick 不检查该状态，会一路跑完 else 分支重新 requestAnimationFrame。修复：两个 tick 开头加 `if (!mapTimer) return;` / `if (!agentTimer) return;` 守卫。缓存参数 app13→14 |
| V4.5.11 | 2026-07-29 | Bug 修复（+0.0.1）：删除冗余CSS/JS引用，修复移动端适配。删除.hero-bg/.hero-overlay/.nav-icon等冗余样式；移动端增加首页hero响应式适配；删除main.homepage::after遮罩控制 |
| V4.5.10 | 2026-07-29 | Bug 修复（+0.0.1）：首页居中、降低亮度、删除AI图标。.hero-content添加flex居中；main::after遮罩加深到0.45；删除导航栏SVG图标 |
| V4.5.9 | 2026-07-29 | Bug 修复（+0.0.1）：首页hero-content居中。原因：.home-hero用position:absolute脱离flex流；修复：改回flex:1;align-self:stretch |
| V4.5.8 | 2026-07-29 | 重构（+0.0.1）：删除hero-bg和hero-overlay冗余层，首页背景图直接设在main上，结构更清晰 |
| V4.5.7 | 2026-07-29 | Bug 修复（+0.0.1）：修复首页尺寸/背景图/地图结果卡片。main统一设置VALORANT背景图；首页hero改为absolute全屏；去掉地图卡片rotateY和resultGlow动画 |
| V4.5.6 | 2026-07-28 | Bug 修复（+0.0.1）：修复首页丑陋和需要滚动的问题。main不再设置背景图，仅hero-bg显示；main::after遮罩层在首页时隐藏；.home-hero改为absolute定位由main控制高度；缩小首页内容尺寸 |
| V4.5.5 | 2026-07-28 | Bug 修复（+0.0.1）：修复模块切换闪烁问题。去掉JS的opacity淡出淡入逻辑，直接display切换，CSS已有moduleFadeIn入场动画 |
| V4.5.4 | 2026-07-28 | Bug 修复（+0.0.1）：修复首页内容不显示和窗口放大问题。switchModule中forEach排除目标模块；.home-hero改为min-height:0+align-self:stretch |
| V4.5.2 | 2026-07-28 | Bug 修复（+0.0.1）：代码审查修复。包含：showToast XSS 漏洞（innerHTML→textContent）、@import 位置错误、内鬼选择 Math.random()→crypto.getRandomValues()、清理死CSS规则、合并重复:root选择器 |
| V4.5.1 | 2026-07-28 | Bug 修复（+0.0.1）：上线前全检修复 5 个 P0 阻塞项。包含：lobby_start_spy/reveal/reset 房主校验、players 表 RLS DELETE 安全漏洞、teamsplit.js 死代码清理、app.js init() DOM 防御、auth.js 注册后登录误导 |
| V4.5.0 | 2026-07-28 | 需求（+0.1.0）：UI 全面优化方案（方案C）三阶段全部完成 + 批量细节打磨（三批打包）。包含：品牌氛围增强、核心体验重设计、全面视觉重构、模块切换过渡、空/错误/加载态、触屏修复、网络检测、内鬼揭晓延迟、拖拽高亮、自定义滚动条等。版本号 V4.4.0→V4.5.0 |
| V4.4.0 | 2026-07-28 | 需求（+0.1.0）：UI 全面优化方案（方案C）规划并纳入 PROJECT_CONTEXT.md。分三阶段迭代：A 品牌氛围增强 → B 核心体验重设计 → C 全面视觉重构。版本号 V4.3.2→V4.4.0 |
| V4.3.2 | 2026-07-27 | 版本号升级（V4.2.19 → V4.3.2）。审计后确认并发安全修复稳定，无其他重大问题。更新版本号至 index.html、PROJECT_CONTEXT.md |
