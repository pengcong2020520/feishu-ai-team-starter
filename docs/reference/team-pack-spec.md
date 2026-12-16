# AI 团队包标准 v1

一份包是作者设计好的整支团队：角色提示词、Skill、协作关系、可执行流程、工作区、Wiki 知识和交付标准。安装后由飞书群或本机工作台承接项目目标，平台调度 Agent。包本身不启动独立服务，也不能执行安装脚本。

新安装统一使用团队包；每个项目锁定创建时的版本。旧安装与只读档案见[迁移指南](../guides/migration-from-legacy.md)。

## 内置团队

| 团队 | 角色 | 协作方式 |
| --- | --- | --- |
| 筑页 · 网页团队 | 产品经理、设计、程序员 | 澄清最多三轮 → 确认 PRD → 设计 → 确认设计 → 开发 → 新会话走查 → 验收；支持打回 |
| 筑域 · 应用开发团队 | 产品经理、设计师、架构师、全栈程序员、测试部署工程师 | 规格 → 架构 → 任务 → 实现 → 复核 → 实测 → 本机发布 → 验收；失败回修 |
| 观澜 · 投研团队 | 研究主理人、公司研究员、宏观策略师、量化研究员、风险分析师 | 确认研究范围 → 按任务依赖组织专家研究与反方审查 → 综合报告 → 确认交付 |
| 拾光 · 短视频增长团队 | 爆款拆解官、质检与变体官、赛马归因官 | 四镜蓝图确认 → 第 4 镜可局部打回 → 三组竖屏变体与禁语校验 → 模拟 24 小时归因 → L3 人工放量审批 → 增长复盘验收 |
| 文枢 · Newtype 内容团队 | 主编、副主编、研究、核查、提取、作者、编辑、归档 | 副主编提出最小够用计划，平台代表主编调度；已有稿件可直接编辑，主编汇总，验收后归档 |

Newtype 是独立来源适配包。安装器固定到 `newtype-01/newtype-codex@e22b7771549572439a092295bb370075ded261a3`，保留原角色模板、协作原文与修改声明，不运行其全局安装器。该提交插件声明 SUL-1.0，但根目录未提供 LICENSE；安装包同时保留同作者 newtype-os 固定版本的 SUL 文本及来源说明，不能把它当作 MIT 或据此推定商业再分发权利。上游内容只下载到本机 `data/packages/`，不纳入平台的 MIT 源码。

## 文件与声明

```text
manifest.json
agents/<角色>.md
skills/<技能>/SKILL.md
skills/<技能>/references/document-profile.md  # Markdown 交付物需要独立写作依据时使用
collaboration/SKILL.md
collaboration/workflow.json
knowledge/<主题>.md         # 可选团队公共知识，逐页声明
workspace/                 # 可选模板，只复制清单明确列出的文件
examples/                  # 可选原规则映射、样例资料
LICENSE
THIRD_PARTY_NOTICES.md      # 使用第三方内容时保留
```

以 `src/packages/schema.mjs` 的 Zod 严格校验器为机器规范；可复制完整的 `examples/team-package/` 作为自定义团队，无需改平台代码。清单不接受未知字段。

| manifest 字段 | 含义 |
| --- | --- |
| schemaVersion / runtime | `1` / `feishu-team/1`；未来不兼容标准会显式升级 |
| id / name / version | 小写英文包 ID、中文名称、三段版本号 |
| author / description / license | 作者、用途、实际适用许可 |
| files | 全部分发文件的相对路径白名单，包含 manifest.json 和 LICENSE |
| roles | id/name/description/prompt/skills/tools/read/write/memory/model/color；memory 只支持 project，模型档位 default/strong/fast |
| skills | id/version/path/description/inputs/outputs/tools/resources；入口必须为 skills/id/SKILL.md，含 name、description frontmatter |
| collaboration / workflow | 协作 Skill 和结构化工作流文件路径 |
| workspace | directories 与 templates（source → target）；不能占用平台 context、.team、.claude 目录 |
| knowledge | 可选 `{format:"wiki/1",pages:[...]}`，页面标题、摘要、来源、状态、标签、链接及 Markdown 路径；见 [Wiki 知识层](../guides/wiki-and-memory.md) |
| application | 可选受控应用契约；目前仅支持 `node24-sqlite`，声明 `entry/test/migration/healthPath/port`；文件须位于同一 Workspace 目录 |
| artifacts | id/name/path/format、可选 requiredKeys/minBytes；format 为 markdown/text/json/html |
| examples | 至少一个 name/demand/expectedArtifacts；用于复现验收 |
| sources | 第三方 url/revision/license/notice；revision 应固定不可变来源 |

角色只读声明目录、只写本角色授权目录。`context/` 由平台保存讨论、分工、计划和包锁，只能读。技能原文和明确声明的资源可以读取；不自动执行技能脚本。角色私有区可通过其他角色的 read 列表排除。项目原文不自动沉淀成跨项目记忆；作者选入包的公共经验属于版本化包文件。

## 协作规则

workflow 具有 entry、coordinator、relations、nodes、maxSteps（默认 80，上限 200）。每个专业角色必须由协调角色的 dispatch 关系授权。handoff/review/synthesize 是对角色关系的说明；实际交接顺序由 next 与 after 强制执行，不能只写在说明中。

| 节点 | 声明与执行 |
| --- | --- |
| task | role、skills（本步必须调用）、prompt、outputs、next；可选 timeoutMinutes、freshSession、validator、questions 分支及 route |
| gate | role、approval、next、可选 reject；`questions=true` 使用澄清表单。可声明 `approvalArtifact`、`riskLevel`、`expiresHours` 生成结构化审批卡；`release=true` 是人工关口，自动审核模式也不得跳过 |
| plan | 规划角色 role、skills、prompt、可选任务 tasks、required、final、next；只读项目资料并加载技能，不开放写入或研究 MCP，Agent 返回 `{rationale,tasks:[{id,after,brief?}]}`；正式任务按验证后的依赖执行 |
| done | 结束。所有节点都必须可到达结束节点 |

任务在 `outputs` 列出每轮必交的文件。需要按结果分流时，`route` 从其中一个 JSON 文件读取字段值，按 `cases` 选择下一节点。未知值会暂停流程。

如果某个分支还需要附件，在 `route.outputs` 按分支值列出额外的产物 ID。以[拾光归因任务](../../team-packages/short-video-growth/collaboration/workflow.json)为例，下面节选了两个分支。

```json
{
  "outputs": ["diagnosis"],
  "route": {
    "artifact": "diagnosis",
    "field": "action",
    "cases": { "stop-loss": "growth-summary", "scale-l3": "approve-scale-l3" },
    "outputs": { "scale-l3": ["approval-card"] }
  }
}
```

角色先写归因结果。只有 `action` 为 `scale-l3` 时，Pi 和 SDK 才允许写审批单，并将它纳入本轮校验、任务记录和送审清单。重试或重写归因结果后，需要重新写入命中分支的附件。

附件应在 `manifest.artifacts` 中声明，路径位于角色可写目录，并与固定产物和 `documentHints` 的路径分开。新包的 Pi 任务如果分流到审批关口，需要把该关口的审批依据列入 `outputs` 或相应的 `route.outputs` 分支。

结构化审批关口的 `approvalArtifact` 指向 `manifest.artifacts` 中已声明的 JSON 产物，且须声明 `reject` 去向，不能同时使用 `questions=true`。JSON 可提供 `title`、`triggerEvidence`、`paramDiff`、`impactScope`、`stopLossRule`、`rollbackPlan`；平台从项目工作区安全读取，按这些字段生成飞书 2.0 审批卡。`riskLevel` 为 L0、L1、L2、L3，未填时卡片按 L1 展示；L3 必须同时设置 `release: true`，不能由自动审核推进。`expiresHours` 为 1～168，未填时 12 小时。审批人可批准、在 `paramDiff` 约束内改参，或选择原因驳回；过期卡结单后可从工作台重新生成。工作区中已生成的声明式 HTML 产物会显示独立预览链接，默认使用模型预览端口 4871，与工作台页面分源。

拾光按[团队增长手册](../../team-packages/short-video-growth/knowledge/growth-playbook.md)划分权限。L0 只读，L1 用于内部确认，L2 处理单店内容调整与止损建议。加预算超过 100 元或跨店放量进入 L3，需在 12 小时内人工审批。

- [归因 Skill](../../team-packages/short-video-growth/skills/growth-diagnose/SKILL.md) 先核对原始指标，触发 L3 后再生成审批单。预算变更时，审批单的原值、提议值和差额须与诊断一致。旧诊断只提供增量时，校验差额。
- 审批人改参后，原提案留在工作区，后续任务从 `context/last-approval-decision.json` 读取生效值。项目审批记录保存在 `context/approvals.json`，评测反馈写入 `data/eval-feedback.jsonl`。

`growth-variants` 校验时只读取锁定团队包中 id 为 `compliance-rules` 且状态为 `confirmed` 的 Wiki 页「违禁词词典」小节列表词条（词条可用反引号包裹），并保留平台内置的拦截下限；`proposed`、`superseded` 及缺省状态的包页不提供硬拦截词，仍可供角色按需查阅状态。说明中的行内代码、代码块及其他章节的列表不算禁语。项目工作区的 `knowledge/compliance-rules.md` 保留自定义词表格式：无禁类标题时读取列表，有包含「禁」、`forbidden` 或「不合规」的标题时读取对应小节列表，也接受反引号词条。JSON 词表仍按 `forbidden`、`forbiddenTerms` 或 `terms` 读取。新增包禁语发布新版后按项目锁定版本生效。

prompt 可使用 `{{demand}}`、`{{feedback}}`、`{{round}}`。task 的输出按清单检查文件、长度、JSON 字段；网页包额外复用已有网页交付校验器。内置 validator 为 files、web-clarify、web-prd、web-design、web-site、web-walkthrough、app-verification、app-deployment、growth-blueprint、growth-qc、growth-variants、growth-diagnosis。应用校验器只认平台 Docker 运行 SQLite 迁移和 Node 测试的回执；部署节点需要直属的 `release=true` 关口。第三方不可注入任意可执行校验代码。

plan 的任务目录也是 task 定义，增加 id/name/after。目录中的 after 表示“如果对方被选中，本任务必须等待对方”；required 指定不可省略任务；final 必须等待全部选中任务。验证未知任务、环、缺失依赖与必做任务后才执行。没有依赖的任务可并行，但不能共用角色会话或重叠写目录，整套服务仍共享 AGENT_CONCURRENCY。

每步声明的 Skill 必须收到 SDK `PostToolUse` 成功回执（`onProgress` 的 `status: succeeded`）；仅出现调用尝试或生成文件都不算通过。替身 Agent 必须模拟同样的成功事件，不能用更宽松的签名。出错即停，已完成的计划任务落盘，重试只补失败任务；服务中断不自动继续，待用户重试。人工打回重新进入声明节点，可只重做相应步骤。包的 Skill、角色、流程与读写范围均不能由模型临时扩大。

### 最终成果与项目档案

将最终确认关口声明为 `type: "gate"`、`approval: "accept"`。前一步可以通过 `next` 或 `route.cases` 进入该关口。工作台、项目档案和试跑按本轮任务回执识别成品。

- 普通任务包含固定的 `outputs`、本轮命中的 `route.outputs` 和实际提交的 `documentHints.outputs`。若本轮转去返工，上一轮的成品不再列为本次交付。
- 计划节点只取 `final` 汇总任务的交付。网页包优先展示 `web-site` 的 HTML。
- 旧回执缺少分支去向时，沿用工作流中的 `next`。

使用 `files` 校验器提交最终 Markdown 时，平台检查重复段落、占位和实际内容。原角色最多修正两轮，仍未通过时暂停。专业结构由对应 Skill 定义，流程批准仍按工作流执行。

发布 Markdown 成果时，飞书文档以正文主标题命名，展示当前版本。标题、来源和排版见[飞书文档写作与呈现规范](document-presentation.md)。各交付物的读者、大纲、写法和内容要求由对应 Skill 定义。

- **准备写作参考。** 在 Skill 的 `outputs` 中填写实际路径，在 `skills/<skill-id>/references/document-profile.md` 标明该路径的写法，并把参考文件列入 `manifest.files` 和该 Skill 的 `resources`。缺少范例时，由团队包作者查证专业指南或可信开源模板并记录取舍。平台在校验、安装和导出新包时检查这些声明，旧项目沿用已锁定的版本。
- **声明条件文档。** 在节点的 `documentHints` 列出候选 Skill 和文档。只有实际生成的文档才计入任务记录与送审清单。例如筑页澄清时可以先提问，出具首版 PRD 后则一并审核正文、页面结构和需求检查清单。
- **核对自动审核结果。** 审核角色须逐件读取受检文件并给出依据。审核期间内容发生变化时，流程暂停。选择重试即可对最新版本重新审核，无需重跑已完成的写作任务。

## 安装、分享与更新

也可以通过[管理员私聊](../guides/admin-assistant.md)完成复制或导入 → 修改草稿 → 真实试跑 → 应用版本 → 导出分享。支持全部角色、Skill、workflow 与 workspace 模板；试跑目录独立，模拟关口明确标记为 `automated-test`；遇到 `release: true` 的发布关口即停在发布前，不模拟批准、不部署应用，试跑收尾清理本次容器。应用核对当前草稿摘要和真实试跑结果，新项目使用新版本，已有项目不迁移。导出的仍是下述标准 `.team.json`，没有另一套私有格式。

```bash
node scripts/team-pack.mjs init
node scripts/team-pack.mjs validate examples/team-package
node scripts/team-pack.mjs export examples/team-package /tmp/brief.team.json
node scripts/team-pack.mjs install /tmp/brief.team.json
node scripts/team-pack.mjs verify-export examples/team-package
node scripts/team-pack.mjs list
```

支持目录、`.team.json` 和 GitHub 固定提交的目录链接，例如 `https://github.com/作者/仓库/tree/<40位提交号>/包目录`。不接受浮动 main 分支作为远程锁定来源。白名单文件拒绝软链接、路径穿越、明显凭据和飞书身份；每文件 ≤ 2 MB、总计 ≤ 16 MB。摘要用于完整性和复现，不代表作者身份认证；安装者仍应选可信作者。

已安装内容在 `data/packages/<id>/<version>/<sha256>/`，项目 `context/package-lock.json` 记录精确内容和本机角色绑定。编辑源目录后重新安装得到新摘要；已有项目始终使用旧摘要。没有自动热迁移和任意脚本/hooks 支持。不要直接编辑已安装目录。

网页包保留当前角色原文。将来改变 `prompts/` 或 `team-skills/` 时，旧网页工作流下次调用会读取改动；标准包则要更新包文件、版本并重新安装，新项目才使用新版。两种更新语义须区分。

## 飞书、人员与外部工具

```bash
# 复用本机已有机器人键；密钥仍只在 .env
node scripts/team-pack.mjs bind web-studio product product
node scripts/team-pack.mjs bind web-studio designer designer
node scripts/team-pack.mjs bind web-studio developer developer
# 为该团队创建专属角色；已创建的本团队角色不会重复扫码
node scripts/team-pack.mjs bots newtype-editorial
```

同一团队内一角色一机器人。观澜、文枢各自创建专属角色，不借用产品经理；由 workflow.coordinator 对应的机器人建群并邀请其余角色。扫码成功自动增加长连接，不重启其他团队，同一应用仍只有一条连接。只有明确要求复用时才用 bind；项目消息只调度锁定包的角色。

工作台首页 `/`（`/teams` 同入口）选择包，显示该包的角色、Skill 与 workflow。先扫码连接，再选择目标创建飞书项目群；本机试跑可单独选择。人员名册和职责管理接口已移除，新项目默认发起人确认。独立协调机器人在私聊或入口群收到自然语言目标后，会发开工确认卡；发起人确认才新建群，建项前讨论按轮次迁入项目。默认产品经理入口仍保留旧网页工作流。

身份来自可信飞书事件或本机操作者；项目确认继续受人员权限限制，不因换团队包而绕过。

**本机工作台权限策略**：当前团队包工作台没有独立网页登录和多人 RBAC。能访问本机工作台的可信操作者可以创建本机项目、编辑当前团队提示词和操作其项目；同源校验与请求头用于阻止跨站提交，不等于用户身份认证。飞书群内的确认仍按可信飞书身份与项目权限校验。不要把本机端口直接暴露到公网或把这套边界描述为“Pro 管理权限”；需要多人远程编辑时，应先增加真正的登录与授权层。

网络能力由平台 MCP 工具提供。WebFetch 映射为只读公网 HTTPS 的 read_url，返回来源与抓取时间；拒绝内网、保留地址，校验每次重定向并固定 DNS 解析地址。本机代理使用 198.18/15 Fake-IP 时，通过固定公网 DoH 服务核实真实公网地址再连接，不放行该保留网段。WebSearch 有 `BRAVE_SEARCH_API_KEY` 时使用 Brave，未配置时使用免费 Bing RSS；结果只是线索，需核验原文，不能把模型记忆当作实时搜索结果。WebFetch 同时提供 HTML/文本/JSON 的 read_url 与文字型 PDF 的 read_pdf（依赖 Poppler；物理页码）。扫描件 OCR、音视频未接入。Calculate 映射确定性运算，输入口径仍须研究者核对。

模型路由、并发、预算、轮次与附件参数统一见[配置参考](configuration.md)。纯文本任务可以声明 `execution: "pi"`；Pi 写入后失败不会自动回退 SDK。实际测试与部署由平台 Hook 执行，校验器保持只读。

## 作者验收

使用 [team-packager Skill](../../skills/team-packager/SKILL.md) 保留原规则映射、声明导出范围、校验、导出并重新导入。验收报告分开记录结构检查、替身编排、真实 SDK、真实飞书；任何一层都不替代其他层。安装成功不能声称机器人已扫码、多人权限已在真人账号上验证或研究结论已核实。


## 来源、确认与版本审计

平台将成功的 `read_url` 与 `search` 结果写入当前项目的 `context/source-ledger.jsonl`，保存 `sourceId`、角色、类型、URL 或查询、抓取时间、正文摘要及缓存路径；缓存文本在 `context/sources/`。抓取时间不等于资料发布日期，搜索摘要不等于阅读全文。角色可读缓存并引用 sourceId，不能写这个目录。

关口操作记入 `context/approvals.json`，含阶段、动作、时间、actor、source、修改意见。结构化审批同时记录审批编号、风险等级、修改前后参数和原因；改参的最终决定写入 `context/last-approval-decision.json` 供后续任务读取，批准、改参、驳回和过期事件写入 `data/eval-feedback.jsonl`。`local` 代表本机入口，`admin` 代表管理员代办；两者均不证明真人已阅读。自动回测应明确标记 `automated-test`，不冒充人工验收。工作台详情的“来源与确认记录”读取 `/api/packages/evidence?projectId=...`，不从模型自述推断审阅状态。

新项目目录默认显示各包最高语义版本；同版本不同摘要保留为不同选项，不能静默挑选。CLI list 保留历史版本，已建项目始终使用原锁定内容。角色绑定与新需求入口也按最新版本处理，已经建好的群不迁移。

内置观澜 2.1 使用 TradingAgents 固定提交的五角色十六技能；原始文件、许可、差异及作者映射均在包内。导出和导入仍使用统一协议，不添加安装钩子。上游专用数据、超出本地有限计算范围的分析及长期记忆等尚未映射的能力必须在清单描述和提示词中说明，不得只保留工具名然后假装可用。

## 可选研究能力（运行时扩展）

角色和 Skill 的 tools 可声明 `Calculate`。它映射到宿主 `mcp__research__calculate`，不开放 Bash、JavaScript eval 或 Python 任意执行。`WebFetch` 另外提供 `read_pdf`（需宿主已安装 Poppler 的 pdftotext）；`WebSearch` 未配置商业密钥时使用免费 Bing RSS。所有成功结果由宿主写入本项目来源账本；PDF 保留物理页码，计算保留输入、公式与来源。声明工具不等于实际调用，验收须检查真实账本。免费搜索有相关性和限流限制，不能把摘要当原文或保证市场数据覆盖。

任务可选 `execution: "sdk" | "pi"`，默认 sdk。Pi 只用于文本、Markdown、JSON 交付；技能不得要求 WebFetch、WebSearch、Calculate，测试、部署和网页构建节点不能选择 Pi。Pi 运行时实际加载本任务 Skill，写入只限本任务声明的产物；失败释放快通道名额后再排 SDK 回退。
