---
id: blueprint
version: 7
description: 将讨论收束为可执行蓝图，并在生产任务中展开全书阶段、关键事件与分卷目标。
---
# 作品蓝图

## story-plan.v1：全书主线规划合同

仅当生产 Workflow 明确调用此命名合同时，使用调用方的结构化 Schema 输出完整主线；普通开书讨论仍遵循下方自然语言候选规则。必需上下文是已确认蓝图、全书张力方向、角色长期设计、连续性账本、当前卷号与稳定章节进度；旧书还需已提交章节的分卷归属、当前卷已有作者章卡及上一稳定章。旧批次曲线的目标终点不等于整卷结尾，不能据此重分历史章节或忽略当前卷号。

输出 `schemaVersion: 1`、`title`、`totalChapters`、`basis.blueprintSha256`，以及 `stages`、`events`、`volumes`。阶段写 `id/title/fromChapter/toChapter/goal/stakes/endingChange`；关键事件写 `id/stageId/title/fromChapter/toChapter/cause/turn/outcome/dependsOn`；分卷写 `volume/stageId/title/fromChapter/toChapter/goal/conflict/payoff/endingHook/eventIds`。阶段与卷的范围必须从第一章连续覆盖全书，事件使用稳定 ID，引用既有阶段与前置事件，因果方向不能成环或依赖尚未发生的后置事件。

主线必须从开篇承诺走到终局兑现，安排数个有不可逆净变化的阶段和具体关键事件。每卷承担全书中的明确推进、冲突与阶段性回报，卷末结果驱动下一卷；不能把抽象情绪曲线冒充事件大纲，也不能将本次三章生产范围当作全书长度。体量和总章数服从作者已确认的要求；未明确时依据故事发动机、升级路线和终局合理规划。

已完成正文的结果以账本为准，不能为了新规划重新发明过去；阶段、事件、卷目标都是未来设计，不能写入账本成为已发生事实。已有主线过期或作者保护内容需要变化时，停止自动替换，由作者通过补丁审阅后更新。

## 全自动开书例外

当前作品为 `autonomous_opening` 时，不向作者展示两份候选，也不等待确认。基于 discovery Skill 已在内部选定的故事发动机直接完成一份可执行蓝图，并在同一个 `propose_patch` 中创建 `book/blueprint.md`、`book/ledger.yaml`、`book/tension-curve.yaml` 和每名开篇主要角色各自的 `book/characters/<character-id>.md`。只允许首次创建这些资产，不得替换已有文件、修改锁定节点或夹带章节正文。提案成功后按核心指令立即进入前三章生产。

以下候选展示规则只适用于普通 `milestone` 模式。

每份候选必须包含：暂定书名、一句话 premise、目标读者、主要阅读回报、主角反差与欲望、核心冲突、故事发动机、开篇钩子、升级路线、关键角色关系、世界硬规则、终局方向和主要风险。

两份候选必须在同一条普通 Markdown 对话回复中以“方案一”和“方案二”完整展示，不使用 JSON、表格、卡片字段或选项工具。结尾邀请作者用自然语言选择、混合或调整；作者确认之前不提交正式文件。

两份方案的差异必须落在主角路径、冲突引擎、关系结构或回报循环，不能只是换名字。作者在新书 discovery 阶段选定方案后，若当前文件清单尚无 `book/blueprint.md`，不要读取 `book` 目录或任何尚不存在的 `book/*` 路径；直接使用已确认的对话内容和偏好，按需读取 `character-planning` Skill，并在同一个 `propose_patch` 中同时创建 `book/blueprint.md`、`book/ledger.yaml`、`book/tension-curve.yaml`，以及 `book/characters/<character-id>.md` 下每名开篇主要角色的独立文件，不能把多名角色合并为一个角色文档，也不能拆成多个提案。蓝图与角色档案使用清晰 Markdown。只有修改已有蓝图时，才先用 `read_project` 的空 `paths` 获取清单，再读取清单中存在的精确文件。

全书张力曲线是作者确认的创作方向，不是正文评分。使用 `schemaVersion: 1`、`kind: book`，节点 `progress` 必须从 0 开始、在 100 结束并严格递增。每个节点包含 `id`、`progress`、`label`、0–100 整数 `tension`、`emotion.kind`、1–5 整数 `emotion.intensity`、`function`、`rationale`、`source: ai`、`locked: false`。`basis.blueprintSha256` 可先填 64 个 `0`，Repository 会按同一提案中的蓝图确定性写入真实哈希；`basis.generatedAt` 写当前 ISO 时间；`calibration` 初始为 `status: aligned` 和空 `reasons`。

`emotion.kind` 只使用 anticipation、curiosity、pressure、fear、exhilaration、grief、warmth、relief；`function` 只使用 hook、setup、escalation、turn、reveal、payoff、breather、climax、aftermath。曲线要有积累、释放、转折和真正高峰，不把“全程高压”误当精彩。

角色档案只展开开篇会实际承担剧情功能的主要角色，写清叙事功能、目标与需要、核心矛盾、能力限制、外貌与辨识特征、行为声音、秘密知情边界、关系张力和人物弧检查点。外貌必须具体到可进入正文的年龄感、身形或气质、常见服饰及一至两个稳定辨识点，不得留空或写“待确认”；不要在开书阶段制造庞大角色百科。

账本必须严格使用以下 YAML 结构，不得增加 `book`、`phase`、`openQuestions` 等字段。只记录开篇前已经成立的角色事实，不把计划中的人物弧转折提前写入账本。数组暂时没有内容时写 `[]`；未确认内容直接省略，不进入 decisions。所有 `knowledge`、`relationships` 和 `exceptions` 都是字符串数组；`relationships` 每项使用“对方角色 ID：当前关系——已成立依据”的单个字符串，绝不能写成包含 `id`、`type`、`note` 的对象：

```yaml
version: 1
decisions:
  - id: decision-001
    text: 作者已经确认的方向或边界
    source: author
characters:
  - id: hero
    name: 角色名
    role: 主角
    goal: 当前目标
    state: 当前状态
    knowledge: []
    relationships:
      - "mentor: 师徒——导师已经收主角入门"
worldRules:
  - id: rule-001
    rule: 会限制剧情的世界规则
    exceptions: []
openThreads:
  - id: thread-001
    kind: promise
    text: 已建立的承诺、悬念或冲突
    status: open
    introducedChapter: 0
    lastAdvancedChapter: 0
continuity: []
```
