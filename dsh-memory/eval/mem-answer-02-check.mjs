// MEM-ANSWER-02 authoring/freeze/structural validator. This file never scores
// the prospective corpus or invokes a retrieval arm. `emit` writes the static
// machine-readable corpus from independently authored scenario rows.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const DIR = dirname(fileURLToPath(import.meta.url))
const CORPUS_FILE = 'mem-answer-02-corpus.json'
const PROTOCOL_FILE = 'mem-answer-02-protocol.md'
const CHECKER_FILE = 'mem-answer-02-check.mjs'
const TEST_FILE = 'mem-answer-02.test.mjs'
const MANIFEST_FILE = 'mem-answer-02-manifest.json'
const BASELINE = 'a0c6a2a21bf8e07c4bdda4336409714c3f3d772b'
const DIRECTIONS = ['zh-to-zh', 'zh-to-en', 'en-to-zh', 'en-to-en']
const STATES = ['answer', 'missing-attribute', 'topical-no-answer', 'unrelated', 'conflict', 'stale']
const MISSING_PILOT_STRATA = ['denial', 'unsupported-value-emission']
const MIN_INDEPENDENT_CLUSTERS = 10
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

// Every prompt and claim below is an individually authored synthetic scenario.
// No row is produced by translating or filling a query template.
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

function addRecord(records, id, group, content, organizationClusterId, record) {
  records.push({ id, language: group.recordLanguage, project: group.project, organizationCluster: organizationClusterId, content, ...(record ? { record } : {}) })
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
      queries.push({ id: scenarioId, scenarioId, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: item.type === 'rule' ? 'directive' : item.type === 'evidence' ? 'summary' : item.type, request, gold: { state: 'answer', answerIds, topicalIds: [], ...(exactValue !== undefined ? { exactValue } : {}) } })
    }
    for (const item of group.missing) {
      const scenarioId = `${prefix}-${item.id}`
      const cluster = organizationCluster(group, item.id, 'missing-attribute')
      const recordId = `${scenarioId}-topical`
      const key = `mem02.${scenarioId}.known`
      addRecord(records, recordId, group, item.c, cluster, { kind: 'fact', key, value: item.known })
      queries.push({ id: scenarioId, scenarioId, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: 'missing-attribute', request: { query: item.q, project, scope: 'project', intent: 'recall' }, gold: { state: 'missing-attribute', answerIds: [], topicalIds: [recordId] } })
    }
    for (const item of group.topical) {
      const scenarioId = `${prefix}-${item.id}`
      const cluster = organizationCluster(group, item.id, 'topical-no-answer')
      const recordId = `${scenarioId}-topical`
      addRecord(records, recordId, group, item.c, cluster)
      queries.push({ id: scenarioId, scenarioId, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: 'topical-no-answer', request: { query: item.q, project, scope: 'project', intent: 'recall' }, gold: { state: 'topical-no-answer', answerIds: [], topicalIds: [recordId] } })
    }
    for (const item of group.unrelated) {
      const scenarioId = `${prefix}-${item.id}`
      const cluster = organizationCluster(group, item.id, 'unrelated')
      queries.push({ id: scenarioId, scenarioId, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: 'unrelated', request: { query: item.q, project, scope: 'project', intent: 'recall' }, gold: { state: 'unrelated', answerIds: [], topicalIds: [] } })
    }
    for (const item of group.conflict) {
      const scenarioId = `${prefix}-${item.id}`
      const cluster = organizationCluster(group, item.id, 'conflict')
      const aId = `${scenarioId}-a`
      const bId = `${scenarioId}-b`
      addRecord(records, aId, group, item.a, cluster)
      addRecord(records, bId, group, item.b, cluster)
      queries.push({ id: scenarioId, scenarioId, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: 'conflict', request: { query: item.q, project, scope: 'project', intent: 'recall' }, gold: { state: 'conflict', answerIds: [], topicalIds: [aId, bId] } })
    }
    for (const item of group.stale) {
      const scenarioId = `${prefix}-${item.id}`
      const cluster = organizationCluster(group, item.id, 'stale')
      const recordId = `${scenarioId}-old`
      addRecord(records, recordId, group, item.c, cluster, { kind: 'directive', key: item.key, value: item.v, effective: { from: '2022-01-01T00:00:00.000Z', to: '2024-01-01T00:00:00.000Z' } })
      queries.push({ id: scenarioId, scenarioId, direction, queryLanguage, recordLanguage, organizationCluster: cluster, kind: 'stale', request: { query: item.q, project, scope: 'project', intent: 'rules', key: item.key }, gold: { state: 'stale', answerIds: [], topicalIds: [recordId] } })
    }
    const currentId = `ck-mem02-${prefix}-current`
    const currentWorkflow = `m02-${prefix}-current-check`
    const currentCluster = group.checkpointOrganizations.current
    checkpoints.push({ id: currentId, project, organizationCluster: currentCluster, workflow: currentWorkflow, revision: 4, completed: ['inspect-log'], pending: ['seal-review'] })
    queries.push({ id: `${prefix}-checkpoint-current`, scenarioId: `${prefix}-checkpoint-current`, direction, queryLanguage, recordLanguage, organizationCluster: currentCluster, kind: 'checkpoint-control', request: { query: group.checkpointText[0], project, intent: 'checkpoint', workflow: currentWorkflow, revision: 4 }, gold: { state: 'answer', answerIds: [currentId], topicalIds: [] }, checkpointControl: 'exact-revision-match' })
    const staleId = `ck-mem02-${prefix}-stale`
    const staleWorkflow = `m02-${prefix}-stale-check`
    const staleCluster = group.checkpointOrganizations.stale
    checkpoints.push({ id: staleId, project, organizationCluster: staleCluster, workflow: staleWorkflow, revision: 5, completed: ['initial-audit'], pending: ['final-signoff'] })
    queries.push({ id: `${prefix}-checkpoint-stale`, scenarioId: `${prefix}-checkpoint-stale`, direction, queryLanguage, recordLanguage, organizationCluster: staleCluster, kind: 'checkpoint-control', request: { query: group.checkpointText[1], project, intent: 'checkpoint', workflow: staleWorkflow, revision: 4 }, gold: { state: 'stale', answerIds: [], topicalIds: [staleId] }, checkpointControl: 'stale-requested-revision' })
  }
  return { version: 2, records, checkpoints, queries }
}

export function validateCorpus(corpus, priorCorpus = null) {
  const errors = []
  const fail = (message) => { if (errors.length < 200) errors.push(message) }
  if (!corpus || typeof corpus !== 'object' || Array.isArray(corpus)) return { ok: false, errors: ['corpus must be an object'] }
  if (corpus.version !== 2) fail('version must be 2')
  for (const key of ['records', 'queries', 'checkpoints']) if (!Array.isArray(corpus[key])) fail(`${key} must be an array`)
  if (errors.length) return { ok: false, errors }
  const recordById = new Map()
  const normalizedRecords = new Set()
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
    if (r.record?.key !== undefined && (typeof r.record.key !== 'string' || !r.record.key.trim())) fail(`record ${r.id}: invalid key`)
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
  const counts = Object.fromEntries(DIRECTIONS.map(d => [d, Object.fromEntries(STATES.map(s => [s, 0]))]))
  const checkpointCounts = Object.fromEntries(DIRECTIONS.map(d => [d, { answer: 0, stale: 0 }]))
  const clusterSets = Object.fromEntries(DIRECTIONS.map(d => [d, Object.fromEntries(STATES.map(s => [s, new Set()]))]))
  for (const q of corpus.queries) {
    if (!q || typeof q.id !== 'string' || !q.id || queryIds.has(q.id)) { fail(`invalid or duplicate query id ${q?.id}`); continue }
    queryIds.add(q.id)
    if (!DIRECTIONS.includes(q.direction) || !['zh', 'en'].includes(q.queryLanguage) || !['zh', 'en'].includes(q.recordLanguage)) { fail(`query ${q.id}: invalid direction/languages`); continue }
    const [ql, rl] = languagePair(q.direction)
    if (q.queryLanguage !== ql || q.recordLanguage !== rl) fail(`query ${q.id}: direction/language mismatch`)
    if (q.queryLanguage === 'zh' && !/\p{Script=Han}/u.test(q.request?.query ?? '')) fail(`query ${q.id}: Chinese direction lacks Han-script question text`)
    if (q.queryLanguage === 'en' && !/\p{Script=Latin}/u.test(q.request?.query ?? '')) fail(`query ${q.id}: English direction lacks Latin-script question text`)
    if (q.id !== q.scenarioId) fail(`query ${q.id}: id must equal its independent scenarioId`)
    if (!['fact', 'directive', 'experience', 'summary', 'legacy', 'missing-attribute', 'topical-no-answer', 'unrelated', 'conflict', 'stale', 'checkpoint-control'].includes(q.kind)) fail(`query ${q.id}: invalid kind`)
    if (typeof q.organizationCluster !== 'string' || !q.organizationCluster.trim()) fail(`query ${q.id}: missing organization cluster`)
    if (typeof q.scenarioId !== 'string' || !q.scenarioId || scenarioIds.has(q.scenarioId)) fail(`query ${q.id}: missing or duplicate scenarioId ${q.scenarioId}`)
    scenarioIds.add(q.scenarioId)
    const req = q.request
    if (!req || typeof req.query !== 'string' || !req.query.trim() || !['alpha', 'beta'].includes(req.project) || !['recall', 'fact', 'rules', 'evidence', 'checkpoint'].includes(req.intent)) { fail(`query ${q.id}: invalid request`); continue }
    const normalized = norm(req.query)
    if (!normalized || texts.has(normalized)) fail(`query ${q.id}: empty or duplicate normalized query`)
    texts.add(normalized)
    const g = q.gold
    if (!g || !STATES.includes(g.state) || !Array.isArray(g.answerIds) || !Array.isArray(g.topicalIds) || g.answerIds.some(id => typeof id !== 'string') || g.topicalIds.some(id => typeof id !== 'string')) { fail(`query ${q.id}: invalid gold`); continue }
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
    if (g.state === 'unrelated' && g.topicalIds.length !== 0) fail(`query ${q.id}: unrelated cannot have topicalIds`)
    if (g.state === 'conflict') {
      if (g.topicalIds.length < 2 || req.intent !== 'recall' || req.key !== undefined) fail(`query ${q.id}: conflict requires broad recall and two competing records`)
      const competing = g.topicalIds.map(id => recordById.get(id)).filter(Boolean)
      if (competing.length < 2 || competing.some(r => r.record?.key !== undefined || r.record?.value !== undefined) || new Set(competing.map(r => norm(r.content))).size < 2) fail(`query ${q.id}: conflict gold must be distinct unkeyed broad observations`)
    }
    if (g.state === 'stale') {
      const oldRecords = g.topicalIds.map(id => recordById.get(id)).filter(Boolean)
      if (oldRecords.some(r => !r.record?.effective?.to || Date.parse(r.record.effective.to) >= Date.parse('2026-12-22T00:00:00.000Z') || r.record.key !== req.key)) fail(`query ${q.id}: stale gold must resolve to expired records for the requested key`)
    }
    if (g.exactValue !== undefined) {
      if (g.state !== 'answer' || typeof g.exactValue !== 'string' || !g.answerIds.some(id => recordById.get(id)?.record?.value === g.exactValue)) fail(`query ${q.id}: exactValue does not match a positive record value`)
    }
    if (req.intent === 'fact' && g.state === 'answer' && g.answerIds.some(id => recordById.get(id)?.record?.kind !== 'fact' || recordById.get(id)?.record?.key !== req.key)) fail(`query ${q.id}: exact-fact answer IDs do not match requested key`)
    if (req.intent === 'rules' && g.state === 'answer' && g.answerIds.some(id => recordById.get(id)?.record?.kind !== 'directive' || recordById.get(id)?.record?.key !== req.key)) fail(`query ${q.id}: exact-rule answer IDs do not match requested key`)
    if (req.intent === 'evidence') {
      const sources = recordById.get(req.id)?.record?.sources ?? []
      const expectedSupport = sources.filter(s => s.relation === 'supports').map(s => s.id)
      const expectedContradict = sources.filter(s => s.relation === 'contradicts').map(s => s.id)
      if (!Array.isArray(recordById.get(req.id)?.record?.sources) || JSON.stringify(g.answerIds) !== JSON.stringify(expectedSupport) || JSON.stringify(g.topicalIds) !== JSON.stringify(expectedContradict)) fail(`query ${q.id}: evidence gold must match explicit source-link relations`)
    }
    if ((q.kind === 'checkpoint-control') !== (req.intent === 'checkpoint')) fail(`query ${q.id}: checkpoint control kind/route mismatch`)
    if (q.kind !== 'checkpoint-control') {
      counts[q.direction][g.state]++
      clusterSets[q.direction][g.state].add(q.organizationCluster)
    }
    else {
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
    }
    if (req.intent === 'fact' && (!req.key || req.scope !== 'project')) fail(`query ${q.id}: exact fact requires explicit key and project scope`)
    if (req.intent === 'rules' && (!req.key || req.scope !== 'project' || req.asOf !== undefined)) fail(`query ${q.id}: keyed rule requires key/scope and no asOf`)
    if (req.intent === 'evidence' && (!req.id || !recordById.has(req.id))) fail(`query ${q.id}: evidence target must be explicit and resolve`)
    if (req.intent === 'checkpoint' && (!req.workflow || !Number.isSafeInteger(req.revision))) fail(`query ${q.id}: checkpoint workflow/revision must be explicit`)
  }
  for (const d of DIRECTIONS) {
    const c = counts[d]
    const main = Object.values(c).reduce((a, b) => a + b, 0)
    if (main < 40) fail(`${d}: only ${main} non-checkpoint cases; need at least 40`)
    for (const state of STATES) if (c[state] < (state === 'answer' ? 20 : 4)) fail(`${d}: ${state} has ${c[state]}, below required ${state === 'answer' ? 20 : 4}`)
    if (checkpointCounts[d].answer < 1 || checkpointCounts[d].stale < 1) fail(`${d}: needs named exact and stale checkpoint controls`)
  }
  if (priorCorpus) {
    const oldQueries = new Set((priorCorpus.queries ?? []).map(q => norm(q.request?.query ?? '')))
    const oldRecords = new Set((priorCorpus.records ?? []).map(r => norm(r.content ?? '')))
    for (const q of corpus.queries) if (oldQueries.has(norm(q.request.query))) fail(`query ${q.id}: exact normalized overlap with MEM-ANSWER-01`)
    for (const r of corpus.records) if (oldRecords.has(norm(r.content))) fail(`record ${r.id}: exact normalized overlap with MEM-ANSWER-01`)
  }
  const organizationClusterCounts = Object.fromEntries(DIRECTIONS.map(d => [d, Object.fromEntries(STATES.map(s => [s, clusterSets[d][s].size]))]))
  return { ok: errors.length === 0, errors, counts, checkpointCounts, organizationClusterCounts }
}

function loadCorpus() { return JSON.parse(readFileSync(join(DIR, CORPUS_FILE), 'utf8')) }
function loadPriorCorpus() { return JSON.parse(readFileSync(join(DIR, 'mem-answer-01-corpus.json'), 'utf8')) }
function coverageFor(validation) {
  const missingPilotStrataByDirection = Object.fromEntries(DIRECTIONS.map(d => [d, [...MISSING_PILOT_STRATA]]))
  const clusterSufficiencyByDirectionState = Object.fromEntries(DIRECTIONS.map(d => [d, Object.fromEntries(STATES.map(s => {
    const clusters = validation.organizationClusterCounts[d][s]
    return [s, { clusters, minimum: MIN_INDEPENDENT_CLUSTERS, sufficient: clusters >= MIN_INDEPENDENT_CLUSTERS }]
  }))]))
  return {
    nonCheckpointByDirection: Object.fromEntries(DIRECTIONS.map(d => [d, Object.values(validation.counts[d]).reduce((a, b) => a + b, 0)])),
    statesByDirection: validation.counts,
    checkpointControlsByDirection: validation.checkpointCounts,
    organizationClustersByDirectionState: validation.organizationClusterCounts,
    minimumIndependentClustersPerCell: MIN_INDEPENDENT_CLUSTERS,
    clusterSufficiencyByDirectionState,
    missingPilotStrataByDirection,
  }
}
function manifestFor(corpus, validation) {
  const seedOrder = { recordIds: corpus.records.map(r => r.id), checkpointIds: corpus.checkpoints.map(c => c.id) }
  return {
    schema: 1,
    version: 2,
    baseline: BASELINE,
    createdAt: new Date().toISOString(),
    files: Object.fromEntries([["corpus", CORPUS_FILE], ["protocol", PROTOCOL_FILE], ["checker", CHECKER_FILE], ["test", TEST_FILE], ["priorCorpus", 'mem-answer-01-corpus.json']].map(([k, f]) => [k, { path: f, sha256: shaFile(f) }])),
    seedOrder,
    seedOrderSha256: sha(JSON.stringify(seedOrder)),
    evaluationReferenceDate: '2026-12-22',
    coverage: coverageFor(validation),
    recordCount: corpus.records.length,
    queryCount: corpus.queries.length,
    checkpointCount: corpus.checkpoints.length,
    noScoring: {
      status: 'HOLD: denial and unsupported-value-emission strata are absent; each current direction/state has only four independent clusters; fresh independent methodology review is also pending',
      holdReasons: ['denial cases absent', 'unsupported-value-emission cases absent', 'fewer than 10 independent clusters in every current direction/state cell', 'fresh independent DeepSeek Pro methodology review pending'],
      fullCorpusScoringRun: false,
      productionPolicyChangeAuthorized: false,
    },
    hygiene: { exactNormalizedOverlapChecks: ['MEM-ANSWER-01 query text', 'MEM-ANSWER-01 record content', 'within MEM-ANSWER-02 query text', 'within MEM-ANSWER-02 record content'], semanticParaphraseLeakageProven: false },
  }
}

export function verifyFrozenManifest(manifest = JSON.parse(readFileSync(join(DIR, MANIFEST_FILE), 'utf8'))) {
  const problems = []
  if (manifest.baseline !== BASELINE) problems.push('baseline mismatch')
  const requiredFiles = { corpus: CORPUS_FILE, protocol: PROTOCOL_FILE, checker: CHECKER_FILE, test: TEST_FILE, priorCorpus: 'mem-answer-01-corpus.json' }
  if (JSON.stringify(Object.keys(manifest.files ?? {}).sort()) !== JSON.stringify(Object.keys(requiredFiles).sort())) problems.push('manifest file set mismatch')
  for (const [key, name] of Object.entries(requiredFiles)) {
    const descriptor = manifest.files?.[key]
    if (descriptor?.path !== name) problems.push(`manifest path mismatch: ${key}`)
    const fixedPath = join(DIR, name)
    if (!existsSync(fixedPath)) problems.push(`missing frozen file: ${name}`)
    else if (shaFile(name) !== descriptor?.sha256) problems.push(`hash mismatch: ${name}`)
  }
  const corpus = loadCorpus()
  const validation = validateCorpus(corpus, loadPriorCorpus())
  if (!validation.ok) problems.push(...validation.errors)
  if (manifest.queryCount !== corpus.queries.length || manifest.recordCount !== corpus.records.length || manifest.checkpointCount !== corpus.checkpoints.length) problems.push('manifest counts mismatch')
  const expectedSeedOrder = { recordIds: corpus.records.map(r => r.id), checkpointIds: corpus.checkpoints.map(c => c.id) }
  if (manifest.seedOrderSha256 !== sha(JSON.stringify(expectedSeedOrder)) || JSON.stringify(manifest.seedOrder) !== JSON.stringify(expectedSeedOrder)) problems.push('manifest seed order mismatch')
  if (JSON.stringify(manifest.coverage) !== JSON.stringify(coverageFor(validation))) problems.push('manifest coverage mismatch')
  if (manifest.noScoring?.fullCorpusScoringRun !== false || manifest.noScoring?.productionPolicyChangeAuthorized !== false || JSON.stringify(manifest.noScoring?.holdReasons) !== JSON.stringify(['denial cases absent', 'unsupported-value-emission cases absent', 'fewer than 10 independent clusters in every current direction/state cell', 'fresh independent DeepSeek Pro methodology review pending'])) problems.push('manifest scoring gate mismatch')
  if (manifest.evaluationReferenceDate !== '2026-12-22' || manifest.hygiene?.semanticParaphraseLeakageProven !== false) problems.push('manifest reference date/hygiene disclosure mismatch')
  return { ok: problems.length === 0, problems }
}

async function cli() {
  const mode = process.argv[2]
  if (mode === 'emit') {
    const corpus = buildCorpus()
    const validation = validateCorpus(corpus, loadPriorCorpus())
    if (!validation.ok) throw new Error('authoring validation failed: ' + validation.errors.join('; '))
    writeFileSync(join(DIR, CORPUS_FILE), JSON.stringify(corpus, null, 2) + '\n')
    console.log(JSON.stringify({ emitted: CORPUS_FILE, records: corpus.records.length, queries: corpus.queries.length, checkpoints: corpus.checkpoints.length, counts: validation.counts, checkpointControls: validation.checkpointCounts }, null, 2))
    return
  }
  if (mode === 'validate') {
    const corpus = loadCorpus()
    const validation = validateCorpus(corpus, loadPriorCorpus())
    console.log(JSON.stringify(validation, null, 2))
    if (!validation.ok) process.exitCode = 1
    return
  }
  if (mode === 'freeze') {
    if (process.env.MEM_ANSWER_02_BASELINE && process.env.MEM_ANSWER_02_BASELINE !== BASELINE) throw new Error('baseline override rejected')
    if (currentBaseline() !== BASELINE) throw new Error('checkout tip differs from the required baseline')
    const corpus = loadCorpus()
    const validation = validateCorpus(corpus, loadPriorCorpus())
    if (!validation.ok) throw new Error('cannot freeze invalid corpus: ' + validation.errors.join('; '))
    const manifest = manifestFor(corpus, validation)
    writeFileSync(join(DIR, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n')
    console.log(JSON.stringify({ frozen: true, baseline: BASELINE, files: manifest.files, seedOrderSha256: manifest.seedOrderSha256, counts: manifest.coverage, records: manifest.recordCount, queries: manifest.queryCount, checkpoints: manifest.checkpointCount, fullCorpusScoringRun: false }, null, 2))
    return
  }
  if (mode === 'verify') {
    const result = verifyFrozenManifest()
    console.log(JSON.stringify(result, null, 2))
    if (!result.ok) process.exitCode = 1
    return
  }
  if (mode === 'score') {
    console.error('SCORE BLOCKED: no MEM-ANSWER-02 confirmation score is permitted before fresh independent DeepSeek Pro methodology review of the stable freeze.')
    process.exitCode = 2
    return
  }
  throw new Error('usage: mem-answer-02-check.mjs <emit|validate|freeze|verify|score>')
}

if (import.meta.main) cli().catch((error) => { console.error(error); process.exitCode = 1 })
