import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createNovelService } from "../src/application/novel-service";
import { NovelRepository } from "../src/infrastructure/novel-repository";

test("proposal snapshots use persisted decisions across rejection, approval and service restart", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ani-proposal-projection-"));
  t.after(async () => {
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    await rm(root, { recursive: true, force: true });
  });
  const novels = new NovelRepository(root);
  const novel = await novels.create("审批恢复");
  const original = await novels.readProjectFile(novel.novelId, "workspace/ideas.md");
  const authored = await novels.saveAuthorFile(novel.novelId, original.path, "作者保留的构思", original.sha256);
  const prepare = () => novels.prepareProposal(novel.novelId, { intent: "修订", summary: "待作者确认", changes: [{ operation: "replace", path: authored.path, baseSha256: authored.sha256, content: "新的构思" }] });
  const rejected = await prepare();
  const approved = await prepare();
  const service = createNovelService({ novels } as any);
  assert.deepEqual(new Set((await service.projectSnapshot(novel.novelId)).pendingProposalIds), new Set([rejected.id, approved.id]));
  await service.rejectProposal(novel.novelId, rejected);
  const restarted = createNovelService({ novels: new NovelRepository(root) } as any);
  assert.deepEqual((await restarted.projectSnapshot(novel.novelId)).pendingProposalIds, [approved.id]);
  await assert.rejects(novels.approveProposal(rejected), { code: "PROPOSAL_NOT_PENDING" });
  assert.equal((await novels.readProjectFile(novel.novelId, authored.path)).content, authored.content);
  await restarted.approveProposal(novel.novelId, approved);
  assert.deepEqual((await restarted.projectSnapshot(novel.novelId)).pendingProposalIds, []);
  // A stale conversation or an unregistered file cannot create an approval.
  await writeFile(path.join(root, novel.novelId, "workspace", "proposals", "unregistered.yaml"), "status: pending\n");
  assert.deepEqual(await novels.pendingProposalIds(novel.novelId), []);
});
