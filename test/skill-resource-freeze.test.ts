import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { CompositeVersionedSkillSource } from "@mastra/core/workspace";
import { LibSQLStore } from "@mastra/libsql";
import { frozenSkillBindingsSchema, type SkillBindings, type SkillFile } from "../src/domain";
import { NovelRepository } from "../src/infrastructure/novel-repository";
import { SkillRegistryService } from "../src/infrastructure/skill-registry";

function resource(filePath: string, content: string | Buffer): SkillFile {
  const bytes = Buffer.from(content);
  return {
    path: filePath, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
    ...(typeof content === "string" ? { kind: "text", content } : { kind: "binary", base64: bytes.toString("base64") }),
  };
}

function draft(marker: string) {
  return {
    name: "frozen-method", description: "固定版本资源测试", compatibleAgents: ["novel-agent", "novel-critic"], taskTypes: [], requiresSandbox: true,
    files: [
      resource("SKILL.md", `---\nname: frozen-method\ndescription: 固定版本资源测试\n---\n\n创作方法 ${marker}`),
      resource("references/method.md", `参考 ${marker}`),
      resource("scripts/check.py", `print('${marker}')`),
      resource("assets/sample.bin", Buffer.from([marker.charCodeAt(0), 0, 255])),
    ],
  };
}

test("frozen bindings require concrete versions and reject conflicting versions while preserving scopes", () => {
  const binding = { skillId: "method", enabled: true, version: "version-a", agents: ["novel-agent"], tasks: ["writer"] };
  const snapshot = { version: 1, skills: [binding] };
  assert.equal(frozenSkillBindingsSchema.safeParse(snapshot).success, true);
  for (const version of ["", "latest", " latest "]) assert.equal(frozenSkillBindingsSchema.safeParse({ ...snapshot, skills: [{ ...binding, version }] }).success, false);
  assert.equal(frozenSkillBindingsSchema.safeParse({ ...snapshot, skills: [binding, { ...binding, version: "version-b" }] }).success, false);
  assert.equal(frozenSkillBindingsSchema.parse({ ...snapshot, skills: [binding, { ...binding, agents: ["novel-critic"], tasks: ["critic"] }] }).skills.length, 2);
});

test("published skill snapshots preserve all resources across edits, bindings, rollback, archive and reload", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "ani-skill-freeze-"));
  const storage = new LibSQLStore({ id: "skill-resource-freeze-test", url: ":memory:" });
  t.after(async () => {
    await storage.close();
    assert.ok(path.resolve(root).startsWith(path.resolve(tmpdir()) + path.sep));
    await rm(root, { recursive: true, force: true });
  });
  const novels = new NovelRepository(root);
  const novel = await novels.create("固定创作资源");
  const store = storage.stores.skills!;
  const blobs = storage.stores.blobs!;
  const skills = new SkillRegistryService(novels, store, blobs);
  const created = await skills.create(draft("A"));
  const skillId = created.record.id;
  const publishedA = await skills.publish(skillId, created.version.id);
  const binding = { skillId, enabled: true, version: "latest", agents: ["novel-agent"], tasks: ["writer"] };
  async function bind(items: SkillBindings["skills"]) {
    await skills.bindings(novel.novelId);
    const file = await novels.readProjectFile(novel.novelId, "workspace/skill-bindings.yaml");
    await skills.saveBindings(novel.novelId, { version: 1, skills: items }, file.sha256);
  }
  await bind([binding, { ...binding, agents: ["novel-critic"], tasks: ["critic"] }, { ...binding, skillId: "disabled-missing", enabled: false }]);
  const readBindings = skills.bindings.bind(skills);
  let bindingReads = 0;
  skills.bindings = async (novelId) => { bindingReads += 1; return readBindings(novelId); };
  const snapshot = await skills.freezeBindings(novel.novelId);
  assert.equal(bindingReads, 1);
  skills.bindings = readBindings;
  assert.equal(snapshot.skills.length, 2);
  assert.ok(snapshot.skills.every((item) => item.version === publishedA.version.id));
  assert.deepEqual(snapshot.skills.map(({ agents, tasks }) => ({ agents, tasks })), [
    { agents: ["novel-agent"], tasks: ["writer"] }, { agents: ["novel-critic"], tasks: ["critic"] },
  ]);
  const restored: SkillBindings = JSON.parse(JSON.stringify(snapshot));
  async function assertResources(registry = skills) {
    const entries = await registry.workspaceEntries(novel.novelId, "novel-agent", "writer", restored);
    assert.equal(entries.length, 1);
    const source = new CompositeVersionedSkillSource(entries, blobs);
    for (const file of draft("A").files) {
      const content = await source.readFile(`/${skillId}/${file.path}`);
      if (file.kind === "binary") assert.deepEqual(content, Buffer.from(file.base64!, "base64"));
      else assert.equal(content, file.content);
    }
    assert.equal((await registry.version(skillId, publishedA.version.id)).files[0]?.sha256, publishedA.version.files[0]?.sha256);
  }
  await assertResources();
  assert.deepEqual(await skills.workspaceEntries(novel.novelId, "novel-agent", "critic", restored), []);
  assert.deepEqual(await skills.workspaceEntries(novel.novelId, "other-agent", "writer", restored), []);
  assert.equal((await skills.workspaceEntries(novel.novelId, "novel-critic", "critic", restored)).length, 1);

  const edited = await skills.saveDraft(skillId, { ...draft("B"), expectedVersionId: publishedA.version.id });
  await assert.rejects(skills.freezeBindings(novel.novelId), { code: "SKILL_VERSION_NOT_PUBLISHED" });
  await assertResources();
  const publishedB = await skills.publish(skillId, edited.version.id);
  assert.equal((await skills.freezeBindings(novel.novelId)).skills[0]?.version, publishedB.version.id);
  await assertResources();
  await skills.rollback(skillId, publishedA.version.id);
  assert.equal((await skills.freezeBindings(novel.novelId)).skills[0]?.version, publishedA.version.id);
  await assertResources();
  await bind([{ ...binding, version: publishedA.version.id }, { ...binding, version: publishedB.version.id }]);
  await assert.rejects(skills.freezeBindings(novel.novelId), /同一 Skill 不能冻结为多个不同版本/);
  await bind([{ ...binding, version: publishedB.version.id }]);
  assert.equal((await skills.freezeBindings(novel.novelId)).skills[0]?.version, publishedB.version.id);
  await assertResources();
  await skills.archive(skillId);
  await assert.rejects(skills.freezeBindings(novel.novelId), { code: "SKILL_VERSION_NOT_PUBLISHED" });
  await assertResources();
  await bind([]);
  assert.deepEqual((await skills.freezeBindings(novel.novelId)).skills, []);

  const reloaded = new SkillRegistryService(novels, store, blobs);
  reloaded.bindings = async () => { throw new Error("must not read live bindings"); };
  const originalGetById = store.getById;
  store.getById = async () => { throw new Error("must not read current skill status"); };
  try {
    await assertResources(reloaded);
    const empty: SkillBindings = { version: 1, skills: [] };
    assert.deepEqual(await reloaded.resolveForAgent(novel.novelId, "novel-agent", "writer", empty), []);
    assert.deepEqual(await reloaded.workspaceEntries(novel.novelId, "novel-agent", "writer", empty), []);
    await assert.rejects(reloaded.workspaceEntries(novel.novelId, "novel-agent", "writer", { version: 1, skills: [binding] }), /运行中的 Skill 必须使用固定版本/);
    await assert.rejects(reloaded.workspaceEntries(novel.novelId, "novel-agent", "writer", { version: 1, skills: [{ ...binding, version: "missing-version" }] }), { code: "SKILL_VERSION_NOT_FOUND" });
    await assert.rejects(reloaded.workspaceEntries(novel.novelId, "novel-agent", "writer", { version: 1, skills: [{ ...binding, skillId: "wrong-skill", version: publishedA.version.id }] }), { code: "SKILL_VERSION_NOT_FOUND" });
  } finally { store.getById = originalGetById; }

  const raw = await store.getVersion(publishedA.version.id);
  assert.ok(raw);
  const brokenId = randomUUID();
  await store.createVersion({ ...raw, id: brokenId, versionNumber: raw.versionNumber + 20, tree: undefined });
  await assert.rejects(skills.workspaceEntries(novel.novelId, "novel-agent", "writer", { version: 1, skills: [{ ...binding, version: brokenId }] }), { code: "SKILL_RESOURCE_TREE_MISSING" });
  await blobs.delete(draft("A").files.find((file) => file.path === "assets/sample.bin")!.sha256);
  await assert.rejects(skills.workspaceEntries(novel.novelId, "novel-agent", "writer", restored), { code: "SKILL_RESOURCE_NOT_FOUND" });
});
