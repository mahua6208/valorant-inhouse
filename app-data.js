const VALORANT_API = 'https://media.valorant-api.com';

function assetSlug(en) {
  return String(en || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
function getMapThumb(m) { return 'assets/maps/thumb/' + assetSlug(m.en) + '.webp'; }
function getMapFull(m) { return 'assets/maps/full/' + assetSlug(m.en) + '.webp'; }
function getAgentIcon(a) { return 'assets/agents/icons/' + assetSlug(a.en) + '.webp'; }
function getAgentPortrait(a) { return 'assets/agents/portraits/' + assetSlug(a.en) + '.webp'; }
window.getMapThumb = getMapThumb;
window.getMapFull = getMapFull;
window.getAgentIcon = getAgentIcon;
window.getAgentPortrait = getAgentPortrait;

const maps = [
  {cn:'亚海悬城',en:'Ascent',roleColor:'#2dd4bf',img:'https://media.valorant-api.com/maps/7eaecc1b-4337-bbf6-6ab9-04b8f06b3319/splash.png'},
  {cn:'源工重镇',en:'Bind',roleColor:'#c8885c',img:'https://media.valorant-api.com/maps/2c9d57ec-4431-9c5e-2939-8f9ef6dd5cba/splash.png'},
  {cn:'隐世修所',en:'Haven',roleColor:'#5a9e6f',img:'https://media.valorant-api.com/maps/2bee0dc9-4ffe-519b-1cbd-7fbe763a6047/splash.png'},
  {cn:'霓虹町',en:'Split',roleColor:'#8b7ec8',img:'https://media.valorant-api.com/maps/d960549e-485c-e861-8d71-aa9d1aed12a2/splash.png'},
  {cn:'冰封寒宫',en:'Icebox',roleColor:'#7eb8da',img:'https://media.valorant-api.com/maps/e2ad5c54-4114-a870-9641-8ea21279579a/splash.png'},
  {cn:'微风岛屿',en:'Breeze',roleColor:'#5cb89c',img:'https://media.valorant-api.com/maps/2fb9a4fd-47b8-4e7d-a969-74b4046ebd53/splash.png'},
  {cn:'裂变峡谷',en:'Fracture',roleColor:'#c48940',img:'https://media.valorant-api.com/maps/b529448b-4d60-346e-e89e-00a4c527a405/splash.png'},
  {cn:'深海明珠',en:'Pearl',roleColor:'#5ca8c8',img:'https://media.valorant-api.com/maps/fd267378-4d1d-484f-ff52-77821ed10dc2/splash.png'},
  {cn:'莲华古城',en:'Lotus',roleColor:'#8aac50',img:'https://media.valorant-api.com/maps/2fe4ed3a-450a-948b-6d6b-e89a78e680a9/splash.png'},
  {cn:'日落之城',en:'Sunset',roleColor:'#d4785c',img:'https://media.valorant-api.com/maps/92584fbe-486a-b1b2-9faa-39b0f486b498/splash.png'},
  {cn:'幽邃地窟',en:'Abyss',roleColor:'#a87cc8',img:'https://media.valorant-api.com/maps/224b0a95-48b9-f703-1bd8-67aca101a61f/splash.png'},
  {cn:'盐海矿镇',en:'Corrode',roleColor:'#c49a5c',img:'https://media.valorant-api.com/maps/1c18ab1f-420d-0d8b-71d0-77ad3c439115/splash.png'},
  {cn:'天枢云阙',en:'Summit',roleColor:'#8b6f9e',img:'https://media.valorant-api.com/maps/756da597-416b-c0f2-f47b-afbdf28670bc/splash.png'},
];

const agents = [
  // 一突（主突进决斗者 · 5人）
  {cn:'捷风',en:'Jett',role:'决斗者',rc:'#ff4655',entryTag:'一突',id:'add6443a-41bd-e414-f6ad-e58d267f4e95'},
  {cn:'雷兹',en:'Raze',role:'决斗者',rc:'#ff4655',entryTag:'一突',id:'f94c3b30-42be-e959-889c-5aa313dba261'},
  {cn:'霓虹',en:'Neon',role:'决斗者',rc:'#ff4655',entryTag:'一突',id:'bb2a4828-46eb-8cd1-e765-15848195d751'},
  {cn:'幻棱',en:'Waylay',role:'决斗者',rc:'#ff4655',entryTag:'一突',id:'df1cb487-4902-002e-5c17-d28e83e78588'},
  {cn:'遐思',en:'Hush',role:'决斗者',rc:'#ff4655',entryTag:'一突',id:'ddd5a15c-4fbe-42fa-3789-11a55ca5ee04'},
  // 二突（副突击决斗者 · 4人）
  {cn:'不死鸟',en:'Phoenix',role:'决斗者',rc:'#ff7b3b',entryTag:'二突',id:'eb93336a-449b-9c1b-0a54-a891f7921d69'},
  {cn:'芮娜',en:'Reyna',role:'决斗者',rc:'#ff7b3b',entryTag:'二突',id:'a3bfb853-43b2-7238-a4f1-ad90e9e46bcc'},
  {cn:'夜露',en:'Yoru',role:'决斗者',rc:'#ff7b3b',entryTag:'二突',id:'7f94d92c-4234-0a36-9646-3a87eb8b5c89'},
  {cn:'壹决',en:'Iso',role:'决斗者',rc:'#ff7b3b',entryTag:'二突',id:'0e38b510-41a8-5780-5e8f-568b2a4f2d6c'},
  {cn:'贤者',en:'Sage',role:'哨卫',rc:'#f59e0b',id:'569fdd95-4d10-43ab-ca70-79becc718b46'},
  {cn:'零',en:'Cypher',role:'哨卫',rc:'#f59e0b',id:'117ed9e3-49f3-6512-3ccf-0cada7e3823b'},
  {cn:'奇乐',en:'Killjoy',role:'哨卫',rc:'#f59e0b',id:'1e58de9c-4950-5125-93e9-a0aee9f98746'},
  {cn:'尚勃勒',en:'Chamber',role:'哨卫',rc:'#f59e0b',id:'22697a3d-45bf-8dd7-4fec-84a9e28c69d7'},
  {cn:'钢锁',en:'Deadlock',role:'哨卫',rc:'#f59e0b',id:'cc8b64c8-4b25-4ff9-6e7f-37b4da43d235'},
  {cn:'维斯',en:'Vyse',role:'哨卫',rc:'#f59e0b',id:'efba5359-4016-a1e5-7626-b1ae76895940'},
  {cn:'禁灭',en:'Veto',role:'哨卫',rc:'#f59e0b',id:'92eeef5d-43b5-1d4a-8d03-b3927a09034b'},
  {cn:'炼狱',en:'Brimstone',role:'控场者',rc:'#22c55e',id:'9f0d8ba9-4140-b941-57d3-a7ad57c6b417'},
  {cn:'蝰蛇',en:'Viper',role:'控场者',rc:'#22c55e',id:'707eab51-4836-f488-046a-cda6bf494859'},
  {cn:'幽影',en:'Omen',role:'控场者',rc:'#22c55e',id:'8e253930-4c05-31dd-1b6c-968525494517'},
  {cn:'星礈',en:'Astra',role:'控场者',rc:'#22c55e',id:'41fb69c1-4189-7b37-f117-bcaf1e96f1bf'},
  {cn:'海神',en:'Harbor',role:'控场者',rc:'#22c55e',id:'95b78ed7-4637-86d9-7e41-71ba8c293152'},
  {cn:'暮蝶',en:'Clove',role:'控场者',rc:'#22c55e',id:'1dbf2edd-4729-0984-3115-daa5eed44993'},
  {cn:'迷核',en:'Miks',role:'控场者',rc:'#22c55e',id:'7c8a4701-4de6-9355-b254-e09bc2a34b72'},
  {cn:'猎枭',en:'Sova',role:'先锋',rc:'#3b82f6',id:'320b2a48-4d9b-a075-30f1-1f93a9b638fa'},
  {cn:'铁臂',en:'Breach',role:'先锋',rc:'#3b82f6',id:'5f8d3a7f-467b-97f3-062c-13acf203c006'},
  {cn:'斯凯',en:'Skye',role:'先锋',rc:'#3b82f6',id:'6f2a04ca-43e0-be17-7f36-b3908627744d'},
  {cn:'K/O',en:'KAY/O',role:'先锋',rc:'#3b82f6',id:'601dbbe7-43ce-be57-2a40-4abd24953621'},
  {cn:'黑梦',en:'Fade',role:'先锋',rc:'#3b82f6',id:'dade69b4-4f5a-8528-247b-219e5a1facd6'},
  {cn:'盖可',en:'Gekko',role:'先锋',rc:'#3b82f6',id:'e370fa57-4757-3604-3648-499e1f642d3f'},
  {cn:'钛狐',en:'Tejo',role:'先锋',rc:'#3b82f6',id:'b444168c-4e35-8076-db47-ef9bf368f384'},
];

const challengeRules = [
  '枪械只能用手枪','只能使用飞将','只能用狙','全程只能开镜',
  '不准带耳机','只能跑打','开枪键绑定丢枪','灵敏度除以四',
  '只能用正义','不能静步','灵敏度乘以四','不能起甲',
  '全队只能起两把枪','只能退弹颗秒','不许下包/拆包',
  '全程只能用技能和标配','只能三个字三个字的说话','只能说方言',
  '只能说英语','只有第一名杀完人后其他人才能开枪',
  '所有人中路对狙1V1','只能玩喷子','看见人必须要喷漆后才能开枪','不能跳',
  '只能边跳边开枪','全程只能说yes或no',
  '全程只能说一个词（自己选，全程只能用这个词交流）',
  '击杀后必须立刻换弹','所有人中路集合1V1无规则'
];

const spyTaskRuleNote = '上下半场均从第 3 回合开始计算（第 1、2 回合不计入）';

const spyModeRules = {
  timing: '上下半场均从第 3 回合开始计算（第 1、2 回合不计入）。',
  referee: '独立内鬼房间支持 10 名选手 + 1 名裁判（共 11 人）；裁判不参与抽内鬼，开局锁定上帝视角，负责开播观战、核验任务完成度与游戏内播报。',
  broadcast: '延迟 1 回合播报：裁判确认某队内鬼完成秘密任务后，延迟 1 个回合在游戏内播报对应队伍及下回合处罚，兼顾对抗节奏与防秒暴露内鬼。',
  penalty: '仅局内即时连坐处罚：裁判播报后，该队全员（含内鬼，防暴露身份）下一回合共同执行 1 条抽取的局内惩罚；未完成则不触发惩罚，赛后仅揭晓身份。'
};

const spyPenalties = [
  '全队枪械只能使用手枪（不得购买或拾取长枪）',
  '全队禁止购买任何护甲（轻甲/再生甲/重甲均不可起）',
  '全队禁止使用静步（Shift），全程正常跑动',
  '全队只能使用技能和默认标配（不得买/捡其他枪械）',
  '全队枪械只能使用霰弹枪（喷子）',
  '全队枪械只能使用正义',
  '全队主武器只能使用飞将',
  '全队只能起两把主战枪（其余队员仅能用手枪）',
  '全队开枪时必须保持移动跑打，禁止急停站定',
  '全队所有对枪必须开镜射击，禁止腰射',
  '全队禁止跳跃（整回合不能按跳）',
  '全队看见敌人必须先喷漆后才能开枪',
  '全队语音沟通只能三个字三个字地说话',
  '全队语音沟通全程只能说 yes 或 no',
  '全队每次击杀敌人后必须立刻换弹',
  '全队禁止购买任何额外技能（仅可用免费基础技能与枪械）'
];

const spyTasks = [
  { id: 1,  title: '任务 #01', scope: '本局至少一次', desc: '本局至少一次：买满技能与主力枪后全部丢弃，浪费 ≥2000 经济' },
  { id: 2,  title: '任务 #02', scope: '整个回合',     desc: '整个回合：选一个回合，全程不使用语音或文字报点，保持静默' },
  { id: 3,  title: '任务 #03', scope: '整个回合',     desc: '整个回合：选一个回合，全程不使用任何技能（含大招）' },
  { id: 4,  title: '任务 #04', scope: '本局至少一次', desc: '本局至少一次：给对方送一把主力枪（扔到对方可见区域）' },
  { id: 5,  title: '任务 #05', scope: '整个回合',     desc: '整个回合：选一个回合，枪械只能使用手枪，不得购买或拾取长枪' },
  { id: 6,  title: '任务 #06', scope: '整个回合',     desc: '整个回合：选一个回合，只能使用飞将，不得购买或拾取其他枪械' },
  { id: 7,  title: '任务 #07', scope: '整个回合',     desc: '整个回合：选一个回合，所有对枪必须开镜射击，禁止腰射（需使用可开镜枪械）' },
  { id: 8,  title: '任务 #08', scope: '整个回合',     desc: '整个回合：选一个回合，开枪时必须保持移动跑打，禁止急停站定射击' },
  { id: 9,  title: '任务 #09', scope: '整个回合',     desc: '整个回合：选一个回合，将游戏灵敏度调为平时的 1/4（四分之一）' },
  { id: 10, title: '任务 #10', scope: '整个回合',     desc: '整个回合：选一个回合，枪械只能使用正义，不得购买或拾取其他枪械' },
  { id: 11, title: '任务 #11', scope: '整个回合',     desc: '整个回合：选一个回合，禁止使用静步，所有移动必须正常跑动' },
  { id: 12, title: '任务 #12', scope: '整个回合',     desc: '整个回合：选一个回合，将游戏灵敏度调为平时的 4 倍' },
  { id: 13, title: '任务 #13', scope: '整个回合',     desc: '整个回合：选一个回合，禁止购买任何护甲（轻甲/再生甲/重甲均不可起）' },
  { id: 14, title: '任务 #14', scope: '整个回合',     desc: '整个回合：选一个回合，对枪只能退弹颗秒，禁止连发扫射' },
  { id: 15, title: '任务 #15', scope: '整个回合',     desc: '整个回合：选一个回合，只能使用技能和默认标配，不得购买或拾取其他枪械' },
  { id: 16, title: '任务 #16', scope: '整个回合',     desc: '整个回合：选一个回合，枪械只能使用霰弹枪（喷子），不得购买或拾取其他枪械' },
  { id: 17, title: '任务 #17', scope: '整个回合',     desc: '整个回合：选一个回合，每次击杀敌人后必须立刻换弹（无论剩余弹药多少）' },
];

const spyPhases = ['assigning', 'playing', 'voting', 'revealed'];
window.maps = maps;
window.agents = agents;
window.challengeRules = challengeRules;
window.spyTasks = spyTasks;
window.spyTaskRuleNote = spyTaskRuleNote;
window.spyModeRules = spyModeRules;
window.spyPenalties = spyPenalties;

// ===== Supabase 单例 =====
// 同步缓存 Promise（而非结果），彻底消除多 module 并行 top-level await 时的竞态：
// auth.js / teamsplit.js 同时调用 _getSupabase 也会共享同一 Promise，绝不二次 createClient，
// 从而避免 "Multiple GoTrueClient instances" 警告与 session 行为不确定。
// 同时缓存到 window 上，即使脚本被重复执行也只会创建一个 client。
function getSupabase() {
  if (window.__sbPromise) return window.__sbPromise;
  window.__sbPromise = (async () => {
    // 随站点发布，首次加载失败后用新 URL 重试，避免浏览器缓存失败的模块。
    const src = './vendor/supabase-2.121.0.js';
    const { createClient } = await import(src + (window.__sbRetry ? '?retry=' + window.__sbRetry : ''))
      .catch(() => import(src + '?retry=' + Date.now()));
    return createClient('https://bxocayczhgxqnxexydlx.supabase.co', 'sb_publishable_FJ89iPnzzyIYblprD_DJpw_2MtEtWcx');
  })().catch(error => {
    window.__sbPromise = null;
    window.__sbRetry = Date.now();
    throw error;
  });
  return window.__sbPromise;
}
window._getSupabase = getSupabase;
