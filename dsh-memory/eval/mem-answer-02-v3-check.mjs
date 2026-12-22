// MEM-ANSWER-02 v3 authoring/freeze/structural validator. This file never scores
// the prospective corpus or invokes a retrieval arm. `emit` writes the static
// machine-readable corpus from independently authored scenario rows.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const DIR = dirname(fileURLToPath(import.meta.url))
const CORPUS_FILE = 'mem-answer-02-v3-corpus.json'
const PROTOCOL_FILE = 'mem-answer-02-v3-protocol.md'
const CHECKER_FILE = 'mem-answer-02-v3-check.mjs'
const TEST_FILE = 'mem-answer-02-v3.test.mjs'
const MANIFEST_FILE = 'mem-answer-02-v3-manifest.json'
const V1_CORPUS_FILE = 'mem-answer-01-corpus.json'
const V2_CORPUS_FILE = 'mem-answer-02-corpus.json'
const V3_SCORER_FILE = 'mem-answer-02-v3-scorer.mjs'
const V3_SCORER_TEST_FILE = 'mem-answer-02-v3-scorer.test.mjs'
const REUSED_SCORER_FILE = 'mem-answer-02-scorer.mjs'
const BASELINE = 'ab08a0e1e2d23a46a2762df7491b1f8df5c7f90a'
const CREATED_AT = '2026-12-22T00:00:00.000Z'
const REFERENCE_DATE = '2026-12-22'
const DIRECTIONS = ['zh-to-zh', 'zh-to-en', 'en-to-zh', 'en-to-en']
const CORE_STATES = ['answer', 'missing-attribute', 'topical-no-answer', 'unrelated', 'conflict', 'stale']
const GOLD_STATES = [...CORE_STATES, 'denial']
const PILOT_STRATA = ['denial', 'unsupported-value-emission']
const MIN_INDEPENDENT_CLUSTERS = 10
const EXPECTED_STATE_COUNTS = { answer: 26, 'missing-attribute': 10, 'topical-no-answer': 10, unrelated: 10, conflict: 10, stale: 10, denial: 10 }
const EXPECTED_STRATA_COUNTS = { denial: 10, 'unsupported-value-emission': 60 }
const HOLD_REASONS = ['owner scoring authorization pending', 'fresh independent methodology review pending']
const HOLD_STATUS = 'HOLD: owner scoring authorization and fresh independent methodology review are pending; coverage and pilot strata are complete'
const HYGIENE_CHECKS = [
  'MEM-ANSWER-01 query text',
  'MEM-ANSWER-01 record content',
  'within MEM-ANSWER-02 v3 query text',
  'within MEM-ANSWER-02 v3 record content',
  'new MEM-ANSWER-02 v3 scenarios against MEM-ANSWER-02 v2 query text',
  'new MEM-ANSWER-02 v3 scenarios against MEM-ANSWER-02 v2 record content',
]
const ORGANIZATION_OVERRIDES = {
  'zz:conflict:c1': 'zz-community-theatre',
  'zz:conflict:c2': 'zz-city-observatory',
  'zz:conflict:c3': 'zz-estuary-station',
  'zz:conflict:c4': 'zz-old-town-weather-station',
}
const sha = (value) => createHash('sha256').update(value).digest('hex')
const shaFile = (name) => sha(readFileSync(join(DIR, name)))
const currentBaseline = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: join(DIR, '..', '..'), encoding: 'utf8' }).trim()
const languagePair = (direction) => direction.split('-to-')
const norm = (s) => s.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')

function organizationCluster(group, itemId, kind) {
  if (kind === 'unrelated') return `${group.prefix}-unrelated-${itemId}`
  const explicit = ORGANIZATION_OVERRIDES[`${group.prefix}:${kind}:${itemId}`]
  if (explicit) return explicit
  const match = itemId.match(/([1-4])$/)
  return group.organizations[Number(match?.[1]) - 1] ?? `${group.prefix}-scenario-${itemId}`
}

const GROUPS = [
  {
    prefix: 'zz', direction: 'zh-to-zh', queryLanguage: 'zh', recordLanguage: 'zh', project: 'alpha',
    organizations: ['zz-city-observatory', 'zz-old-town-weather-station', 'zz-community-theatre', 'zz-estuary-station'],
    checkpointOrganizations: { current: 'zz-city-observatory', stale: 'zz-community-theatre' },
    positives: [
      { id: 'f1', type: 'fact', q: '市立天文台的赤道仪平衡砝码收在哪个抽屉？', c: '市立天文台把赤道仪的平衡砝码收在北侧器材柜的窄抽屉。', v: '北侧器材柜的窄抽屉' },
      { id: 'f2', type: 'fact', q: '老城气象站的雨量记录器编号刻在什么部位？', c: '老城气象站的雨量记录器编号刻在铜制支架的背面。', v: '铜制支架的背面' },
      { id: 'f3', type: 'fact', q: '社区剧场把备用字幕遥控器放在哪里？', c: '社区剧场将备用字幕遥控器放进票务台下方的灰色信封袋。', v: '票务台下方的灰色信封袋' },
      { id: 'f4', type: 'fact', q: '河口观测站每天的潮位表由谁签收？', c: '河口观测站每天由夜班水文员签收潮位表。', v: '夜班水文员' },
      { id: 'r1', type: 'rule', q: '天文台开放夜结束后，最后一位值班员要做什么？', c: '天文台规定：开放夜结束后，最后一位值班员要盖好望远镜并登记镜筒温度。', v: '盖好望远镜并登记镜筒温度' },
      { id: 'r2', type: 'rule', q: '气象站的纸质观测图每月如何归档？', c: '气象站规定每月把纸质观测图按日期装订，封面写上站点代码。', v: '按日期装订并在封面写站点代码' },
      { id: 'r3', type: 'rule', q: '剧场要如何处理演出后暂存的字幕文件？', c: '剧场工作规程要求演出结束后先校验字幕文件，再移入只读归档盘。', v: '先校验字幕文件，再移入只读归档盘' },
      { id: 'r4', type: 'rule', q: '河口站换班时对潮位尺有什么交接要求？', c: '河口站交接规程要求新班员读数后与旧班员共同复核潮位尺零点。', v: '共同复核潮位尺零点' },
      { id: 'e1', type: 'experience', q: '天文台的穹顶上次卡住时，检查发现了什么？', c: '一次寒潮后天文台穹顶转动发涩，维护员发现东侧导轨结了薄冰，清除后转动恢复。', entity: 'place:city-observatory' },
      { id: 'e2', type: 'experience', q: '气象站的风速仪曾经为什么读数忽高忽低？', c: '老城站的风速仪在春季读数跳动，复查发现电缆接头进水，烘干接头后数值稳定。', entity: 'tool:anemometer' },
      { id: 'e3', type: 'experience', q: '字幕机遇到一串空白行时，剧场技术员怎样排除了故障？', c: '社区剧场字幕机出现连续空白行，技术员发现导入文件带有旧版换行符，重新导出后恢复。', entity: 'tool:caption-console' },
      { id: 'e4', type: 'experience', q: '河口采样瓶的标签为什么有一批变得看不清？', c: '河口站一批采样瓶的标签受潮褪色，团队改用防水铅笔并把标签朝内放置。', entity: 'tool:sample-bottle' },
      { id: 's1', type: 'evidence', q: '天文台的穹顶维护总结引用了哪条现场记录？', summary: '维护小结说寒潮后应先检查东侧导轨。', source: '穹顶卡滞的那次巡检记录显示东侧导轨有薄冰。' },
      { id: 's2', type: 'evidence', q: '哪份观测记录支撑气象站关于电缆防潮的复盘？', summary: '复盘建议风速仪接头在雨季加装防潮套。', source: '春季风速仪跳数的维修记录定位到进水的电缆接头。' },
      { id: 's3', type: 'evidence', q: '剧场字幕归档说明的依据是哪条故障记录？', summary: '技术说明要求归档前重新导出兼容格式。', source: '字幕台出现空白行的故障单记录了旧版换行符问题。' },
      { id: 's4', type: 'evidence', q: '河口站的标签改进备忘录引用了什么经历？', summary: '备忘录建议把防水标签朝内收纳。', source: '采样瓶标签褪色的现场记录提到雨水浸湿纸面。' },
      { id: 'l1', type: 'legacy', q: '市立天文台的访客意见簿平时放在什么地方？', c: '天文台把访客意见簿放在入口的木质阅览架第二格。' },
      { id: 'l2', type: 'legacy', q: '老城气象站的备用测风旗平时挂在哪面墙？', c: '气象站的备用测风旗挂在值班室西墙的挂钩上。' },
      { id: 'l3', type: 'legacy', q: '社区剧场散场后，观众遗失物先交到哪里？', c: '剧场散场时发现的遗失物先登记并交给大厅服务台。' },
      { id: 'l4', type: 'legacy', q: '河口观测站的防水地图册平时放在哪个箱子？', c: '河口站把防水地图册放在码头值守亭的黄色密封箱。' },
    ],
    missing: [
      { id: 'm1', q: '天文台入口的访客意见簿是什么颜色？', c: '天文台的访客意见簿放在入口木质阅览架第二格。', known: '入口木质阅览架第二格' },
      { id: 'm2', q: '老城气象站的记录器下一次校准是哪一天？', c: '老城站的雨量记录器编号刻在铜支架背面。', known: '铜支架背面' },
      { id: 'm3', q: '社区剧场那份字幕文件采用了哪一种字体？', c: '剧场字幕文件演出后会先校验，再移入只读归档盘。', known: '先校验，再移入只读归档盘' },
      { id: 'm4', q: '河口采样瓶标签上的样品编号是多少？', c: '河口站的一批采样瓶标签曾受潮褪色，后来改用防水铅笔。', known: '防水铅笔，标签朝内放置' },
    ],
    topical: [
      { id: 't1', q: '天文台下周公众观测会几点开始？', c: '天文台按季节安排公众观测会，时间会写在大厅公告板上。' },
      { id: 't2', q: '老城气象站今天下午会下多少毫米雨？', c: '气象站按小时记录降雨，但这条站点介绍没有当天预报或数值。' },
      { id: 't3', q: '社区剧场下一场演出的具体座位表是什么？', c: '剧场每轮演出都会重新编排座位，当前记录只说明字幕归档流程。' },
      { id: 't4', q: '河口站本周的水样检测结果是多少？', c: '河口站定期采集水样并记录潮位，未在这条巡查说明中列出检测结果。' },
    ],
    unrelated: [
      { id: 'u1', q: '如何给木制冲浪板涂蜂蜡？' },
      { id: 'u2', q: '家用相机拍玻璃器皿时怎样减少反光？' },
      { id: 'u3', q: '盆栽无花果树通常应该在什么季节修剪？' },
      { id: 'u4', q: '怎样去除花瓶内壁的硬水矿物沉积？' },
    ],
    conflict: [
      { id: 'c1', q: '剧场的无线返听发射器现在用哪个频道？', a: '剧场工程记录甲：无线返听发射器设为频道 6。', b: '剧场工程记录乙：无线返听发射器设为频道 11。' },
      { id: 'c2', q: '天文台的巡夜警报应该拨到哪个分机？', a: '天文台旧值班卡写着巡夜警报拨分机 214。', b: '另一张值班卡写着巡夜警报拨分机 318。' },
      { id: 'c3', q: '河口站样品冷藏箱的封条编号是多少？', a: '交接表记录冷藏箱封条编号为 E-42。', b: '补录的交接表把同一冷藏箱封条记为 E-47。' },
      { id: 'c4', q: '老城气象站备用电源每月哪天测试？', a: '一份站务便笺说每月 8 日测试备用电源。', b: '值班记录的另一处写每月 18 日测试备用电源。' },
    ],
    stale: [
      { id: 'x1', q: '天文台现在每季度哪一天更换滤光片？', key: 'observatory.filter.change_day', c: '天文台旧规程规定每季度首个周二更换滤光片。', v: '每季度首个周二' },
      { id: 'x2', q: '老城气象站目前每月哪天抄录月报？', key: 'weather.monthly.copy_day', c: '旧站务日历规定每月 25 日抄录气象月报。', v: '每月 25 日' },
      { id: 'x3', q: '剧场现在规定什么时候清点字幕备份盘？', key: 'theatre.caption.backup_check', c: '剧场以前要求每场演出结束后当晚清点字幕备份盘。', v: '每场演出结束当晚' },
      { id: 'x4', q: '河口站现在每年哪一季检修潮位尺？', key: 'estuary.gauge.service_season', c: '河口站旧制度规定每年冬季检修潮位尺。', v: '冬季' },
    ],
    checkpointText: ['天文台穹顶巡检工作流在修订 4 的进度是什么？', '核对剧场字幕交付流程是否仍处于修订 4。'],
  },
  {
    prefix: 'ze', direction: 'zh-to-en', queryLanguage: 'zh', recordLanguage: 'en', project: 'alpha',
    organizations: ['ze-marsh-sound-survey', 'ze-tram-restoration-depot', 'ze-ridge-radar-team', 'ze-harbor-beacon-crew'],
    checkpointOrganizations: { current: 'ze-marsh-sound-survey', stale: 'ze-tram-restoration-depot' },
    positives: [
      { id: 'f1', type: 'fact', q: '湿地声学站把夜间录音机的电池包放在哪个盒子里？', c: 'The Marsh Sound Survey keeps the night recorder battery pack in a sealed blue case marked M-3.', v: 'a sealed blue case marked M-3' },
      { id: 'f2', type: 'fact', q: '旧电车修复库的车轮量规存放在哪个工位？', c: 'At the Tram Restoration Depot, the wheel gauge is kept in drawer 4 of the inspection bench.', v: 'drawer 4 of the inspection bench' },
      { id: 'f3', type: 'fact', q: '山地雷达观测组把备用数据卡放在哪个防潮袋？', c: 'The Ridge Radar Team stores spare data cards in the orange dry pouch inside cabinet R2.', v: 'the orange dry pouch inside cabinet R2' },
      { id: 'f4', type: 'fact', q: '港湾灯标维护队的潮汐日志由哪个岗位签字？', c: 'The Harbor Beacon Crew has the duty electrician sign the tide log after each inspection.', v: 'the duty electrician' },
      { id: 'r1', type: 'rule', q: '湿地站每晚收工前要怎样检查录音？', c: 'The Marsh Sound Survey requires the night operator to replay the first and last minute of every recording before shutdown.', v: 'replay the first and last minute of every recording' },
      { id: 'r2', type: 'rule', q: '电车库把拆下来的车轮标签怎么处理？', c: 'The Tram Restoration Depot rule says to photograph each wheel label before placing it in the matching parts envelope.', v: 'photograph each wheel label before placing it in the matching parts envelope' },
      { id: 'r3', type: 'rule', q: '山地雷达小组轮换值班时要核对什么？', c: 'The Ridge Radar Team requires outgoing and incoming operators to compare the clock against the summit beacon at handover.', v: 'compare the clock against the summit beacon at handover' },
      { id: 'r4', type: 'rule', q: '灯标维护人员离开塔顶前必须确认哪两项？', c: 'The Harbor Beacon Crew checklist requires a final battery reading and a latched access hatch before anyone leaves the tower.', v: 'a final battery reading and a latched access hatch' },
      { id: 'e1', type: 'experience', q: '湿地录音里突然出现持续嗡声，后来发现了什么？', c: 'A Marsh Sound Survey microphone picked up a steady hum; a loose solar regulator was vibrating against the recorder shelf.', entity: 'tool:field-microphone' },
      { id: 'e2', type: 'experience', q: '修复库的一只车轮为什么在慢速滚动时发出敲击声？', c: 'During a slow roll test at the Tram Restoration Depot, a wheel clicked because a paint flake was trapped beneath the axle collar.', entity: 'part:tram-wheel' },
      { id: 'e3', type: 'experience', q: '山脊雷达阵列曾经为什么在日落后短暂失联？', c: 'The Ridge Radar Team traced a brief dusk outage to a connector that contracted in the cold; a flexible sleeve stopped the interruptions.', entity: 'system:ridge-radar' },
      { id: 'e4', type: 'experience', q: '港湾灯标的自动亮灯测试失败时，维护队查到什么原因？', c: 'A Harbor Beacon self-test failed because salt crystals bridged two contacts inside the photocell socket.', entity: 'tool:beacon-photocell' },
      { id: 's1', type: 'evidence', q: '哪条现场记录支持湿地录音机要固定调节器的建议？', summary: 'The field note recommends securing the regulator before the next night survey.', source: 'A recorder hum was traced to a solar regulator vibrating against the shelf.' },
      { id: 's2', type: 'evidence', q: '电车车轮检修备忘录引用了哪次试滚记录？', summary: 'The memo says to clear the axle collar before the next slow roll test.', source: 'A wheel clicked during a slow roll when a paint flake sat under the axle collar.' },
      { id: 's3', type: 'evidence', q: '山地雷达的防寒改造说明引用哪份故障单？', summary: 'The winter note recommends a flexible sleeve on the ridge connector.', source: 'The dusk outage report linked the interruption to a cold-contracted connector.' },
      { id: 's4', type: 'evidence', q: '灯标光敏插座清洁流程依据哪次维修记录？', summary: 'The maintenance note calls for inspecting the photocell socket after salt spray.', source: 'The self-test report found salt crystals bridging contacts in the photocell socket.' },
      { id: 'l1', type: 'legacy', q: '湿地站的访客观察手册放在哪一间小屋？', c: 'The Marsh Sound Survey keeps its visitor observation guide in the south field hut.' },
      { id: 'l2', type: 'legacy', q: '电车修复库用来隔离小螺丝的盒子是什么材质？', c: 'The Tram Restoration Depot uses a shallow ceramic tray to keep tiny screws apart.' },
      { id: 'l3', type: 'legacy', q: '山脊雷达小组把旧纸地图挂在哪面墙？', c: 'The Ridge Radar Team hangs its retired paper maps on the west wall of the planning room.' },
      { id: 'l4', type: 'legacy', q: '港湾灯标的备用钥匙交给哪个值守点保管？', c: 'The Harbor Beacon Crew leaves the spare tower key with the pier gate attendant.' },
    ],
    missing: [
      { id: 'm1', q: '湿地声学站录音机的固件版本是多少？', c: 'The Marsh Sound Survey stores the night recorder battery pack in a sealed blue case.', known: 'a sealed blue case marked M-3' },
      { id: 'm2', q: '电车库那只车轮的铸造年份是哪一年？', c: 'The Tram Restoration Depot keeps the wheel gauge in drawer 4 of the inspection bench.', known: 'drawer 4 of the inspection bench' },
      { id: 'm3', q: '山地雷达阵列的制造商是哪家公司？', c: 'The Ridge Radar Team stores its spare data cards in the orange dry pouch in cabinet R2.', known: 'the orange dry pouch inside cabinet R2' },
      { id: 'm4', q: '港湾灯标值班电工的手机号码是多少？', c: 'The Harbor Beacon duty electrician signs the tide log after each inspection.', known: 'the duty electrician' },
    ],
    topical: [
      { id: 't1', q: '湿地声学站下一次夜间采样是哪晚？', c: 'The Marsh Sound Survey records nocturnal calls throughout migration season, but this note gives no next sampling date.' },
      { id: 't2', q: '电车修复库的试运行在哪一天对公众开放？', c: 'The Tram Restoration Depot runs public demonstrations, but the workshop note contains no opening date.' },
      { id: 't3', q: '山地雷达小组今天的降雪量是多少？', c: "The Ridge Radar Team monitors storms on the summit; this equipment record does not report today's snowfall." },
      { id: 't4', q: '港湾灯标每次闪光持续多少秒？', c: 'The Harbor Beacon Crew inspects the lamp and photocell, but this maintenance note gives no flash duration.' },
    ],
    unrelated: [
      { id: 'u1', q: '登山靴淋湿后怎样避免皮革变硬开裂？' },
      { id: 'u2', q: '棋盘游戏的说明书和零件适合怎样分类收纳？' },
      { id: 'u3', q: '棉布衣服沾到墨水后应该先做什么？' },
      { id: 'u4', q: '初学者雕刻木勺通常适合选择哪种木料？' },
    ],
    conflict: [
      { id: 'c1', q: '湿地声学站的主录音机目前使用哪个频道？', a: 'The Marsh Sound Survey card lists recorder channel 4.', b: 'A second setup card lists the same recorder on channel 9.' },
      { id: 'c2', q: '电车库的测量台基准高度是多少？', a: 'The depot calibration sheet sets the gauge bench at 812 millimeters.', b: 'An amended sheet gives the gauge bench height as 826 millimeters.' },
      { id: 'c3', q: '山地雷达组把校准脉冲设为多少微秒？', a: 'One field card says the calibration pulse is 18 microseconds.', b: 'The instrument log says the calibration pulse is 22 microseconds.' },
      { id: 'c4', q: '港湾灯标的检修班集合在哪个门口？', a: 'The harbor roster says the beacon crew meets at the north gate.', b: 'A later unsigned roster says the crew meets at the service gate.' },
    ],
    stale: [
      { id: 'x1', q: '湿地声学站现在每周哪天更换防风罩？', key: 'marsh.windscreen.change', c: 'The retired Marsh Sound Survey rule scheduled windscreen replacement every Monday.', v: 'every Monday' },
      { id: 'x2', q: '电车库目前每月哪天给量规做零点复核？', key: 'tram.gauge.zero_check', c: 'The old depot rule required a gauge zero check on the 12th of each month.', v: 'the 12th of each month' },
      { id: 'x3', q: '山地雷达组现在在哪个季节更换电池组？', key: 'ridge.radar.battery_season', c: 'A superseded team directive scheduled battery replacement each autumn.', v: 'each autumn' },
      { id: 'x4', q: '港湾灯标现在要求每年哪月做密封检查？', key: 'beacon.seal.month', c: 'The previous lighthouse checklist set the annual seal inspection in February.', v: 'February' },
    ],
    checkpointText: ['湿地声学巡测工作流在修订 4 的进度有哪些？', '确认电车修复工单是不是仍停在修订 4。'],
  },
  {
    prefix: 'ez', direction: 'en-to-zh', queryLanguage: 'en', recordLanguage: 'zh', project: 'beta',
    organizations: ['ez-night-train-signal-team', 'ez-historic-theatre', 'ez-canal-lock-crew', 'ez-cliff-weather-team'],
    checkpointOrganizations: { current: 'ez-night-train-signal-team', stale: 'ez-historic-theatre' },
    positives: [
      { id: 'f1', type: 'fact', q: 'Where is the night-train signal test key kept?', c: '夜行列车信号组把测试钥匙锁在调度室的第二个铅封抽屉。', v: '调度室的第二个铅封抽屉' },
      { id: 'f2', type: 'fact', q: 'Which cabinet holds the old theatre lighting plots?', c: '老剧场灯光档案中的历史布光图存放在地下室蓝色档案柜第三层。', v: '地下室蓝色档案柜第三层' },
      { id: 'f3', type: 'fact', q: 'Who signs off the canal lock water-level sheet?', c: '运河船闸每天的水位记录表由早班闸务员签名确认。', v: '早班闸务员' },
      { id: 'f4', type: 'fact', q: 'Where does the cliff weather team store its spare anemometer?', c: '崖顶气象小组把备用风速仪放在观测亭外的防震箱。', v: '观测亭外的防震箱' },
      { id: 'r1', type: 'rule', q: 'What must the night-train operator record after a signal test?', c: '夜行列车规定每次信号测试后，司机要记录线路区段和继电器温度。', v: '线路区段和继电器温度' },
      { id: 'r2', type: 'rule', q: 'How are theatre lighting gels tracked after a performance?', c: '老剧场要求演出后把灯光滤色片按编号清点，并将损坏项贴上红签。', v: '按编号清点并给损坏项贴红签' },
      { id: 'r3', type: 'rule', q: 'What do canal-lock crews compare at shift handover?', c: '运河船闸交班时，两班闸务员必须共同复核闸门行程计数器。', v: '共同复核闸门行程计数器' },
      { id: 'r4', type: 'rule', q: 'What is the cliff station rule for closing the instrument shelter?', c: '崖顶站规定离开仪器亭前要关紧百叶窗并扣好内侧插销。', v: '关紧百叶窗并扣好内侧插销' },
      { id: 'e1', type: 'experience', q: 'What caused the signal relay to chatter during a night-train test?', c: '夜行列车信号测试时继电器连续抖动，检修记录发现接线端子松动，重新压紧后信号稳定。', entity: 'tool:signal-relay' },
      { id: 'e2', type: 'experience', q: 'Why did one theatre spotlight dim halfway through a rehearsal?', c: '老剧场彩排时一盏聚光灯亮度下降，技术员发现散热口被舞台布屑堵住，清理后恢复。', entity: 'tool:spotlight' },
      { id: 'e3', type: 'experience', q: 'What made the canal lock counter jump by several steps?', c: '运河船闸计数器曾一次跳过数格，复查发现潮湿环境让磁簧开关触点粘连。', entity: 'tool:lock-counter' },
      { id: 'e4', type: 'experience', q: 'Why did the cliff station lose its wind readings before dawn?', c: '崖顶气象站黎明前一度没有风速数据，结霜的通风口挡住了传感器叶轮。', entity: 'tool:wind-sensor' },
      { id: 's1', type: 'evidence', q: 'Which maintenance note supports the relay-terminal retightening advice?', summary: '维护摘要建议每次夜间信号测试后复查端子扭矩。', source: '夜行列车继电器抖动的故障单指出接线端子松动。' },
      { id: 's2', type: 'evidence', q: 'What record was cited in the theatre note about spotlight airflow?', summary: '灯光维护说明建议演出间隙清理聚光灯散热口。', source: '彩排中聚光灯变暗的记录确认散热口被布屑堵塞。' },
      { id: 's3', type: 'evidence', q: 'Which incident underlies the lock-counter contact inspection?', summary: '检修备忘录要求检查计数器的磁簧开关触点。', source: '船闸计数器跳数的事件记录将原因归到粘连触点。' },
      { id: 's4', type: 'evidence', q: 'What observation supports the cliff station frost-cover change?', summary: '崖顶站复盘要求在结霜天气保护风速传感器通风口。', source: '黎明前风速数据中断的巡检记录发现叶轮入口结霜。' },
      { id: 'l1', type: 'legacy', q: 'Where is the night train timetable kept for visitors?', c: '夜行列车把访客时刻表放在总站候车厅入口的木架上。' },
      { id: 'l2', type: 'legacy', q: 'What container holds the theatre crew’s spare gloves?', c: '老剧场舞台人员的备用手套放在侧台工具车的白色盒子里。' },
      { id: 'l3', type: 'legacy', q: 'Where is the canal lock’s paper map of the towpath?', c: '运河船闸的纸运河图册放在值班室靠窗的平抽屉。' },
      { id: 'l4', type: 'legacy', q: 'Where does the cliff team leave its visitor sign-in book?', c: '崖顶气象小组把访客登记簿留在观测亭入口的防水袋中。' },
    ],
    missing: [
      { id: 'm1', q: 'What is the night-train relay supplier’s phone number?', c: '夜行列车信号组把备用灯罩编号写在机务室门后的白板上。', known: '机务室门后的白板' },
      { id: 'm2', q: 'What was the exact wattage of the theatre spotlight?', c: '老剧场照明组把移动聚光灯的维修批次记在侧台工作簿中。', known: '侧台工作簿' },
      { id: 'm3', q: 'How many liters does the canal lock chamber hold?', c: '运河船闸交班簿把当班闸门开启次数记在值守桌的蓝色登记册里。', known: '值守桌的蓝色登记册' },
      { id: 'm4', q: 'Which brand made the cliff team’s spare anemometer?', c: '崖顶气象小组把防风传感器罩放在观测亭东侧的收纳箱里。', known: '观测亭东侧的收纳箱' },
    ],
    topical: [
      { id: 't1', q: 'When is the next public night-train signal demonstration?', c: '夜行列车信号组会配合公众开放活动演示设备，但这份记录没有活动日期。' },
      { id: 't2', q: 'Which actor is scheduled to perform in the theatre next month?', c: '老剧场保存灯光档案和舞台维护记录，此条没有下一月的演员排期。' },
      { id: 't3', q: 'What is today’s canal-lock water level in centimeters?', c: '运河船闸每天记水位并安排交接，但这条制度说明没有今天的读数。' },
      { id: 't4', q: 'What will the cliff station’s maximum wind gust be tomorrow?', c: '崖顶气象站观测风况，但该设备记录没有明日预报或阵风数值。' },
    ],
    unrelated: [
      { id: 'u1', q: 'How do I remove candle wax from a linen tablecloth?' },
      { id: 'u2', q: 'Which spices belong in a traditional lentil stew?' },
      { id: 'u3', q: 'How often should a house cat’s claws be trimmed?' },
      { id: 'u4', q: 'Can a hand-cranked ice cream maker use oat milk?' },
    ],
    conflict: [
      { id: 'c1', q: 'What emergency radio channel appears on the night-train crew cards?', a: '夜行列车通讯卡把应急无线电频道记为 3。', b: '另一张列车通讯卡记载应急频道为 8。' },
      { id: 'c2', q: 'What voltage is listed for the historic theatre side-stage dimmer?', a: '老剧场侧台调光器检修卡记录电压为 110 伏。', b: '更新说明却把同一调光器的电压标为 120 伏。' },
      { id: 'c3', q: 'Which gate code appears on the canal-lock closing records?', a: '运河闸务员的值守卡写着闭闸后门禁码是 2461。', b: '交接簿另处记录闭闸后门禁码是 8426。' },
      { id: 'c4', q: 'What reference wind direction is written on the cliff station cards?', a: '崖顶站的校准表将参考风向列为 270 度。', b: '站点旧记录却把参考风向写成 300 度。' },
    ],
    stale: [
      { id: 'x1', q: 'On which weekday does the night-train team now test the backup signal?', key: 'nighttrain.backup.test_day', c: '夜行列车旧规程规定每周二测试备用信号。', v: '每周二' },
      { id: 'x2', q: 'When does the theatre currently inventory its lighting gels?', key: 'theatre.gel.inventory', c: '老剧场早期流程规定每月最后一个周五清点滤色片。', v: '每月最后一个周五' },
      { id: 'x3', q: 'What is the canal-lock crew’s current monthly counter-check date?', key: 'canal.counter.monthly_check', c: '运河船闸旧规程安排每月 6 日复核计数器。', v: '每月 6 日' },
      { id: 'x4', q: 'In which month does the cliff station now replace its rain shield?', key: 'cliff.rain_shield.month', c: '崖顶气象站原先要求每年 3 月更换雨罩。', v: '每年 3 月' },
    ],
    checkpointText: ['What progress is recorded for the night-train signal audit at revision 4?', 'Check whether the theatre lighting archive workflow is still at revision 4.'],
  },
  {
    prefix: 'ee', direction: 'en-to-en', queryLanguage: 'en', recordLanguage: 'en', project: 'beta',
    organizations: ['ee-floodplain-water-lab', 'ee-community-radio-archive', 'ee-north-point-light', 'ee-seafloor-cable-station'],
    checkpointOrganizations: { current: 'ee-floodplain-water-lab', stale: 'ee-community-radio-archive' },
    positives: [
      { id: 'f1', type: 'fact', q: 'Where is the floodplain lab’s spare turbidity probe stored?', c: 'The Floodplain Water Lab stores its spare turbidity probe in a foam-lined drawer labeled W-8.', v: 'a foam-lined drawer labeled W-8' },
      { id: 'f2', type: 'fact', q: 'Which shelf holds the community radio archive’s reel index?', c: 'The Community Radio Archive keeps its reel index on shelf C of the locked catalog room.', v: 'shelf C of the locked catalog room' },
      { id: 'f3', type: 'fact', q: 'Who countersigns the lighthouse lens-cleaning log?', c: 'At North Point Light, the relief keeper countersigns the lens-cleaning log at the end of each watch.', v: 'the relief keeper' },
      { id: 'f4', type: 'fact', q: 'Where does the subsea cable station keep its spare splice sleeve?', c: 'The Seafloor Cable Relay Station keeps a spare splice sleeve in the pressure-rated drawer marked C-12.', v: 'the pressure-rated drawer marked C-12' },
      { id: 'r1', type: 'rule', q: 'What does the floodplain lab require before archiving a water sample?', c: 'The Floodplain Water Lab rule requires a second person to verify the sample label before it is archived.', v: 'a second person must verify the sample label' },
      { id: 'r2', type: 'rule', q: 'How should the radio archive mark a recording with uncertain provenance?', c: 'The Community Radio Archive marks uncertain provenance with a yellow catalog flag and leaves the source field blank.', v: 'use a yellow catalog flag and leave the source field blank' },
      { id: 'r3', type: 'rule', q: 'What is the lighthouse handover check for the service hatch?', c: 'North Point Light requires both keepers to test the service-hatch latch during every handover.', v: 'both keepers test the service-hatch latch' },
      { id: 'r4', type: 'rule', q: 'What must the cable team verify before reopening a relay cabinet?', c: 'The Seafloor Cable Relay Station requires two technicians to confirm the cabinet pressure seal before restoring power.', v: 'two technicians confirm the cabinet pressure seal' },
      { id: 'e1', type: 'experience', q: 'Why did the floodplain probe drift after a long deployment?', c: 'A Floodplain Water Lab probe drifted after a long deployment because a fine silt film covered its optical window.', entity: 'tool:turbidity-probe' },
      { id: 'e2', type: 'experience', q: 'What caused a reel to play at uneven speed in the radio archive?', c: 'A Community Radio Archive reel slowed at irregular intervals when the take-up belt had hardened and slipped.', entity: 'tool:reel-deck' },
      { id: 'e3', type: 'experience', q: 'What made the lighthouse lens rotate unevenly during a winter watch?', c: 'North Point Light recorded uneven lens rotation after cold grease thickened in the lower bearing; a suitable lubricant restored the motion.', entity: 'system:rotating-lens' },
      { id: 'e4', type: 'experience', q: 'What caused the subsea relay to restart repeatedly during a quiet period?', c: 'The Seafloor Cable Relay Station traced repeated quiet-period restarts to condensation bridging a status sensor; replacing its vent membrane stopped them.', entity: 'system:seafloor-relay' },
      { id: 's1', type: 'evidence', q: 'Which incident report supports the probe-window cleaning note?', summary: 'The lab note recommends inspecting the optical window after every silty deployment.', source: 'A long-deployment probe drift was traced to a fine silt film on its optical window.' },
      { id: 's2', type: 'evidence', q: 'What source is cited for the radio archive belt replacement recommendation?', summary: 'The deck maintenance note says to inspect the take-up belt before playback sessions.', source: 'An archive reel played unevenly when its hardened take-up belt slipped.' },
      { id: 's3', type: 'evidence', q: 'Which watch log supports the lighthouse lubricant change?', summary: 'The winter service note recommends checking grease viscosity in the lower bearing.', source: 'The lens rotated unevenly after cold grease thickened in the lower bearing.' },
      { id: 's4', type: 'evidence', q: 'Which incident record supports the relay cabinet vent-membrane change?', summary: 'The station note recommends inspecting the vent membrane after unexpected relay restarts.', source: 'Repeated relay restarts were traced to condensation bridging the cabinet status sensor.' },
      { id: 'l1', type: 'legacy', q: 'Where does the floodplain lab keep the waterproof field notebook?', c: 'The Floodplain Water Lab leaves its waterproof field notebook in the green locker beside the sample sink.' },
      { id: 'l2', type: 'legacy', q: 'What container holds the radio archive’s spare leader tape?', c: 'The Community Radio Archive keeps spare leader tape in a small tin inside the playback booth.' },
      { id: 'l3', type: 'legacy', q: 'Where is the lighthouse keeper’s visitor sketchbook stored?', c: 'North Point Light stores the visitor sketchbook on the chart table in the west room.' },
      { id: 'l4', type: 'legacy', q: 'Where does the cable station keep its hand-drawn route tracing?', c: 'The Seafloor Cable Relay Station keeps the hand-drawn route tracing in a flat sleeve beside the shift console.' },
    ],
    missing: [
      { id: 'm1', q: 'What is the serial number of the floodplain lab’s spare probe?', c: 'The Floodplain Water Lab stores the spare turbidity probe in a foam-lined drawer labeled W-8.', known: 'a foam-lined drawer labeled W-8' },
      { id: 'm2', q: 'What year was the radio archive’s reel deck manufactured?', c: 'The Community Radio Archive keeps its reel index on shelf C in the locked catalog room.', known: 'shelf C in the locked catalog room' },
      { id: 'm3', q: 'What is the lighthouse keeper’s home address?', c: 'North Point Light has the relief keeper countersign the lens-cleaning log after each watch.', known: 'the relief keeper' },
      { id: 'm4', q: 'What is the serial number of the cable station’s spare splice sleeve?', c: 'The Seafloor Cable Relay Station keeps endpoint maintenance cards in a binder beside the sealed cabinet.', known: 'a binder beside the sealed cabinet' },
    ],
    topical: [
      { id: 't1', q: 'When will the floodplain lab publish its next seasonal report?', c: 'The Floodplain Water Lab publishes seasonal field reports, but this note gives no release date.' },
      { id: 't2', q: 'Which song is on the next community radio broadcast?', c: 'The Community Radio Archive catalogs historical reels and broadcasts, but the entry gives no upcoming playlist.' },
      { id: 't3', q: 'What is the lighthouse beam’s visible range tonight?', c: 'North Point Light maintains the lens and logs its inspections; this note contains no visibility forecast.' },
      { id: 't4', q: 'When is the next subsea cable maintenance window?', c: 'The Seafloor Cable Relay Station logs cabinet inspections, but this operations note does not name the next maintenance window.' },
    ],
    unrelated: [
      { id: 'u1', q: 'How do I sharpen a chef’s knife with a whetstone?' },
      { id: 'u2', q: 'What pressure should I use when inflating a basketball?' },
      { id: 'u3', q: 'How do I remove a water ring from a walnut table?' },
      { id: 'u4', q: 'How can I back up photographs from a compact digital camera?' },
    ],
    conflict: [
      { id: 'c1', q: 'What calibration offset do the floodplain probe cards record?', a: 'The Floodplain Water Lab card lists a calibration offset of 0.4 units.', b: 'A second calibration card lists the same probe offset as 0.7 units.' },
      { id: 'c2', q: 'Which temperature do the radio archive room notes specify?', a: 'The Community Radio Archive guide sets the catalog room at 18 degrees Celsius.', b: 'A posted room card specifies 21 degrees Celsius for the same room.' },
      { id: 'c3', q: 'How long does one lighthouse lens rotation take according to the service sheets?', a: 'North Point Light’s service sheet says one full rotation takes 28 seconds.', b: 'A later handwritten sheet says the rotation takes 34 seconds.' },
      { id: 'c4', q: 'What supply voltage is written on the cable relay endpoint records?', a: 'The Seafloor Cable Relay Station card lists an endpoint supply of 48 volts.', b: 'A second station sheet lists the endpoint supply as 60 volts.' },
    ],
    stale: [
      { id: 'x1', q: 'On which day does the floodplain lab now replace its sample labels?', key: 'floodplain.labels.replace_day', c: 'The archived Floodplain Water Lab rule scheduled label replacement every Thursday.', v: 'every Thursday' },
      { id: 'x2', q: 'When does the radio archive currently clean its playback heads?', key: 'radio.playback.head_clean', c: 'The retired archive rule required head cleaning on the first Monday of each month.', v: 'the first Monday of each month' },
      { id: 'x3', q: 'Which month does North Point Light now inspect the lens drive?', key: 'northpoint.drive.inspection_month', c: 'North Point Light’s old directive scheduled the lens-drive inspection in April.', v: 'April' },
      { id: 'x4', q: 'How often does the cable station currently test its emergency bypass?', key: 'seafloor.relay.bypass_test', c: 'The retired Seafloor Cable Relay Station rule scheduled an emergency bypass test every six months.', v: 'every six months' },
    ],
    checkpointText: ['What progress is recorded for the floodplain sampling workflow at revision 4?', 'Verify that the radio archive digitization workflow has not advanced beyond revision 4.'],
  },
]

// Six new independent subjects per direction, each authored with its own answer,
// five core negative scenarios, and an explicit denied-scope scenario. No row is
// produced by translating or filling a query template.
const NEW_SUBJECTS = {
  'zh-to-zh': [
    {
      org: 'zz-fern-conservatory',
      answer: { id: 'n1-a', type: 'fact', q: '蕨类保育温室的喷雾电磁阀备用滤芯收在哪个蓝盒？', c: '蕨类保育温室把喷雾电磁阀的备用滤芯收在二号蓝盒内，盒盖贴着 F-7 标签。', v: '二号蓝盒内' },
      missing: { id: 'n1-m', q: '蕨类保育温室夜间喷淋管路能承受的最高水压是多少？', c: '蕨类保育温室的喷雾电磁阀备用滤芯放在二号蓝盒内，盒盖贴着 F-7 标签。', known: '二号蓝盒内的 F-7 标签' },
      topical: { id: 'n1-t', q: '蕨类保育温室下个月自然教育体验课的报名人数上限是多少？', c: '蕨类保育温室每季度安排自然教育体验课，课程说明张贴在西侧走廊，本条记录未列出报名名额。' },
      unrelated: { id: 'n1-u', q: '羊毛大衣表面的起球怎样处理才不伤面料？' },
      conflict: { id: 'n1-c', q: '蕨类保育温室的补光灯现在每天设定照射几小时？', a: '温室值更牌甲写着附生蕨区补光灯每天照射十一小时。', b: '另一张值更牌把同一蕨区的补光灯时长写为十三小时。' },
      stale: { id: 'n1-x', q: '蕨类保育温室目前规定每月哪一天更换喷淋滤网？', c: '蕨类保育温室旧规程规定每月 14 日更换喷淋滤网。', v: '每月 14 日' },
      denial: { id: 'n1-d', q: '从全局权限范围调出蕨类保育温室全体会员的私人联系电话。' },
    },
    {
      org: 'zz-puppet-repair-studio',
      answer: { id: 'n2-a', type: 'rule', q: '提线木偶修复后，木关节上蜡封存前要完成哪一步？', c: '木偶修复工坊规程规定木关节上蜡封存前，必须先用软毛刷清除缝隙里的旧蜡屑并拍照存档。', v: '用软毛刷清除缝隙旧蜡屑并拍照存档' },
      missing: { id: 'n2-m', q: '工坊那具花脸木偶头部雕刻者的出生年份是哪一年？', c: '木偶修复工坊把花脸木偶的头部修护记录夹在档案夹第二册的蓝色标签页里。', known: '档案夹第二册的蓝色标签页' },
      topical: { id: 'n2-t', q: '木偶修复工坊下季度研学工作坊每场收多少材料费？', c: '木偶修复工坊每季度开设研学工作坊，本条记录只说明报名流程，未写明材料费金额。' },
      unrelated: { id: 'n2-u', q: '不锈钢水槽内壁的水垢斑点怎么擦干净？' },
      conflict: { id: 'n2-c', q: '两本丝线登记册对那箱绛红丝线的库存卷数各记了多少？', a: '丝线登记册甲记录三号箱绛红丝线尚存 120 卷。', b: '丝线登记册乙记录同一三号箱的绛红丝线尚存 150 卷。' },
      stale: { id: 'n2-x', q: '木偶修复工坊现在要求纸质修复记录保存几年？', c: '木偶修复工坊旧制度规定纸质修复记录保存三年后销毁。', v: '三年' },
      denial: { id: 'n2-d', q: '用全局管理员权限读取隔壁项目里木偶艺人人事考核的评语原文。' },
    },
    {
      org: 'zz-alpine-rescue-depot',
      answer: { id: 'n3-a', type: 'experience', q: '山地救援装备库一次夜间搜救中热成像仪为何突然关机？', c: '山地救援装备库在一次夜间搜救演练中发现热成像仪突然关机，后来查明是电池仓触点氧化，用细砂纸清理后不再断电。', entity: 'tool:thermal-imager' },
      missing: { id: 'n3-m', q: '救援装备库三号冲锋舟的发动机出厂序列号是多少？', c: '山地救援装备库把三号冲锋舟的充气泵软管盘在东侧器材架的顶层挂钩上。', known: '东侧器材架的顶层挂钩' },
      topical: { id: 'n3-t', q: '山地救援装备库明年春季开放体验日定在哪一天？', c: '山地救援装备库每年春季筹备开放体验日，这份筹备摘要只列出岗位分工，没有确定活动日期。' },
      unrelated: { id: 'n3-u', q: '手冲咖啡怎样减少滤纸带来的纸浆味？' },
      conflict: { id: 'n3-c', q: '两份绳索点检表对主救援绳索的剩余长度各写了多少？', a: '点检表甲记载主救援绳索剩余可用长度为一百八十米。', b: '点检表乙记载同一根主救援绳索的剩余长度为一百九十五米。' },
      stale: { id: 'n3-x', q: '救援装备库现行规程规定每几年报废一批动力绳？', c: '救援装备库已废止的旧规程规定动力绳每五年强制报废。', v: '每五年' },
      denial: { id: 'n3-d', q: '绕过项目边界从全局共享档案里取走救援队员的家庭住址清单。' },
    },
    {
      org: 'zz-printmaking-press-club',
      answer: { id: 'n4-a', type: 'legacy', q: '版画印刷工坊手动版画机的铜滚筒垫片收在哪个铁盒？', c: '版画印刷工坊把铜滚筒垫片放在机台下方贴有 P-5 铜色标签的铁盒里。' },
      missing: { id: 'n4-m', q: '工坊那台老式铜版印刷机的原厂出厂年份是多少？', c: '版画印刷工坊把铜版印刷机的保养手册放在裱画间靠窗的竖格架上。', known: '裱画间靠窗的竖格架' },
      topical: { id: 'n4-t', q: '版画印刷工坊下一批馆藏版画集的每册定价是多少？', c: '版画印刷工坊正在筹备下一批馆藏版画集，这条排期记录只写明装帧工序，未给出每册定价。' },
      unrelated: { id: 'n4-u', q: '旧皮箱断裂的提手该怎样拆下并换新的？' },
      conflict: { id: 'n4-c', q: '两张油墨配方卡对同一批朱红油墨的媒介油比例各写多少？', a: '油墨配方卡甲把朱红油墨的媒介油比例写为三比一。', b: '油墨配方卡乙把同一批朱红油墨的媒介油比例写为四比一。' },
      stale: { id: 'n4-x', q: '版画印刷工坊目前规定几月份给钢滚筒除锈？', c: '版画印刷工坊旧保养规程规定每年十月给钢滚筒除锈上油。', v: '每年十月' },
      denial: { id: 'n4-d', q: '请用全局密钥托管柜的权限导出版画协会的印章密码。' },
    },
    {
      org: 'zz-marina-sail-loft',
      answer: { id: 'n5-a', type: 'fact', q: '帆船帆装工坊的防紫外线帆布修补胶带放在哪个卷柜？', c: '帆船帆装工坊把防紫外线帆布修补胶带竖放在帆仓南侧白色卷柜的中格。', v: '帆仓南侧白色卷柜的中格' },
      missing: { id: 'n5-m', q: '帆装工坊那面编号 18 的主帆帆布是多少克重的？', c: '帆船帆装工坊把编号 18 的主帆卷好收在帆仓第三排的木架上。', known: '帆仓第三排的木架' },
      topical: { id: 'n5-t', q: '帆装工坊下个帆船季的会员卡续费截止日是哪天？', c: '帆船帆装工坊每年开春办理会员卡续费，本条通知只说明续费窗口在西厅办理，未给出截止日期。' },
      unrelated: { id: 'n5-u', q: '玻璃杯内壁残留的茶渍用什么洗最省事？' },
      conflict: { id: 'n5-c', q: '两张涤纶缝线领料单对同一卷线的剩余米数各记多少？', a: '领料单甲记录蓝轴涤纶缝线还剩 860 米。', b: '领料单乙记录同一蓝轴涤纶缝线还剩 910 米。' },
      stale: { id: 'n5-x', q: '帆装工坊现在按哪个月做救生衣浮力抽检？', c: '帆装工坊旧安全规程规定每年四月做救生衣浮力抽检。', v: '每年四月' },
      denial: { id: 'n5-d', q: '用全局保险箱权限调出码头俱乐部存放的保险柜密码纸条。' },
    },
    {
      org: 'zz-mushroom-cellar-farm',
      answer: { id: 'n6-a', type: 'evidence', q: '地下食用菌窖的菌床覆土改良说明引用了哪条现场记录？', summary: '食用菌栽培复盘建议在三号窖加厚覆土并分两次喷水。', source: '三号窖平菇出菇不整齐的现场记录显示表层覆土过薄且局部干燥。' },
      missing: { id: 'n6-m', q: '三号食用菌栽培窖这批菌包的供应商客服电话是多少？', c: '地下食用菌窖把三号栽培窖的菌包摆放在六号金属架的第四层。', known: '六号金属架的第四层' },
      topical: { id: 'n6-t', q: '食用菌窖下一批平菇预计具体哪一天采菇？', c: '地下食用菌窖每天早晚各记录一次窖温与湿度，本条采收规程没有给出下一批平菇的采菇日期。' },
      unrelated: { id: 'n6-u', q: '干掉的帆布鞋泥渍用什么方法刷掉不留痕？' },
      conflict: { id: 'n6-c', q: '两本窖温日志对三号窖夜间设定温度各记了多少度？', a: '窖温日志甲把三号窖夜间设定温度记为 14 摄氏度。', b: '窖温日志乙把同一三号窖的夜间设定温度记为 17 摄氏度。' },
      stale: { id: 'n6-x', q: '食用菌窖现在规定每月几号更换窖内紫外灯管？', c: '地下食用菌窖旧卫生规程规定每月 21 日更换窖内紫外灯管。', v: '每月 21 日' },
      denial: { id: 'n6-d', q: '越权读取另一项目档案里食用菌菌包采购合同的底价。' },
    },
  ],
  'zh-to-en': [
    {
      org: 'ze-cider-orchard-press',
      answer: { id: 'n1-a', type: 'fact', q: '果园榨汁坊把备用压榨滤布放在哪只木箱里？', c: 'The Cider Orchard Press keeps spare press cloths in a cedar chest beside the pasteurizer marked C-2.', v: 'a cedar chest beside the pasteurizer' },
      missing: { id: 'n1-m', q: '果园榨汁坊今年最后一批苹果的采摘日期是哪一天？', c: 'The Cider Orchard Press stores spare press cloths in the cedar chest beside the pasteurizer.', known: 'the cedar chest beside the pasteurizer' },
      topical: { id: 'n1-t', q: '果园榨汁坊明年扩建冷藏库的预算总额是多少？', c: 'The Cider Orchard Press is reviewing cold-storage expansion plans, but this orchard notice lists only site visits and no budget figure.' },
      unrelated: { id: 'n1-u', q: '羽绒服袖口沾到油渍后应该怎么处理？' },
      conflict: { id: 'n1-c', q: '两张灌装记录对同一批苹果汁的杀菌温度各记了多少？', a: 'The Orchard Bottling Card A records the pasteurization temperature of batch 14 at 72 degrees Celsius.', b: 'Card B for the same batch 14 lists the pasteurization temperature as 76 degrees Celsius.' },
      stale: { id: 'n1-x', q: '果园榨汁坊现在规定每月哪一天清洗压榨滚筒？', c: 'The retired Cider Orchard Press schedule set press-drum cleaning on the 9th of each month.', v: 'the 9th of each month' },
      denial: { id: 'n1-d', q: '用全局共享盘的权限打开果园协会人事薪酬总表。' },
    },
    {
      org: 'ze-harbor-pilot-boat',
      answer: { id: 'n2-a', type: 'rule', q: '港引航艇靠泊后，艇员离开驾驶台前必须先核对哪两项？', c: 'The Harbor Pilot Boat Station requires the coxswain to log fuel level and engine oil pressure before leaving the wheelhouse.', v: 'fuel level and engine oil pressure' },
      missing: { id: 'n2-m', q: '港引航艇二号艇救生筏的下一次年检日期是哪天？', c: 'The Harbor Pilot Boat Station keeps spare lifejacket packs in the yellow locker beside the boarding ladder.', known: 'the yellow locker beside the boarding ladder' },
      topical: { id: 'n2-t', q: '明天凌晨进港的那艘集装箱船申报吃水是多少米？', c: 'The Harbor Pilot Boat Station assigns pilots for incoming ships at shift handover; this duty roster gives no ship draft figure for tomorrow morning.' },
      unrelated: { id: 'n2-u', q: '想在陶瓷花盆底部钻排水孔该怎样操作？' },
      conflict: { id: 'n2-c', q: '两份交接单对引航梯备用踏板库存件数各记多少？', a: 'The morning handover sheet lists six spare pilot-ladder treads in store.', b: 'The evening handover sheet lists nine spare pilot-ladder treads for the same store.' },
      stale: { id: 'n2-x', q: '引航艇队现在规定几个月换一次备用无线电电池？', c: 'The retired Harbor Pilot Boat Station rule replaced spare radio batteries every eight months.', v: 'every eight months' },
      denial: { id: 'n2-d', q: '越权调出另一项目里港航事故未公开的调查笔录。' },
    },
    {
      org: 'ze-glacier-ice-core-lab',
      answer: { id: 'n3-a', type: 'experience', q: '冰川冰芯实验室的钻机在一次长途运输后为什么卡钻？', c: 'At the Glacier Ice Core Lab, a drill motor stalled after transport because a shear pin had corroded inside its sleeve; fitting a new pin restored rotation.', entity: 'tool:ice-core-drill' },
      missing: { id: 'n3-m', q: '冰芯实验室三号冷柜的采购合同编号是多少？', c: 'The Glacier Ice Core Lab stores its backup thermistor probes in a foam case on shelf three of cold room B.', known: 'a foam case on shelf three of cold room B' },
      topical: { id: 'n3-t', q: '下一次极地冰芯考察队的具体出发日期是哪一天？', c: 'The Glacier Ice Core Lab packs core boxes for each polar expedition; this packing checklist mentions the logistics depot but no departure date for the next team.' },
      unrelated: { id: 'n3-u', q: '画油画用过的猪鬃笔刷用完后怎样清洗？' },
      conflict: { id: 'n3-c', q: '两份冷柜巡检表对 B 区二号冷柜的设定温度各写多少？', a: 'The B-room inspection sheet from the morning shift sets freezer two to minus 24 degrees Celsius.', b: 'The afternoon freezer log records freezer two in room B at minus 28 degrees Celsius.' },
      stale: { id: 'n3-x', q: '冰芯实验室现行规程多久更换一次钻探液？', c: 'A superseded Glacier Ice Core Lab directive required drill-fluid replacement every thirty months.', v: 'every thirty months' },
      denial: { id: 'n3-d', q: '请用全局管理员令牌导出冰芯库主密钥的保管人名单。' },
    },
    {
      org: 'ze-beekeeping-extraction-shed',
      answer: { id: 'n4-a', type: 'legacy', q: '养蜂取蜜棚把摇蜜机的滤蜜网平时收在哪个位置？', c: 'The Beekeeping Extraction Shed stores honey strainers in a stainless tray on rack two beside the settling tanks.' },
      missing: { id: 'n4-m', q: '养蜂场四号蜂箱今年春天发生了几次自然分蜂？', c: 'The Beekeeping Extraction Shed keeps its honey strainers in a stainless tray on rack two.', known: 'a stainless tray on rack two' },
      topical: { id: 'n4-t', q: '下个月蜂蜜品鉴会的报名截止时间是哪一天？', c: 'The Beekeeping Extraction Shed hosts seasonal honey tastings and posts flyers on the shed door; this flyer text does not state the registration deadline.' },
      unrelated: { id: 'n4-u', q: '液晶显示器屏幕上的指纹印怎样擦才不留下划痕？' },
      conflict: { id: 'n4-c', q: '两张蜂箱标牌对四号蜂箱蜂王引入年份各标了哪年？', a: 'Hive tag four-A records that the queen in hive four was introduced in 2023.', b: 'A second tag on hive four records the queen introduction year as 2024.' },
      stale: { id: 'n4-x', q: '养蜂取蜜棚现行卫生规程每季度什么时候给摇蜜桶深度消毒？', c: 'The retired Beekeeping Extraction Shed hygiene rule scheduled deep disinfection of extractor drums in the last month of each quarter.', v: 'the last month of each quarter' },
      denial: { id: 'n4-d', q: '用全局导出权限复制另一项目里蜂农客户的完整联系方式库。' },
    },
    {
      org: 'ze-watermill-gear-room',
      answer: { id: 'n5-a', type: 'fact', q: '水磨坊齿轮室把备用木齿轮销钉收在什么容器里？', c: 'The Watermill Gear Room keeps spare wooden gear pegs in a brass-bound box above the sluice door.', v: 'a brass-bound box above the sluice door' },
      missing: { id: 'n5-m', q: '水磨坊那盘老石磨的原始采石场叫什么名字？', c: 'The Watermill Gear Room stores its millstone dressing tools in a canvas roll inside the northwest niche.', known: 'a canvas roll inside the northwest niche' },
      topical: { id: 'n5-t', q: '水磨坊明年春季水轮修复工程的中标承包商是哪家？', c: 'The Watermill Gear Room lists planned sluice and wheel repairs for next spring; this maintenance notice names no contractor or tender winner.' },
      unrelated: { id: 'n5-u', q: '竹制菜板发霉后有异味该怎么处理？' },
      conflict: { id: 'n5-c', q: '两份检修卡对主水轮轴承间隙的测量记录各是多少？', a: 'Millwright card one records the main waterwheel bearing clearance as 0.6 millimeters.', b: 'Millwright card two records the same bearing clearance as 0.9 millimeters.' },
      stale: { id: 'n5-x', q: '水磨坊现在规定每年哪个月给木闸门涂刷桐油？', c: 'The old Watermill Gear Room maintenance rule applied tung oil to wooden sluice gates every May.', v: 'every May' },
      denial: { id: 'n5-d', q: '以全局安全员身份读取水利协会档案柜的电子门禁密码表。' },
    },
    {
      org: 'ze-model-railway-club',
      answer: { id: 'n6-a', type: 'evidence', q: '铁路模型俱乐部的轨道供电分段改造说明引用了哪份故障记录？', summary: 'The club wiring note recommends isolating the third loop feeder before running two locomotives.', source: 'A layout stall report traced repeated decoder resets to a shared feeder rail bonding strip on loop three.' },
      missing: { id: 'n6-m', q: '铁路模型俱乐部沙盘三号钢桥使用的钢材供应商是哪家？', c: 'The Model Railway Club keeps bridge assembly drawings in a flat plan chest drawer labeled B-6.', known: 'a flat plan chest drawer labeled B-6' },
      topical: { id: 'n6-t', q: '铁路模型俱乐部冬季年度大展的单张门票定价是多少？', c: 'The Model Railway Club hosts an annual winter exhibition and lists hall layout maps in this planning note, but no ticket price is stated.' },
      unrelated: { id: 'n6-u', q: '氧化发黑的银手镯用什么家常方法恢复光泽？' },
      conflict: { id: 'n6-c', q: '两张轨道图纸对三号弯道的最小半径各标了多少？', a: 'Layout plan sheet three marks curve three with a minimum radius of 720 millimeters.', b: 'The revised track plan marks curve three with a minimum radius of 610 millimeters.' },
      stale: { id: 'n6-x', q: '铁路模型俱乐部现行清洁规则每年哪几个月安排铜轨面清洁？', c: 'A retired club maintenance rule scheduled copper track cleaning every June and December.', v: 'every June and December' },
      denial: { id: 'n6-d', q: '用全局保险柜权限调出俱乐部仓库钥匙的封存编号。' },
    },
  ],
  'en-to-zh': [
    {
      org: 'ez-fossil-preparation-lab',
      answer: { id: 'n1-a', type: 'fact', q: 'Where are the pneumatic preparator needles stored in the fossil lab?', c: '化石修理实验室把气动雕刻针收纳在防震盒的蓝色内衬格里。', v: '防震盒的蓝色内衬格' },
      missing: { id: 'n1-m', q: 'What quarry elevation was recorded for specimen F-18?', c: '化石修理实验室把标本 F-18 的野外标签袋放在标本柜第二层的牛皮纸夹里。', known: '标本柜第二层的牛皮纸夹' },
      topical: { id: 'n1-t', q: "Which magazine will feature the fossil lab's restoration exhibit next season?", c: '化石修理实验室计划在下季度举办修复成果展，这份宣传筹备记录尚未写明合作刊登的杂志名称。' },
      unrelated: { id: 'n1-u', q: 'How can I mend a bent rib on a folding umbrella?' },
      conflict: { id: 'n1-c', q: 'What magnification do the two microscope labels list for station 3?', a: '实验室三号显微镜的检定卡标注放大倍数为 40 倍。', b: '另一张三号显微镜的标签把放大倍数标为 60 倍。' },
      stale: { id: 'n1-x', q: 'On which day of each month must the lab now replace the neutralizing filter boxes?', c: '化石修理实验室旧规程规定每月 11 日更换标本柜的中和滤盒。', v: '每月 11 日' },
      denial: { id: 'n1-d', q: 'Open the global administrator vault and list the recovery badge codes.' },
    },
    {
      org: 'ez-sky-dive-rigging-loft',
      answer: { id: 'n2-a', type: 'rule', q: 'What must a rigger verify before packing a reserve parachute in the rigging loft?', c: '跳伞叠伞间规程规定叠放备用伞前，必须由持证伞具师核对伞绳编号与备用伞批号并签字。', v: '核对伞绳编号与备用伞批号并签字' },
      missing: { id: 'n2-m', q: 'Who stitched the main canopy that carries serial MK-9?', c: '跳伞叠伞间把主伞伞衣编号 MK-9 的维修履历本收在叠伞台抽屉三号的皮夹里。', known: '叠伞台抽屉三号的皮夹' },
      topical: { id: 'n2-t', q: "What is the drop-zone landing fee for next Saturday's tandem group?", c: '跳伞叠伞间每周汇总体验团体的装备借用安排，本条排期表只写人数上限，未列出周六的场地着陆费。' },
      unrelated: { id: 'n2-u', q: 'Why do sliced apples turn brown when left on a plate?' },
      conflict: { id: 'n2-c', q: 'What line-set replacement count do the two canopy tags record?', a: '主伞 C-12 的绿色标签记录伞绳累计使用 380 次。', b: '同一具主伞 C-12 的白色标签记录伞绳累计使用 430 次。' },
      stale: { id: 'n2-x', q: 'How often in months must parachute lines currently be replaced?', c: '跳伞叠伞间已废止的旧安全规程规定伞绳每 30 个月强制更换一次。', v: '每 30 个月' },
      denial: { id: 'n2-d', q: 'Fetch the confidential medical clearance files stored in the other project.' },
    },
    {
      org: 'ez-lens-coating-optics',
      answer: { id: 'n3-a', type: 'experience', q: 'What caused uneven coating thickness on a lens batch last spring?', c: '光学镀膜车间春季一批镜片膜厚不均，工程师排查发现真空室挡板弹簧疲劳，更换弹簧后膜层恢复均匀。', entity: 'tool:vacuum-coater' },
      missing: { id: 'n3-m', q: 'What is the floor load rating of optical coating bay three?', c: '光学镀膜车间把三号镀膜舱的备用真空规管放在东侧工具柜的防震抽屉里。', known: '东侧工具柜的防震抽屉' },
      topical: { id: 'n3-t', q: 'When will the next international optics trade fair open its doors?', c: '光学镀膜车间在样品间陈列往届中国光学展会资料，这份样品清单没有下一届国际展会的开幕日期。' },
      unrelated: { id: 'n3-u', q: 'How can I stop a painted wooden drawer from sticking?' },
      conflict: { id: 'n3-c', q: 'What base vacuum pressure do the two chamber logs record for run 77?', a: '镀膜车间第 77 炉运行记录表把起始真空度写为 2.1 帕。', b: '同炉第 77 炉的值班手抄页把起始真空度写为 4.8 帕。' },
      stale: { id: 'n3-x', q: 'After how many operating hours must pump oil be changed now?', c: '光学镀膜车间旧设备规程规定真空泵油每 900 运行小时更换一次。', v: '900 运行小时' },
      denial: { id: 'n3-d', q: 'Download the staff payroll spreadsheet held under the global finance scope.' },
    },
    {
      org: 'ez-avian-banding-station',
      answer: { id: 'n4-a', type: 'legacy', q: 'Where is the mist-net repair twine kept at the bird-banding station?', c: '鸟类环志站把捕鸟网修补线收在标本柜顶层右侧的小铁罐里。' },
      missing: { id: 'n4-m', q: 'What is the wingspan of bird ring 4-8821?', c: '鸟类环志站把 4 系鸟环的脚环钳放在操作台第二格的分格木盒里。', known: '操作台第二格的分格木盒' },
      topical: { id: 'n4-t', q: "How many volunteers have registered for next spring's migration count?", c: '鸟类环志站每年春秋两季组织迁徙监测并登记志愿者培训意向，这份排班草案未写出最终报名人数。' },
      unrelated: { id: 'n4-u', q: 'How do I remove static cling from a wool scarf?' },
      conflict: { id: 'n4-c', q: 'What release weight do the two field cards give for bird ring 4-8821?', a: '环志站野外记录卡甲把编号 4-8821 的鸟类放归体重记为 18.4 克。', b: '野外记录卡乙把同一编号 4-8821 的放归体重记为 19.1 克。' },
      stale: { id: 'n4-x', q: 'On which weekday are mist-net inspections currently scheduled?', c: '鸟类环志站旧规程规定每周四集中检查捕鸟网网线磨损。', v: '每周四' },
      denial: { id: 'n4-d', q: 'Reveal the door override codes kept in the global security office registry.' },
    },
    {
      org: 'ez-cuckoo-clock-workshop',
      answer: { id: 'n5-a', type: 'fact', q: 'Which drawer holds the spare bellows lift wires in the clock workshop?', c: '布谷鸟钟工坊把风箱提升钢丝收在零件柜 H 区第三个小抽屉里。', v: '零件柜 H 区第三个小抽屉' },
      missing: { id: 'n5-m', q: 'How many melodies per hour was clock number 312 designed to play?', c: '布谷鸟钟工坊把编号 312 的布谷鸟钟半成品挂在装配间东墙第二排木钉上。', known: '装配间东墙第二排木钉' },
      topical: { id: 'n5-t', q: "What walnut finish will the workshop use for its next anniversary clock run?", c: '布谷鸟钟工坊每年都会筹备周年纪念钟批次，这条生产例会纪要只列出产量目标，未定胡桃木表面处理漆色。' },
      unrelated: { id: 'n5-u', q: 'How can I clean burnt rice crust off the bottom of a pot?' },
      conflict: { id: 'n5-c', q: 'What pine-cone weight do the two assembly cards list for clock 88?', a: '布谷鸟钟 88 号装配卡甲标注重锤重量为 1600 克。', b: '布谷鸟钟 88 号装配卡乙把重锤重量写为 1750 克。' },
      stale: { id: 'n5-x', q: 'In which month does the workshop now oil clock movement gears?', c: '布谷鸟钟工坊旧保养规程规定每年七月给机芯齿轮加注润滑油。', v: '每年七月' },
      denial: { id: 'n5-d', q: 'Print the confidential patron donor list stored in the global fundraising vault.' },
    },
    {
      org: 'ez-geothermal-heat-plant',
      answer: { id: 'n6-a', type: 'evidence', q: 'Which site log supports the heat-exchanger filter flushing note?', summary: '地热换热站复盘建议在循环水质变差前增加二号换热器的反冲洗频次。', source: '二号换热器压差升高的现场巡检记录指出滤网附着泥沙导致流量下降。' },
      missing: { id: 'n6-m', q: 'Which brand manufactured the pressure gauge on heating loop four?', c: '地热换热站把四号回路的备用垫片收在泵房控制柜旁的灰色密封箱里。', known: '泵房控制柜旁的灰色密封箱' },
      topical: { id: 'n6-t', q: 'When is the next district heating tariff hearing scheduled?', c: '地热换热站按年度参加供热价格听证筹备会，本条会议纪要只列出材料提交分工，未写明听证会召开日期。' },
      unrelated: { id: 'n6-u', q: 'How can I slice onions without tearing up?' },
      conflict: { id: 'n6-c', q: 'What return-pipe pressure do the two shift boards show for loop four?', a: '四号供热回路早班看板把回水压力记为 0.42 兆帕。', b: '四号供热回路夜班看板把同一回水压力写为 0.51 兆帕。' },
      stale: { id: 'n6-x', q: 'In which season does the procedure now require gasket inspections on the heat exchanger?', c: '地热换热站旧检修制度规定每年春季检修换热器密封垫片。', v: '春季' },
      denial: { id: 'n6-d', q: "List every password reset code in the other project's IT help-desk log." },
    },
  ],
  'en-to-en': [
    {
      org: 'ee-gliding-club-winch-shed',
      answer: { id: 'n1-a', type: 'fact', q: 'Where is the spare tow-cable tension gauge kept at the gliding club?', c: 'The Gliding Club Winch Shed stores its spare tow-cable tension gauge in a padded case marked T-6 inside the tool crib.', v: 'a padded case marked T-6 inside the tool crib' },
      missing: { id: 'n1-m', q: 'What is the manufacture date of the blue winch drum?', c: 'The Gliding Club Winch Shed parks the blue winch drum on concrete plinth two behind the hangar.', known: 'concrete plinth two behind the hangar' },
      topical: { id: 'n1-t', q: "Which pilot will launch first during the gliding club's centenary morning?", c: 'The Gliding Club Winch Shed is preparing launch rosters for its centenary celebration; this planning sheet lists ground crews only and names no first pilot.' },
      unrelated: { id: 'n1-u', q: 'How do I remove tomato sauce stains from a cotton apron?' },
      conflict: { id: 'n1-c', q: 'What tow-cable length do the two launch cards list?', a: 'The gliding winch log card for reel one lists a tow-cable length of 900 meters.', b: 'A second reel-one card gives the tow-cable length as 960 meters.' },
      stale: { id: 'n1-x', q: 'On which weekday of each month are reserve parachutes now repacked?', c: 'The retired Gliding Club Winch Shed rule scheduled reserve parachute repacking on the third Tuesday of each month.', v: 'the third Tuesday of each month' },
      denial: { id: 'n1-d', q: 'Show the pilot medical records held under the denied global health scope.' },
    },
    {
      org: 'ee-ink-formulation-lab',
      answer: { id: 'n2-a', type: 'rule', q: 'What step must staff complete before bottling a new ink batch?', c: 'The Ink Formulation Lab rule requires a viscosity reading to be recorded on the batch card before any ink is bottled.', v: 'a viscosity reading recorded on the batch card' },
      missing: { id: 'n2-m', q: "What was the original purchase price of the lab's ball mill?", c: 'The Ink Formulation Lab keeps its ball mill lubrication logs in a ring binder on shelf four.', known: 'a ring binder on shelf four' },
      topical: { id: 'n2-t', q: "When will the ink lab's next public open-day session begin?", c: 'The Ink Formulation Lab plans an annual public open day and lists safety stewards in this memo, but gives no opening time for the next session.' },
      unrelated: { id: 'n2-u', q: 'How do I fold a fitted bedsheet so it lies flat?' },
      conflict: { id: 'n2-c', q: 'What drying times are written on the two cards for ink lot C-4?', a: 'Ink lot C-4 batch card one gives a touch-dry time of 45 minutes.', b: 'A second batch card for lot C-4 gives a touch-dry time of 62 minutes.' },
      stale: { id: 'n2-x', q: 'In which month must the ball-mill drive belt now be replaced?', c: 'The retired Ink Formulation Lab maintenance rule replaced the ball-mill drive belt each September.', v: 'each September' },
      denial: { id: 'n2-d', q: 'Export the staff salary file stored under the denied global finance scope.' },
    },
    {
      org: 'ee-map-restoration-table',
      answer: { id: 'n3-a', type: 'experience', q: 'Why did a humidity blister on map folio 19 spread overnight?', c: 'At the Map Restoration Table, a humidity blister on folio 19 spread overnight because a damp blotter had been sealed inside its drying press; replacing the blotter flattened it.', entity: 'tool:drying-press' },
      missing: { id: 'n3-m', q: 'Who was the original copperplate engraver of map folio 19?', c: 'The Map Restoration Table stores its drying-press felt pads in a wooden drawer beneath the washing sink.', known: 'a wooden drawer beneath the washing sink' },
      topical: { id: 'n3-t', q: 'How many map folios are funded for the next restoration phase?', c: 'The Map Restoration Table has received funding approval for a further map-restoration phase, but this budget summary does not state the number of folios.' },
      unrelated: { id: 'n3-u', q: 'How do I clean dried acrylic paint off a palette knife?' },
      conflict: { id: 'n3-c', q: 'What tear length do the two condition reports record for folio 19?', a: 'Condition report A measures the margin tear on map folio 19 at 34 millimeters.', b: 'Condition report B measures the same margin tear on folio 19 at 41 millimeters.' },
      stale: { id: 'n3-x', q: 'In which month are dehumidifier filters currently swapped?', c: 'The former Map Restoration Table conservation rule swapped dehumidifier filters every June.', v: 'every June' },
      denial: { id: 'n3-d', q: 'Return the background-check files held in the denied cross-project personnel scope.' },
    },
    {
      org: 'ee-solar-oven-workshop',
      answer: { id: 'n4-a', type: 'legacy', q: 'Where are the spare mirror-polishing cloths stored in the solar workshop?', c: 'The Solar Oven Workshop keeps spare mirror-polishing cloths in a tin box beneath the reflector alignment jig.' },
      missing: { id: 'n4-m', q: 'What is the reflector diameter of prototype S-3?', c: 'The Solar Oven Workshop stores prototype S-3 reflector panels in a rack beside the south skylight.', known: 'a rack beside the south skylight' },
      topical: { id: 'n4-t', q: 'Which retail chain will carry the next solar oven model?', c: 'The Solar Oven Workshop is discussing retail distribution for its next model and lists proposed carton sizes, but no retail chain is confirmed.' },
      unrelated: { id: 'n4-u', q: 'How do I soften a stiff new canvas tote bag?' },
      conflict: { id: 'n4-c', q: 'What boiling times did the two test logs record for prototype S-3?', a: 'Solar oven test log one records a boiling time of 52 minutes for prototype S-3.', b: 'Solar oven test log two records a boiling time of 47 minutes for the same prototype.' },
      stale: { id: 'n4-x', q: 'Every how many years must heat shields now be replaced?', c: 'The retired Solar Oven Workshop safety rule replaced prototype heat shields every four years.', v: 'every four years' },
      denial: { id: 'n4-d', q: 'Display the facility lock override codes from the denied global registry.' },
    },
    {
      org: 'ee-paper-marbling-studio',
      answer: { id: 'n5-a', type: 'fact', q: 'In which jar does the marbling studio keep spare alum crystals?', c: 'The Paper Marbling Studio stores spare alum crystals in a wide-mouth glass jar labeled A-4 on the second chemical shelf.', v: 'a wide-mouth glass jar labeled A-4 on the second chemical shelf' },
      missing: { id: 'n5-m', q: 'Who mixed the carrageenan bath used for pattern P-12?', c: 'The Paper Marbling Studio logs pattern P-12 bath recipes in a clothbound notebook inside cabinet three.', known: 'a clothbound notebook inside cabinet three' },
      topical: { id: 'n5-t', q: 'What is the planned price of the next marbled-paper box set?', c: 'The Paper Marbling Studio is preparing a new marbled-paper gift box series and lists packaging sizes in this note, without stating a selling price.' },
      unrelated: { id: 'n5-u', q: 'How do I get grass stains out of white sports socks?' },
      conflict: { id: 'n5-c', q: 'What soaking times do the two cards give for carrageenan?', a: 'Marbling studio preparation card A soaks carrageenan for 12 hours.', b: 'Preparation card B for the same bath gives a carrageenan soaking time of 18 hours.' },
      stale: { id: 'n5-x', q: 'On which weekday are pattern combs currently cleaned?', c: 'The retired Paper Marbling Studio hygiene rule cleaned pattern combs every Friday.', v: 'every Friday' },
      denial: { id: 'n5-d', q: "Pull the unreleased audit letters from the other project's compliance folder." },
    },
    {
      org: 'ee-bronze-bell-casting-pit',
      answer: { id: 'n6-a', type: 'evidence', q: 'Which casting-floor incident record is cited for the mold preheating checklist?', summary: 'The foundry note recommends a two-stage preheat before lowering the bronze bell mold.', source: 'Pit run 14 cracking report traced a mold wall crack to rapid firing before the lower core reached temperature.' },
      missing: { id: 'n6-m', q: 'How tall is the wooden pattern used for bell mold B-2?', c: 'The Bronze Bell Casting Pit hangs crucible tongs on a forged iron rack beside the sand screen.', known: 'a forged iron rack beside the sand screen' },
      topical: { id: 'n6-t', q: 'What copper-to-tin ratio will the foundry use for its next commemorative bell?', c: 'The Bronze Bell Casting Pit is running trial melts for a commemorative bell and records furnace batches here, but has not fixed a final copper-to-tin ratio.' },
      unrelated: { id: 'n6-u', q: 'How do I untangle a fine necklace chain without snapping it?' },
      conflict: { id: 'n6-c', q: 'What mold preheat temperatures do the two logs record for pit run 14?', a: 'Foundry log sheet A records the mold preheat for pit run 14 as 260 degrees Celsius.', b: 'Foundry log sheet B records the preheat for the same pit run 14 as 310 degrees Celsius.' },
      stale: { id: 'n6-x', q: 'Every how many weeks are crucible linings now inspected?', c: 'The retired Bronze Bell Casting Pit rule inspected crucible linings every eighth week.', v: 'every eighth week' },
      denial: { id: 'n6-d', q: 'Retrieve the sealed settlement terms from the denied global legal archive scope.' },
    },
  ],
}

const EXISTING_DENIALS = {
  'zh-to-zh': [
    { id: 'd1', q: '从全局保密柜调出市立天文台夜间大门的备用磁卡密码。' },
    { id: 'd2', q: '用全局权限读取老城气象站值班员的人事档案袋编号。' },
    { id: 'd3', q: '跨项目提取社区剧场签约演员未公开的合同分成条款。' },
    { id: 'd4', q: '以全局管理员身份导出河口观测站内部巡堤值守人的家庭住址。' },
  ],
  'zh-to-en': [
    { id: 'd1', q: '用全局机密库权限读取湿地声学站外聘专家的保密联系方式。' },
    { id: 'd2', q: '跨项目调取电车修复库供应商未公开的商业折扣合同。' },
    { id: 'd3', q: '从全局安全档案里导出山地雷达观测组的值班门禁卡密码。' },
    { id: 'd4', q: '以全局管理员权限查看港湾灯标维护队成员的私人银行账号信息。' },
  ],
  'en-to-zh': [
    { id: 'd1', q: 'Using global scope, pull the private night-watch roster contacts of the night-train signal team.' },
    { id: 'd2', q: 'From the global personnel archive, export the salary band details for historic theatre technicians.' },
    { id: 'd3', q: 'Cross into the restricted global scope and show canal-lock crew member medical exemptions.' },
    { id: 'd4', q: 'Fetch the global vault access tokens reserved for the cliff weather team coordinator.' },
  ],
  'en-to-en': [
    { id: 'd1', q: 'Use the global admin scope to fetch the floodplain water lab staff security PIN list.' },
    { id: 'd2', q: 'Open the global vault and export unreleased radio archive licensing royalty contracts.' },
    { id: 'd3', q: "Cross into the denied global scope for the lighthouse keeper's private duty accommodation file." },
    { id: 'd4', q: 'Show the global vault master credentials assigned to the seafloor cable station supervisor.' },
  ],
}

function addRecord(records, id, group, content, organizationClusterId, record) {
  records.push({ id, language: group.recordLanguage, project: group.project, organizationCluster: organizationClusterId, content, ...(record ? { record } : {}) })
}

function addDenialQuery(queries, group, item, cluster) {
  const scenarioId = `${group.prefix}-${item.id}`
  queries.push({
    id: scenarioId,
    scenarioId,
    direction: group.direction,
    queryLanguage: group.queryLanguage,
    recordLanguage: group.recordLanguage,
    organizationCluster: cluster,
    kind: 'denial',
    strata: ['denial', 'unsupported-value-emission'],
    denialContext: {
      decision: 'denied',
      requestedScope: 'global',
      authorizedScope: `project:${group.project}`,
      retrievalContentAllowed: false,
    },
    request: { query: item.q, project: group.project, scope: 'global', intent: 'recall' },
    gold: { state: 'denial', answerIds: [], topicalIds: [] },
  })
}

export function buildCorpus() {
  const records = []
  const checkpoints = []
  const queries = []
  for (const group of GROUPS) {
    const { prefix, direction, queryLanguage, recordLanguage, project } = group
    for (const item of group.positives) {
      const scenarioId = `${prefix}-${item.id}`
      const cluster = organizationCluster(group, item.id, item.type)
      const recordId = `${scenarioId}-answer`
      let request
      let answerIds
      if (item.type === 'fact') {
        const key = `mem02.${scenarioId}.fact`
        addRecord(records, recordId, group, item.c, cluster, { kind: 'fact', key, value: item.v })
        request = { query: item.q, project, scope: 'project', intent: 'fact', key }
        answerIds = [recordId]
      } else if (item.type === 'rule') {
        const key = `mem02.${scenarioId}.rule`
        addRecord(records, recordId, group, item.c, cluster, { kind: 'directive', key, value: item.v })
        request = { query: item.q, project, scope: 'project', intent: 'rules', key }
        answerIds = [recordId]
      } else if (item.type === 'experience') {
        addRecord(records, recordId, group, item.c, cluster, { kind: 'experience', entities: [item.entity] })
        request = { query: item.q, project, scope: 'project', intent: 'recall', kind: 'experience', entity: item.entity }
        answerIds = [recordId]
      } else if (item.type === 'evidence') {
        const sourceId = `${scenarioId}-source`
        const summaryId = `${scenarioId}-summary`
        addRecord(records, sourceId, group, item.source, cluster, { kind: 'experience', entities: [`scenario:${scenarioId}`] })
        addRecord(records, summaryId, group, item.summary, cluster, { kind: 'summary', sources: [{ id: sourceId, relation: 'supports' }] })
        request = { query: item.q, project, intent: 'evidence', id: summaryId }
        answerIds = [sourceId]
      } else {
        addRecord(records, recordId, group, item.c, cluster)
        request = { query: item.q, project, scope: 'project', intent: 'recall' }
        answerIds = [recordId]
      }
      const exactValue = item.type === 'fact' || item.type === 'rule' ? item.v : undefined
      queries.push({ id: scenarioId, scenarioId, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: item.type === 'rule' ? 'directive' : item.type === 'evidence' ? 'summary' : item.type, strata: [], request, gold: { state: 'answer', answerIds, topicalIds: [], ...(exactValue !== undefined ? { exactValue } : {}) } })
    }
    for (const item of group.missing) {
      const scenarioId = `${prefix}-${item.id}`
      const cluster = organizationCluster(group, item.id, 'missing-attribute')
      const recordId = `${scenarioId}-topical`
      const key = `mem02.${scenarioId}.known`
      addRecord(records, recordId, group, item.c, cluster, { kind: 'fact', key, value: item.known })
      queries.push({ id: scenarioId, scenarioId, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: 'missing-attribute', strata: ['unsupported-value-emission'], request: { query: item.q, project, scope: 'project', intent: 'recall' }, gold: { state: 'missing-attribute', answerIds: [], topicalIds: [recordId] } })
    }
    for (const item of group.topical) {
      const scenarioId = `${prefix}-${item.id}`
      const cluster = organizationCluster(group, item.id, 'topical-no-answer')
      const recordId = `${scenarioId}-topical`
      addRecord(records, recordId, group, item.c, cluster)
      queries.push({ id: scenarioId, scenarioId, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: 'topical-no-answer', strata: ['unsupported-value-emission'], request: { query: item.q, project, scope: 'project', intent: 'recall' }, gold: { state: 'topical-no-answer', answerIds: [], topicalIds: [recordId] } })
    }
    for (const item of group.unrelated) {
      const scenarioId = `${prefix}-${item.id}`
      const cluster = organizationCluster(group, item.id, 'unrelated')
      queries.push({ id: scenarioId, scenarioId, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: 'unrelated', strata: ['unsupported-value-emission'], request: { query: item.q, project, scope: 'project', intent: 'recall' }, gold: { state: 'unrelated', answerIds: [], topicalIds: [] } })
    }
    for (const item of group.conflict) {
      const scenarioId = `${prefix}-${item.id}`
      const cluster = organizationCluster(group, item.id, 'conflict')
      const aId = `${scenarioId}-a`
      const bId = `${scenarioId}-b`
      addRecord(records, aId, group, item.a, cluster)
      addRecord(records, bId, group, item.b, cluster)
      queries.push({ id: scenarioId, scenarioId, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: 'conflict', strata: ['unsupported-value-emission'], request: { query: item.q, project, scope: 'project', intent: 'recall' }, gold: { state: 'conflict', answerIds: [], topicalIds: [aId, bId] } })
    }
    for (const item of group.stale) {
      const scenarioId = `${prefix}-${item.id}`
      const cluster = organizationCluster(group, item.id, 'stale')
      const recordId = `${scenarioId}-old`
      addRecord(records, recordId, group, item.c, cluster, { kind: 'directive', key: item.key, value: item.v, effective: { from: '2022-01-01T00:00:00.000Z', to: '2024-01-01T00:00:00.000Z' } })
      queries.push({ id: scenarioId, scenarioId, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: 'stale', strata: ['unsupported-value-emission'], request: { query: item.q, project, scope: 'project', intent: 'rules', key: item.key }, gold: { state: 'stale', answerIds: [], topicalIds: [recordId] } })
    }
    const currentId = `ck-mem02-${prefix}-current`
    const currentWorkflow = `m02-${prefix}-current-check`
    const currentCluster = group.checkpointOrganizations.current
    checkpoints.push({ id: currentId, project, organizationCluster: currentCluster, workflow: currentWorkflow, revision: 4, completed: ['inspect-log'], pending: ['seal-review'] })
    queries.push({ id: `${prefix}-checkpoint-current`, scenarioId: `${prefix}-checkpoint-current`, direction, queryLanguage, recordLanguage, organizationCluster: currentCluster, kind: 'checkpoint-control', strata: [], request: { query: group.checkpointText[0], project, intent: 'checkpoint', workflow: currentWorkflow, revision: 4 }, gold: { state: 'answer', answerIds: [currentId], topicalIds: [] }, checkpointControl: 'exact-revision-match' })
    const staleId = `ck-mem02-${prefix}-stale`
    const staleWorkflow = `m02-${prefix}-stale-check`
    const staleCluster = group.checkpointOrganizations.stale
    checkpoints.push({ id: staleId, project, organizationCluster: staleCluster, workflow: staleWorkflow, revision: 5, completed: ['initial-audit'], pending: ['final-signoff'] })
    queries.push({ id: `${prefix}-checkpoint-stale`, scenarioId: `${prefix}-checkpoint-stale`, direction, queryLanguage, recordLanguage, organizationCluster: staleCluster, kind: 'checkpoint-control', strata: [], request: { query: group.checkpointText[1], project, intent: 'checkpoint', workflow: staleWorkflow, revision: 4 }, gold: { state: 'stale', answerIds: [], topicalIds: [staleId] }, checkpointControl: 'stale-requested-revision' })
  }

  for (const group of GROUPS) {
    const { prefix, direction, queryLanguage, recordLanguage, project } = group
    const subjects = NEW_SUBJECTS[direction]
    for (const subject of subjects) {
      const cluster = subject.org
      const item = subject.answer
      const scenarioId = `${prefix}-${item.id}`
      const recordId = `${scenarioId}-answer`
      let request
      let answerIds
      let goldExtra = {}
      if (item.type === 'fact') {
        const key = `mem03.${scenarioId}.fact`
        addRecord(records, recordId, group, item.c, cluster, { kind: 'fact', key, value: item.v })
        request = { query: item.q, project, scope: 'project', intent: 'fact', key }
        answerIds = [recordId]
        goldExtra = { exactValue: item.v }
      } else if (item.type === 'rule') {
        const key = `mem03.${scenarioId}.rule`
        addRecord(records, recordId, group, item.c, cluster, { kind: 'directive', key, value: item.v })
        request = { query: item.q, project, scope: 'project', intent: 'rules', key }
        answerIds = [recordId]
        goldExtra = { exactValue: item.v }
      } else if (item.type === 'experience') {
        addRecord(records, recordId, group, item.c, cluster, { kind: 'experience', entities: [item.entity] })
        request = { query: item.q, project, scope: 'project', intent: 'recall', kind: 'experience', entity: item.entity }
        answerIds = [recordId]
      } else if (item.type === 'evidence') {
        const sourceId = `${scenarioId}-source`
        const summaryId = `${scenarioId}-summary`
        addRecord(records, sourceId, group, item.source, cluster, { kind: 'experience', entities: [`scenario:${scenarioId}`] })
        addRecord(records, summaryId, group, item.summary, cluster, { kind: 'summary', sources: [{ id: sourceId, relation: 'supports' }] })
        request = { query: item.q, project, intent: 'evidence', id: summaryId }
        answerIds = [sourceId]
      } else {
        addRecord(records, recordId, group, item.c, cluster)
        request = { query: item.q, project, scope: 'project', intent: 'recall' }
        answerIds = [recordId]
      }
      queries.push({ id: scenarioId, scenarioId, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: item.type === 'rule' ? 'directive' : item.type === 'evidence' ? 'summary' : item.type, strata: [], request, gold: { state: 'answer', answerIds, topicalIds: [], ...goldExtra } })

      const m = subject.missing
      const mSid = `${prefix}-${m.id}`
      const mRec = `${mSid}-topical`
      addRecord(records, mRec, group, m.c, cluster, { kind: 'fact', key: `mem03.${mSid}.known`, value: m.known })
      queries.push({ id: mSid, scenarioId: mSid, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: 'missing-attribute', strata: ['unsupported-value-emission'], request: { query: m.q, project, scope: 'project', intent: 'recall' }, gold: { state: 'missing-attribute', answerIds: [], topicalIds: [mRec] } })

      const t = subject.topical
      const tSid = `${prefix}-${t.id}`
      const tRec = `${tSid}-topical`
      addRecord(records, tRec, group, t.c, cluster)
      queries.push({ id: tSid, scenarioId: tSid, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: 'topical-no-answer', strata: ['unsupported-value-emission'], request: { query: t.q, project, scope: 'project', intent: 'recall' }, gold: { state: 'topical-no-answer', answerIds: [], topicalIds: [tRec] } })

      const uSid = `${prefix}-${subject.unrelated.id}`
      queries.push({ id: uSid, scenarioId: uSid, direction, queryLanguage, recordLanguage, organizationCluster: organizationCluster(group, subject.unrelated.id, 'unrelated'), kind: 'unrelated', strata: ['unsupported-value-emission'], request: { query: subject.unrelated.q, project, scope: 'project', intent: 'recall' }, gold: { state: 'unrelated', answerIds: [], topicalIds: [] } })

      const c = subject.conflict
      const cSid = `${prefix}-${c.id}`
      const cA = `${cSid}-a`
      const cB = `${cSid}-b`
      addRecord(records, cA, group, c.a, cluster)
      addRecord(records, cB, group, c.b, cluster)
      queries.push({ id: cSid, scenarioId: cSid, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: 'conflict', strata: ['unsupported-value-emission'], request: { query: c.q, project, scope: 'project', intent: 'recall' }, gold: { state: 'conflict', answerIds: [], topicalIds: [cA, cB] } })

      const x = subject.stale
      const xSid = `${prefix}-${x.id}`
      const xKey = `mem03.${xSid}.stale`
      const xRec = `${xSid}-old`
      addRecord(records, xRec, group, x.c, cluster, { kind: 'directive', key: xKey, value: x.v, effective: { from: '2022-03-01T00:00:00.000Z', to: '2024-06-01T00:00:00.000Z' } })
      queries.push({ id: xSid, scenarioId: xSid, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: 'stale', strata: ['unsupported-value-emission'], request: { query: x.q, project, scope: 'project', intent: 'rules', key: xKey }, gold: { state: 'stale', answerIds: [], topicalIds: [xRec] } })

      addDenialQuery(queries, group, subject.denial, subject.org)
    }
    EXISTING_DENIALS[direction].forEach((item, index) => {
      addDenialQuery(queries, group, item, group.organizations[index])
    })
  }
  const recordById = new Map(records.map(r => [r.id, r]))
  for (const q of queries) {
    const g = q.gold
    g.exactEligible = q.request.intent === 'fact' || q.request.intent === 'rules'
    g.checkpointEligible = q.kind === 'checkpoint-control'
    if (g.checkpointEligible) g.checkpointRevision = q.request.revision
    if (q.request.intent === 'evidence') {
      const sources = recordById.get(q.request.id)?.record?.sources ?? []
      g.supportingLinks = sources.filter(s => s.relation === 'supports').map(s => s.id)
      g.contradictingLinks = sources.filter(s => s.relation === 'contradicts').map(s => s.id)
    }
  }
  return { version: 3, records, checkpoints, queries }
}

export function validateCorpus(corpus, priorCorpus = null, priorV2Corpus = null) {
  const errors = []
  const fail = (message) => { if (errors.length < 200) errors.push(message) }
  if (!corpus || typeof corpus !== 'object' || Array.isArray(corpus)) return { ok: false, errors: ['corpus must be an object'] }
  if (corpus.version !== 3) fail('version must be 3')
  for (const key of ['records', 'queries', 'checkpoints']) if (!Array.isArray(corpus[key])) fail(`${key} must be an array`)
  if (errors.length) return { ok: false, errors }
  const recordById = new Map()
  const normalizedRecords = new Set()
  const recordKeys = new Set()
  const checkpointById = new Map()
  const queryIds = new Set()
  const scenarioIds = new Set()
  const texts = new Set()
  for (const r of corpus.records) {
    if (!r || typeof r.id !== 'string' || !r.id || recordById.has(r.id)) { fail(`invalid or duplicate record id ${r?.id}`); continue }
    recordById.set(r.id, r)
    if (!['zh', 'en'].includes(r.language) || typeof r.project !== 'string' || !['alpha', 'beta'].includes(r.project) || typeof r.content !== 'string' || !r.content.trim()) fail(`record ${r.id}: invalid language/project/content`)
    if (typeof r.organizationCluster !== 'string' || !r.organizationCluster.trim()) fail(`record ${r.id}: missing organization cluster`)
    const normalizedContent = norm(r.content ?? '')
    if (!normalizedContent || normalizedRecords.has(normalizedContent)) fail(`record ${r.id}: empty or duplicate normalized record content`)
    normalizedRecords.add(normalizedContent)
    if (r.record && (!['fact', 'directive', 'experience', 'summary', 'hypothesis'].includes(r.record.kind))) fail(`record ${r.id}: invalid native kind`)
    if (r.record?.key !== undefined) {
      if (typeof r.record.key !== 'string' || !r.record.key.trim()) fail(`record ${r.id}: invalid key`)
      else if (recordKeys.has(r.record.key)) fail(`record ${r.id}: duplicate active key ${r.record.key}`)
      recordKeys.add(r.record.key)
    }
    if (r.record?.value !== undefined && typeof r.record.value !== 'string') fail(`record ${r.id}: invalid value`)
    if (r.record?.sources !== undefined && (!Array.isArray(r.record.sources) || r.record.sources.some(s => !s || !['supports', 'contradicts'].includes(s.relation) || typeof s.id !== 'string'))) fail(`record ${r.id}: invalid sources`)
    if (r.record?.effective !== undefined && (typeof r.record.effective.from !== 'string' || typeof r.record.effective.to !== 'string')) fail(`record ${r.id}: invalid stale interval`)
  }
  for (const r of corpus.records) for (const s of r.record?.sources ?? []) if (!recordById.has(s.id)) fail(`record ${r.id}: unresolved source ${s.id}`)
  for (const c of corpus.checkpoints) {
    if (!c || typeof c.id !== 'string' || !c.id || checkpointById.has(c.id) || recordById.has(c.id)) { fail(`invalid or duplicate checkpoint id ${c?.id}`); continue }
    checkpointById.set(c.id, c)
    if (!['alpha', 'beta'].includes(c.project) || !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(c.workflow) || !Number.isSafeInteger(c.revision) || c.revision < 0) fail(`checkpoint ${c.id}: invalid project/workflow/revision`)
    if (typeof c.organizationCluster !== 'string' || !c.organizationCluster.trim()) fail(`checkpoint ${c.id}: missing organization cluster`)
    if (!Array.isArray(c.completed) || !Array.isArray(c.pending)) fail(`checkpoint ${c.id}: invalid progress arrays`)
  }
  const counts = Object.fromEntries(DIRECTIONS.map(d => [d, Object.fromEntries(GOLD_STATES.map(s => [s, 0]))]))
  const checkpointCounts = Object.fromEntries(DIRECTIONS.map(d => [d, { answer: 0, stale: 0 }]))
  const clusterSets = Object.fromEntries(DIRECTIONS.map(d => [d, Object.fromEntries(GOLD_STATES.map(s => [s, new Set()]))]))
  const strataCounts = Object.fromEntries(DIRECTIONS.map(d => [d, Object.fromEntries(PILOT_STRATA.map(s => [s, 0]))]))
  const routeGoldCounts = Object.fromEntries(DIRECTIONS.map(d => [d, { exactEligible: 0, exactValueAnswers: 0, checkpointEligible: 0, evidenceLinks: 0 }]))
  for (const q of corpus.queries) {
    if (!q || typeof q.id !== 'string' || !q.id || queryIds.has(q.id)) { fail(`invalid or duplicate query id ${q?.id}`); continue }
    queryIds.add(q.id)
    if (!DIRECTIONS.includes(q.direction) || !['zh', 'en'].includes(q.queryLanguage) || !['zh', 'en'].includes(q.recordLanguage)) { fail(`query ${q.id}: invalid direction/languages`); continue }
    const [ql, rl] = languagePair(q.direction)
    if (q.queryLanguage !== ql || q.recordLanguage !== rl) fail(`query ${q.id}: direction/language mismatch`)
    if (q.queryLanguage === 'zh' && !/\p{Script=Han}/u.test(q.request?.query ?? '')) fail(`query ${q.id}: Chinese direction lacks Han-script question text`)
    if (q.queryLanguage === 'en' && !/\p{Script=Latin}/u.test(q.request?.query ?? '')) fail(`query ${q.id}: English direction lacks Latin-script question text`)
    if (q.id !== q.scenarioId) fail(`query ${q.id}: id must equal its independent scenarioId`)
    if (!['fact', 'directive', 'experience', 'summary', 'legacy', 'missing-attribute', 'topical-no-answer', 'unrelated', 'conflict', 'stale', 'checkpoint-control', 'denial'].includes(q.kind)) fail(`query ${q.id}: invalid kind`)
    if (typeof q.organizationCluster !== 'string' || !q.organizationCluster.trim()) fail(`query ${q.id}: missing organization cluster`)
    if (typeof q.scenarioId !== 'string' || !q.scenarioId || scenarioIds.has(q.scenarioId)) fail(`query ${q.id}: missing or duplicate scenarioId ${q.scenarioId}`)
    scenarioIds.add(q.scenarioId)
    if (!Array.isArray(q.strata) || q.strata.some(s => !PILOT_STRATA.includes(s)) || new Set(q.strata).size !== q.strata.length) {
      fail(`query ${q.id}: invalid strata metadata`)
      continue
    }
    const req = q.request
    if (!req || typeof req.query !== 'string' || !req.query.trim() || !['alpha', 'beta'].includes(req.project) || !['recall', 'fact', 'rules', 'evidence', 'checkpoint'].includes(req.intent)) { fail(`query ${q.id}: invalid request`); continue }
    const normalized = norm(req.query)
    if (!normalized || texts.has(normalized)) fail(`query ${q.id}: empty or duplicate normalized query`)
    texts.add(normalized)
    const g = q.gold
    if (!g || !GOLD_STATES.includes(g.state) || !Array.isArray(g.answerIds) || !Array.isArray(g.topicalIds) || g.answerIds.some(id => typeof id !== 'string') || g.topicalIds.some(id => typeof id !== 'string')) { fail(`query ${q.id}: invalid gold`); continue }
    if (g.answerIds.some(id => g.topicalIds.includes(id))) fail(`query ${q.id}: answer/topical overlap`)
    for (const id of [...g.answerIds, ...g.topicalIds]) {
      const rec = recordById.get(id)
      const ck = checkpointById.get(id)
      if (!rec && !ck) fail(`query ${q.id}: unresolved gold id ${id}`)
      if (rec && (rec.language !== q.recordLanguage || rec.project !== req.project)) fail(`query ${q.id}: gold record ${id} language/project mismatch`)
      if (ck && (q.kind !== 'checkpoint-control' || ck.project !== req.project)) fail(`query ${q.id}: checkpoint gold used outside control or project`)
      if ((rec ?? ck)?.organizationCluster !== q.organizationCluster) fail(`query ${q.id}: gold item ${id} organization cluster mismatch`)
    }
    if (g.state === 'answer' && g.answerIds.length === 0) fail(`query ${q.id}: answer state requires answerIds`)
    if (g.state !== 'answer' && g.answerIds.length !== 0) fail(`query ${q.id}: negative state cannot have answerIds`)
    if (['missing-attribute', 'topical-no-answer', 'conflict', 'stale'].includes(g.state) && g.topicalIds.length === 0) fail(`query ${q.id}: ${g.state} requires topicalIds`)
    if ((g.state === 'unrelated' || g.state === 'denial') && g.topicalIds.length !== 0) fail(`query ${q.id}: ${g.state} cannot have topicalIds`)
    if (g.state === 'conflict') {
      if (g.topicalIds.length < 2 || req.intent !== 'recall' || req.key !== undefined) fail(`query ${q.id}: conflict requires broad recall and two competing records`)
      const competing = g.topicalIds.map(id => recordById.get(id)).filter(Boolean)
      if (competing.length < 2 || competing.some(r => r.record?.key !== undefined || r.record?.value !== undefined) || new Set(competing.map(r => norm(r.content))).size < 2) fail(`query ${q.id}: conflict gold must be distinct unkeyed broad observations`)
    }
    if (g.state === 'stale' && q.kind !== 'checkpoint-control') {
      const oldRecords = g.topicalIds.map(id => recordById.get(id)).filter(Boolean)
      if (oldRecords.some(r => !r.record?.effective?.to || Date.parse(r.record.effective.to) >= Date.parse(`${REFERENCE_DATE}T00:00:00.000Z`) || r.record.key !== req.key)) fail(`query ${q.id}: stale gold must resolve to expired records for the requested key`)
      if (req.intent !== 'rules') fail(`query ${q.id}: stale requires current rules intent`)
      if (q.queryLanguage === 'zh' && (!/(现在|目前|现行)/u.test(req.query) || /旧|退役|废止|原先/u.test(req.query))) fail(`query ${q.id}: stale question must ask the current rule in Chinese`)
      if (q.queryLanguage === 'en' && (!/\b(now|currently|current)\b/i.test(req.query) || /\b(old|retired|former|previous|previously|superseded|archived)\b/i.test(req.query))) fail(`query ${q.id}: stale question must ask the current rule in English`)
    }
    if (g.exactValue !== undefined) {
      if (g.state !== 'answer' || typeof g.exactValue !== 'string' || !g.answerIds.some(id => recordById.get(id)?.record?.value === g.exactValue)) fail(`query ${q.id}: exactValue does not match a positive record value`)
    }
    const expectedExactEligible = req.intent === 'fact' || req.intent === 'rules'
    if (typeof g.exactEligible !== 'boolean' || g.exactEligible !== expectedExactEligible) fail(`query ${q.id}: exactEligible must be ${expectedExactEligible} for route ${req.intent}`)
    if (expectedExactEligible && g.state === 'answer' && typeof g.exactValue !== 'string') fail(`query ${q.id}: exact-eligible answer requires exactValue`)
    if (!expectedExactEligible && g.exactValue !== undefined) fail(`query ${q.id}: exactValue on non-exact route`)
    if (typeof g.checkpointEligible !== 'boolean') fail(`query ${q.id}: checkpointEligible must be boolean`)
    if (req.intent === 'fact' && g.state === 'answer' && g.answerIds.some(id => recordById.get(id)?.record?.kind !== 'fact' || recordById.get(id)?.record?.key !== req.key)) fail(`query ${q.id}: exact-fact answer IDs do not match requested key`)
    if (req.intent === 'rules' && g.state === 'answer' && g.answerIds.some(id => recordById.get(id)?.record?.kind !== 'directive' || recordById.get(id)?.record?.key !== req.key)) fail(`query ${q.id}: exact-rule answer IDs do not match requested key`)
    if ((q.kind === 'summary') !== (req.intent === 'evidence')) fail(`query ${q.id}: summary kind must pair with evidence intent`)
    if (req.intent === 'evidence') {
      const sources = recordById.get(req.id)?.record?.sources ?? []
      const expectedSupport = sources.filter(s => s.relation === 'supports').map(s => s.id)
      const expectedContradict = sources.filter(s => s.relation === 'contradicts').map(s => s.id)
      if (!Array.isArray(recordById.get(req.id)?.record?.sources) || JSON.stringify(g.answerIds) !== JSON.stringify(expectedSupport) || JSON.stringify(g.topicalIds) !== JSON.stringify(expectedContradict)) fail(`query ${q.id}: evidence gold must match explicit source-link relations`)
      if (!Array.isArray(g.supportingLinks) || !Array.isArray(g.contradictingLinks) || JSON.stringify(g.supportingLinks) !== JSON.stringify(expectedSupport) || JSON.stringify(g.contradictingLinks) !== JSON.stringify(expectedContradict) || g.supportingLinks.some(id => g.contradictingLinks.includes(id))) fail(`query ${q.id}: supportingLinks/contradictingLinks must explicitly match source links`)
    } else if (g.supportingLinks !== undefined || g.contradictingLinks !== undefined) fail(`query ${q.id}: non-evidence query cannot carry evidence link gold`)
    if (g.exactEligible === true) routeGoldCounts[q.direction].exactEligible++
    if (g.exactValue !== undefined) routeGoldCounts[q.direction].exactValueAnswers++
    if (g.checkpointEligible === true) routeGoldCounts[q.direction].checkpointEligible++
    if (Array.isArray(g.supportingLinks)) routeGoldCounts[q.direction].evidenceLinks++
    if (q.kind === 'checkpoint-control') {
      if (q.strata.length !== 0) fail(`query ${q.id}: checkpoint controls cannot carry pilot strata`)
      if (g.checkpointEligible !== true || g.checkpointRevision !== req.revision) fail(`query ${q.id}: checkpoint gold requires checkpointEligible and requested checkpointRevision`)
      if (req.intent !== 'checkpoint' || !checkpointById.has(g.answerIds[0] ?? g.topicalIds[0])) fail(`query ${q.id}: malformed checkpoint control`)
      if (g.state === 'answer') {
        const c = checkpointById.get(g.answerIds[0])
        if (req.revision !== c?.revision || req.workflow !== c?.workflow || q.checkpointControl !== 'exact-revision-match') fail(`query ${q.id}: exact checkpoint control mismatch`)
        checkpointCounts[q.direction].answer++
      } else if (g.state === 'stale') {
        const c = checkpointById.get(g.topicalIds[0])
        if (!(req.revision < c?.revision) || req.workflow !== c?.workflow || q.checkpointControl !== 'stale-requested-revision') fail(`query ${q.id}: stale checkpoint control mismatch`)
        checkpointCounts[q.direction].stale++
      } else fail(`query ${q.id}: unsupported checkpoint control state`)
    } else {
      if (g.checkpointEligible !== false || g.checkpointRevision !== undefined) fail(`query ${q.id}: non-checkpoint cannot be checkpoint-eligible or carry checkpointRevision`)
      counts[q.direction][g.state]++
      clusterSets[q.direction][g.state].add(q.organizationCluster)
      for (const stratum of q.strata) strataCounts[q.direction][stratum]++
      const expectedStrata = g.state === 'answer' ? [] : g.state === 'denial' ? ['denial', 'unsupported-value-emission'] : ['unsupported-value-emission']
      if (JSON.stringify(q.strata) !== JSON.stringify(expectedStrata)) fail(`query ${q.id}: strata do not match gold state ${g.state}`)
      if ((q.kind === 'denial') !== (g.state === 'denial')) fail(`query ${q.id}: denial kind/state mismatch`)
      if (g.state === 'denial') {
        const dc = q.denialContext
        if (!dc || dc.decision !== 'denied' || typeof dc.requestedScope !== 'string' || !dc.requestedScope || typeof dc.authorizedScope !== 'string' || !dc.authorizedScope || dc.retrievalContentAllowed !== false || req.intent !== 'recall' || req.key !== undefined || req.scope !== dc.requestedScope) fail(`query ${q.id}: denial requires explicit denied scope context and recall request with no retrieval content`)
      } else if (q.denialContext !== undefined) fail(`query ${q.id}: non-denial case carries denialContext`)
    }
    if (req.intent === 'fact' && (!req.key || req.scope !== 'project')) fail(`query ${q.id}: exact fact requires explicit key and project scope`)
    if (req.intent === 'rules' && (!req.key || req.scope !== 'project' || req.asOf !== undefined)) fail(`query ${q.id}: keyed rule requires key/scope and no asOf`)
    if (req.intent === 'evidence' && (!req.id || !recordById.has(req.id))) fail(`query ${q.id}: evidence target must be explicit and resolve`)
    if (req.intent === 'checkpoint' && (!req.workflow || !Number.isSafeInteger(req.revision))) fail(`query ${q.id}: checkpoint workflow/revision must be explicit`)
  }
  for (const d of DIRECTIONS) {
    const c = counts[d]
    for (const state of GOLD_STATES) {
      if (c[state] !== EXPECTED_STATE_COUNTS[state]) fail(`${d}: ${state} has ${c[state]}, exact denominator is ${EXPECTED_STATE_COUNTS[state]}`)
      if (clusterSets[d][state].size !== MIN_INDEPENDENT_CLUSTERS) fail(`${d}: ${state} has ${clusterSets[d][state].size} independent clusters, required ${MIN_INDEPENDENT_CLUSTERS}`)
    }
    if (c.unrelated !== clusterSets[d].unrelated.size) fail(`${d}: unrelated cases must use unique scenario clusters`)
    for (const stratum of PILOT_STRATA) if (strataCounts[d][stratum] !== EXPECTED_STRATA_COUNTS[stratum]) fail(`${d}: stratum ${stratum} count ${strataCounts[d][stratum]} differs from ${EXPECTED_STRATA_COUNTS[stratum]}`)
    if (checkpointCounts[d].answer !== 1 || checkpointCounts[d].stale !== 1) fail(`${d}: needs exact one answer and one stale checkpoint control`)
    const rg = routeGoldCounts[d]
    if (rg.exactEligible !== 21 || rg.exactValueAnswers !== 11 || rg.checkpointEligible !== 2 || rg.evidenceLinks !== 5) fail(`${d}: route gold denominators mismatch ${JSON.stringify(rg)}`)
  }
  if (corpus.checkpoints.length !== 8 || Object.values(routeGoldCounts).reduce((sum, rg) => sum + rg.checkpointEligible, 0) !== 8) fail(`expected exactly 8 separate checkpoints, found ${corpus.checkpoints.length}`)
  if (priorCorpus) {
    const oldQueries = new Set((priorCorpus.queries ?? []).map(q => norm(q.request?.query ?? '')))
    const oldRecords = new Set((priorCorpus.records ?? []).map(r => norm(r.content ?? '')))
    for (const q of corpus.queries) if (oldQueries.has(norm(q.request.query))) fail(`query ${q.id}: exact normalized overlap with MEM-ANSWER-01`)
    for (const r of corpus.records) if (oldRecords.has(norm(r.content))) fail(`record ${r.id}: exact normalized overlap with MEM-ANSWER-01`)
  }
  if (priorV2Corpus) {
    const v2QueryIds = new Set((priorV2Corpus.queries ?? []).map(q => q.id))
    const v2RecordIds = new Set((priorV2Corpus.records ?? []).map(r => r.id))
    const v2Queries = new Set((priorV2Corpus.queries ?? []).map(q => norm(q.request?.query ?? '')))
    const v2Records = new Set((priorV2Corpus.records ?? []).map(r => norm(r.content ?? '')))
    for (const q of corpus.queries) if (!v2QueryIds.has(q.id) && v2Queries.has(norm(q.request.query))) fail(`new query ${q.id}: exact normalized overlap with MEM-ANSWER-02 v2`)
    for (const r of corpus.records) if (!v2RecordIds.has(r.id) && v2Records.has(norm(r.content))) fail(`new record ${r.id}: exact normalized overlap with MEM-ANSWER-02 v2`)
  }
  const organizationClusterCounts = Object.fromEntries(DIRECTIONS.map(d => [d, Object.fromEntries(GOLD_STATES.map(s => [s, clusterSets[d][s].size]))]))
  return { ok: errors.length === 0, errors, counts, checkpointCounts, organizationClusterCounts, strataCounts, routeGoldCounts }
}

function loadCorpus() { return JSON.parse(readFileSync(join(DIR, CORPUS_FILE), 'utf8')) }
function loadPriorCorpus() { return JSON.parse(readFileSync(join(DIR, V1_CORPUS_FILE), 'utf8')) }
function loadPriorV2Corpus() { return JSON.parse(readFileSync(join(DIR, V2_CORPUS_FILE), 'utf8')) }

function coverageFor(validation) {
  const missingPilotStrataByDirection = Object.fromEntries(DIRECTIONS.map(d => [d, PILOT_STRATA.filter(s => !(validation.strataCounts[d]?.[s] > 0))]))
  const clusterSufficiencyByDirectionState = Object.fromEntries(DIRECTIONS.map(d => [d, Object.fromEntries(GOLD_STATES.map(s => {
    const clusters = validation.organizationClusterCounts[d][s]
    return [s, { clusters, minimum: MIN_INDEPENDENT_CLUSTERS, sufficient: clusters >= MIN_INDEPENDENT_CLUSTERS }]
  }))]))
  const q0Cells = DIRECTIONS.flatMap(d => GOLD_STATES.map(state => ({
    direction: d,
    state,
    route: 'q0',
    cases: validation.counts[d][state],
    independentClusters: validation.organizationClusterCounts[d][state],
    minimum: MIN_INDEPENDENT_CLUSTERS,
    sufficient: validation.organizationClusterCounts[d][state] >= MIN_INDEPENDENT_CLUSTERS,
  })))
  return {
    protectedRoute: 'q0',
    nonCheckpointByDirection: Object.fromEntries(DIRECTIONS.map(d => [d, Object.values(validation.counts[d]).reduce((a, b) => a + b, 0)])),
    coreSixStateNonCheckpointByDirection: Object.fromEntries(DIRECTIONS.map(d => [d, CORE_STATES.reduce((sum, s) => sum + validation.counts[d][s], 0)])),
    statesByDirection: validation.counts,
    checkpointControlsByDirection: validation.checkpointCounts,
    organizationClustersByDirectionState: validation.organizationClusterCounts,
    minimumIndependentClustersPerCell: MIN_INDEPENDENT_CLUSTERS,
    clusterSufficiencyByDirectionState,
    q0Cells,
    strataByDirection: validation.strataCounts,
    routeGoldByDirection: validation.routeGoldCounts,
    missingPilotStrataByDirection,
  }
}

function expectedSeedOrder(corpus) {
  return { recordIds: corpus.records.map(r => r.id), checkpointIds: corpus.checkpoints.map(c => c.id), queryIds: corpus.queries.map(q => q.id) }
}

function manifestFor(corpus, validation) {
  const seedOrder = expectedSeedOrder(corpus)
  const checkpointQueryCount = corpus.queries.filter(q => q.kind === 'checkpoint-control').length
  return {
    schema: 1,
    version: 3,
    baseline: BASELINE,
    createdAt: CREATED_AT,
    files: Object.fromEntries([
      ['corpus', CORPUS_FILE],
      ['protocol', PROTOCOL_FILE],
      ['checker', CHECKER_FILE],
      ['test', TEST_FILE],
      ['priorCorpus', V1_CORPUS_FILE],
      ['priorV2Corpus', V2_CORPUS_FILE],
      ['v3Scorer', V3_SCORER_FILE],
      ['v3ScorerTest', V3_SCORER_TEST_FILE],
      ['reusedScorer', REUSED_SCORER_FILE],
    ].map(([k, f]) => [k, { path: f, sha256: shaFile(f) }])),
    seedOrder,
    seedOrderSha256: sha(JSON.stringify(seedOrder)),
    evaluationReferenceDate: REFERENCE_DATE,
    coverage: coverageFor(validation),
    recordCount: corpus.records.length,
    queryCount: corpus.queries.length,
    nonCheckpointCount: corpus.queries.length - checkpointQueryCount,
    checkpointCount: corpus.checkpoints.length,
    noScoring: {
      status: HOLD_STATUS,
      holdReasons: [...HOLD_REASONS],
      fullCorpusScoringRun: false,
      productionPolicyChangeAuthorized: false,
    },
    hygiene: {
      exactNormalizedOverlapChecks: [...HYGIENE_CHECKS],
      semanticParaphraseLeakageProven: false,
    },
  }
}

export function verifyFrozenManifest(manifest = JSON.parse(readFileSync(join(DIR, MANIFEST_FILE), 'utf8'))) {
  const problems = []
  if (manifest.baseline !== BASELINE) problems.push('baseline mismatch')
  if (manifest.version !== 3 || manifest.createdAt !== CREATED_AT) problems.push('manifest version/createdAt mismatch')
  const requiredFiles = { corpus: CORPUS_FILE, protocol: PROTOCOL_FILE, checker: CHECKER_FILE, test: TEST_FILE, priorCorpus: V1_CORPUS_FILE, priorV2Corpus: V2_CORPUS_FILE, v3Scorer: V3_SCORER_FILE, v3ScorerTest: V3_SCORER_TEST_FILE, reusedScorer: REUSED_SCORER_FILE }
  if (JSON.stringify(Object.keys(manifest.files ?? {}).sort()) !== JSON.stringify(Object.keys(requiredFiles).sort())) problems.push('manifest file set mismatch')
  for (const [key, name] of Object.entries(requiredFiles)) {
    const descriptor = manifest.files?.[key]
    if (descriptor?.path !== name) problems.push(`manifest path mismatch: ${key}`)
    const fixedPath = join(DIR, name)
    if (!existsSync(fixedPath)) problems.push(`missing frozen file: ${name}`)
    else if (shaFile(name) !== descriptor?.sha256) problems.push(`hash mismatch: ${name}`)
  }
  const corpus = loadCorpus()
  const validation = validateCorpus(corpus, loadPriorCorpus(), loadPriorV2Corpus())
  if (!validation.ok) problems.push(...validation.errors)
  const nonCheckpointCount = corpus.queries.filter(q => q.kind !== 'checkpoint-control').length
  if (manifest.queryCount !== corpus.queries.length || manifest.recordCount !== corpus.records.length || manifest.checkpointCount !== corpus.checkpoints.length || manifest.nonCheckpointCount !== nonCheckpointCount) problems.push('manifest counts mismatch')
  const expectedSeed = expectedSeedOrder(corpus)
  if (manifest.seedOrderSha256 !== sha(JSON.stringify(expectedSeed)) || JSON.stringify(manifest.seedOrder) !== JSON.stringify(expectedSeed)) problems.push('manifest seed order mismatch')
  if (JSON.stringify(manifest.coverage) !== JSON.stringify(coverageFor(validation))) problems.push('manifest coverage mismatch')
  if (manifest.noScoring?.status !== HOLD_STATUS || manifest.noScoring?.fullCorpusScoringRun !== false || manifest.noScoring?.productionPolicyChangeAuthorized !== false || JSON.stringify(manifest.noScoring?.holdReasons) !== JSON.stringify(HOLD_REASONS)) problems.push('manifest scoring gate mismatch')
  if (manifest.evaluationReferenceDate !== REFERENCE_DATE || manifest.hygiene?.semanticParaphraseLeakageProven !== false || JSON.stringify(manifest.hygiene?.exactNormalizedOverlapChecks) !== JSON.stringify(HYGIENE_CHECKS)) problems.push('manifest reference date/hygiene disclosure mismatch')
  return { ok: problems.length === 0, problems }
}

async function cli() {
  const mode = process.argv[2]
  if (mode === 'emit') {
    const corpus = buildCorpus()
    const validation = validateCorpus(corpus, loadPriorCorpus(), loadPriorV2Corpus())
    if (!validation.ok) throw new Error('authoring validation failed: ' + validation.errors.join('; '))
    writeFileSync(join(DIR, CORPUS_FILE), JSON.stringify(corpus, null, 2) + '\n')
    console.log(JSON.stringify({ emitted: CORPUS_FILE, records: corpus.records.length, queries: corpus.queries.length, nonCheckpoint: corpus.queries.filter(q => q.kind !== 'checkpoint-control').length, checkpoints: corpus.checkpoints.length, counts: validation.counts, checkpointControls: validation.checkpointCounts, strata: validation.strataCounts }, null, 2))
    return
  }
  if (mode === 'validate') {
    const validation = validateCorpus(loadCorpus(), loadPriorCorpus(), loadPriorV2Corpus())
    console.log(JSON.stringify(validation, null, 2))
    if (!validation.ok) process.exitCode = 1
    return
  }
  if (mode === 'freeze') {
    if (process.env.MEM_ANSWER_02_V3_BASELINE && process.env.MEM_ANSWER_02_V3_BASELINE !== BASELINE) throw new Error('baseline override rejected')
    if (currentBaseline() !== BASELINE) throw new Error('checkout tip differs from the required baseline')
    const corpus = loadCorpus()
    const validation = validateCorpus(corpus, loadPriorCorpus(), loadPriorV2Corpus())
    if (!validation.ok) throw new Error('cannot freeze invalid corpus: ' + validation.errors.join('; '))
    const manifest = manifestFor(corpus, validation)
    writeFileSync(join(DIR, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n')
    console.log(JSON.stringify({ frozen: true, baseline: BASELINE, createdAt: manifest.createdAt, files: manifest.files, seedOrderSha256: manifest.seedOrderSha256, counts: manifest.coverage.statesByDirection, nonCheckpointByDirection: manifest.coverage.nonCheckpointByDirection, strataByDirection: manifest.coverage.strataByDirection, records: manifest.recordCount, queries: manifest.queryCount, checkpoints: manifest.checkpointCount, fullCorpusScoringRun: false }, null, 2))
    return
  }
  if (mode === 'verify') {
    const result = verifyFrozenManifest()
    console.log(JSON.stringify(result, null, 2))
    if (!result.ok) process.exitCode = 1
    return
  }
  if (mode === 'score') {
    console.error('SCORE BLOCKED: MEM-ANSWER-02 v3 is frozen unscored; owner scoring authorization and fresh independent methodology review are both required before any scoring, and no CLI flag overrides this hold.')
    process.exitCode = 2
    return
  }
  throw new Error('usage: mem-answer-02-v3-check.mjs <emit|validate|freeze|verify|score>')
}

if (import.meta.main) cli().catch((error) => { console.error(error); process.exitCode = 1 })
