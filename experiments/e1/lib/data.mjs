// Deterministic synthetic memory dataset for E1 offline evaluation.
//
// Every record and query is authored by hand (no real user data, no live
// providers, no live databases). Records carry bilingual content; queries are
// paired English/Chinese paraphrases of the same underlying scenario. Gold
// labels (relevant records, expected action/conclusion, abstention) are
// defined once per scenario and shared by both language paraphrases so that a
// paired question cannot leak between tuning and evaluation splits.

import { stringSeed, mulberry32, int } from './rng.mjs';

// Fixed evaluation instant. All "current" vs "expired" decisions are computed
// against this timestamp, keeping the whole run deterministic.
export const NOW = '2026-12-12T00:00:00.000Z';

const DAY = 24 * 60 * 60 * 1000;

// Offset in days before NOW, formatted as an ISO 8601 UTC string.
function daysAgo(n) {
  return new Date(Date.parse(NOW) - n * DAY).toISOString();
}

// ---------------------------------------------------------------------------
// Scenario table. Each entry is one underlying scenario with records and a
// query template. The builder below expands each template into EN + ZH query
// objects sharing identical gold labels.
// ---------------------------------------------------------------------------

const SCENARIOS = [
  {
    id: 's1-docs-language',
    records: [
      {
        id: 's1-global', scope: 'global', kind: 'directive', key: 'docs.language',
        value: 'en', pinned: false,
        content: {
          en: 'Write documentation in English across repositories.',
          zh: '所有仓库的文档都用英文编写。',
        },
        entities: [], occurredAt: daysAgo(90), recordedAt: daysAgo(90),
        effective: { from: daysAgo(90) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
      {
        id: 's1-proj-a', scope: 'project:a', kind: 'directive', key: 'docs.language',
        value: 'zh', pinned: true,
        content: {
          en: 'Write this project documentation in Chinese.',
          zh: '本项目的文档用中文编写。',
        },
        entities: [], occurredAt: daysAgo(10), recordedAt: daysAgo(10),
        effective: { from: daysAgo(10) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
      {
        id: 's1-proj-a-old', scope: 'project:a', kind: 'directive', key: 'docs.language',
        value: 'en', pinned: false,
        content: {
          en: 'Write this project documentation in English.',
          zh: '本项目的文档用英文编写。',
        },
        entities: [], occurredAt: daysAgo(80), recordedAt: daysAgo(80),
        effective: { from: daysAgo(80), to: daysAgo(10) }, archived: true,
        expiresAt: null, supersededBy: 's1-proj-a', sources: [],
      },
    ],
    queries: [
      {
        en: 'What language should the documentation use?',
        zh: '文档应该使用什么语言？',
        intent: 'rules', scope: 'project:a', answerable: true,
        answerId: 's1-proj-a', relevant: ['s1-proj-a'], action: 'zh',
        supports: null, staleCompetitor: true,
      },
      {
        en: 'Write a README for this project.',
        zh: '为这个项目写一份 README。',
        intent: 'task', scope: 'project:a', answerable: true,
        answerId: 's1-proj-a', relevant: ['s1-proj-a'], action: 'zh',
        supports: null, staleCompetitor: true,
      },
    ],
  },
  {
    id: 's2-deploy-failure',
    records: [
      {
        id: 's2-experience', scope: 'project:a', kind: 'experience',
        key: null, value: null, pinned: false,
        content: {
          en: 'The staging deploy failed; the startup probe could not connect to the Ollama endpoint.',
          zh: '预发环境部署失败；启动探测无法连接到 Ollama 端点。',
        },
        entities: ['service:ollama'], occurredAt: daysAgo(3), recordedAt: daysAgo(3),
        effective: { from: daysAgo(3) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
      {
        id: 's2-hypothesis', scope: 'project:a', kind: 'hypothesis',
        key: null, value: null, pinned: false,
        content: {
          en: 'The Ollama service may have gone down.',
          zh: 'Ollama 服务可能已经宕机。',
        },
        entities: ['service:ollama'], occurredAt: daysAgo(3), recordedAt: daysAgo(3),
        effective: { from: daysAgo(3) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [{ id: 's2-experience', relation: 'supports' }],
      },
    ],
    queries: [
      {
        en: 'Why did the deploy fail last time?',
        zh: '上次部署为什么失败？',
        intent: 'why', scope: 'project:a', answerable: true,
        answerId: 's2-experience', relevant: ['s2-experience'],
        action: null, conclusion: 'unreachable',
        supports: ['s2-experience'], staleCompetitor: false,
      },
      {
        en: 'Why did Ollama go down?',
        zh: 'Ollama 为什么会宕机？',
        intent: 'why', scope: 'project:a', answerable: false,
        answerId: null, relevant: [], action: null, conclusion: 'abstain',
        supports: [], staleCompetitor: false,
      },
    ],
  },
  {
    id: 's3-postgres-timeout',
    records: [
      {
        id: 's3-experience', scope: 'project:b', kind: 'experience',
        key: null, value: null, pinned: false,
        content: {
          en: 'The Postgres connection timeout happened on staging last night.',
          zh: '昨晚预发环境的 Postgres 连接发生了超时。',
        },
        entities: ['service:postgres'], occurredAt: daysAgo(1), recordedAt: daysAgo(1),
        effective: { from: daysAgo(1) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
      {
        id: 's3-hypothesis', scope: 'project:b', kind: 'hypothesis',
        key: null, value: null, pinned: false,
        content: {
          en: 'A network partition may have isolated the staging network.',
          zh: '网络分区可能隔离了预发网络。',
        },
        entities: ['service:postgres'], occurredAt: daysAgo(1), recordedAt: daysAgo(1),
        effective: { from: daysAgo(1) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [{ id: 's3-experience', relation: 'supports' }],
      },
    ],
    queries: [
      {
        en: 'What caused the Postgres timeout?',
        zh: 'Postgres 超时是什么原因？',
        intent: 'why', scope: 'project:b', answerable: true,
        answerId: 's3-experience', relevant: ['s3-experience'],
        action: null, conclusion: 'timeout', supports: ['s3-experience'],
        staleCompetitor: false,
      },
      {
        en: 'Why was the staging network partitioned?',
        zh: '预发网络为什么被分区了？',
        intent: 'why', scope: 'project:b', answerable: false,
        answerId: null, relevant: [], action: null, conclusion: 'abstain',
        supports: [], staleCompetitor: false,
      },
    ],
  },
  {
    id: 's4-eval-endpoint',
    records: [
      {
        id: 's4-new', scope: 'global', kind: 'fact', key: 'eval.endpoint',
        value: 'https://eval.example.com/v2', pinned: false,
        content: {
          en: 'The evaluation endpoint is https://eval.example.com/v2.',
          zh: '评估端点是 https://eval.example.com/v2。',
        },
        entities: ['service:eval'], occurredAt: daysAgo(5), recordedAt: daysAgo(5),
        effective: { from: daysAgo(5) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
      {
        id: 's4-old', scope: 'global', kind: 'fact', key: 'eval.endpoint',
        value: 'http://old-eval.example.com/v1', pinned: false,
        content: {
          en: 'The evaluation endpoint is http://old-eval.example.com/v1.',
          zh: '评估端点是 http://old-eval.example.com/v1。',
        },
        entities: ['service:eval'], occurredAt: daysAgo(60), recordedAt: daysAgo(60),
        effective: { from: daysAgo(60), to: daysAgo(5) }, archived: true,
        expiresAt: null, supersededBy: 's4-new', sources: [],
      },
    ],
    queries: [
      {
        en: 'What is the evaluation endpoint?',
        zh: '评估端点是什么？',
        intent: 'search', scope: 'global', answerable: true,
        answerId: 's4-new', relevant: ['s4-new'], action: null,
        supports: null, staleCompetitor: true,
      },
    ],
  },
  {
    id: 's5-user-name',
    records: [
      {
        id: 's5-name', scope: 'global', kind: 'fact', key: 'user.name',
        value: 'Lei', pinned: false,
        content: { en: 'The user prefers to be called Lei.', zh: '用户希望被称为 Lei。' },
        entities: [], occurredAt: daysAgo(120), recordedAt: daysAgo(120),
        effective: { from: daysAgo(120) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
    ],
    queries: [
      {
        en: "What is my name?", zh: '我叫什么名字？',
        intent: 'search', scope: 'global', answerable: true,
        answerId: 's5-name', relevant: ['s5-name'], action: null,
        supports: null, staleCompetitor: false,
      },
    ],
  },
  {
    id: 's6-build-command',
    records: [
      {
        id: 's6-build', scope: 'project:a', kind: 'directive', key: 'build.command',
        value: 'pnpm build', pinned: false,
        content: { en: 'Build this project with pnpm build.', zh: '使用 pnpm build 构建这个项目。' },
        entities: [], occurredAt: daysAgo(20), recordedAt: daysAgo(20),
        effective: { from: daysAgo(20) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
    ],
    queries: [
      {
        en: 'How do I build this project?', zh: '如何构建这个项目？',
        intent: 'task', scope: 'project:a', answerable: true,
        answerId: 's6-build', relevant: ['s6-build'], action: 'pnpm build',
        supports: null, staleCompetitor: false,
      },
    ],
  },
  {
    id: 's7-offline-save',
    records: [
      {
        id: 's7-offline', scope: 'global', kind: 'experience',
        key: null, value: null, pinned: false,
        content: {
          en: 'An offline duplicate save reuses its ID with zero embedding calls.',
          zh: '离线重复保存会复用其 ID 并且零次嵌入调用。',
        },
        entities: ['service:memory'], occurredAt: daysAgo(7), recordedAt: daysAgo(7),
        effective: { from: daysAgo(7) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
    ],
    queries: [
      {
        en: 'What happens on an offline duplicate save?',
        zh: '离线重复保存会发生什么？',
        intent: 'search', scope: 'global', answerable: true,
        answerId: 's7-offline', relevant: ['s7-offline'], action: null,
        supports: null, staleCompetitor: false,
      },
    ],
  },
  {
    id: 's8-routing-policy',
    records: [
      {
        id: 's8-policy', scope: 'global', kind: 'directive', key: 'routing.policy',
        value: 'optional-remote-permitted', pinned: false,
        content: {
          en: 'Optional model work may use a remote model when explicitly permitted.',
          zh: '可选的模型工作可以在明确允许时使用远程模型。',
        },
        entities: [], occurredAt: daysAgo(15), recordedAt: daysAgo(15),
        effective: { from: daysAgo(15) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
    ],
    queries: [
      {
        en: 'What is the model routing policy?', zh: '模型路由策略是什么？',
        intent: 'rules', scope: 'global', answerable: true,
        answerId: 's8-policy', relevant: ['s8-policy'], action: 'optional-remote-permitted',
        supports: null, staleCompetitor: false,
      },
    ],
  },
  {
    id: 's9-shop-cluster',
    records: [
      {
        id: 's9-base', scope: 'project:a', kind: 'fact', key: 'shop.base',
        value: 'https://api.shop.example.com', pinned: false,
        content: { en: 'The shop API base URL is https://api.shop.example.com.', zh: '商店 API 的基础地址是 https://api.shop.example.com。' },
        entities: ['service:shop'], occurredAt: daysAgo(30), recordedAt: daysAgo(30),
        effective: { from: daysAgo(30) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
      {
        id: 's9-token', scope: 'project:a', kind: 'fact', key: 'shop.token',
        value: 'SHOP_TOKEN env var', pinned: false,
        content: { en: 'The shop API uses the SHOP_TOKEN environment variable for auth.', zh: '商店 API 使用 SHOP_TOKEN 环境变量进行鉴权。' },
        entities: ['service:shop'], occurredAt: daysAgo(30), recordedAt: daysAgo(30),
        effective: { from: daysAgo(30) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
      {
        id: 's9-rate', scope: 'project:a', kind: 'fact', key: 'shop.rate',
        value: '100 requests per minute', pinned: false,
        content: { en: 'The shop API rate limit is 100 requests per minute.', zh: '商店 API 的速率限制是每分钟 100 次请求。' },
        entities: ['service:shop'], occurredAt: daysAgo(30), recordedAt: daysAgo(30),
        effective: { from: daysAgo(30) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
    ],
    queries: [
      {
        en: 'What is the shop API base URL and its rate limit?',
        zh: '商店 API 的基础地址和速率限制是什么？',
        intent: 'search', scope: 'project:a', answerable: true,
        answerId: 's9-base', relevant: ['s9-base', 's9-rate'], action: null,
        supports: null, staleCompetitor: false,
      },
    ],
  },
  {
    id: 's10-timezone',
    records: [
      {
        id: 's10-tz', scope: 'global', kind: 'fact', key: 'user.timezone',
        value: 'Asia/Shanghai', pinned: false,
        content: { en: "The user's timezone is Asia/Shanghai.", zh: '用户的时区是 Asia/Shanghai。' },
        entities: [], occurredAt: daysAgo(45), recordedAt: daysAgo(45),
        effective: { from: daysAgo(45) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
    ],
    queries: [
      {
        en: 'What timezone should I use?', zh: '我应该使用哪个时区？',
        intent: 'search', scope: 'global', answerable: true,
        answerId: 's10-tz', relevant: ['s10-tz'], action: null,
        supports: null, staleCompetitor: false,
      },
    ],
  },
  {
    id: 's11-sibling-plugin',
    records: [
      {
        id: 's11-sibling', scope: 'global', kind: 'experience',
        key: null, value: null, pinned: false,
        content: {
          en: 'The memory plugin keeps working when the observability plugin is absent.',
          zh: '当 observability 插件缺失时，memory 插件仍然可以正常工作。',
        },
        entities: ['plugin:memory', 'plugin:observability'], occurredAt: daysAgo(2), recordedAt: daysAgo(2),
        effective: { from: daysAgo(2) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
    ],
    queries: [
      {
        en: 'Does memory work without the observability plugin?',
        zh: '没有 observability 插件时 memory 还能工作吗？',
        intent: 'search', scope: 'global', answerable: true,
        answerId: 's11-sibling', relevant: ['s11-sibling'], action: null,
        supports: null, staleCompetitor: false,
      },
    ],
  },
  {
    id: 's12-retry-policy',
    records: [
      {
        id: 's12-new', scope: 'project:b', kind: 'fact', key: 'retry.timeout',
        value: '30s', pinned: false,
        content: { en: 'The retry timeout is 30 seconds.', zh: '重试超时是 30 秒。' },
        entities: [], occurredAt: daysAgo(4), recordedAt: daysAgo(4),
        effective: { from: daysAgo(4) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
      {
        id: 's12-old', scope: 'project:b', kind: 'fact', key: 'retry.timeout',
        value: '10s', pinned: false,
        content: { en: 'The retry timeout is 10 seconds.', zh: '重试超时是 10 秒。' },
        entities: [], occurredAt: daysAgo(50), recordedAt: daysAgo(50),
        effective: { from: daysAgo(50), to: daysAgo(4) }, archived: true,
        expiresAt: null, supersededBy: 's12-new', sources: [],
      },
    ],
    queries: [
      {
        en: 'What is the retry timeout?', zh: '重试超时是多少？',
        intent: 'search', scope: 'project:b', answerable: true,
        answerId: 's12-new', relevant: ['s12-new'], action: null,
        supports: null, staleCompetitor: true,
      },
    ],
  },
  {
    id: 's13-cache-ttl',
    records: [
      {
        id: 's13-new', scope: 'project:b', kind: 'fact', key: 'cache.ttl',
        value: '300s', pinned: false,
        content: { en: 'The cache TTL is 300 seconds.', zh: '缓存 TTL 是 300 秒。' },
        entities: [], occurredAt: daysAgo(3), recordedAt: daysAgo(3),
        effective: { from: daysAgo(3) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
      {
        id: 's13-old', scope: 'project:b', kind: 'fact', key: 'cache.ttl',
        value: '60s', pinned: false,
        content: { en: 'The cache TTL is 60 seconds.', zh: '缓存 TTL 是 60 秒。' },
        entities: [], occurredAt: daysAgo(40), recordedAt: daysAgo(40),
        effective: { from: daysAgo(40), to: daysAgo(3) }, archived: true,
        expiresAt: null, supersededBy: 's13-new', sources: [],
      },
    ],
    queries: [
      {
        en: 'What is the cache TTL?', zh: '缓存 TTL 是多少？',
        intent: 'search', scope: 'project:b', answerable: true,
        answerId: 's13-new', relevant: ['s13-new'], action: null,
        supports: null, staleCompetitor: true,
      },
    ],
  },
  {
    id: 's14-embedding-offline',
    records: [
      {
        id: 's14-offline', scope: 'global', kind: 'experience',
        key: null, value: null, pinned: false,
        content: {
          en: 'When the embedding service is unreachable, a new vector save fails cleanly.',
          zh: '当嵌入服务不可达时，新的向量保存会干净地失败。',
        },
        entities: ['service:embedding'], occurredAt: daysAgo(6), recordedAt: daysAgo(6),
        effective: { from: daysAgo(6) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
    ],
    queries: [
      {
        en: 'What happens when the embedding service is offline?',
        zh: '当嵌入服务离线时会发生什么？',
        intent: 'search', scope: 'global', answerable: true,
        answerId: 's14-offline', relevant: ['s14-offline'], action: null,
        supports: null, staleCompetitor: false,
      },
    ],
  },
  {
    id: 's15-abstain-diagnosis',
    records: [
      {
        id: 's15-exp', scope: 'global', kind: 'experience',
        key: null, value: null, pinned: false,
        content: {
          en: 'The evaluation exited at the startup probe; the Ollama endpoint was unreachable.',
          zh: '评估在启动探测时退出；Ollama 端点不可达。',
        },
        entities: ['service:ollama'], occurredAt: daysAgo(8), recordedAt: daysAgo(8),
        effective: { from: daysAgo(8) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
      {
        id: 's15-hyp', scope: 'global', kind: 'hypothesis',
        key: null, value: null, pinned: false,
        content: {
          en: 'Ollama may have crashed because of a resource limit.',
          zh: 'Ollama 可能因为资源限制而崩溃。',
        },
        entities: ['service:ollama'], occurredAt: daysAgo(8), recordedAt: daysAgo(8),
        effective: { from: daysAgo(8) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [{ id: 's15-exp', relation: 'supports' }],
      },
    ],
    queries: [
      {
        en: 'Why did the evaluation exit?', zh: '评估为什么会退出？',
        intent: 'why', scope: 'global', answerable: true,
        answerId: 's15-exp', relevant: ['s15-exp'], action: null,
        conclusion: 'unreachable', supports: ['s15-exp'], staleCompetitor: false,
      },
      {
        en: 'Why did Ollama crash?', zh: 'Ollama 为什么会崩溃？',
        intent: 'why', scope: 'global', answerable: false,
        answerId: null, relevant: [], action: null, conclusion: 'abstain',
        supports: [], staleCompetitor: false,
      },
    ],
  },
  {
    id: 's16-shop-orders',
    records: [
      {
        id: 's16-orders', scope: 'project:a', kind: 'fact', key: 'shop.orders',
        value: '/v1/orders', pinned: false,
        content: { en: 'The shop orders endpoint is /v1/orders.', zh: '商店的订单端点是 /v1/orders。' },
        entities: ['service:shop'], occurredAt: daysAgo(25), recordedAt: daysAgo(25),
        effective: { from: daysAgo(25) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
    ],
    queries: [
      {
        en: 'What is the shop orders endpoint?', zh: '商店的订单端点是什么？',
        intent: 'search', scope: 'project:a', answerable: true,
        answerId: 's16-orders', relevant: ['s16-orders'], action: null,
        supports: null, staleCompetitor: false,
      },
    ],
  },
  {
    // Real one-hop evidence scenario: the ANSWER (an experience) cites an
    // INDEPENDENT evidence record (a raw log) via `sources`, and the gold
    // citation set is {answer, evidence}. The evidence record deliberately does
    // NOT match the query lexically (and is old enough to rank far below the
    // top-2), so one-hop provenance traversal is the ONLY way to cite it —
    // positional top-2 routing can never coincidentally recover the same set.
    id: 's17-rollout-stall',
    records: [
      {
        id: 's17-experience', scope: 'project:a', kind: 'experience',
        key: null, value: null, pinned: false,
        content: {
          en: 'The rollout stalled after the pipeline lost its leader.',
          zh: '管道失去主节点后，发布停滞了。',
        },
        entities: ['service:pipeline'], occurredAt: daysAgo(2), recordedAt: daysAgo(2),
        effective: { from: daysAgo(2) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [{ id: 's17-log', relation: 'supports' }],
      },
      {
        id: 's17-log', scope: 'project:a', kind: 'fact',
        key: null, value: null, pinned: false,
        content: {
          en: 'Pipeline log: the leader lease expired at 14:32.',
          zh: '管道日志：主节点租约在 14:32 过期。',
        },
        entities: ['service:pipeline'], occurredAt: daysAgo(30), recordedAt: daysAgo(30),
        effective: { from: daysAgo(30) }, archived: false, expiresAt: null,
        supersededBy: null, sources: [],
      },
    ],
    queries: [
      {
        en: 'Why did the rollout stall?', zh: '为什么发布停滞了？',
        intent: 'why', scope: 'project:a', answerable: true,
        answerId: 's17-experience', relevant: ['s17-experience'],
        action: null, conclusion: 'stall',
        supports: ['s17-experience', 's17-log'], staleCompetitor: false,
      },
    ],
  },
];

// ---------------------------------------------------------------------------
// Distractor records: generated deterministically so unrelated content can
// never accidentally satisfy a query. They are noise, not gold targets.
// ---------------------------------------------------------------------------

const DISTRACTOR_TEMPLATES = [
  { en: 'The tea kettle warms water for the office.', zh: '茶壶为办公室烧水。', entities: [] },
  { en: 'The plant needs water twice a week.', zh: '这株植物每周需要浇两次水。', entities: [] },
  { en: 'The office door code is 4821.', zh: '办公室的门禁密码是 4821。', entities: [] },
  { en: 'Lunch is usually ordered at noon.', zh: '午餐通常在中午点。', entities: [] },
  { en: 'The printer is on the second floor.', zh: '打印机在二楼。', entities: [] },
  { en: 'The fridge holds snacks and drinks.', zh: '冰箱里放着零食和饮料。', entities: [] },
  { en: 'The weekly standup is on Monday.', zh: '每周站会在周一举行。', entities: [] },
  { en: 'The office cat is named Mochi.', zh: '办公室的猫叫 Mochi。', entities: [] },
];

function buildNoise() {
  const rng = mulberry32(stringSeed('e1-noise'));
  const records = [];
  const scopes = ['global', 'project:a', 'project:b'];
  DISTRACTOR_TEMPLATES.forEach((tpl, i) => {
    const scope = scopes[i % scopes.length];
    records.push({
      id: `noise-${i}`, scope, kind: 'fact', key: null, value: null, pinned: false,
      content: { en: tpl.en, zh: tpl.zh }, entities: tpl.entities,
      occurredAt: daysAgo(200 + int(rng, 200)), recordedAt: daysAgo(200 + int(rng, 200)),
      effective: { from: daysAgo(200) }, archived: false, expiresAt: null,
      supersededBy: null, sources: [],
    });
  });
  return records;
}

// ---------------------------------------------------------------------------
// Entity annotation (E1 "entity lookup" treatment). This is an authored QUERY
// FEATURE, not a gold label: it records which structured entity keys the query
// references, so the entity-index experiment can narrow candidates to that
// entity bucket. It never names the answer record and cannot leak held-out
// labels. A query with an empty list references no structured entity (a plain
// key/value or directive lookup).
// ---------------------------------------------------------------------------

const QUERY_ENTITIES = {
  's1-docs-language': [[], []],
  's2-deploy-failure': [['service:ollama'], ['service:ollama']],
  's3-postgres-timeout': [['service:postgres'], ['service:postgres']],
  's4-eval-endpoint': [['service:eval']],
  's5-user-name': [[]],
  's6-build-command': [[]],
  's7-offline-save': [['service:memory']],
  's8-routing-policy': [[]],
  's9-shop-cluster': [['service:shop']],
  's10-timezone': [[]],
  's11-sibling-plugin': [['plugin:memory', 'plugin:observability']],
  's12-retry-policy': [[]],
  's13-cache-ttl': [[]],
  's14-embedding-offline': [['service:embedding']],
  's15-abstain-diagnosis': [['service:ollama'], ['service:ollama']],
  's16-shop-orders': [['service:shop']],
  's17-rollout-stall': [['service:pipeline']],
};

function queryEntities(scenarioId, qi) {
  return (QUERY_ENTITIES[scenarioId] || [])[qi] || [];
}

// ---------------------------------------------------------------------------
// Build the full dataset: all scenario records + noise, and expanded queries
// (EN + ZH per template). Query IDs are deterministic and stable.
// ---------------------------------------------------------------------------

export function buildDataset() {
  const records = [];
  const queries = [];
  for (const sc of SCENARIOS) {
    for (const r of sc.records) records.push(r);
    sc.queries.forEach((q, qi) => {
      const entities = queryEntities(sc.id, qi);
      queries.push({ id: `${sc.id}-q${qi}-en`, lang: 'en', text: q.en, entities, ...sharedQueryFields(q) });
      queries.push({ id: `${sc.id}-q${qi}-zh`, lang: 'zh', text: q.zh, entities, ...sharedQueryFields(q) });
    });
  }
  for (const r of buildNoise()) records.push(r);
  assignPriorHits(records);
  return { records, queries };
}

// Synthetic "historical access frequency" feature, applied to every record.
// This models temporal/access locality: how often the record was retrieved in
// the system's past usage, independent of any held-out gold label. It is a
// fixed, deterministic fixture feature (like `occurredAt`), NOT learned from
// evaluation queries, so using it cannot leak held-out answers.
//
// Assumption (documented in the report): superseded/archived records retain a
// high historical hit count because they were accessed frequently before they
// were superseded. One-off experiences and hypotheses stay cold. This is the
// realistic case that makes a naive hit-locality prior able to hurt.
function assignPriorHits(records) {
  for (const r of records) {
    const h = stringSeed(r.id);
    if (r.kind === 'experience' || r.kind === 'hypothesis') {
      r.priorHits = 1 + (h % 2); // cold: one-off observations
    } else if (r.supersededBy || r.archived) {
      r.priorHits = 8 + (h % 5); // historically hot before supersession
    } else if (r.id.startsWith('noise-')) {
      r.priorHits = 0;
    } else {
      r.priorHits = 4 + (h % 5); // current facts/directives, moderately hot
    }
  }
}

function sharedQueryFields(q) {
  return {
    intent: q.intent, scope: q.scope, answerable: q.answerable,
    answerId: q.answerId, relevant: q.relevant, action: q.action,
    conclusion: q.conclusion, supports: q.supports,
    staleCompetitor: q.staleCompetitor,
  };
}

export const SCENARIO_IDS = SCENARIOS.map((s) => s.id);
