import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { findProjectRoot } from "@editorial/layout-engine";

test("the MCP revision tools share the persisted draft and publication state", async (t) => {
  const root = findProjectRoot();
  const doc_id = `mcp-${randomUUID()}`;
  const folder = resolve(root, ".editorial/projects", `${doc_id.slice(0, 24)}-${createHash("sha256").update(doc_id).digest("hex").slice(0, 16)}`);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--experimental-strip-types", "packages/mcp-server/src/server.ts"],
    cwd: root,
    env: { ...process.env, EDITORIAL_WORKSPACE: root },
    stderr: "pipe",
  });
  const client = new Client({ name: "revision-test", version: "1.0.0" }, { capabilities: {} });
  await client.connect(transport);
  t.after(async () => {
    await client.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: { doc_id, ...args } });
    const items = result.content as Array<{ type: string; text?: string }>;
    assert.equal(result.isError, undefined, items[0]?.text);
    assert.ok(items[0]?.text);
    return JSON.parse(items[0].text);
  };
  const listing = await client.callTool({ name: "list_editorial_templates" });
  const listingText = (listing.content as Array<{ text?: string }>)[0]?.text;
  assert.ok(listingText && JSON.parse(listingText).some((item: { id: string }) => item.id === "knowledge-book"));
  const first = await call("import_editorial_project", { markdown: "## 第一页\n\n只修改时长 25。\n\n## 次页\n\n其余不动。", mode: "a4", template: "knowledge-book" });
  assert.equal(first.template, "knowledge-book");
  assert.equal(first.pageCount, 1);
  const node = first.nodes.find((candidate: { text: string }) => candidate.text === "只修改时长 25。");
  const next = await call("patch_editorial_revision", {
    base_rev: first.revision, node_id: node.id,
    patch_json: [{ op: "replace", path: "/runs/0/text", value: "只修改时长 30。" }],
  });
  assert.deepEqual(next.pages.changed, [1]);
  assert.equal(next.templatePlan?.template, "knowledge-book");
  assert.ok(existsSync(next.proofPath));
  assert.equal((await call("status_editorial_project")).published, null);
  await call("review_editorial_pages", { revision: next.revision, reviewer:"test reader", pages:[1] });
  await call("publish_editorial_revision", { revision: next.revision });
  assert.equal((await call("show_editorial_revision")).published, next.revision);
});
