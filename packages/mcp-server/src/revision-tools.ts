import { resolve } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RevisionService } from "@editorial/hot-patch";
import { assertWithinWorkspace, editorialTemplates } from "@editorial/layout-engine";
import { z } from "zod";

export const patchOperationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), path: z.string(), value: z.unknown() }),
  z.object({ op: z.literal("remove"), path: z.string() }),
  z.object({ op: z.literal("replace"), path: z.string(), value: z.unknown() }),
  z.object({ op: z.literal("test"), path: z.string(), value: z.unknown() }),
  z.object({ op: z.literal("move"), from: z.string(), path: z.string() }),
  z.object({ op: z.literal("copy"), from: z.string(), path: z.string() }),
]);

export const templateSchema = z.enum(editorialTemplates.map(({ id }) => id)).optional();

const doc_id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const revision = z.string().regex(/^r-\d{4,}$/);
const base_rev = revision;
const request_id = z.string().optional();

function response(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

export function registerRevisionTools(server: McpServer, root: string): void {
  const service = new RevisionService(root);
  server.registerTool("import_editorial_project", {
    description: "锁定 Markdown 原稿与本地配图，生成可校对的首个草稿。返回节点 ID、来源行和 PDF。",
    inputSchema: { doc_id, markdown: z.string(), asset_root: z.string().optional(), mode: z.enum(["a4", "deck"]).optional(), theme: z.enum(["paper", "swiss", "dark"]).optional(), template: templateSchema },
  }, async ({ doc_id, markdown, asset_root, mode, theme, template }) => response(await service.importMarkdown({
    id: doc_id, markdown, mode, theme, template,
    assetRoot: asset_root ? assertWithinWorkspace(root, resolve(root, asset_root), "asset_root") : root,
  })));

  server.registerTool("status_editorial_project", {
    description: "读取当前草稿、已签发版、修订历史和签发记录。",
    inputSchema: { doc_id },
  }, ({ doc_id }) => response(service.status(doc_id)));

  server.registerTool("show_editorial_revision", {
    description: "查看指定修订的 PDF、来源节点、可见差异页和质检报告。",
    inputSchema: { doc_id, revision: revision.optional() },
  }, ({ doc_id, revision }) => response(service.show(doc_id, revision)));

  server.registerTool("patch_editorial_revision", {
    description: "基于预期版本改一处节点，生成草稿并报告可见差异页。",
    inputSchema: { doc_id, base_rev, node_id: z.string(), patch_json: z.array(patchOperationSchema), request_id },
  }, async ({ doc_id, base_rev, node_id, patch_json, request_id }) => response(await service.patch({
    id: doc_id, baseRevision: base_rev, nodeId: node_id, patch: patch_json, requestId: request_id,
  })));

  server.registerTool("review_editorial_pages", {
    description: "记录实际审阅人已检查的页码。仅限当前修订，不可替代人工检查或覆盖阻断项。",
    inputSchema: { doc_id, revision, reviewer: z.string().trim().min(1).max(100), pages: z.array(z.number().int().positive()).nonempty() },
  }, async ({ doc_id, revision, reviewer, pages }) => response(await service.review({ id: doc_id, revision, reviewer, pages })));

  server.registerTool("publish_editorial_revision", {
    description: "签发已检查的当前草稿，校验文件和阻断项后更新发布指针。",
    inputSchema: { doc_id, revision },
  }, async ({ doc_id, revision }) => response(await service.publish({ id: doc_id, revision })));

  server.registerTool("restore_editorial_revision", {
    description: "从旧修订恢复一份新草稿。检查该草稿后可再次签发。",
    inputSchema: { doc_id, base_rev, to_rev: revision, request_id },
  }, async ({ doc_id, base_rev, to_rev, request_id }) => response(await service.restore({
    id: doc_id, baseRevision: base_rev, targetRevision: to_rev, requestId: request_id,
  })));
}
