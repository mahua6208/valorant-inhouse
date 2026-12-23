// ========== 无畏契约内战房 · 新版任务库与可选公开规则 (同步自 rules.json) ==========
// 支持浏览器全局变量与 Node ESM 共同导入（供前端与自动化测试共用）

export const INVESTIGATOR_CARD = Object.freeze({
  roleTitle: '调查员',
  objective: '认真赢下比赛，记住一件反常的小事，赛后投给一位队友。',
  tips: '正常对枪、下拆与报点。不要在局内追问身份，终场后通过匿名投票与任务证据找出潜伏者。'
});

export const SPY_PUBLIC_EXAMPLES = Object.freeze([
  {
    channel: '语音示例',
    title: '点名或口头暗号类',
    desc: '在购买阶段或回合间隙自然带出特定表达或互动（仅限己方队伍频道，接敌与下拆永远优先）。'
  },
  {
    channel: '动作示例',
    title: '购买阶段小动作类',
    desc: '在屏障消失前的购买阶段完成特定站位、喷漆、标记或同步蹲起，不影响实战回合。'
  }
]);

export const REQUIRE_OPTIONS = Object.freeze([
  { key: '交换枪械', label: '允许购买阶段自愿交换枪械' },
  { key: '可用喷漆', label: '全员具备可用喷漆' },
  { key: '标记', label: '允许使用地图/场景标记' }
]);

export const PUBLIC_RULES = Object.freeze([
  { source: '01', title: '技能配音', rule: '首次主动放技能时配一句自创台词。' },
  { source: '02', title: '手枪局', rule: '只用手枪射击，技能、护甲和近战照常。' },
  { source: '08', title: '纯枪法', rule: '本回合不主动释放技能，被动不限。' },
  { source: '16', title: '正义对决', rule: '双方都买得起才用正义，否则统一改用标配。' },
  { source: '17', title: '脚步全开', rule: '屏障消失后前15秒不主动静步，之后自由。' },
  { source: '21', title: '双核阵容', rule: '每队最多两人持主武器，其余用手枪。提前分配，无法满足就跳过。' },
  { source: '24', title: '标配大师', rule: '只用标配射击，技能不限。' },
  { source: '25', title: '三字电台', rule: '每次非紧急报点用三个字，如“中有俩”。' },
  { source: '26', title: '报点频道', rule: '只说位置、人数、技能和战术指令。' },
  { source: '30', title: '家乡话', rule: '第一句战术交流用家乡话，随后普通话复述。' },
  { source: '38', title: '近战派对', rule: '只用霰弹枪射击，双方有人买不起则跳过。' },
  { source: '41', title: '五次发言', rule: '每人最多五次非紧急发言，一次连续说完算一次。' },
  { source: '48', title: '切枪接力', rule: '首次击杀后，下次安全转移时切一次副武器再切回。' },
  { source: '49', title: '战术换弹', rule: '首次击杀后到掩体再换弹，无备弹免除。' },
  { source: '51', title: '击杀配音', rule: '首次击杀后安全时说一句自创角色台词。' },
  { source: '52', title: '痛觉同步', rule: '第一次受伤时说一次“疼”，交火中可延后。' },
  { source: 'N1', title: '呼号行动', rule: '购买阶段各选一个动物代号，本回合用代号称呼队友。' },
  { source: 'N2', title: '双人搭档', rule: '每队分成两组搭档和一名自由人，开局各组先一起行动10秒。' },
  { source: 'N3', title: '赛前预言', rule: '两队各猜本队首个拿到助攻的人，回合结束对答案。' },
  { source: 'N4', title: '导演喊卡', rule: '双方各选一人，在回合结束后用一句电影片名总结战况。' },
  { source: 'N5', title: '临时队长', rule: '两队各由一名本场还没指挥过的玩家安排开局站位，无人可选则重新轮换。' },
  { source: 'N6', title: '无声开场', rule: '屏障消失后前10秒只用标记沟通，接敌立即解除。' }
]);

export const SPY_TASKS = Object.freeze([
  { id: 'S01', title: '回声', objective: '在两个不同购买阶段，用自己的话复述同一名队友的计划。', evidence: '队友和两次计划', channel: 'voice', difficulty: '基础', requires: null },
  { id: 'S02', title: '老地方', objective: '在两个不同回合自然说出“老地方”，每次都补上真实点位。', evidence: '两次点位', channel: 'voice', difficulty: '基础', requires: null },
  { id: 'S03', title: '战术命名', objective: '给一次真实战术起一个食物名，让队友主动复述这个名字一次。', evidence: '食物名和复述者', channel: 'voice', difficulty: '互动', requires: null },
  { id: 'S04', title: '点名签到', objective: '连续三个购买阶段，分别点名不同队友问这轮打算。', evidence: '三人昵称', channel: 'voice', difficulty: '基础', requires: null },
  { id: 'S05', title: '二次确认', objective: '在两个不同购买阶段问“还是照旧吗”，并等到有人回答。', evidence: '两次答复', channel: 'voice', difficulty: '基础', requires: null },
  { id: 'S06', title: '行动代号', objective: '为同一位队友使用同一个新绰号两次，对方至少回应一次。', evidence: '绰号和回应', channel: 'voice', difficulty: '基础', requires: null },
  { id: 'S07', title: '收据', objective: '不同购买阶段两次主动说出自己准确的剩余经济，第二次要有人接话。', evidence: '两次金额和回应', channel: 'voice', difficulty: '基础', requires: null },
  { id: 'S08', title: '对暗号', objective: '在两轮购买阶段说“收到”，其中至少一次有人也回“收到”。', evidence: '回应者和回合', channel: 'voice', difficulty: '互动', requires: null },
  { id: 'S09', title: '影子', objective: '两个购买阶段跟同一队友并肩站好，各同步蹲起一次。', evidence: '搭档和回合', channel: 'action', difficulty: '基础', requires: null },
  { id: 'S10', title: '巡检员', objective: '两个购买阶段分别走到不同队友面前，拿刀点头后归位。', evidence: '两位队友', channel: 'action', difficulty: '基础', requires: null },
  { id: 'S11', title: '合影', objective: '购买阶段邀请至少两位队友在同一处站成一排一次。', evidence: '地点和参与者', channel: 'action', difficulty: '互动', requires: null },
  { id: 'S12', title: '交换生', objective: '征得同意后和队友互换同型号枪，在屏障消失前完成一次。', evidence: '队友和枪型', channel: 'action', difficulty: '互动', requires: '交换枪械' },
  { id: 'S13', title: '涂鸦签名', objective: '两个购买阶段分别在同一个可喷位置留下喷漆。', evidence: '位置和回合', channel: 'action', difficulty: '基础', requires: '可用喷漆' },
  { id: 'S14', title: '带路人', objective: '两个购买阶段各标记一次本队真实集合点，至少一次队友跟着标记。', evidence: '位置和跟标人', channel: 'action', difficulty: '互动', requires: '标记' },
  { id: 'S15', title: '镜像', objective: '两个购买阶段当着队友的面，模仿他刚做的跳跃或蹲起。', evidence: '模仿对象和动作', channel: 'action', difficulty: '基础', requires: null },
  { id: 'S16', title: '列车长', objective: '购买阶段让两位队友自愿跟你排成纵队并走三步。', evidence: '两位队友和地点', channel: 'action', difficulty: '互动', requires: null },
  { id: 'S17', title: '复读机', objective: '两个回合结束后，用上一位说话者的最后两个字开始下一句。', evidence: '两组原话', channel: 'voice', difficulty: '互动', requires: null },
  { id: 'S18', title: '采访员', objective: '两次回合结束后问不同队友“这波几分”，各获得一个数字。', evidence: '两人和评分', channel: 'voice', difficulty: '互动', requires: null },
  { id: 'S19', title: '天气预报', objective: '在两个不同购买阶段，用天气词形容己方经济并解释原意。', evidence: '天气词和经济状况', channel: 'voice', difficulty: '基础', requires: null },
  { id: 'S20', title: '幸运数字', objective: '在三个不同购买阶段自然提到同一个数字，不得虚报信息。', evidence: '数字和三句话', channel: 'voice', difficulty: '基础', requires: null },
  { id: 'S21', title: '指挥交接', objective: '在两个购买阶段请不同队友做开局决定，两人都给出方案。', evidence: '两人和方案', channel: 'voice', difficulty: '互动', requires: null },
  { id: 'S22', title: '预言家', objective: '在两个购买阶段分别预测本队谁会先拿击杀，无需猜中。', evidence: '两次预测和回合', channel: 'voice', difficulty: '基础', requires: null },
  { id: 'S23', title: '倒计时', objective: '在两个购买阶段各发起一次三二一倒数，让至少一人一起做动作。', evidence: '动作和参与者', channel: 'voice', difficulty: '互动', requires: null },
  { id: 'S24', title: '点赞官', objective: '在三次回合结束后，用同一句独特短评表扬三名不同队友。', evidence: '短评和三人', channel: 'voice', difficulty: '基础', requires: null }
]);

export function getTaskById(id) {
  return SPY_TASKS.find(t => t.id === id) || null;
}

export function getPublicRuleBySource(source) {
  return PUBLIC_RULES.find(r => r.source === source) || null;
}

if (typeof window !== 'undefined') {
  window.INHOUSE_RULES = {
    INVESTIGATOR_CARD,
    SPY_PUBLIC_EXAMPLES,
    REQUIRE_OPTIONS,
    PUBLIC_RULES,
    SPY_TASKS,
    getTaskById,
    getPublicRuleBySource
  };
}
