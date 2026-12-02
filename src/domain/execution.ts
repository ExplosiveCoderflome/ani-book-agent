import { z } from "zod";
import { productionGoalSchema } from "./project";
import { frozenSkillBindingsSchema } from "./skill";

export const executionStageSchema = z.enum(["planning", "writing", "reviewing", "exporting"]);
export const executionEnvelopeSchema = z.object({
  schemaVersion: z.literal(1),
  runId: z.string().min(1),
  traceId: z.string().min(1),
  novelId: z.string().uuid(),
  taskType: productionGoalSchema,
  stage: executionStageSchema,
  novelStateHash: z.string().length(64),
  preferenceVersion: z.number().int().nonnegative(),
  skillVersions: z.record(z.string(), z.string()).default({}),
  skillBindings: frozenSkillBindingsSchema.optional(),
  adaptationVersions: z.record(z.string(), z.string().length(64)).default({}),
  adaptationsSha256: z.string().length(64).optional(),
  allowedTools: z.array(z.string()).default([]),
  requiresApproval: z.boolean(),
  contextBudget: z.number().int().min(1_000).max(100_000),
}).superRefine((execution, ctx) => {
  if (!execution.skillBindings) return;
  const versions = Object.fromEntries(execution.skillBindings.skills.map((binding) => [binding.skillId, binding.version]));
  if (Object.keys(versions).length !== Object.keys(execution.skillVersions).length || Object.entries(versions).some(([id, version]) => execution.skillVersions[id] !== version)) ctx.addIssue({ code: "custom", path: ["skillVersions"], message: "Skill 版本索引必须与冻结绑定一致。" });
});

export type ExecutionEnvelope = z.infer<typeof executionEnvelopeSchema>;

export function executionStage(goal: z.infer<typeof productionGoalSchema>): z.infer<typeof executionStageSchema> {
  return goal === "review_project" ? "reviewing" : goal === "export" ? "exporting" : goal === "write_chapters" ? "planning" : "writing";
}
