import { volumeForChapter, type StoryPlan } from "../../domain";

const short = (value: string, limit = 160) => value.length <= limit ? value : `${value.slice(0, limit)}…`;
const range = (value: { fromChapter: number; toChapter: number }) => [value.fromChapter, value.toChapter];

function overview<T>(items: T[], current: number) {
  const indices = [0, 1, current - 1, current, current + 1, items.length - 2, items.length - 1];
  return [...new Set(indices)].filter((index) => index >= 0 && index < items.length).sort((left, right) => left - right).map((index) => items[index]!);
}

/** Pack planning context deterministically; the ledger remains the source of established facts. */
export function storyPlanContext(plan: StoryPlan, from: number, to: number, eventIds?: string[]) {
  const stage = plan.stages.find((item) => item.fromChapter <= from && item.toChapter >= from)!;
  const volume = volumeForChapter(plan, from)!;
  const eventMap = new Map(plan.events.map((event) => [event.id, event]));
  const candidates = plan.events.filter((event) => volume.eventIds.includes(event.id) && event.fromChapter <= to && event.toChapter >= from);
  // ponytail: planning exposes at most 12 candidates per batch; chapter context retains every selected card event.
  const selected = new Set<string>();
  for (let chapter = from; chapter <= to; chapter++) {
    const applicable = candidates.find((event) => event.fromChapter <= chapter && event.toChapter >= chapter);
    if (applicable) selected.add(applicable.id);
  }
  for (const event of candidates) { if (selected.size >= 12) break; selected.add(event.id); }
  const events = eventIds ? [...new Set(eventIds)].map((id) => eventMap.get(id)!).filter(Boolean) : candidates.filter((event) => selected.has(event.id));
  const dependencies: StoryPlan["events"] = [];
  const visited = new Set(events.map((event) => event.id));
  const queue = events.flatMap((event) => event.dependsOn);
  while (queue.length && dependencies.length < 8) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const dependency = eventMap.get(id);
    if (!dependency) continue;
    dependencies.push(dependency);
    queue.push(...dependency.dependsOn);
  }
  const eventLimit = events.length > 12 ? Math.max(12, Math.floor(1_600 / events.length)) : 160;
  const eventSummary = (event: StoryPlan["events"][number], limit = 160) => ({ id: event.id, stageId: event.stageId, title: short(event.title, limit), chapters: range(event), cause: short(event.cause, limit), turn: short(event.turn, limit), outcome: short(event.outcome, limit), dependsOn: event.dependsOn.slice(0, 2), omittedDependencies: Math.max(0, event.dependsOn.length - 2) });
  const stageSummary = (item: StoryPlan["stages"][number]) => ({ id: item.id, title: short(item.title), chapters: range(item), goal: short(item.goal), stakes: short(item.stakes), endingChange: short(item.endingChange) });
  const volumeSummary = (item: StoryPlan["volumes"][number]) => ({ volume: item.volume, title: short(item.title), chapters: range(item), goal: short(item.goal), conflict: short(item.conflict), payoff: short(item.payoff), endingHook: short(item.endingHook) });
  const upcoming = plan.events.filter((event) => event.fromChapter > to).slice(0, 3);
  const stages = overview(plan.stages, plan.stages.indexOf(stage));
  const volumes = overview(plan.volumes, plan.volumes.indexOf(volume));
  return {
    title: short(plan.title), totalChapters: plan.totalChapters,
    overview: {
      stages: stages.map((item) => ({ id: item.id, title: short(item.title, 80), chapters: range(item), goal: short(item.goal, 80) })),
      volumes: volumes.map((item) => ({ volume: item.volume, title: short(item.title, 80), chapters: range(item), goal: short(item.goal, 80) })),
      omittedStages: plan.stages.length - stages.length, omittedVolumes: plan.volumes.length - volumes.length,
    },
    stage: stageSummary(stage), volume: volumeSummary(volume),
    events: events.map((event) => eventSummary(event, eventLimit)),
    prerequisites: dependencies.map((event) => eventSummary(event)),
    upcoming: upcoming.map((event) => eventSummary(event)),
    ending: { stage: stageSummary(plan.stages.at(-1)!), volume: volumeSummary(plan.volumes.at(-1)!), event: eventSummary(plan.events.at(-1)!) },
    omittedCandidateEvents: Math.max(0, candidates.length - events.length),
    omittedFutureEvents: plan.events.filter((event) => event.fromChapter > to).length - upcoming.length,
    note: "这是有界规划投影；前置与未来结果不是既成事实。省略节点不能自行补写或提前兑现，只执行当前章卡关联事件。",
  };
}
