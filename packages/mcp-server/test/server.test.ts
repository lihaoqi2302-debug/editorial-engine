import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { findProjectRoot } from "@editorial/layout-engine";

test("MCP renders and hot-patches a document", async () => {
  const root = findProjectRoot();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--experimental-strip-types", "packages/mcp-server/src/server.ts"],
    cwd: root,
    env: { ...process.env, EDITORIAL_WORKSPACE: root },
    stderr: "pipe",
  });
  const client = new Client({ name: "editorial-engine-test", version: "0.1.0" }, { capabilities: {} });
  await client.connect(transport);
  try {
    const rendered = await client.callTool({
      name: "render_editorial_pdf",
      arguments: {
        doc_id: "mcp-test",
        markdown: "## 标题\n\n原始正文",
        mode: "a4",
        theme: "paper",
        output: ".editorial/test-output/mcp.pdf",
      },
    });
    const renderedContent = rendered.content as Array<{ type: string; text?: string }>;
    const renderedText = renderedContent.find((item) => item.type === "text");
    assert.ok(renderedText?.text);
    const renderedJson = JSON.parse(renderedText.text);
    assert.equal(renderedJson.documentId, "mcp-test");
    assert.ok(renderedJson.pageCount >= 1);

    const originalAst = JSON.parse(readFileSync(renderedJson.astPath, "utf8"));
    const paragraph = originalAst.children.find((node: { type: string }) => node.type === "paragraph");
    assert.ok(paragraph);

    const patched = await client.callTool({
      name: "patch_document_node",
      arguments: {
        doc_id: "mcp-test",
        node_id: paragraph.id,
        patch_json: [{ op: "replace", path: "/runs/0/text", value: "MCP 热修补后的正文" }],
        output: ".editorial/test-output/mcp.pdf",
      },
    });
    const patchedContent = patched.content as Array<{ type: string; text?: string }>;
    const patchedText = patchedContent.find((item) => item.type === "text");
    assert.ok(patchedText?.text);
    const patchedJson = JSON.parse(patchedText.text);
    assert.equal(patchedJson.patch.nodeId, paragraph.id);
    assert.equal(patchedJson.patch.operationCount, 1);
    assert.ok(patchedJson.patch.durationMs < 1000);
    assert.equal(patchedJson.pageScope, "document");

    const deckMarkdown = "## 第一页\n\n保持不变\n\n## 第二页\n\n中间内容\n\n## 第三页\n\n原始内容";
    const deckRendered = await client.callTool({
      name: "render_editorial_pdf",
      arguments: {
        doc_id: "mcp-deck-test",
        markdown: deckMarkdown,
        mode: "deck",
        output: ".editorial/test-output/mcp-deck.pdf",
      },
    });
    const deckRenderedText = (deckRendered.content as Array<{ type: string; text?: string }>)
      .find((item) => item.type === "text");
    assert.ok(deckRenderedText?.text);
    const deckRenderedJson = JSON.parse(deckRenderedText.text);
    const deckAst = JSON.parse(readFileSync(deckRenderedJson.astPath, "utf8"));
    const deckTarget = deckAst.children.find(
      (node: { type: string; runs?: Array<{ text: string }> }) => node.type === "paragraph" && node.runs?.[0]?.text === "原始内容",
    );
    assert.ok(deckTarget);

    const deckPatched = await client.callTool({
      name: "patch_document_node",
      arguments: {
        doc_id: "mcp-deck-test",
        node_id: deckTarget.id,
        patch_json: [{ op: "replace", path: "/runs/0/text", value: "仅替换第三页" }],
        output: ".editorial/test-output/mcp-deck.pdf",
      },
    });
    const deckPatchedText = (deckPatched.content as Array<{ type: string; text?: string }>)
      .find((item) => item.type === "text");
    assert.ok(deckPatchedText?.text);
    const deckPatchedJson = JSON.parse(deckPatchedText.text);
    assert.equal(deckPatchedJson.pageScope, "slide");
    assert.equal(deckPatchedJson.slideIndex, 3);
    assert.equal(deckPatchedJson.pageCount, 3);
    assert.equal(deckPatchedJson.previewPaths.length, 1);
    const slideTypst = readFileSync(deckPatchedJson.typstPath, "utf8");
    assert.ok(slideTypst.includes("第三页"));
    assert.ok(slideTypst.includes("仅替换第三页"));
    assert.ok(!slideTypst.includes("第一页"));
    assert.ok(slideTypst.includes("#editorial-slide-statement("));
    assert.ok(!slideTypst.includes("#editorial-slide("));
    const measurementTypst = readFileSync(deckPatchedJson.measurementTypstPath, "utf8");
    assert.ok(measurementTypst.includes('"statement"'));
    assert.equal(deckPatchedJson.deckMeasurements.length, 3);
    assert.equal(deckPatchedJson.deckMeasurements[2].layout, "statement");
    assert.equal(deckPatchedJson.critic.metrics.physicalMeasurement.status, "complete");
    assert.equal(deckPatchedJson.critic.metrics.slideMeasurements.length, 3);
  } finally {
    await client.close();
  }
});

test("MCP keeps the stored AST aligned with the reflowed PDF", async () => {
  const root = findProjectRoot();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--experimental-strip-types", "packages/mcp-server/src/server.ts"],
    cwd: root,
    env: { ...process.env, EDITORIAL_WORKSPACE: root },
    stderr: "pipe",
  });
  const client = new Client({ name: "editorial-engine-reflow-test", version: "0.1.0" }, { capabilities: {} });
  await client.connect(transport);
  try {
    const markdown = `## 溢出页\n\n${"很长的正文".repeat(300)}`;
    const rendered = await client.callTool({
      name: "render_editorial_pdf",
      arguments: {
        doc_id: "mcp-reflow-test",
        markdown,
        mode: "deck",
        output: ".editorial/test-output/mcp-reflow.pdf",
      },
    });
    const renderedText = (rendered.content as Array<{ type: string; text?: string }>).find((item) => item.type === "text");
    assert.ok(renderedText?.text);
    const renderedJson = JSON.parse(renderedText.text);
    assert.ok(renderedJson.reflow?.changed);
    assert.ok(renderedJson.pageCount >= 2);
    const ast = JSON.parse(readFileSync(renderedJson.astPath, "utf8"));
    assert.deepEqual(renderedJson.renderedDocument, ast);
    const stored = JSON.parse(readFileSync(resolve(root, ".editorial/documents/mcp-reflow-test.json"), "utf8"));
    assert.deepEqual(stored, ast);
    assert.equal(renderedJson.critic.metrics.slides, renderedJson.pageCount);
    assert.equal(renderedJson.critic.metrics.slideMeasurements.length, renderedJson.pageCount);

    const sourceNodeMap = renderedJson.reflow.sourceNodeMap as Record<string, string[]>;
    const sourceId = Object.keys(sourceNodeMap)[0];
    assert.ok(sourceId);
    const fragments = sourceNodeMap[sourceId];
    assert.ok(fragments.length >= 2);
    const fragmentId = fragments[fragments.length - 1];

    const fragmentPatched = await client.callTool({
      name: "patch_document_node",
      arguments: {
        doc_id: "mcp-reflow-test",
        node_id: fragmentId,
        patch_json: [{ op: "replace", path: "/runs/0/text", value: "片段修补完成" }],
        output: ".editorial/test-output/mcp-reflow.pdf",
      },
    });
    const fragmentPatchedText = (fragmentPatched.content as Array<{ type: string; text?: string }>)
      .find((item) => item.type === "text");
    assert.ok(fragmentPatchedText?.text);
    const fragmentPatchedJson = JSON.parse(fragmentPatchedText.text);
    assert.equal(fragmentPatchedJson.pageScope, "slide");
    assert.equal(fragmentPatchedJson.hotPatch?.applied, true);
    assert.equal(fragmentPatchedJson.pageCount, renderedJson.pageCount);

    const rejected = await client.callTool({
      name: "patch_document_node",
      arguments: {
        doc_id: "mcp-reflow-test",
        node_id: sourceId,
        patch_json: [{ op: "replace", path: "/runs/0/text", value: "不应写入" }],
      },
    });
    assert.equal(rejected.isError, true);
    const rejectedText = (rejected.content as Array<{ type: string; text?: string }>).find((item) => item.type === "text");
    const rejectedMessage = rejectedText?.text ?? "";
    assert.ok(rejectedMessage.includes("片段"));
    for (const fragment of fragments) assert.ok(rejectedMessage.includes(fragment));
  } finally {
    await client.close();
  }
});

test("MCP rejects tool paths that escape the workspace through a junction", async (t) => {
  const root = findProjectRoot();
  // A junction inside the workspace that points at a real directory outside of it: lexically the
  // tool arguments look like plain workspace-relative paths, so only a realpath check catches them.
  const outsideDir = mkdtempSync(join(tmpdir(), "editorial-mcp-boundary-"));
  const linkName = `mcp-outside-link-${process.pid}-${Date.now()}`;
  const linkPath = resolve(root, ".editorial/tmp", linkName);
  mkdirSync(dirname(linkPath), { recursive: true });
  try {
    symlinkSync(outsideDir, linkPath, "junction");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown";
    rmSync(outsideDir, { recursive: true, force: true });
    if (code === "EPERM" || code === "EACCES" || code === "ENOTSUP" || code === "UNKNOWN") {
      t.skip(`cannot create a junction on this platform (${code}); boundary test skipped: ${(error as Error).message}`);
      return;
    }
    throw error;
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--experimental-strip-types", "packages/mcp-server/src/server.ts"],
    cwd: root,
    env: { ...process.env, EDITORIAL_WORKSPACE: root },
    stderr: "pipe",
  });
  const client = new Client({ name: "editorial-engine-boundary-test", version: "0.1.0" }, { capabilities: {} });
  await client.connect(transport);
  const messageOf = (result: unknown): string => {
    const content = ((result as { content?: unknown }).content ?? []) as Array<{ type: string; text?: string }>;
    return content.find((item) => item.type === "text")?.text ?? "";
  };
  try {
    const rejectedOutput = await client.callTool({
      name: "render_editorial_pdf",
      arguments: {
        doc_id: "mcp-boundary-test",
        markdown: "## 边界\n\n正文内容",
        mode: "a4",
        output: `.editorial/tmp/${linkName}/escaped.pdf`,
      },
    });
    assert.equal(rejectedOutput.isError, true, "output escaping through a junction must be rejected");
    assert.match(messageOf(rejectedOutput), /output must stay inside the workspace/);
    assert.equal(existsSync(resolve(outsideDir, "escaped.pdf")), false, "nothing may be written outside the workspace");

    const rejectedAssetRoot = await client.callTool({
      name: "render_editorial_pdf",
      arguments: {
        doc_id: "mcp-boundary-test",
        markdown: "## 边界\n\n正文内容",
        mode: "a4",
        asset_root: `.editorial/tmp/${linkName}`,
        output: ".editorial/test-output/mcp-boundary.pdf",
      },
    });
    assert.equal(rejectedAssetRoot.isError, true, "asset_root escaping through a junction must be rejected");
    assert.match(messageOf(rejectedAssetRoot), /asset_root must stay inside the workspace/);

    for (const docId of ["../mcp-id-escape", "nested/id", "C:/mcp-id-escape"]) {
      const rejectedId = await client.callTool({
        name: "render_editorial_pdf",
        arguments: {
          doc_id: docId,
          markdown: "## 边界\n\n不得写盘",
          mode: "a4",
          output: ".editorial/test-output/mcp-id-boundary.pdf",
        },
      });
      assert.equal(rejectedId.isError, true, `path-like document id must be rejected: ${docId}`);
      assert.equal(existsSync(resolve(outsideDir, "mcp-id-escape.typ")), false);
    }
  } finally {
    await client.close();
    try {
      // rmdir removes the reparse point only; the external target is never touched.
      rmdirSync(linkPath);
    } catch {
      rmSync(linkPath, { recursive: false, force: true });
    }
    assert.equal(existsSync(linkPath), false, "junction link must be removed");
    assert.equal(existsSync(outsideDir), true, "external target directory must survive junction removal");
    rmSync(outsideDir, { recursive: true, force: true });
  }
});
