import assert from "node:assert/strict";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parse, stringify } from "yaml";
import { STORY_PLAN_PATH, executionEnvelopeSchema, storyPlanSchema, validateChapterCards, volumeForChapter, type NovelState } from "../src/domain";
import { NovelRepository, sha256 } from "../src/infrastructure/novel-repository";
import { bindSkillCatalog } from "../src/mastra/skill-loader";
import { createNovelProductionWorkflow, productionWorkflowInputSchema } from "../src/mastra/workflows/novel-production-workflow";
import { acceptedReview, chapterCardsFixture, openingChanges, storyPlanFixture } from "./novel-test-fixture";

test("one production Workflow follows the whole-book plan through consent, events and volume boundaries", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "ani-long-form-production-"));
  t.after(async () => {
    assert.ok(path.resolve(root).startsWith(path.resolve(tmpdir()) + path.sep));
    await rm(root, { recursive: true, force: true });
  });
  const novels = new NovelRepository(root);
  const skillVersions = Object.fromEntries(["blueprint", "volume-planning", "chapter-writing", "critique", "character-planning", "project-review"].map((id) => [id, `${id}-frozen-v1`]));
  const skillBindings = { version: 1 as const, skills: Object.entries(skillVersions).map(([skillId, version]) => ({ skillId, version, enabled: true, agents: [], tasks: [] })) };
  bindSkillCatalog({ version: async (id: string, version: string) => {
    assert.equal(version, skillVersions[id]);
    return { files: [{ path: "SKILL.md", kind: "text", content: "按冻结规划合同生产。" }] };
  } } as any);
  const writers: Array<{ novelId: string; chapter: number; prompt: string }> = [];
  const critics: Array<{ novelId: string; chapter: number; prompt: string }> = [];
  const storyPrompts: string[] = [];
  let storyCalls = 0; let cardCalls = 0;
  let holdStory: (() => Promise<void>) | undefined;
  let rejectedChapter: number | undefined;
  function fourChapterPlan(state: NovelState) {
    const plan = storyPlanFixture(state, 4, [2, 4]);
    plan.events = Array.from({ length: 4 }, (_, index) => ({ id: `event-${index + 1}`, stageId: `stage-${index < 2 ? 1 : 2}`, title: `事件${index + 1}`, fromChapter: index + 1, toChapter: index + 1, cause: `前一结果迫使行动${index + 1}`, turn: `第${index + 1}个不可逆转折`, outcome: `第${index + 1}个新结果`, dependsOn: index ? [`event-${index}`] : [] }));
    plan.volumes.forEach((volume) => { volume.eventIds = plan.events.filter((event) => event.stageId === volume.stageId).map((event) => event.id); });
    return storyPlanSchema.parse(plan);
  }
  const workflow = createNovelProductionWorkflow({
    novels, models: { runtimeSelection: async () => ({ parameters: {} }) } as any,
    novelAgent: { generate: async (prompt, options) => {
      const novelId = options.requestContext.get("execution").novelId;
      const state = await novels.get(novelId);
      if (options.requestContext.get("planningKind") === "story-plan") {
        storyCalls += 1;
        storyPrompts.push(prompt);
        await holdStory?.();
        return { object: fourChapterPlan(state) };
      }
      if (options.requestContext.get("planningKind") === "chapter-cards") {
        cardCalls += 1;
        const story = storyPlanSchema.parse(parse((await novels.readProjectFile(novelId, STORY_PLAN_PATH)).content));
        const volume = volumeForChapter(story, state.nextChapter)!;
        const to = Math.min(state.productionAuthorization!.scope.toChapter!, volume.toChapter, story.totalChapters);
        const chapters = chapterCardsFixture(state.nextChapter, to, story);
        return { object: { chapters, curve: { title: volume.title, points: chapters.map(({ chapter }) => ({ id: `c${chapter}`, chapter, label: `第${chapter}章`, tension: 40 + chapter, emotion: { kind: "pressure", intensity: 3 }, function: "escalation", rationale: "事件推动局势变化", source: "ai", locked: false })) } } };
      }
      writers.push({ novelId, chapter: state.nextChapter, prompt });
      return { text: `# 第${state.nextChapter}章\n\n主角发现证据，作出第${state.nextChapter}次新的选择并承担后果。` };
    } },
    novelCritic: { generate: async (prompt, options) => {
      const novelId = options.requestContext.get("execution").novelId;
      const state = await novels.get(novelId);
      critics.push({ novelId, chapter: state.nextChapter, prompt });
      return { object: acceptedReview({ verdict: state.nextChapter === rejectedChapter ? "repair" : "accepted" }) };
    } },
  });
  const step = workflow.steps["run-production"]!;
  async function open(title: string, automatic = false) {
    const novel = await novels.create(title, automatic ? "autonomous_opening" : "milestone");
    const changes = openingChanges();
    if (automatic) changes.push({ operation: "create", path: "book/characters/hero.md", content: "# 主角\n\n- 外貌与辨识特征：年轻瘦削，左眉旧伤，常穿深灰短衣。\n- 叙事功能：主动调查异变并承担选择代价。\n- 外在目标：找回失踪的同伴。\n- 内在需要：重新学会信任。\n- 核心矛盾：习惯独自行动，却需要他人的帮助。\n" });
    const proposal = await novels.prepareProposal(novel.novelId, { intent: "开书", summary: "开书资产", changes });
    if (automatic) await novels.applyProposal(proposal); else await novels.approveProposal(proposal);
    return novel.novelId;
  }
  async function start(novelId: string, jobId: string, automatic = false, brief?: string) {
    const before = await novels.get(novelId);
    const request = { goal: "write_chapters" as const, scope: { fromChapter: before.nextChapter, toChapter: automatic ? 3 : before.nextChapter + 2 }, brief };
    const interactionMode = automatic ? "autonomous_opening" : "standard";
    const state = await novels.claimProductionJob(novelId, jobId, request, interactionMode);
    const baseStateHash = novels.stateHash(state);
    const execution = executionEnvelopeSchema.parse({ schemaVersion: 1, runId: jobId, traceId: jobId, novelId, taskType: "write_chapters", stage: "planning", novelStateHash: baseStateHash, preferenceVersion: 0, skillVersions, skillBindings, allowedTools: [], requiresApproval: !automatic, contextBudget: 32_000 });
    return productionWorkflowInputSchema.parse({ ...request, scope: state.productionAuthorization!.scope, novelId, jobId, baseStateHash, execution, interactionMode, storyPlanningVersion: 1 });
  }
  const execute = (inputData: ReturnType<typeof productionWorkflowInputSchema.parse>, resume = false, signal = new AbortController().signal) => step.execute({ inputData, runId: inputData.jobId, abortSignal: signal, ...(resume ? { resumeData: { action: "continue" } } : {}), suspend: async (payload: unknown) => ({ suspended: payload }) } as any);

  await t.test("initial mainline and cards share one confirmation; a later batch starts the next volume", async () => {
    const novelId = await open("完整四章故事");
    const brief = "全书计划4章，两卷各2章，终局解决异变。";
    const input = await start(novelId, "volume-one", false, brief);
    const paused = await execute(input) as any;
    assert.match(paused.suspended.summary, /全书主线.*卷目标.*章节卡/);
    assert.equal(writers.filter((item) => item.novelId === novelId).length, 0);
    let state = await novels.get(novelId);
    assert.equal(state.productionAuthorization!.scope.toChapter, 2);
    const story = await novels.readProjectFile(novelId, STORY_PLAN_PATH);
    const plan = storyPlanSchema.parse(parse(story.content));
    const cards = await novels.readProjectFile(novelId, "volumes/volume-001.md");
    assert.deepEqual(validateChapterCards(cards.content, plan, story.sha256, 1, 2).map((card) => card.eventIds), [["event-1"], ["event-2"]]);
    assert.equal(storyCalls, 1);
    assert.ok(storyPrompts[0]!.includes(brief));
    assert.match(storyPrompts[0]!, /本次要求不能改变已成立历史/);
    await novels.confirmProductionPlan(novelId, input.jobId);
    await execute(productionWorkflowInputSchema.parse(JSON.parse(JSON.stringify(input))), true);
    state = await novels.get(novelId);
    assert.equal(state.nextChapter, 3);
    assert.equal(state.currentVolume, 2);
    for (const item of [...writers, ...critics].filter((item) => item.novelId === novelId)) {
      const current = item.prompt.split("## 全书主线中的当前位置")[1]!.split("## 尚未到达的未来节点")[0]!;
      const position = parse(current.slice(current.indexOf("\n") + 1));
      assert.deepEqual(position.events.map((event: { id: string }) => event.id), [`event-${item.chapter}`]);
      assert.match(item.prompt, /禁止提前兑现或写入账本/);
      assert.match(item.prompt, /不得改变全书阶段、关键事件和分卷的章节范围/);
    }
    assert.equal((await novels.readLedger(novelId)).continuity.length, 2);
    const second = await start(novelId, "volume-two");
    assert.equal(second.scope.toChapter, 4);
    await execute(second);
    await novels.confirmProductionPlan(novelId, second.jobId);
    await execute(second, true);
    state = await novels.get(novelId);
    assert.equal(state.phase, "completed");
    assert.equal(state.nextChapter, 5);
    assert.equal(state.files["chapters/chapter-005.md"], undefined);
    assert.equal(storyCalls, 1);
  });

  await t.test("autonomous opening crosses a volume boundary within its original three chapters", async () => {
    const novelId = await open("自动跨卷", true);
    await execute(await start(novelId, "automatic", true));
    const state = await novels.get(novelId);
    assert.equal(state.nextChapter, 4);
    assert.equal(state.currentVolume, 2);
    assert.equal(state.approvalMode, "milestone");
    assert.ok(state.files["volumes/volume-002.md"]);
    assert.equal(state.files["chapters/chapter-004.md"], undefined);
  });

  await t.test("changed blueprints and author-owned unlinked cards stop without replacement", async () => {
    const novelId = await open("作者主线保护");
    const input = await start(novelId, "author-owned");
    await execute(input);
    const story = await novels.readProjectFile(novelId, STORY_PLAN_PATH);
    const blueprint = await novels.readProjectFile(novelId, "book/blueprint.md");
    await novels.saveAuthorFile(novelId, blueprint.path, blueprint.content + "\n作者修改终局。", blueprint.sha256);
    await assert.rejects(execute(input, true), /蓝图依据已经变化/);
    assert.equal((await novels.readProjectFile(novelId, STORY_PLAN_PATH)).sha256, story.sha256);
    assert.equal((await novels.get(novelId)).nextChapter, 1);

    const otherId = await open("旧卡保护");
    const other = await start(otherId, "unlinked");
    await execute(other);
    const file = await novels.readProjectFile(otherId, "volumes/volume-001.md");
    const authored = file.content.replace(/<!-- ani-chapter-card[\s\S]*?-->/g, "作者保留的章节意图。");
    await novels.saveAuthorFile(otherId, file.path, authored, file.sha256);
    await assert.rejects(execute(other, true), /主线关联|作者批准/);
    assert.equal((await novels.readProjectFile(otherId, file.path)).content, authored);
  });

  await t.test("a failed second chapter retains only the first accepted chapter", async () => {
    const novelId = await open("稳定进度保留");
    const input = await start(novelId, "quality-failure");
    await execute(input);
    await novels.confirmProductionPlan(novelId, input.jobId);
    rejectedChapter = 2;
    await assert.rejects(execute(input, true), /仍未通过独立验收/);
    rejectedChapter = undefined;
    const state = await novels.get(novelId);
    assert.equal(state.nextChapter, 2);
    assert.ok(state.files["chapters/chapter-001.md"]);
    assert.equal(state.files["chapters/chapter-002.md"], undefined);
    assert.equal(state.productionAuthorization!.revoked, true);
  });

  await t.test("legacy mainline generation receives historical volume ownership and author cards without treating batch ends as volume ends", async () => {
    const novelId = await open("旧书主线输入");
    const first = await start(novelId, "legacy-setup");
    await execute(first);
    await novels.confirmProductionPlan(novelId, first.jobId);
    rejectedChapter = 2;
    await assert.rejects(execute(first, true), /仍未通过独立验收/);
    rejectedChapter = undefined;
    await novels.finishProductionJob(novelId, first.jobId, "canceled");
    const state = await novels.get(novelId);
    const planPath = "volumes/volume-001.md";
    const curvePath = "volumes/volume-001-tension.yaml";
    const file = await novels.readProjectFile(novelId, planPath);
    const authored = file.content.replace(/<!-- ani-chapter-card[\s\S]*?-->/g, "作者旧卡：只保留已经认可的调查安排。");
    const curve = parse((await novels.readProjectFile(novelId, curvePath)).content);
    delete curve.basis.storyPlanSha256;
    curve.basis.volumePlanSha256 = sha256(authored);
    const curveContent = stringify(curve, { lineWidth: 0 });
    // This isolated fixture represents an older installation with stable prose but no whole-book plan.
    delete state.files[STORY_PLAN_PATH];
    state.files[planPath] = { ...state.files[planPath]!, sha256: sha256(authored), source: "author", protected: true };
    state.files[curvePath] = { ...state.files[curvePath]!, sha256: sha256(curveContent) };
    const directory = path.join(root, novelId);
    await unlink(path.join(directory, STORY_PLAN_PATH));
    await writeFile(path.join(directory, planPath), authored, "utf8");
    await writeFile(path.join(directory, curvePath), curveContent, "utf8");
    await writeFile(path.join(directory, "novel-state.yaml"), stringify(state, { lineWidth: 0 }), "utf8");
    const input = await start(novelId, "legacy-mainline");
    await assert.rejects(execute(input), /已有卷计划|主线关联/);
    const prompt = storyPrompts.at(-1)!;
    assert.match(prompt, /currentVolume=1.*nextChapter=2/);
    assert.match(prompt, /stableChapterRange:\n\s+from: 1\n\s+to: 1/);
    assert.match(prompt, /existingTargetRange:\n\s+from: 1\n\s+to: 2/);
    assert.match(prompt, /终点不是整卷结尾承诺/);
    assert.match(prompt, /作者旧卡：只保留已经认可的调查安排/);
    assert.match(prompt, /上一章稳定正文/);
    assert.equal((await novels.readProjectFile(novelId, planPath)).content, authored);
    assert.equal((await novels.get(novelId)).nextChapter, 2);
  });

  await t.test("a canceled whole-book generation cannot publish its late plan", async () => {
    const novelId = await open("取消主线生成");
    const input = await start(novelId, "canceled-story");
    let entered!: () => void; let release!: () => void;
    const enteredPromise = new Promise<void>((resolve) => { entered = resolve; });
    const released = new Promise<void>((resolve) => { release = resolve; });
    holdStory = async () => { entered(); await released; };
    const controller = new AbortController();
    const running = execute(input, false, controller.signal);
    const failed = assert.rejects(running, (error: Error) => error.name === "AbortError");
    await enteredPromise;
    await novels.finishProductionJob(novelId, input.jobId, "canceled");
    controller.abort(); release();
    await failed;
    holdStory = undefined;
    const state = await novels.get(novelId);
    assert.equal(state.files[STORY_PLAN_PATH], undefined);
    assert.equal(state.nextChapter, 1);
  });
  assert.ok(cardCalls >= 4);
});
