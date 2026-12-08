import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { findProjectRoot } from "@editorial/layout-engine";
import { RevisionService } from "../src/index.ts";

const root = findProjectRoot();
function testStore(t: TestContext) {
  const parent = resolve(root, ".editorial/test-output");
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(resolve(parent, "revision-service-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return { directory, service: new RevisionService(root, resolve(directory, "projects")) };
}

test("locked A4 source, visual impact, release and restore survive independent service instances", async (t) => {
  const { directory, service } = testStore(t);
  const source = "---\r\ntitle: 验收记录\r\n---\r\n\r\n## 首次检查\r\n\r\n保留 25 分钟。\r\n\r\n<!-- pagebreak -->\r\n\r\n## 第二节\r\n\r\n保持不动。\r\n";
  const initial = await service.importMarkdown({ id: "review", markdown: source });
  const paragraph = initial.nodes.find((node) => node.text === "保留 25 分钟。");
  assert.ok(paragraph);
  assert.deepEqual(paragraph.sourceLines, [7, 7]);
  assert.equal(readFileSync(initial.sourcePath, "utf8"), source);
  assert.equal(service.status("review").published, null);
  const firstPdf = readFileSync(initial.pdfPath);
  await assert.rejects(service.publish({ id:"review", revision: initial.revision }), /Visual review required/);
  await service.review({ id:"review", revision:initial.revision, reviewer:"test reader", pages:initial.visualConfirmation.pending });
  await service.publish({ id: "review", revision: initial.revision });
  const secondService = new RevisionService(root, resolve(directory, "projects"));
  const input = {
    id: "review", baseRevision: initial.revision, nodeId: paragraph.id, requestId: "edit-1",
    patch: [{ op: "replace" as const, path: "/runs/0/text", value: "保留 35 分钟。" }],
  };
  const edited = await secondService.patch(input);
  assert.deepEqual(edited.pages, { changed: [2], added: [], removed: [] });
  assert.deepEqual(edited.changedNodes, [paragraph.id]);
  const proof = readFileSync(edited.proofPath, "utf8");
  assert.match(proof, /第 2 页/);
  assert.match(proof, /<mark>2<\/mark>5/);
  assert.match(proof, /<mark>3<\/mark>5/);
  assert.ok(edited.nodes.some((node) => node.id === paragraph.id && node.text === "保留 35 分钟。"));
  assert.equal(readFileSync(edited.sourcePath, "utf8"), source);
  assert.deepEqual(readFileSync(initial.pdfPath), firstPdf);
  assert.equal(secondService.status("review").published, initial.revision);
  assert.equal((await service.patch(input)).revision, edited.revision, "an identical retry returns the same revision");
  const reordered = { ...input, patch: [{ value: "保留 35 分钟。", path: "/runs/0/text", op: "replace" as const }] };
  assert.equal((await service.patch(reordered)).revision, edited.revision);
  await assert.rejects(service.patch({ ...input, requestId: "another" }), /stale base revision/i);
  await assert.rejects(service.patch({ ...input, patch: [{ op: "replace", path: "/runs/0/text", value: "保留 45 分钟。" }] }), /request id.*different/i);
  await assert.rejects(service.publish({ id: "review", revision: initial.revision }), /current draft/i);
  assert.deepEqual(edited.visualConfirmation.pending,[2]);
  await assert.rejects(service.review({ id:"review", revision:initial.revision,reviewer:"test",pages:[2] }), /current draft/i);
  await assert.rejects(service.review({ id:"review", revision:edited.revision,reviewer:"test",pages:[999] }));
  const confirmed = await service.review({ id:"review", revision:edited.revision, reviewer:"审阅 <test>", pages:[2] });
  assert.deepEqual(confirmed.visualConfirmation.pending,[]);
  assert.match(readFileSync(confirmed.proofPath,"utf8"), /审阅 &lt;test&gt;/);
  await service.publish({ id: "review", revision: edited.revision });
  const restored = await service.restore({ id: "review", baseRevision: edited.revision, targetRevision: initial.revision });
  assert.notEqual(restored.revision, initial.revision);
  assert.equal(service.status("review").published, edited.revision);
  assert.deepEqual(restored.pages, { changed: [2], added: [], removed: [] });
  assert.ok(restored.nodes.some((node) => node.id === paragraph.id && node.text === paragraph.text));
  assert.deepEqual(restored.visualConfirmation.pending,[2]);
  await service.review({ id:"review", revision:restored.revision,reviewer:"test reader",pages:[2] });
  await service.publish({ id: "review", revision: restored.revision });
  const final = service.status("review");
  assert.equal(final.published, restored.revision);
  assert.equal(final.revisions.length, 3);
  assert.equal(final.releases.length, 3);
});

test("frozen assets outlive their originals and blocking diagnostics prevent signing", async (t) => {
  const { directory, service } = testStore(t);
  const asset = resolve(directory, "配图 01.png");
  writeFileSync(asset, Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64",
  ));
  const first = await service.importMarkdown({ id: "artwork", markdown: "## 插图\n\n![插图](<配图 01.png>)\n\n请校对。", assetRoot: directory });
  rmSync(asset);
  const paragraph = first.nodes.find((node) => node.text === "请校对。");
  assert.ok(paragraph);
  const candidate = await service.patch({
    id: "artwork", baseRevision: first.revision, nodeId: paragraph.id,
    patch: [{ op: "replace", path: "/runs/0/text", value: "已送审。" }],
  });
  assert.ok(candidate.critic.errors.some((issue) => issue.id.startsWith("image-")));
  await assert.rejects(service.publish({ id: "artwork", revision: candidate.revision }), /blocks publication/i);
  assert.equal(service.status("artwork").published, null);
  const sourceAssets = resolve(first.sourcePath, "../assets/配图 01.png");
  writeFileSync(sourceAssets, "broken archive");
  await assert.rejects(service.publish({ id: "artwork", revision: candidate.revision }), /digest mismatch/i);
});

test("invalid or competing edits cannot move the committed draft pointer", async (t) => {
  const { service } = testStore(t);
  const first = await service.importMarkdown({ id: "busy", markdown: "## 原页\n\n旧稿。\n\n## 次页\n\n仍不变。", mode: "deck" });
  const nodeId = first.nodes.find((node) => node.text === "旧稿。")!.id;
  const base = { id: "busy", baseRevision: first.revision, nodeId };
  await assert.rejects(service.patch({ ...base, patch: [{ op: "replace", path: "/id", value: "other-id" }] }), /anchor/i);
  assert.equal(service.status("busy").head, first.revision);
  const pending = service.patch({ ...base, patch: [{ op: "replace", path: "/runs/0/text", value: "更新一。" }] });
  await assert.rejects(service.patch({ ...base, patch: [{ op: "replace", path: "/runs/0/text", value: "更新二。" }] }), /busy/i);
  const revised = await pending;
  assert.deepEqual(revised.pages, { changed: [1], added: [], removed: [] });
  assert.equal(service.status("busy").head, revised.revision);
  writeFileSync(revised.pdfPath, "damaged output");
  await assert.rejects(service.publish({ id: "busy", revision: revised.revision }), /digest mismatch/i);
  assert.equal(service.status("busy").published, null);
});


test("an unaltered page image does not hide a changed hyperlink destination in the proof", async (t) => {
  const { service } = testStore(t);
  const first = await service.importMarkdown({ id: "links", markdown: "## 文档\n\n[参阅](https://example.com/old)" });
  const nodeId = first.nodes.find((node) => node.text === "参阅")!.id;
  const revised = await service.patch({
    id: "links", baseRevision: first.revision, nodeId,
    patch: [{ op: "replace", path: "/runs/0/href", value: "https://example.com/new" }],
  });
  assert.deepEqual(revised.pages, { changed: [], added: [], removed: [] });
  const proof = readFileSync(revised.proofPath, "utf8");
  assert.match(proof, /example.com\/<mark>old<\/mark>/);
  assert.match(proof, /example.com\/<mark>new<\/mark>/);
});

test("a damaged previous proof cannot be used to sign or create a misleading comparison", async (t) => {
  const { service } = testStore(t);
  const first = await service.importMarkdown({ id: "integrity", markdown: "## 复核\n\n旧稿。" });
  const nodeId = first.nodes.find((node) => node.text === "旧稿。")!.id;
  const revised = await service.patch({
    id: "integrity", baseRevision: first.revision, nodeId,
    patch: [{ op: "replace", path: "/runs/0/text", value: "新稿。" }],
  });
  writeFileSync(first.previewPaths[0], "broken baseline");
  await assert.rejects(service.publish({ id: "integrity", revision: revised.revision }), /digest mismatch/i);
  writeFileSync(revised.previewPaths[0], "broken baseline");
  await assert.rejects(service.restore({ id: "integrity", baseRevision: revised.revision, targetRevision: first.revision }), /digest mismatch/i);
  assert.equal(service.status("integrity").head, revised.revision);
});
