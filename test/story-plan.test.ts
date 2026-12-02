import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { parse, stringify } from "yaml";
import { contentHash, decideNovelCommand, NovelPolicyError, type NovelCommand } from "../src/domain/novel-commands";
import { STORY_PLAN_PATH, storyPlanSchema, renderChapterCards, validateChapterCards, type NovelState, type PatchProposal, type StoryPlan } from "../src/domain";
import { acceptedReview, chapterBasis, chapterCardsFixture, openingChanges, planningChanges, storyPlanFixture } from "./novel-test-fixture";

const now = "2026-12-02T00:00:00.000Z";
const code = (expected: string) => (error: unknown) => error instanceof NovelPolicyError && error.code === expected;
function harness(autonomous = false) {
  let state: NovelState | undefined;
  const contents: Record<string, string> = {};
  const execute = (command: NovelCommand) => {
    const before = structuredClone(state); const previous = structuredClone(contents);
    const decision = decideNovelCommand(state, command, { now, contents });
    assert.deepEqual(state, before); assert.deepEqual(contents, previous);
    state = decision.state;
    for (const change of decision.changes) contents[change.path] = change.content;
    return decision;
  };
  execute({ type: "create", novelId: randomUUID(), title: "分层规划", approvalMode: autonomous ? "autonomous_opening" : "milestone" });
  const proposal = (changes: PatchProposal["changes"]) => execute({ type: "prepare_proposal", proposal: { id: randomUUID(), novelId: state!.novelId, intent: "规划调整", summary: "规划调整", changes, approval: "auto", status: "pending", createdAt: now } }).proposal!;
  // Opening assets stay compatible; automatic production permission is set after ordinary author approval.
  if (autonomous) state!.approvalMode = "milestone";
  execute({ type: "approve_proposal", proposal: proposal(openingChanges()) });
  if (autonomous) state!.approvalMode = "autonomous_opening";
  const claim = (from = state!.nextChapter, to = Math.min(from + 2, 4), jobId = "job") => execute({ type: "claim_job", jobId, request: { goal: "write_chapters", scope: { fromChapter: from, toChapter: to } }, interactionMode: autonomous ? "autonomous_opening" : "standard" });
  const story = (plan = storyPlanFixture(state!, 4, [2, 4]), jobId = "job") => execute({ type: "commit_story_plan", jobId, plan, basis: chapterBasis(state!) });
  const plan = (to = state!.productionAuthorization!.scope.toChapter!, jobId = "job") => execute({ type: "commit_plan", jobId, changes: planningChanges(to, state!, storyPlanSchema.parse(parse(contents[STORY_PLAN_PATH]!))), basis: chapterBasis(state!) });
  const chapter = (jobId = "job") => execute({ type: "commit_chapter", input: { jobId, chapter: state!.nextChapter, text: "主角发现证据。", review: acceptedReview(), basis: chapterBasis(state!) } });
  return { execute, proposal, claim, story, plan, chapter, contents, get state() { return state!; } };
}

test("story schema validates continuous stages, causal events, volume references and chapter coverage", () => {
  const plan = storyPlanFixture(undefined, 4, [2, 4]);
  assert.equal(storyPlanSchema.safeParse(plan).success, true);
  const invalid: Array<(plan: StoryPlan) => void> = [
    (p) => { p.totalChapters = 5; },
    (p) => { p.stages[1]!.fromChapter = 2; },
    (p) => { p.stages[1]!.id = p.stages[0]!.id; },
    (p) => { p.events[1]!.id = p.events[0]!.id; },
    (p) => { p.events[1]!.stageId = "missing"; },
    (p) => { p.events[1]!.fromChapter = 1; },
    (p) => { p.events[0]!.dependsOn = [p.events[1]!.id]; },
    (p) => { p.events[1]!.dependsOn = ["missing"]; },
    (p) => { p.events[1]!.dependsOn = [p.events[1]!.id]; },
    (p) => { p.volumes[1]!.volume = 1; },
    (p) => { p.volumes[1]!.fromChapter = 4; },
    (p) => { p.volumes[1]!.eventIds = [p.events[0]!.id]; },
    (p) => { p.events[0]!.toChapter = 1; },
    (p) => { p.events.push({ ...p.events[1]!, id: "unused" }); },
  ];
  for (const mutate of invalid) { const candidate = structuredClone(plan); mutate(candidate); assert.equal(storyPlanSchema.safeParse(candidate).success, false, mutate.toString()); }
});

test("chapter cards carry verifiable stage, event and story version links without preview prose", () => {
  const plan = storyPlanFixture(undefined, 4, [2, 4]); const hash = "a".repeat(64);
  const cards = chapterCardsFixture(1, 4, plan);
  const markdown = renderChapterCards(cards, hash);
  assert.deepEqual(validateChapterCards(markdown, plan, hash, 1, 4), cards);
  for (const changed of [markdown.replaceAll(hash, "b".repeat(64)), markdown.replace(/<!-- ani-chapter-card[\s\S]*?-->/, ""), markdown + renderChapterCards([cards[0]!], hash), markdown.replace("stageId: stage-1", "stageId: stage-2"), markdown.replace("- goal: 查清线索", "- goal: ")]) assert.throws(() => validateChapterCards(changed, plan, hash, 1, 4));
  assert.throws(() => validateChapterCards(renderChapterCards([{ ...cards[0]!, eventIds: ["event-2"] }], hash), plan, hash, 1, 1));
});

test("story commit belongs to the active writer, captures basis and truncates standard scope at the volume end", () => {
  const h = harness(); h.claim();
  assert.throws(() => h.story(storyPlanFixture(h.state, 4, [2, 4]), "other"), code("ACTIVE_JOB_CHANGED"));
  assert.throws(() => h.execute({ type: "commit_story_plan", jobId: "job", plan: storyPlanFixture(), basis: chapterBasis(h.state) }), code("FILE_STALE"));
  h.story();
  assert.equal(h.state.productionAuthorization?.scope.toChapter, 2);
  assert.throws(() => h.story(), code("FILE_EXISTS"));
  h.execute({ type: "finish_job", jobId: "job", outcome: "canceled" });
  h.claim();
  assert.equal(h.state.productionAuthorization?.scope.toChapter, 2, "existing story also truncates activation scope");
  const replacement = h.proposal([{ operation: "replace", path: STORY_PLAN_PATH, baseSha256: h.state.files[STORY_PLAN_PATH]!.sha256, content: h.contents[STORY_PLAN_PATH]! }]);
  assert.equal(replacement.approval, "author");
  assert.throws(() => h.execute({ type: "apply_proposal", proposal: replacement }), code("AUTHOR_APPROVAL_REQUIRED"));
});

test("linked planning, author confirmation, atomic volume advance and final chapter share one production grant", () => {
  const h = harness(); h.claim(); h.story(); h.plan();
  assert.throws(() => h.chapter(), code("PLAN_CONFIRMATION_REQUIRED"));
  h.execute({ type: "confirm_plan", jobId: "job" });
  assert.equal(h.state.productionAuthorization?.confirmedPlan?.storyPlanSha256, h.state.files[STORY_PLAN_PATH]!.sha256);
  h.chapter(); h.chapter();
  assert.equal(h.state.currentVolume, 2); assert.equal(h.state.nextChapter, 3);
  assert.equal(h.state.productionAuthorization?.confirmedPlan, undefined);
  assert.ok(h.state.files["workspace/analysis/volume-001-tension-actual.yaml"]);
  assert.throws(() => h.chapter(), code("CHAPTER_SEQUENCE"));
  h.execute({ type: "finish_job", jobId: "job", outcome: "completed" }); h.claim(3, 4, "second"); h.plan(4, "second");
  h.execute({ type: "confirm_plan", jobId: "second" }); h.chapter("second"); h.chapter("second");
  assert.equal(h.state.phase, "completed"); assert.equal(h.state.nextChapter, 5);
  assert.ok(h.state.files["workspace/analysis/volume-002-tension-actual.yaml"]);
});

test("automatic opening keeps three-chapter permission across volume boundaries and rejects a shorter story", () => {
  const h = harness(true); h.claim(1, 3);
  assert.throws(() => h.story(storyPlanFixture(h.state, 2)), code("AUTONOMOUS_STORY_TOO_SHORT"));
  h.story(); assert.equal(h.state.productionAuthorization?.scope.toChapter, 3);
  h.plan(2); h.chapter(); h.chapter(); h.plan(3); h.chapter();
  assert.equal(h.state.nextChapter, 4); assert.equal(h.state.currentVolume, 2); assert.equal(h.state.phase, "writing");
  const short = harness(); short.claim(1, 2); short.story(storyPlanFixture(short.state, 2)); short.execute({ type: "finish_job", jobId: "job", outcome: "canceled" });
  short.state.approvalMode = "autonomous_opening";
  assert.throws(() => short.execute({ type: "claim_job", jobId: "auto", request: { goal: "write_chapters", scope: { fromChapter: 1, toChapter: 3 } }, interactionMode: "autonomous_opening" }), code("AUTONOMOUS_STORY_TOO_SHORT"));
});

test("author changes invalidate consent and past volume or event assignments cannot be rewritten", () => {
  const h = harness(); h.claim(); h.story(); h.plan(); h.execute({ type: "confirm_plan", jobId: "job" }); h.chapter();
  const before = storyPlanSchema.parse(parse(h.contents[STORY_PLAN_PATH]!));
  const changed = structuredClone(before); changed.volumes[1]!.goal = "作者的新目标";
  h.execute({ type: "author_edit", path: STORY_PLAN_PATH, content: stringify(changed), expectedSha256: h.state.files[STORY_PLAN_PATH]!.sha256 });
  assert.equal(h.state.productionAuthorization?.confirmedPlan, undefined);
  assert.throws(() => h.chapter(), code("PLAN_CONFIRMATION_REQUIRED"));
  assert.throws(() => h.execute({ type: "confirm_plan", jobId: "job" }), code("PRODUCTION_PLAN_STALE"));
  const moved = storyPlanFixture(h.state, 4, [1, 4]);
  assert.throws(() => h.execute({ type: "author_edit", path: STORY_PLAN_PATH, content: stringify(moved), expectedSha256: h.state.files[STORY_PLAN_PATH]!.sha256 }), code("STORY_PLAN_HISTORY"));
  const missing = structuredClone(changed); missing.events[0]!.id = "replacement"; missing.events[1]!.dependsOn = ["replacement"]; missing.volumes[0]!.eventIds = ["replacement"];
  assert.throws(() => h.proposal([{ operation: "replace", path: STORY_PLAN_PATH, baseSha256: h.state.files[STORY_PLAN_PATH]!.sha256, content: stringify(missing) }]), code("STORY_PLAN_HISTORY"));
  assert.equal(h.state.nextChapter, 2); assert.equal(h.contents["chapters/chapter-001.md"], "主角发现证据。");
});

test("legacy cards and author-protected planning cannot be silently upgraded or appended", () => {
  const h = harness(); h.claim(); h.story();
  const changes = planningChanges(2, h.state, storyPlanFixture(h.state, 4, [2, 4]));
  changes[0]!.content = changes[0]!.content.replace(/<!-- ani-chapter-card[\s\S]*?-->/g, "");
  assert.throws(() => h.execute({ type: "commit_plan", jobId: "job", changes, basis: chapterBasis(h.state) }), code("CHAPTER_CARDS_INVALID"));
  h.plan();
  const path = "volumes/volume-001.md";
  h.execute({ type: "author_edit", path, content: h.contents[path]! + "\n作者补充\n", expectedSha256: h.state.files[path]!.sha256 });
  assert.throws(() => h.execute({ type: "commit_plan", jobId: "job", changes: [{ operation: "replace", path, baseSha256: h.state.files[path]!.sha256, content: h.contents[path]! + "\nAI追加\n" }], basis: chapterBasis(h.state) }), code("AUTHOR_APPROVAL_REQUIRED"));
  assert.equal(contentHash(h.contents[path]!), h.state.files[path]!.sha256);
});

test("adding a story to a legacy book preserves authored cards and stable prose, and untracked plans remain protected", () => {
  const h = harness(); h.claim(); h.story(); h.plan(); h.execute({ type: "confirm_plan", jobId: "job" }); h.chapter(); h.execute({ type: "finish_job", jobId: "job", outcome: "completed" });
  const path = "volumes/volume-001.md";
  h.execute({ type: "author_edit", path, content: h.contents[path]!.replace(/<!-- ani-chapter-card[\s\S]*?-->/g, ""), expectedSha256: h.state.files[path]!.sha256 });
  delete h.state.files[STORY_PLAN_PATH]; delete h.contents[STORY_PLAN_PATH];
  const before = structuredClone(h.contents);
  h.claim(2, 3, "legacy"); h.story(storyPlanFixture(h.state, 4, [2, 4]), "legacy");
  for (const [file, content] of Object.entries(before)) assert.equal(h.contents[file], content, file);
  assert.equal(h.state.nextChapter, 2); assert.equal(h.state.productionAuthorization?.scope.toChapter, 2);
  assert.throws(() => h.execute({ type: "confirm_plan", jobId: "legacy" }), code("PRODUCTION_PLAN_STALE"));
  const other = harness(); other.claim(); other.contents[STORY_PLAN_PATH] = "作者已有主线文件";
  assert.throws(() => other.story(), code("FILE_EXISTS"));
  assert.equal(other.contents[STORY_PLAN_PATH], "作者已有主线文件");
});

test("one author-approved patch relinks future cards and curve after a story change, then production resumes", () => {
  const h = harness(); h.claim(); h.story(); h.plan();
  const planPath = "volumes/volume-001.md"; const curvePath = "volumes/volume-001-tension.yaml";
  const authoredCurve = parse(h.contents[curvePath]!);
  authoredCurve.points[0].tension += 1;
  h.execute({ type: "author_edit", path: curvePath, content: stringify(authoredCurve), expectedSha256: h.state.files[curvePath]!.sha256 });
  h.execute({ type: "author_edit", path: planPath, content: h.contents[planPath]!, expectedSha256: h.state.files[planPath]!.sha256 });
  h.execute({ type: "confirm_plan", jobId: "job" }); h.chapter();
  const stableChapter = h.contents["chapters/chapter-001.md"]!;
  const oldStory = storyPlanSchema.parse(parse(h.contents[STORY_PLAN_PATH]!)); const oldStoryHash = h.state.files[STORY_PLAN_PATH]!.sha256;
  const pastCards = h.contents[planPath]!.slice(0, h.contents[planPath]!.indexOf("## 第 2 章"));
  const lockedPoint = parse(h.contents[curvePath]!).points[0];
  assert.equal(lockedPoint.locked, true);
  assert.equal(h.state.files[planPath]!.protected, true); assert.equal(h.state.files[curvePath]!.protected, true);

  const revised = structuredClone(oldStory);
  revised.events.splice(1, 0, { id: "future-turn", stageId: "stage-1", title: "新的未来转折", fromChapter: 2, toChapter: 2, cause: "第一章发现的证据引来追兵", turn: "主角必须公开证据才能保住同伴", outcome: "证据公开并进入下一卷的新冲突", dependsOn: ["event-1"] });
  revised.volumes[0]!.eventIds.push("future-turn");
  h.execute({ type: "author_edit", path: STORY_PLAN_PATH, content: stringify(revised), expectedSha256: oldStoryHash });
  assert.equal(h.state.productionAuthorization?.confirmedPlan, undefined);
  assert.throws(() => h.execute({ type: "confirm_plan", jobId: "job" }), code("PRODUCTION_PLAN_STALE"));
  assert.throws(() => h.chapter(), code("PLAN_CONFIRMATION_REQUIRED"));

  const storyHash = h.state.files[STORY_PLAN_PATH]!.sha256;
  const futureCards = chapterCardsFixture(2, 2, revised); futureCards[0]!.turn = "按作者批准的未来事件公开证据";
  const markdown = pastCards + renderChapterCards(futureCards, storyHash);
  const curve = parse(h.contents[curvePath]!);
  curve.basis.storyPlanSha256 = storyHash; curve.basis.volumePlanSha256 = contentHash(markdown);
  curve.points[1].rationale = "承接作者新增的未来转折";
  const proposal = h.proposal([
    { operation: "replace", path: planPath, baseSha256: h.state.files[planPath]!.sha256, content: markdown },
    { operation: "replace", path: curvePath, baseSha256: h.state.files[curvePath]!.sha256, content: stringify(curve) },
  ]);
  assert.equal(proposal.approval, "author");
  assert.throws(() => h.execute({ type: "apply_proposal", proposal }), code("AUTHOR_APPROVAL_REQUIRED"));
  h.execute({ type: "approve_proposal", proposal });
  assert.ok(h.contents[planPath]!.startsWith(pastCards));
  assert.deepEqual(validateChapterCards(h.contents[planPath]!, oldStory, oldStoryHash, 1, 1), chapterCardsFixture(1, 1, oldStory));
  assert.deepEqual(validateChapterCards(h.contents[planPath]!, revised, storyHash, 2, 2), futureCards);
  assert.deepEqual(parse(h.contents[curvePath]!).points[0], lockedPoint);
  h.execute({ type: "confirm_plan", jobId: "job" }); h.chapter();
  assert.equal(h.state.nextChapter, 3); assert.equal(h.state.currentVolume, 2);
  assert.equal(h.contents["chapters/chapter-001.md"], stableChapter);
  assert.ok(h.state.files["chapters/chapter-002.md"]);
});
