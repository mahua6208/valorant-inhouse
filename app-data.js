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
  '扔技能要说台词','枪械只能用手枪','必须刀一个人才能开枪','全程只能蹲着走',
  '禁用W','只能使用飞将','只能用狙','全程不能使用技能和刀',
  '全程只能开镜','不准带耳机','只能跑打',
  '开枪键绑定丢枪','灵敏度除以四','杀一个人必须说不知火舞的台词',
  '不能打背身和侧身','只能用正义',
  '不能静步','灵敏度乘以四','不能起甲','不能回血',
  '全队只能起两把枪','只能退弹颗秒','不许下包/拆包',
  '全程只能用技能和标配','只能三个字三个字的说话','只能报点不能说话','不能报点',
  '只能打对面还活着的第一名','杀完第一个人后不禁用技能','只能说方言',
  '只能说英语','只能说日语','只有第一名杀完人后其他人才能开枪',
  '只有倒数一名杀完人后其他人才能开枪','只能打脚和身体','这局第一个死的唱歌',
  '所有人中路对狙1V1','只能玩喷子','看见人必须要喷漆后才能开枪','不能跳',
  '这回合只能说5句话','只能边跳边开枪','只能用语气词来说话（哈哈嘻嘻呵呵等）',
  '全程只能说yes或no','全程只能说一个词（自己选，全程只能用这个词交流）',
  '只能用周杰伦的歌名进行沟通交流','只能说对方的ID/名字，不准说别的',
  '每杀一个人必须换一把不同的枪（杀完要换）','击杀后必须立刻换弹',
  '所有人中路集合1V1无规则','击杀人后说角色台词','受伤后必须喊疼'
];

const spyTasks = [
  { title:'经济破坏者', desc:'本局至少一次：买满技能+枪然后全部丢弃，浪费 ≥2000 经济', icon:'💸' },
  { title:'静默之影', desc:'选一个回合：完全不使用语音/文字报点，当哑巴', icon:'🤫' },
  { title:'迷路专家', desc:'有一个回合：故意给出错误的位置信息（例如说A实际打B）', icon:'🗺️' },
  { title:'时间管理', desc:'在关键回合：故意拖延 10 秒不下包/不拆包', icon:'⏰' },
  { title:'装备黑洞', desc:'捡起队友掉落的枪，下一回合开始前丢弃', icon:'🕳️' },
  { title:'佛系玩家', desc:'选一个回合：不使用任何技能（包括大招）', icon:'🧘' },
  { title:'人体描边', desc:'面对敌人时空枪：至少连续 10 发子弹不命中', icon:'🎯' },
  { title:'听力障碍', desc:'选一个回合：听到脚步/技能后不向队友报点', icon:'🔇' },
  { title:'孤狼行动', desc:'有一个回合故意脱离队伍单独行动，不参与团队战术', icon:'🐺' },
  { title:'慈善家', desc:'给对方送一把好枪（把主力枪扔到对方可见区域）', icon:'🎁' },
  { title:'脚步混乱', desc:'故意在敌方附近反复跑动暴露自己位置', icon:'👣' },
  { title:'假动作', desc:'蹲下假装拆包/下包然后取消，至少重复两次', icon:'🎭' },
];

const spyPhases = ['assigning', 'playing', 'voting', 'revealed'];
window.maps = maps;
window.agents = agents;
window.spyTasks = spyTasks;

// ===== Supabase 单例 =====
// 同步缓存 Promise（而非结果），彻底消除多 module 并行 top-level await 时的竞态：
// auth.js / teamsplit.js 同时调用 _getSupabase 也会共享同一 Promise，绝不二次 createClient，
// 从而避免 "Multiple GoTrueClient instances" 警告与 session 行为不确定。
// 同时缓存到 window 上，即使脚本被重复执行也只会创建一个 client。
function getSupabase() {
  if (window.__sbPromise) return window.__sbPromise;
  window.__sbPromise = (async () => {
    const { createClient } = (await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/+esm'));
    return createClient('https://bxocayczhgxqnxexydlx.supabase.co', 'sb_publishable_FJ89iPnzzyIYblprD_DJpw_2MtEtWcx');
  })();
  return window.__sbPromise;
}
window._getSupabase = getSupabase;
