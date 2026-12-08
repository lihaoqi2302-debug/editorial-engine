import { z } from "zod";

export const editorialModeSchema = z.enum(["a4", "deck"]);
export const editorialThemeSchema = z.enum(["paper", "swiss", "dark"]);
export const editorialTemplateSchema = z.enum(["knowledge-book", "technical-report", "project-proposal"]);
export const editorialSectionRoleSchema = z.enum(["actions", "deliverable", "acceptance-criteria", "chapter", "summary", "methods", "results", "appendix", "milestones", "budget", "risks"]);

const typstLengthSchema = z.string().regex(/^\d+(?:\.\d+)?(?:%|mm|cm|pt)$/, "Length must use %, mm, cm or pt");
const advancedFitSchema = z.enum(["cover", "contain", "stretch"]);
const advancedAlignXSchema = z.enum(["left", "center", "right"]);
const advancedAlignYSchema = z.enum(["top", "center", "bottom"]);

export const inlineRunSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("strong"), text: z.string() }),
  z.object({ type: z.literal("emphasis"), text: z.string() }),
  z.object({ type: z.literal("code"), text: z.string() }),
  z.object({ type: z.literal("link"), text: z.string(), href: z.string() }),
  z.object({
    type: z.literal("image"),
    src: z.string(),
    alt: z.string().default(""),
    width: z.string().optional(),
    href: z.string().optional(),
  }),
]);

/** Ordered block content allowed inside a marginalia body. */
export const marginaliaBlockSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("paragraph"),
    runs: z.array(inlineRunSchema),
  }),
  z.object({
    type: z.literal("list"),
    ordered: z.boolean(),
    start: z.number().int().positive().optional(),
    items: z.array(z.array(inlineRunSchema)).min(1),
  }),
  z.object({
    type: z.literal("table"),
    headers: z.array(z.string()),
    rows: z.array(z.array(z.string())),
  }),
  z.object({
    type: z.literal("image"),
    src: z.string(),
    alt: z.string().default(""),
    width: z.string().optional(),
    caption: z.string().optional(),
  }),
]);

export const crossGridCellSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("article"),
    label: z.string().min(1),
    title: z.string().min(1),
    body: z.array(inlineRunSchema).min(1),
  }),
  z.object({
    kind: z.literal("image"),
    src: z.string().min(1),
    alt: z.string().default(""),
    height: typstLengthSchema.optional(),
    fit: advancedFitSchema.optional(),
    alignX: advancedAlignXSchema.optional(),
    alignY: advancedAlignYSchema.optional(),
    caption: z.string().optional(),
    border: z.boolean().optional(),
  }),
]);

export const editorialNodeSchema = z.discriminatedUnion("type", [
  z.object({
    id: z.string().min(1),
    type: z.literal("heading"),
    depth: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6)]),
    runs: z.array(inlineRunSchema),
    sectionRole: editorialSectionRoleSchema.optional(),
    continuation: z.object({
      of: z.string().min(1),
      part: z.number().int().positive(),
    }).optional(),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("paragraph"),
    runs: z.array(inlineRunSchema),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("list"),
    ordered: z.boolean(),
    start: z.number().int().positive().optional(),
    /**
     * An item is its inline runs, or an object carrying those runs plus the blocks nested in
     * the item (a sub-list, further paragraphs, code, quotes, ...). Simple items keep the bare
     * array, so existing lists and their content-hash IDs are unchanged.
     */
    items: z.array(z.union([
      z.array(inlineRunSchema),
      z.object({
        runs: z.array(inlineRunSchema),
        // A getter, not z.lazy: it is the only form TypeScript can infer through the cycle.
        get blocks() {
          return z.array(editorialNodeSchema).optional();
        },
      }),
    ])),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("quote"),
    runs: z.array(inlineRunSchema),
    attribution: z.string().optional(),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("code"),
    lang: z.string().optional(),
    text: z.string(),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("table"),
    headers: z.array(z.string()),
    rows: z.array(z.array(z.string())),
    widths: z.array(z.number()).optional(),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("image"),
    src: z.string(),
    alt: z.string().default(""),
    width: z.string().optional(),
    caption: z.string().optional(),
  }),
  z.object({ id: z.string().min(1), type: z.literal("divider") }),
  z.object({ id: z.string().min(1), type: z.literal("pagebreak") }),
  z.object({
    id: z.string().min(1),
    type: z.literal("callout"),
    title: z.string(),
    runs: z.array(inlineRunSchema),
    tone: z.enum(["neutral", "accent", "muted"]).default("neutral"),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("marginalia"),
    body: z.array(marginaliaBlockSchema).min(1),
    note: z.array(inlineRunSchema).min(1).refine(
      (runs) => runs.some((run) => run.type === "image" || run.text.trim().length > 0),
      "Marginalia note must contain text or an image",
    ),
    label: z.string().trim().min(1).optional(),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("advanced-image"),
    src: z.string().min(1),
    alt: z.string().default(""),
    width: typstLengthSchema.optional(),
    height: typstLengthSchema,
    fit: advancedFitSchema.optional(),
    alignX: advancedAlignXSchema.optional(),
    alignY: advancedAlignYSchema.optional(),
    caption: z.string().optional(),
    border: z.boolean().optional(),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("feature-spread"),
    kicker: z.string().min(1),
    title: z.string().min(1),
    body: z.array(inlineRunSchema).min(1),
    continuation: z.array(inlineRunSchema).min(1).optional(),
    continuationTitle: z.string().min(1).optional(),
    image: z.object({
      src: z.string().min(1),
      alt: z.string().default(""),
      fit: advancedFitSchema.optional(),
      caption: z.string().optional(),
    }),
    imageRatio: z.number().gt(0).lt(1).optional(),
    gap: typstLengthSchema.optional(),
    height: typstLengthSchema.optional(),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("thesis-page"),
    statement: z.array(inlineRunSchema).min(1),
    kicker: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    support: z.array(inlineRunSchema).min(1).optional(),
    attribution: z.string().min(1).optional(),
    number: z.string().min(1).optional(),
    height: typstLengthSchema.optional(),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("cross-grid"),
    cells: z.tuple([crossGridCellSchema, crossGridCellSchema, crossGridCellSchema, crossGridCellSchema]),
    height: typstLengthSchema.optional(),
    gutter: typstLengthSchema.optional(),
    rowRatio: z.number().positive().optional(),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("diagram"),
    kind: z.enum(["flow", "svg", "cetz", "architecture", "timeline", "steps", "bars", "kpi"]),
    title: z.string().optional(),
    src: z.string().optional(),
    nodes: z.array(z.string()).optional(),
    edges: z.array(z.tuple([z.string(), z.string()])).optional(),
    layers: z.array(z.object({ label: z.string(), items: z.array(z.string()) })).optional(),
    events: z.array(z.object({ date: z.string(), label: z.string(), description: z.string().optional() })).optional(),
    items: z.array(z.union([z.string(), z.object({ label: z.string(), description: z.string().optional() })])).optional(),
    labels: z.array(z.string()).optional(),
    values: z.array(z.number()).optional(),
    unit: z.string().optional(),
    metrics: z.array(z.object({ label: z.string(), value: z.union([z.string(), z.number()]), unit: z.string().optional(), note: z.string().optional() })).optional(),
    caption: z.string().optional(),
  }),
]);

/** Stable IDs double as file names. Keep them portable and forbid path syntax at the trust boundary. */
export const editorialDocumentIdSchema = z.string().regex(
  /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
  "Document id may contain only letters, digits, dots, underscores and hyphens, and must start with a letter or digit",
);

export const editorialDocumentSchema = z.object({
  id: editorialDocumentIdSchema,
  title: z.string(),
  subtitle: z.string().optional(),
  author: z.string().optional(),
  mode: editorialModeSchema,
  theme: editorialThemeSchema,
  template: editorialTemplateSchema.optional(),
  // An ISO 639 code, the only form Typst's `text.lang` accepts; it reaches the typesetter.
  language: z.string().regex(/^[A-Za-z]{2,3}$/, "Language must be a two- or three-letter ISO 639 code such as zh or en").default("zh"),
  children: z.array(editorialNodeSchema),
}).refine((document) => document.template === undefined || document.mode === "a4", {
  path: ["template"], message: "A whole-document template requires A4 mode",
});

export type EditorialMode = z.infer<typeof editorialModeSchema>;
export type EditorialSectionRole = z.infer<typeof editorialSectionRoleSchema>;
export type EditorialTemplate = z.infer<typeof editorialTemplateSchema>;
export type EditorialTheme = z.infer<typeof editorialThemeSchema>;
export type InlineRun = z.infer<typeof inlineRunSchema>;
export type ListItem = Extract<EditorialNode, { type: "list" }>["items"][number];
export type MarginaliaBlock = z.infer<typeof marginaliaBlockSchema>;
export type EditorialNode = z.infer<typeof editorialNodeSchema>;
export type EditorialDocument = z.infer<typeof editorialDocumentSchema>;

export function textFromRuns(runs: InlineRun[]): string {
  return runs
    .map((run) => {
      if (run.type === "image") return run.alt;
      return run.text;
    })
    .join("");
}

/** Flattens one marginalia body block into plain text for search, critic and metrics. */
export function marginaliaBlockText(block: MarginaliaBlock): string {
  switch (block.type) {
    case "paragraph":
      return textFromRuns(block.runs);
    case "list":
      return block.items.map(textFromRuns).join("\n");
    case "table":
      return [...block.headers, ...block.rows.flat()].join("\n");
    case "image":
      return [block.alt, block.caption ?? ""].filter(Boolean).join("\n");
  }
}

/** Flattens the ordered marginalia body blocks into plain text. */
export function marginaliaBodyText(body: MarginaliaBlock[]): string {
  return body.map(marginaliaBlockText).join("\n");
}

/** The inline content of a list item, in either item shape. */
export function listItemRuns(item: ListItem): InlineRun[] {
  return Array.isArray(item) ? item : item.runs;
}

/** The nested blocks that follow a list item's own paragraph (empty for the bare-runs shape). */
export function listItemBlocks(item: ListItem): EditorialNode[] {
  return Array.isArray(item) ? [] : item.blocks ?? [];
}

export function walkNodes(document: EditorialDocument): EditorialNode[] {
  return document.children.flatMap((node) => [node]);
}

export function findNode(document: EditorialDocument, nodeId: string): EditorialNode | undefined {
  return document.children.find((node) => node.id === nodeId);
}

/** Flattens one block, including the blocks nested in list items, into plain text. */
export function nodeText(node: EditorialNode): string {
  const chunks: string[] = [];
  switch (node.type) {
    case "heading":
    case "paragraph":
    case "quote":
      chunks.push(textFromRuns(node.runs));
      break;
    case "list":
      for (const item of node.items) {
        chunks.push(textFromRuns(listItemRuns(item)), ...listItemBlocks(item).map(nodeText));
      }
      break;
    case "callout":
      chunks.push(node.title, textFromRuns(node.runs));
      break;
    case "marginalia":
      chunks.push(marginaliaBodyText(node.body), node.label ?? "", textFromRuns(node.note));
      break;
    case "code":
      chunks.push(node.text);
      break;
    case "table":
      chunks.push(...node.headers, ...node.rows.flat());
      break;
    case "image":
      chunks.push(node.alt, node.caption ?? "");
      break;
    case "advanced-image":
      chunks.push(node.alt, node.caption ?? "");
      break;
    case "feature-spread":
      chunks.push(
        node.kicker,
        node.title,
        textFromRuns(node.body),
        node.continuationTitle ?? "",
        node.continuation ? textFromRuns(node.continuation) : "",
        node.image.alt,
        node.image.caption ?? "",
      );
      break;
    case "thesis-page":
      chunks.push(
        textFromRuns(node.statement),
        node.kicker ?? "",
        node.title ?? "",
        node.support ? textFromRuns(node.support) : "",
        node.attribution ?? "",
        node.number ?? "",
      );
      break;
    case "cross-grid":
      for (const cell of node.cells) {
        chunks.push(
          cell.kind === "article"
            ? `${cell.label}\n${cell.title}\n${textFromRuns(cell.body)}`
            : `${cell.alt}\n${cell.caption ?? ""}`,
        );
      }
      break;
    case "diagram":
      chunks.push(node.title ?? "", node.caption ?? "", ...(node.nodes ?? []));
      break;
    default:
      break;
  }
  return chunks.filter(Boolean).join("\n");
}

export function documentText(document: EditorialDocument): string {
  const chunks: string[] = [document.title, document.subtitle ?? "", document.author ?? ""];
  chunks.push(...document.children.map(nodeText));
  return chunks.filter(Boolean).join("\n");
}
