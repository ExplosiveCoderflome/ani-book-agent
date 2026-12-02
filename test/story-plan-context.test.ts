import assert from "node:assert/strict";
import test from "node:test";
import { storyPlanSchema } from "../src/domain";
import { storyPlanContext } from "../src/mastra/workflows/story-plan-context";
import { storyPlanFixture } from "./novel-test-fixture";

test("a thousand-chapter plan packs current events, dependencies and ending without distant event details", () => {
  const plan = storyPlanFixture(undefined, 1_000, Array.from({ length: 20 }, (_, index) => (index + 1) * 50));
  plan.events = Array.from({ length: 1_000 }, (_, index) => ({
    id: `event-${index + 1}`, stageId: `stage-${Math.floor(index / 50) + 1}`, title: `事件${index + 1}`,
    fromChapter: index + 1, toChapter: index + 1, cause: `前置原因${index + 1}`, turn: `专属转折${index + 1}`, outcome: index === 999 ? "终局兑现全部承诺" : `远期专属结果${index + 1}`,
    dependsOn: index ? [`event-${index}`] : [],
  }));
  plan.volumes.forEach((volume) => { volume.eventIds = plan.events.filter((event) => event.stageId === volume.stageId).map((event) => event.id); });
  const valid = storyPlanSchema.parse(plan);
  for (const packed of [storyPlanContext(valid, 501, 503), storyPlanContext(valid, 501, 501, ["event-501"])]) {
    const serialized = JSON.stringify(packed);
    assert.ok(packed.events.some((event) => event.id === "event-501"));
    assert.ok(packed.prerequisites.some((event) => event.id === "event-500"));
    assert.equal(packed.ending.event.outcome, "终局兑现全部承诺");
    assert.equal(packed.stage.id, "stage-11");
    assert.equal(packed.volume.volume, 11);
    assert.ok(packed.upcoming.length <= 3);
    assert.ok(packed.prerequisites.length <= 8);
    assert.ok(packed.overview.stages.length <= 7 && packed.overview.volumes.length <= 7);
    assert.ok(!serialized.includes("远期专属结果800"));
    assert.ok(!serialized.includes("专属转折800"));
    assert.ok(serialized.length < 12_000, `projection grew to ${serialized.length} characters`);
    assert.ok(JSON.stringify(valid).length > serialized.length * 10);
  }
  assert.deepEqual(storyPlanContext(valid, 501, 503).events.map((event) => event.id), ["event-501", "event-502", "event-503"]);
});
