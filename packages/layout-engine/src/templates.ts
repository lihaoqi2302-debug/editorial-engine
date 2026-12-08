import { nodeText, type EditorialDocument, type EditorialNode, type EditorialSectionRole, type EditorialTemplate } from "@editorial/semantic-schema";

export const editorialTemplates = [
  {
    id: "knowledge-book", title: "知识读物", mode: "a4", version: 1,
    description: "中文章节、任务卡、阅读手册",
  },
  { id: "technical-report", title: "技术报告", mode: "a4", version: 1, description: "方法、结果、可跨页长表与附录" },
  { id: "project-proposal", title: "项目方案", mode: "a4", version: 1, description: "里程碑、预算、风险和验收标准" },
] as const satisfies ReadonlyArray<{ id: EditorialTemplate; title: string; mode: "a4"; version: number; description: string }>;

type Role = "chapter-lead" | "section" | "narrative" | "actions" | "list" | "quote" | "figure" | "table"
  | "paired-outcomes" | "marginalia" | "native" | EditorialSectionRole;

interface BookSection {
  role: Role;
  nodes: EditorialNode[];
}

export interface TemplatePlan {
  template: EditorialTemplate;
  version: number;
  entries: { role: Role; nodeIds: string[]; reason?: string }[];
}

function roleForHeading(node: Extract<EditorialNode, { type: "heading" }>): EditorialSectionRole | undefined {
  if (node.sectionRole) return node.sectionRole;
  const title = nodeText(node).trim().replace(/^[▶►◆●\s]+/u, "").replace(/[：:]$/u, "").trim();
  if (/^(?:产出|交付物|预期产出)$/u.test(title)) return "deliverable";
  if (/^(?:完成标准|验收标准)$/u.test(title)) return "acceptance-criteria";
  if (/^(?:最小行动|行动步骤|操作步骤|练习步骤|实践步骤|执行步骤)$/u.test(title)) return "actions";
}

// Long uninterrupted Latin text can overflow even when the entire section is short.
const LONG_UNBROKEN_TEXT = /[^ \t\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{17}|[\u2060\ufeff]/u;

function isCompactText(node: Extract<EditorialNode, { type: "heading" | "paragraph" }>, limit: number): boolean {
  const text = nodeText(node);
  return Array.from(text).length <= limit && !LONG_UNBROKEN_TEXT.test(text)
    && node.runs.every((run) => (run.type === "text" || run.type === "strong" || run.type === "emphasis") && !run.text.includes("\n"));
}

/** Keep two common closing sections together only when both fit as compact prose. */
function outcomePair(nodes: EditorialNode[], start: number): EditorialNode[] | undefined {
  const [left, text, right, standard, next] = nodes.slice(start, start + 5);
  if (left?.type !== "heading" || right?.type !== "heading" || left.depth !== right.depth) return undefined;
  if (roleForHeading(left) !== "deliverable" || roleForHeading(right) !== "acceptance-criteria") return undefined;
  // The two columns form an unbreakable block, including both custom headings.
  if (!isCompactText(left, 48) || !isCompactText(right, 48)) return undefined;
  if (text?.type !== "paragraph" || standard?.type !== "paragraph"
    || !isCompactText(text, 100) || !isCompactText(standard, 100)) return undefined;
  if (next && (next.type !== "heading" || next.depth > right.depth)) return undefined;
  return [left, text, right, standard];
}

export function planKnowledgeBook(document: EditorialDocument): BookSection[] {
  const groups: BookSection[] = [];
  const nodes = document.children;
  const firstContent = nodes.findIndex((node) => node.type !== "heading");
  let sectionRole: EditorialSectionRole | undefined;
  let afterChapter = false;
  for (let index = 0; index < nodes.length; index++) {
    const pair = outcomePair(nodes, index);
    if (pair) {
      groups.push({ role: "paired-outcomes", nodes: pair });
      sectionRole = "acceptance-criteria";
      index += pair.length - 1;
      continue;
    }
    const node = nodes[index];
    let role: Role;
    switch (node.type) {
      case "heading":
        sectionRole = roleForHeading(node);
        role = sectionRole === "chapter" ? "chapter" : "section";
        afterChapter = role === "chapter";
        break;
      case "paragraph":
        role = index === firstContent || afterChapter ? "chapter-lead" : "narrative";
        afterChapter = false;
        break;
      case "list":
        role = node.ordered || sectionRole === "actions" ? "actions" : "list";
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

const proRoles = {
  "technical-report": ["summary","methods","results","appendix"],
  "project-proposal": ["summary","milestones","budget","risks","deliverable","acceptance-criteria"],
} as const;
export const proLabels: Partial<Record<Role,string>> = {
  summary:"摘要", methods:"方法", results:"结果", appendix:"附录", milestones:"里程碑",
  budget:"资源与预算", risks:"风险", deliverable:"交付物", "acceptance-criteria":"验收",
};
const inferredRoles: Record<string,EditorialSectionRole> = {
  "摘要":"summary","执行摘要":"summary","研究方法":"methods","方法":"methods","结果":"results",
  "测量结果":"results","附录":"appendix","里程碑":"milestones","预算":"budget","风险":"risks","验收标准":"acceptance-criteria","交付物":"deliverable",
};
export function planProfessional(document: EditorialDocument): (BookSection & {reason:string})[] {
  const template = document.template;
  if (template !== "technical-report" && template !== "project-proposal") return [];
  return document.children.map(node => {
    let role:Role = "native";
    let reason = "保留原始内容与源顺序，使用标准流式版面。";
    if (node.type === "heading") {
      const section = node.sectionRole ?? inferredRoles[nodeText(node).trim().replace(/[：:]$/u,"")];
      if (section && (proRoles[template] as readonly string[]).includes(section)) {
        role = section; reason = node.sectionRole ? "采用作者明示的章节角色，与标题措辞无关。" : "根据完全匹配的标准章节标题选择角色。";
      } else { role = "section"; reason = "没有适用的章节角色；保留原标题和层级。"; }
    } else if (node.type === "table") { role = "table"; reason = "使用可跨页表格和重复表头，不锁定整块。"; }
    else if (node.type === "image" || node.type === "diagram") { role = "figure"; reason = "保留图注与图文次序，技术插图等比缩放。"; }
    else if (node.type === "paragraph") role = "narrative";
    return { role, nodes:[node], reason };
  });
}

export function describeTemplate(document: EditorialDocument): TemplatePlan | undefined {
  if (!document.template) return undefined;
  if (document.template !== "knowledge-book") return { template: document.template, version: 1,
    entries: planProfessional(document).map(({role,nodes,reason}) => ({role,nodeIds:nodes.map(n => n.id),reason})) };
  return {
    template: document.template,
    version: editorialTemplates[0].version,
    entries: planKnowledgeBook(document).map(({ role, nodes }) => ({ role, nodeIds: nodes.map((node) => node.id) })),
  };
}
