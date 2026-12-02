import { parse, stringify } from "yaml";
import { z } from "zod";

export const STORY_PLAN_PATH = "book/story-plan.yaml";
const text = z.string().trim().min(1).max(2_000);
const id = z.string().trim().min(1).max(80);
const chapter = z.number().int().min(1).max(10_000);
const range = { fromChapter: chapter, toChapter: chapter };
const stageSchema = z.object({ id, title: text, ...range, goal: text, stakes: text, endingChange: text });
const eventSchema = z.object({ id, stageId: id, title: text, ...range, cause: text, turn: text, outcome: text, dependsOn: z.array(id).max(100) });
const volumeSchema = z.object({ volume: z.number().int().positive(), stageId: id, title: text, ...range, goal: text, conflict: text, payoff: text, endingHook: text, eventIds: z.array(id).min(1).max(1_000) });

export const storyPlanSchema = z.object({
  schemaVersion: z.literal(1), title: text, totalChapters: chapter,
  basis: z.object({ blueprintSha256: z.string().length(64) }),
  stages: z.array(stageSchema).min(1).max(200),
  events: z.array(eventSchema).min(1).max(1_000),
  volumes: z.array(volumeSchema).min(1).max(200),
}).superRefine((plan, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  for (const key of ["stages", "volumes"] as const) {
    const ranges = plan[key];
    let cursor = 1;
    ranges.forEach((item, index) => {
      if (item.fromChapter !== cursor || item.toChapter < item.fromChapter) issue([key, index], "阶段和分卷必须按顺序连续覆盖全书，不可空缺或重叠。");
      cursor = item.toChapter + 1;
    });
    if (cursor !== plan.totalChapters + 1) issue([key], "阶段和分卷必须覆盖总章节数。");
  }
  for (const key of ["stages", "events"] as const) {
    const seen = new Set<string>();
    plan[key].forEach((item, index) => {
      if (seen.has(item.id)) issue([key, index, "id"], "规划节点 ID 不可重复。");
      seen.add(item.id);
    });
  }
  const stages = new Map(plan.stages.map((stage) => [stage.id, stage]));
  const events = new Map(plan.events.map((event, index) => [event.id, { event, index }]));
  plan.events.forEach((event, index) => {
    const stage = stages.get(event.stageId);
    if (!stage || event.fromChapter < stage.fromChapter || event.toChapter > stage.toChapter || event.fromChapter > event.toChapter) issue(["events", index], "关键事件必须位于所属阶段的章节范围内。");
    if (index && event.fromChapter < plan.events[index - 1]!.fromChapter) issue(["events", index], "关键事件必须按发生顺序排列。");
    if (new Set(event.dependsOn).size !== event.dependsOn.length) issue(["events", index, "dependsOn"], "事件依赖不可重复。");
    for (const dependency of event.dependsOn) {
      const prior = events.get(dependency);
      if (!prior || prior.index >= index || prior.event.toChapter > event.fromChapter) issue(["events", index, "dependsOn"], "事件只能依赖已在此前完成的关键事件，不可循环或倒置因果。");
    }
  });
  plan.volumes.forEach((volume, index) => {
    if (volume.volume !== index + 1) issue(["volumes", index, "volume"], "卷号必须从第一卷连续递增。");
    const stage = stages.get(volume.stageId);
    if (!stage || volume.fromChapter < stage.fromChapter || volume.toChapter > stage.toChapter) issue(["volumes", index, "stageId"], "分卷必须完整位于所属阶段内。");
    if (new Set(volume.eventIds).size !== volume.eventIds.length) issue(["volumes", index, "eventIds"], "分卷事件引用不可重复。");
    const selected = volume.eventIds.map((eventId) => events.get(eventId)?.event);
    if (selected.some((event) => !event || event.stageId !== volume.stageId || event.toChapter < volume.fromChapter || event.fromChapter > volume.toChapter)) issue(["volumes", index, "eventIds"], "分卷只能引用与本卷范围相交且属于同一阶段的关键事件。");
    let cursor = volume.fromChapter;
    for (const event of selected.filter((event) => event !== undefined).sort((a, b) => a.fromChapter - b.fromChapter)) {
      if (event.fromChapter > cursor) break;
      cursor = Math.max(cursor, event.toChapter + 1);
    }
    if (cursor <= volume.toChapter) issue(["volumes", index, "eventIds"], "分卷的每一章都必须有适用的关键事件。");
  });
  plan.events.forEach((event, index) => {
    if (!plan.volumes.some((volume) => volume.eventIds.includes(event.id))) issue(["events", index, "id"], "每个关键事件都必须关联到分卷目标。");
  });
});
export type StoryPlan = z.infer<typeof storyPlanSchema>;

export function volumeForChapter(plan: StoryPlan, chapterNumber: number) { return plan.volumes.find((volume) => volume.fromChapter <= chapterNumber && volume.toChapter >= chapterNumber); }
export function eventsForChapter(plan: StoryPlan, chapterNumber: number) {
  const volume = volumeForChapter(plan, chapterNumber);
  return plan.events.filter((event) => volume?.eventIds.includes(event.id) && event.fromChapter <= chapterNumber && event.toChapter >= chapterNumber);
}

const cardFields = ["goal", "resistance", "turn", "characterShift", "payoff", "hook"] as const;
export const chapterCardSchema = z.object({ chapter, stageId: id, eventIds: z.array(id).min(1).max(100), goal: text, resistance: text, turn: text, characterShift: text, payoff: text, hook: text });
export type ChapterCard = z.infer<typeof chapterCardSchema>;
const cardLinkSchema = chapterCardSchema.pick({ chapter: true, stageId: true, eventIds: true }).extend({ storyPlanSha256: z.string().length(64) });

export function renderChapterCards(cards: ChapterCard[], storyPlanSha256: string) {
  return cards.map((raw) => {
    const card = chapterCardSchema.parse(raw);
    const metadata = cardLinkSchema.parse({ chapter: card.chapter, stageId: card.stageId, eventIds: card.eventIds, storyPlanSha256 });
    return `## 第 ${card.chapter} 章\n\n<!-- ani-chapter-card\n${stringify(metadata, { lineWidth: 0 })}-->\n\n${cardFields.map((field) => `- ${field}: ${card[field].replace(/\r?\n/g, " ")}`).join("\n")}\n`;
  }).join("\n");
}

function chapterNumber(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1_000 };
  let total = 0; let digit = 0;
  for (const character of value) { if (character in digits) digit = digits[character]!; else if (character in units) { total += (digit || 1) * units[character]!; digit = 0; } else return Number.NaN; }
  return total + digit;
}

export function validateChapterCards(markdown: string, plan: StoryPlan, storyPlanSha256: string, from: number, to: number): ChapterCard[] {
  if (from > to) throw new Error("章节卡范围无效。");
  const headings = [...markdown.matchAll(/^#{1,6}\s*第\s*([\d零〇一二两三四五六七八九十百千]+)\s*章(?=\s|《|[：:—-]|$).*$/gm)];
  const cards: ChapterCard[] = [];
  for (let number = from; number <= to; number++) {
    const indices = headings.map((heading, index) => chapterNumber(heading[1]!) === number ? index : -1).filter((index) => index !== -1);
    if (indices.length !== 1) throw new Error(`第 ${number} 章章节卡缺失或重复。`);
    const index = indices[0]!;
    const section = markdown.slice(headings[index]!.index!, headings[index + 1]?.index ?? markdown.length);
    const links = [...section.matchAll(/<!--\s*ani-chapter-card\r?\n([\s\S]*?)-->/g)];
    if (links.length !== 1) throw new Error(`第 ${number} 章缺少唯一的主线关联；旧章节卡需要作者批准补链。`);
    const link = cardLinkSchema.parse(parse(links[0]![1]!));
    if (link.chapter !== number || link.storyPlanSha256 !== storyPlanSha256) throw new Error(`第 ${number} 章主线关联已经过期，需要作者批准重新规划。`);
    const fields: Record<string, string> = {};
    for (const match of section.matchAll(/^[-*]\s+(goal|resistance|turn|characterShift|payoff|hook):[ \t]*(.*)$/gm)) {
      if (fields[match[1]!] !== undefined) throw new Error(`第 ${number} 章章节卡字段重复。`);
      fields[match[1]!] = match[2]!.trim();
    }
    const card = chapterCardSchema.parse({ ...link, ...fields });
    const volume = volumeForChapter(plan, number);
    const events = eventsForChapter(plan, number);
    if (!volume || card.stageId !== volume.stageId || new Set(card.eventIds).size !== card.eventIds.length || card.eventIds.some((eventId) => !events.some((event) => event.id === eventId))) throw new Error(`第 ${number} 章引用了不适用的阶段或关键事件。`);
    cards.push(card);
  }
  return cards;
}
