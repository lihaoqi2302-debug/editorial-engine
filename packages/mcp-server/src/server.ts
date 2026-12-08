#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { applyVlmReview, criticDocument, runVlmCritic, type VlmReport } from "@editorial/critic";
import { DocumentStore, patchDocumentNode, type JsonPatchOperation } from "@editorial/hot-patch";
import {
  assertWithinWorkspace,
  editorialTemplates,
  checkedWorkspacePath,
  findDeckSlideNumber,
  findProjectRoot,
  parseMarkdown,
  realPathOfNearestExisting,
  renderDocumentAsync,
  replaceDeckSlide,
  withDocumentQueue,
} from "@editorial/layout-engine";

import { patchOperationSchema, registerRevisionTools, templateSchema } from "./revision-tools.ts";

/**
 * Resolves a tool argument against the workspace with real-path semantics: a junction or symlink
 * inside the workspace must not let assets or outputs reach outside of it.
 */
function safePath(workspaceReal: string, candidate: string, label: string): string {
  return assertWithinWorkspace(workspaceReal, resolve(workspaceReal, candidate), label, ({ label: name, target, realPath }) =>
    `${name} must stay inside the workspace: ${target} (resolved real path: ${realPath})`);
}

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

export function createEditorialMcpServer(root = findProjectRoot(process.env.EDITORIAL_WORKSPACE ?? process.cwd())) {
  const server = new McpServer({ name: "editorial-engine", version: "0.1.0" });
  // Resolved once per server: every tool argument is checked against this real workspace root.
  const workspaceReal = realPathOfNearestExisting(root);
  // The document store writes beneath a fixed internal directory, which can itself be a junction.
  const store = new DocumentStore(checkedWorkspacePath(workspaceReal, root, "workspace"));
  checkedWorkspacePath(workspaceReal, resolve(workspaceReal, ".editorial/documents"), "document store");

  server.registerTool(
    "render_editorial_pdf",
    {
      title: "Render Editorial PDF",
      description: "从 Markdown 生成 A4 或 16:9 Typst PDF、逐页预览与确定性质检报告。",
      inputSchema: {
        markdown: z.string().describe("Markdown 正文，可包含 front matter 与 diagram 代码块"),
        mode: z.enum(["a4", "deck"]).optional(),
        theme: z.enum(["paper", "swiss", "dark"]).optional(),
        template: templateSchema,
        enable_vlm: z.boolean().optional().describe("启用可选 VLM 视觉复核；需要配置 EDITORIAL_VLM_* 环境变量"),
        doc_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/).optional(),
        asset_root: z.string().optional(),
        output: z.string().optional(),
      },
    },
    async ({ markdown, mode, theme, template, enable_vlm, doc_id, asset_root, output }) => {
      const document = parseMarkdown(markdown, { id: doc_id, mode, theme, template });
      return await withDocumentQueue(workspaceReal, document.id, async () => {
      const assetRoot = asset_root ? safePath(workspaceReal, asset_root, "asset_root") : workspaceReal;
      const pdfPath = safePath(workspaceReal, output ?? `dist/${document.id}.pdf`, "output");
      // Async entry point: slide measurement and PDF compilation overlap inside the render.
      const rendered = await renderDocumentAsync(document, { root, assetRoot, output: pdfPath });
      const renderedDocument = rendered.renderedDocument;
      const critic = criticDocument(renderedDocument, {
        root,
        assetRoot,
        pdfPath,
        deckMeasurements: rendered.measurementPath && existsSync(rendered.measurementPath)
          ? JSON.parse(readFileSync(rendered.measurementPath, "utf8"))
          : undefined,
      });
      store.save(renderedDocument);
      if (rendered.reflow?.changed) store.saveReflowMap(renderedDocument.id, rendered.reflow.sourceNodeMap);
      else store.clearReflowMap(renderedDocument.id);
      const vlmConfigured = Boolean(process.env.EDITORIAL_VLM_BASE_URL && process.env.EDITORIAL_VLM_MODEL);
      let vlmReport: VlmReport | undefined;
      let vlmError: string | undefined;
      if (enable_vlm && vlmConfigured) {
        try {
          vlmReport = await runVlmCritic(renderedDocument, rendered.previewPaths, {
            baseUrl: process.env.EDITORIAL_VLM_BASE_URL!,
            model: process.env.EDITORIAL_VLM_MODEL!,
            expectedPageCount: rendered.pageCount,
            apiKey: process.env.EDITORIAL_VLM_API_KEY,
            maxPages: process.env.EDITORIAL_VLM_MAX_PAGES ? Number(process.env.EDITORIAL_VLM_MAX_PAGES) : undefined,
          });
        } catch (error) {
          vlmError = (error as Error).message;
        }
      }
      if (vlmReport) applyVlmReview(critic, vlmReport);
      return textResult({
        ...rendered,
        critic,
        vlm: {
          requested: Boolean(enable_vlm),
          configured: vlmConfigured,
          status: !enable_vlm ? "disabled" : !vlmConfigured ? "not-configured" : vlmReport ? critic.visualReview.status : "error",
          report: vlmReport,
          error: vlmError,
        },
      });
      });
    },
  );

  server.registerTool(
    "patch_document_node",
    {
      title: "Patch Document Node",
      description: "按稳定节点 ID 对语义 AST 执行 JSON Patch；16:9 仅重编并替换目标页，A4 整篇重编。",
      inputSchema: {
        doc_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
        node_id: z.string(),
        patch_json: z.array(patchOperationSchema),
        asset_root: z.string().optional(),
        output: z.string().optional(),
      },
    },
    async ({ doc_id, node_id, patch_json, asset_root, output }) => {
      return await withDocumentQueue(workspaceReal, doc_id, async () => {
      const document = store.load(doc_id);
      let patched: ReturnType<typeof patchDocumentNode>;
      try {
        patched = patchDocumentNode(document, node_id, patch_json as JsonPatchOperation[]);
      } catch (error) {
        // Own members only: a node id such as `constructor` must not read something inherited.
        const reflowMap = store.loadReflowMap(doc_id);
        const fragments = reflowMap && Object.hasOwn(reflowMap, node_id) ? reflowMap[node_id] : undefined;
        if (fragments?.length) {
          throw new Error(`节点 ${node_id} 已因自动拆页拆分为多个片段，请针对以下片段 ID 之一执行 Patch：${fragments.join("、")}`);
        }
        throw error;
      }
      const slideNumber = patched.document.mode === "deck" ? findDeckSlideNumber(patched.document, node_id) : undefined;
      const assetRoot = asset_root ? safePath(workspaceReal, asset_root, "asset_root") : workspaceReal;
      const pdfPath = safePath(workspaceReal, output ?? `dist/${doc_id}.pdf`, "output");
      const rendered = document.mode === "deck"
        ? await replaceDeckSlide(patched.document, slideNumber!, { root, assetRoot, output: pdfPath })
        // A4 documents cannot hot-patch a single page, so they recompile the whole document; the
        // async path overlaps measurement and compilation where a deck document would.
        : await renderDocumentAsync(patched.document, { root, assetRoot, output: pdfPath, preview: false });
      const finalDocument = rendered.renderedDocument;
      const critic = criticDocument(finalDocument, {
        root,
        assetRoot,
        pdfPath,
        deckMeasurements: rendered.measurementPath && existsSync(rendered.measurementPath)
          ? JSON.parse(readFileSync(rendered.measurementPath, "utf8"))
          : undefined,
      });
      store.save(finalDocument);
      if (rendered.hotPatch?.applied) {
        // Hot replacement keeps the existing page tree, so the last full-render split map stays valid.
      } else if (rendered.reflow?.changed) {
        store.saveReflowMap(doc_id, rendered.reflow.sourceNodeMap);
      } else {
        store.clearReflowMap(doc_id);
      }
      return textResult({
        ...rendered,
        patch: {
          nodeId: patched.nodeId,
          operationCount: patched.operationCount,
          durationMs: patched.durationMs,
        },
        critic,
      });
      });
    },
  );

  server.registerTool("list_editorial_templates", {
    description: "列出可用于整份文书的模板、兼容介质与版本。",
    inputSchema: {},
  }, () => textResult(editorialTemplates));
  registerRevisionTools(server, workspaceReal);
  return server;
}

export async function main(): Promise<void> {
  const server = createEditorialMcpServer();
  await server.connect(new StdioServerTransport());
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
// npm invokes the entry through a workspace junction or .bin symlink.
if (invokedPath && existsSync(invokedPath) && realpathSync(invokedPath) === realpathSync(fileURLToPath(import.meta.url))) {
  await main();
}
