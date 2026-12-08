import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { findProjectRoot } from "@editorial/layout-engine";
import { RevisionService } from "../src/index.ts";

test("a real oversized artwork is localized on the proof and blocks release; a repaired frame can sign", async t => {
  const root = findProjectRoot();
  const parent = resolve(root, ".editorial/test-output");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(resolve(parent, "visual-signoff-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const service = new RevisionService(root, resolve(dir, "projects"));
  const art = { type: "advanced-image", src: "assets/architecture.svg", width: "260mm", height: "40mm", fit: "contain" };
  const markdown = "## 实际尺寸\n\n```layout\n" + JSON.stringify(art) + "\n```\n";
  const first = await service.importMarkdown({ id: "illustrated", markdown, assetRoot: resolve(root, "examples") });
  const issue = first.critic.errors.find(x => x.id.startsWith("a4-frame-clipped-"));
  assert.ok(issue, "260 mm artwork cannot fit a 210 mm A4 sheet");
  assert.equal(issue.page, 3); // cover, section opening, then artwork on its own sheet
  assert.equal(issue.nodeId, first.nodes.find(x => x.type === "advanced-image")!.id);
  assert.ok(issue.region && issue.region.x + issue.region.width > issue.region.pageWidth);
  const proof = readFileSync(first.proofPath, "utf8");
  assert.match(proof, /href="#page-3"/);
  assert.match(proof, /class="issue-region"/);
  assert.ok(proof.includes(issue.nodeId!));
  await assert.rejects(service.publish({ id: "illustrated", revision: first.revision }), /blocks publication/i);
  const fixed = await service.patch({ id: "illustrated", baseRevision: first.revision, nodeId: issue.nodeId!,
    patch: [{ op: "replace", path: "/width", value: "125mm" }] });
  assert.equal(fixed.critic.errors.length, 0);
  await service.review({ id:"illustrated", revision:fixed.revision, reviewer:"test reader", pages:fixed.visualConfirmation.pending });
  assert.equal((await service.publish({ id: "illustrated", revision: fixed.revision })).published, fixed.revision);
});
