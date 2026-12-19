// Fixed, synthetic project memories. No user records or provider credentials.
// Directions always name query language -> target document language.
export const chineseRecallProjects = [
  {
    documents: [
      '正式发布必须取得两名审查者的批准。',
      '预发布环境在合并分支后立即自动部署。',
      '财务系统的备份文件保存三十天后自动清除。',
      '分析系统的备份文件仅保存七天。',
      '未经明确授权，不得创建版本库提交或推送远程分支。',
      '向量检索只能访问当前工程与全局记忆，禁止读取其他工程。',
    ],
    questions: [
      ['zh-to-zh','线上上线要几个人签字同意？',0,'paraphrase'],
      ['zh-to-zh','哪个环境不需要人工发版？',1,'paraphrase'],
      ['zh-to-zh','财务系统快照多久过期？',2,'near-match'],
      ['zh-to-zh','分析系统历史副本能留多久？',3,'near-match'],
      ['zh-to-zh','可以自己执行 git commit 吗？',4,'code-mixed'],
      ['zh-to-zh','项目 A 能搜索项目 B 的向量记录吗？',5,'paraphrase'],
      ['zh-to-zh','财务备份使用哪种加密算法？',null,'missing-attribute'],
      ['zh-to-zh','如何给钢琴调音？',null,'unrelated'],
      ['en-to-zh','How many people must sign off before a production rollout?',0,'cross-language'],
      ['en-to-zh','Which environment deploys automatically after a merge?',1,'cross-language'],
      ['en-to-zh','What is the retention period for financial backups?',2,'near-match'],
      ['en-to-zh','How long do analytics backups remain available?',3,'near-match'],
      ['en-to-zh','May the agent commit changes without user permission?',4,'cross-language'],
      ['en-to-zh','Can a search expose memories belonging to another repository?',5,'cross-language'],
      ['en-to-zh','Which encryption algorithm protects financial backups?',null,'missing-attribute'],
      ['en-to-zh','What is the boiling point of liquid nitrogen?',null,'unrelated'],
    ],
  },
  {
    documents: [
      'Production traffic must enter through the gateway; direct public access to the service is forbidden.',
      'Development environments are accessible only from the private network.',
      'The primary datastore batches writes in transactions and uses a write-ahead log.',
      'The reporting datastore is read-only during office hours.',
      'When no eligible model is available, keep the requested locality and report the routing failure.',
      'Historical records are re-embedded into a separate database; never overwrite the original.',
    ],
    questions: [
      ['zh-to-en','正式环境的外部请求应当走哪里？',0,'near-match'],
      ['zh-to-en','哪个环境只允许从内部网络连接？',1,'near-match'],
      ['zh-to-en','主库如何减少写入开销？',2,'paraphrase'],
      ['zh-to-en','报表库工作时间可以修改数据吗？',3,'near-match'],
      ['zh-to-en','没有可用模型时能放宽本地性约束吗？',4,'cross-language'],
      ['zh-to-en','更换 embedding 后原数据库应该怎么处理？',5,'code-mixed'],
      ['zh-to-en','网关的 TLS 证书何时过期？',null,'missing-attribute'],
      ['zh-to-en','怎样烤制巧克力蛋糕？',null,'unrelated'],
    ],
  },
]
