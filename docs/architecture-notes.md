# SunOS 架构笔记

SunOS 是一个本地优先的个人操作系统。一个 Fastify 服务端（`apps/server`，Postgres schema `app`）加一个 Next.js 网页端（`apps/web`），桌面端用 Tauri 打开本地网页。所有数据存在本机数据库，模型调用走用户自己配置的提供方。

## 主要流程

| 流程 | 入口 | 说明 |
|---|---|---|
| 探图 | `apps/server/src/maps/`、`routes/maps.ts`；网页 `app/maps`、`features/maps` | 把一个需求画成地图。地图类型有五种：人生规划 life、探索 knowledge、思维导图 mind、投资分析 invest。探索地图的生成见下节 |
| 斥候 | `workflows/scouts.ts`、`routes/scouts.ts` | 挂在地图上的工作流，定期联网研究，把发现写回地图 |
| 流程 | `workflows/engine.ts`、`nodes.ts`、`templates.ts` | 进程内 DAG 引擎：分批执行、条件分支、重试、取消、逐步记录、从中断处继续（`resume`），用 croner 做定时 |
| 对话 | `chat/agent.ts`、`routes/chat.ts` | 结构化输出 `{reply, lookups, proposals}`；查询结果回填后再答；提案要用户确认才执行 |
| 健康 | `routes/health.ts`、`health/` | 饮食、运动、睡眠、指标导入（Apple 健康、CSV），目标与报告 |
| 投资分析 | `domains/invest/` | 确定性量化库、数据源链、事实表与溯源检查、多角色分析、九个工作流模板 |
| 待办、日记、收件箱 | `routes/tasks.ts` 等 | 其他功能写入的落点 |

## 「探图」在代码里是什么

探索地图（kind = knowledge）的生成在 `maps/atlas.ts`：

1. `startAtlas` 先建一张占位地图，然后在后台跑 `buildAtlas`。
2. **全景**：一次结构化调用（可联网，`web: { maxTurns }`），产出领域总览、历史、分支、人物、误解、相邻领域、术语、前沿问题。非学习类需求还有 intent（learn / decide / plan / solve）以及对应的方案、评估维度、步骤、费用、风险、FAQ、必须求助专业人士的信号、来源。开启孙学模式时多一个 `sunLens` 段。
3. **分支深挖**：`finishAtlas` 用 3 个并发 worker，对每个分支调用一次，产出 8–14 个知识点（可带一层子知识点）、一个实践项目和分支内的先修关系。
4. **学习路径**：只对 learn 类需求生成，同时补充跨分支的先修关系。
5. 中断后可以用 `resumeAtlas` 接着做。单个知识点可以用 `lessonLayer` 分三层讲解（入门、深入、专家）。`expandNodeDraft` 可以按需把任何节点再展开一层。

## 提示词、技能、工具、工作流、主题在哪里

- **提示词**：散落在各功能模块里，例如 `maps/atlas.ts`、`maps/ai.ts`、`chat/agent.ts`、`workflows/composer.ts`、`domains/invest/analysis/roles.ts`。孙学思维由 `thinking/sunxue.ts` 在 `AiService.generate` 里按功能统一注入。
- **技能**：应用里的「技能」是可复用的分析角色或提示模块，例如投资分析的 16 个角色。仓库根目录的 `skills/`（34 个文件夹）是上一代实现留下的技能定义，当前服务端没有加载它们。
- **工具**：工作流节点类型（`workflows/nodes.ts` 共 16 个，加上投资领域包的 8 个），以及投资领域包内的确定性函数。
- **领域包**：`domains/index.ts` 注册各个地图类型及其节点类型；`domains/registry.ts` 汇总各包贡献的工作流节点和模板。
- **主题**：`apps/web/app/globals.css` 中的 CSS 变量（`:root` 和 `[data-theme='dark']`），由 `components/shell/shell.tsx` 的 `useTheme` 切换并存进 `localStorage('sunos.theme')`。

## 模型调用

所有调用都经过 `ai/index.ts` 的 `AiService.generate`：

- 按功能解析模型（`settings.models.features[feature]`，否则用默认模型）；不可用时直接报错，不会悄悄换模型。
- 注入思维模式。
- 调用提供方（Ollama、OpenAI 兼容、Anthropic API、Claude Code CLI）。
- 在 `ai_calls` 表里记录用量。

结构化输出用 JSON Schema。Claude CLI 用 `--json-schema`，Anthropic API 用 `output_config.format`。联网研究只有 Claude CLI 和 Anthropic API 支持。

## 清单（2026-10-23）

| 类别 | 数量 | 内容 |
|---|---|---|
| 地图类型（领域包） | 4 | 人生规划、探索、思维导图、投资分析 |
| 探索需求类型 | 4 | learn、decide、plan、solve |
| 全景信息板块 | 12 + 11 | 学习类：概览、为什么学、历史、分支、人物、误解、相邻领域、术语、前沿、入门问题等；需求类：方案、评估维度、步骤、费用、风险、资源、FAQ、红线、来源等 |
| 工作流节点 | 24 | trigger、llm、research、foreach、data、http、rss、condition、text、code、inbox、journal、tasks、map_nodes、map_update、webhook，以及 8 个投资节点 |
| 工作流模板 | 17 | 8 个通用模板、9 个投资模板 |
| 斥候模板 | 8 | 前沿追踪、深挖分支、资源、答疑、争议、孙学透视、方案比较、进展复盘 |
| 投资分析角色 | 16 | 技术、基本面、估值、期权、宏观、风险、孙学视角、看多、看空、风险审查、事前验尸、组合体检、比较、财报前瞻、策略、压力、问答 |
| 主题 | 2 | 浅色、深色 |
| 评测 | 1 套 | 投资分析 61 个场景；探索地图尚无评测（本轮新增） |

## 本轮工作的理解

需求里说的「信息版块与分支」对应全景的板块和分支类型；「领域」对应探索地图里不同类型需求所需的板块和工具组合。现在只有一套通用板块，按 intent 分四种。本轮做法：

- 新增探索领域包：每个包是一组数据，包括识别关键词、额外板块、分支要覆盖的方面、可用工具、评测场景。生成时先判断领域，再把领域的板块并入全景 schema。
- 把分支深挖改成递归加深，并设置停止规则：预算、重复检测、新信息递减。
