import assert from "node:assert/strict";
import test from "node:test";
import { executionEnvelopeSchema } from "../src/domain";
import { bindSkillCatalog, readPinnedSkill } from "../src/mastra/skill-loader";
import { RequestContext } from "@mastra/core/request-context";
import { createNovelSkillWorkspaceFactory } from "../src/mastra/workspace/novel-skill-workspace";

test("execution snapshots validate the binding/version index and pinned prompts never fall back", async () => {
  const input = {
    schemaVersion: 1, runId: "run", traceId: "run", novelId: "11111111-1111-4111-8111-111111111111",
    taskType: "write_chapters", stage: "planning", novelStateHash: "a".repeat(64), preferenceVersion: 1,
    skillVersions: { critique: "published-v1" },
    skillBindings: { version: 1, skills: [{ skillId: "critique", version: "published-v1", enabled: true, agents: ["novel-critic"], tasks: ["critic"] }] },
    allowedTools: [], requiresApproval: true, contextBudget: 32_000,
  };
  assert.deepEqual(executionEnvelopeSchema.parse(JSON.parse(JSON.stringify(input))).skillBindings, input.skillBindings);
  assert.equal(executionEnvelopeSchema.safeParse({ ...input, skillVersions: { critique: "published-v2" } }).success, false);
  assert.equal(executionEnvelopeSchema.safeParse({ ...input, skillVersions: {} }).success, false);
  let reads = 0;
  bindSkillCatalog({ version: async (id: string, version: string) => {
    reads += 1;
    assert.equal(id, "critique"); assert.equal(version, "published-v1");
    return { files: [{ path: "SKILL.md", kind: "text", content: "旧版验收要求" }] };
  } } as any);
  assert.equal(await readPinnedSkill("critique", input.skillVersions), "旧版验收要求");
  const missingVersions: Array<Record<string, string>> = [{}, { critique: "latest" }];
  for (const versions of missingVersions) await assert.rejects(async () => readPinnedSkill("critique", versions), { code: "SKILL_SNAPSHOT_REQUIRED" });
  assert.equal(reads, 1);
  let snapshot: unknown;
  const workspace = createNovelSkillWorkspaceFactory({ workspaceEntries: async (_novelId: string, _agentId: string, _task: string, frozen: unknown) => { snapshot = frozen; return []; } } as any, {});
  const context = new RequestContext();
  context.set("novelId", input.novelId); context.set("taskType", "critic");
  context.set("execution", executionEnvelopeSchema.parse(input));
  await workspace(context, "novel-critic");
  assert.deepEqual(snapshot, input.skillBindings);
  context.set("execution", { ...input, skillBindings: undefined });
  await assert.rejects(workspace(context, "novel-critic"), { code: "SKILL_SNAPSHOT_REQUIRED" });
});
