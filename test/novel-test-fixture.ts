import { stringify } from "yaml";
import { eventsForChapter, renderChapterCards, STORY_PLAN_PATH, volumeForChapter, type ChapterCard, type CriticResult, type NovelState, type PatchProposal, type StoryPlan } from "../src/domain";
import { NovelRepository } from "../src/infrastructure/novel-repository";

const zeroHash = "0".repeat(64);
const generatedAt = "2026-08-25T00:00:00.000Z";
const emotion = { kind: "pressure", intensity: 3 };
export const emptyLedger = "version: 1\ndecisions: []\ncharacters: []\nworldRules: []\nopenThreads: []\ncontinuity: []\n";
export const openingChanges = (): PatchProposal["changes"] => [
  { operation: "create", path: "book/blueprint.md", content: "# 蓝图\n主角必须查清城中的异变。\n" },
  { operation: "create", path: "book/ledger.yaml", content: emptyLedger },
  { operation: "create", path: "book/tension-curve.yaml", content: stringify({ schemaVersion: 1, kind: "book", title: "全书张力", basis: { blueprintSha256: zeroHash, generatedAt }, calibration: { status: "aligned", reasons: [] }, points: [
    { id: "opening", progress: 0, label: "开篇", tension: 30, emotion, function: "hook", rationale: "建立问题", source: "ai", locked: false },
    { id: "ending", progress: 100, label: "终局", tension: 92, emotion, function: "climax", rationale: "完成兑现", source: "ai", locked: false },
  ] }) },
];

export function storyPlanFixture(state?: NovelState, totalChapters = 30, volumeEnds = [totalChapters]): StoryPlan {
  const ranges = volumeEnds.map((toChapter, index) => ({ fromChapter: index ? volumeEnds[index - 1]! + 1 : 1, toChapter }));
  return {
    schemaVersion: 1, title: "调查异变的全书主线", totalChapters, basis: { blueprintSha256: state?.files["book/blueprint.md"]?.sha256 ?? zeroHash },
    stages: ranges.map((range, index) => ({ id: `stage-${index + 1}`, title: `第 ${index + 1} 阶段`, ...range, goal: "揭开异变的线索", stakes: "同伴面临失踪危险", endingChange: "获得改变下一阶段局势的新证据" })),
    events: ranges.map((range, index) => ({ id: `event-${index + 1}`, stageId: `stage-${index + 1}`, title: `第 ${index + 1} 次关键突破`, ...range, cause: "前一条线索将主角推向调查", turn: "调查使主角必须付出代价", outcome: "获得新证据并改变对手行动", dependsOn: index ? [`event-${index}`] : [] })),
    volumes: ranges.map((range, index) => ({ volume: index + 1, stageId: `stage-${index + 1}`, title: `第 ${index + 1} 卷`, ...range, goal: "完成本阶段调查", conflict: "对手抢先封锁证据", payoff: "找到关键证据", endingHook: "更大危险浮现", eventIds: [`event-${index + 1}`] })),
  };
}

export function chapterCardsFixture(from = 1, to = 3, plan = storyPlanFixture()): ChapterCard[] {
  return Array.from({ length: to - from + 1 }, (_, index) => {
    const chapter = from + index;
    return { chapter, stageId: volumeForChapter(plan, chapter)!.stageId, eventIds: eventsForChapter(plan, chapter).map((event) => event.id), goal: "查清线索", resistance: "守门人阻拦", turn: "付出代价", characterShift: "决定信任同伴", payoff: "发现证据", hook: "新的疑问" };
  });
}

export function planningChanges(toChapter = 3, state?: NovelState, story = storyPlanFixture(state)): PatchProposal["changes"] {
  const volume = volumeForChapter(story, state?.nextChapter ?? 1)!;
  const from = volume.fromChapter; const to = Math.min(toChapter, volume.toChapter);
  const prefix = `volumes/volume-${String(volume.volume).padStart(3, "0")}`;
  return [
    { operation: "create", path: `${prefix}.md`, content: `# ${volume.title}\n\n` + renderChapterCards(chapterCardsFixture(from, to, story), state?.files[STORY_PLAN_PATH]?.sha256 ?? zeroHash) },
    { operation: "create", path: `${prefix}-tension.yaml`, content: stringify({ schemaVersion: 1, kind: "volume", volume: volume.volume, title: volume.title, chapterRange: { from, to }, basis: { blueprintSha256: state?.files["book/blueprint.md"]?.sha256 ?? zeroHash, bookCurveSha256: state?.files["book/tension-curve.yaml"]?.sha256 ?? zeroHash, storyPlanSha256: state?.files[STORY_PLAN_PATH]?.sha256 ?? zeroHash, volumePlanSha256: zeroHash, generatedAt }, calibration: { status: "aligned", reasons: [] }, points: Array.from({ length: to - from + 1 }, (_, index) => ({ id: `c${from + index}`, chapter: from + index, label: `第 ${from + index} 章`, tension: 30 + index * 5, emotion, function: "escalation", rationale: "提高代价", source: "ai", locked: false })) }) },
  ];
}

export function acceptedReview(overrides: Partial<CriticResult> = {}): CriticResult {
  return { verdict: "accepted", summary: "符合章节计划", issues: [], continuityDelta: { characterUpdates: [], worldRules: [], threads: [], changes: [] }, newCharacterProfiles: [], actualTension: { tension: 40, emotion: { kind: "pressure", intensity: 3 }, function: "escalation", evidence: ["主角发现证据"], confidence: .9 }, ...overrides };
}

export function chapterBasis(state: NovelState): Record<string, string> {
  const prefix = `volumes/volume-${String(state.currentVolume).padStart(3, "0")}`;
  return Object.fromEntries(["book/blueprint.md", "book/ledger.yaml", "book/tension-curve.yaml", STORY_PLAN_PATH, `${prefix}.md`, `${prefix}-tension.yaml`].filter((file) => state.files[file]).map((file) => [file, state.files[file]!.sha256]));
}

export async function prepareWriting(repository: NovelRepository, novelId: string, jobId = "writing-job", toChapter = 3) {
  if ((await repository.get(novelId)).phase === "discovery") {
    const opening = await repository.prepareProposal(novelId, { intent: "开书", summary: "确认开书资产", changes: openingChanges() });
    await repository.approveProposal(opening);
  }
  await repository.claimProductionJob(novelId, jobId, { goal: "write_chapters", scope: { fromChapter: 1, toChapter } }, "standard");
  let state = await repository.get(novelId);
  if (!state.files[STORY_PLAN_PATH]) state = await repository.commitStoryPlan(novelId, jobId, storyPlanFixture(state), chapterBasis(state));
  if (!state.files["volumes/volume-001.md"]) await repository.commitProductionPlan(novelId, jobId, planningChanges(toChapter, state), chapterBasis(state));
  await repository.confirmProductionPlan(novelId, jobId);
  return { jobId, basis: chapterBasis(await repository.get(novelId)) };
}
