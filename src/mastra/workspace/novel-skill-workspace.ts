import { CompositeVersionedSkillSource, Workspace } from "@mastra/core/workspace";
import type { SkillCatalogPort } from "../../application/ports";
import { executionEnvelopeSchema } from "../../domain";
import { AppError } from "../../application/errors";

export function createNovelSkillWorkspaceFactory(skills: SkillCatalogPort, blobs: any) {
  return async function createNovelSkillWorkspace(requestContext: { get(key: string): unknown }, agentId: "novel-agent" | "novel-critic") {
    const novelId = requestContext.get("novelId");
    if (typeof novelId !== "string") return undefined;
    const taskType = requestContext.get("taskType");
    const rawExecution = requestContext.get("execution");
    const execution = rawExecution === undefined ? undefined : executionEnvelopeSchema.parse(rawExecution);
    if ((execution || requestContext.get("skillVersions") !== undefined) && (!execution?.skillBindings || execution.novelId !== novelId)) throw new AppError("SKILL_SNAPSHOT_REQUIRED", "此任务缺少有效的创作方法快照，请取消后重新启动。", 409, true, undefined, "replan");
    const entries = await skills.workspaceEntries(novelId, agentId, typeof taskType === "string" ? taskType : undefined, execution?.skillBindings);
    if (!entries.length) return undefined;
    return new Workspace({ id: "novel-skills-" + novelId + "-" + agentId, name: "小说创作 Skill", skills: ["/"], skillSource: new CompositeVersionedSkillSource(entries, blobs), bm25: { tokenize: { minLength: 1, removePunctuation: true } } });
  };
}
