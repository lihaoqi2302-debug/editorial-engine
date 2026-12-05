import { nodeText, type EditorialDocument, type EditorialNode, type EditorialTemplate } from "@editorial/semantic-schema";

export const editorialTemplates = [
  {
    id: "knowledge-book", title: "知识读物", mode: "a4", version: 1,
    description: "中文章节、任务卡、阅读手册",
  },
] as const satisfies ReadonlyArray<{ id: EditorialTemplate; title: string; mode: "a4"; version: number; description: string }>;

type Role = "chapter-lead" | "section" | "narrative" | "actions" | "list" | "quote" | "figure" | "table"
  | "paired-outcomes" | "marginalia" | "native";

interface BookSection {
  role: Role;
  nodes: EditorialNode[];
}

export interface TemplatePlan {
  template: EditorialTemplate;
  version: number;
  entries: { role: Role; nodeIds: string[] }[];
}

function headingText(node: EditorialNode): string {
  return nodeText(node).trim().replace(/^[▶►◆●\s]+/u, "").replace(/[：:]$/u, "").trim();
}

function isShortProse(node: EditorialNode | undefined): boolean {
  return node?.type === "paragraph"
    && node.runs.every((run) => (run.type === "text" || run.type === "strong" || run.type === "emphasis") && !run.text.includes("\n"))
    && Array.from(nodeText(node)).length <= 100;
}

/** Keep two common closing sections together only when both fit as compact prose. */
function outcomePair(nodes: EditorialNode[], start: number): EditorialNode[] | undefined {
  const [left, text, right, standard, next] = nodes.slice(start, start + 5);
  if (left?.type !== "heading" || right?.type !== "heading" || left.depth !== right.depth) return undefined;
  if (!/^(?:产出|交付物|预期产出)$/u.test(headingText(left))
    || !/^(?:完成标准|验收标准)$/u.test(headingText(right))) return undefined;
  if (!isShortProse(text) || !isShortProse(standard)) return undefined;
  if (next && (next.type !== "heading" || next.depth > right.depth)) return undefined;
  return [left, text, right, standard];
}

export function planKnowledgeBook(document: EditorialDocument): BookSection[] {
  const groups: BookSection[] = [];
  const nodes = document.children;
  const firstContent = nodes.findIndex((node) => node.type !== "heading");
  let section = "";
  for (let index = 0; index < nodes.length; index++) {
    const pair = outcomePair(nodes, index);
    if (pair) {
      groups.push({ role: "paired-outcomes", nodes: pair });
      section = headingText(pair[2]);
      index += pair.length - 1;
      continue;
    }
    const node = nodes[index];
    let role: Role;
    switch (node.type) {
      case "heading":
        section = headingText(node);
        role = "section";
        break;
      case "paragraph":
        role = index === firstContent ? "chapter-lead" : "narrative";
        break;
      case "list":
        role = node.ordered || /^(?:最小行动|行动步骤|操作步骤|练习步骤|实践步骤|执行步骤)$/u.test(section)
          ? "actions" : "list";
        break;
      case "image":
      case "diagram":
        role = "figure";
        break;
      case "quote":
      case "table":
      case "marginalia":
        role = node.type;
        break;
      default:
        role = "native";
        break;
    }
    groups.push({ role, nodes: [node] });
  }
  return groups;
}

export function describeTemplate(document: EditorialDocument): TemplatePlan | undefined {
  if (document.template !== "knowledge-book") return undefined;
  return {
    template: document.template,
    version: editorialTemplates[0].version,
    entries: planKnowledgeBook(document).map(({ role, nodes }) => ({ role, nodeIds: nodes.map((node) => node.id) })),
  };
}
