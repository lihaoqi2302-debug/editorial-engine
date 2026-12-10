import type { EditorialDocument, EditorialNode, EditorialTemplate } from "@editorial/semantic-schema";
import { runMoonBit } from "../../moonbit-bridge.ts";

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


export function planKnowledgeBook(document: EditorialDocument): BookSection[] {
  const plan = runMoonBit<{ role: Role; indices: number[] }[]>("book-plan", document.children);
  return plan.map(({ role, indices }) => ({
    role,
    nodes: indices.map((index) => document.children[index]),
  }));
}

export function describeTemplate(document: EditorialDocument): TemplatePlan | undefined {
  if (document.template !== "knowledge-book") return undefined;
  return {
    template: document.template,
    version: editorialTemplates[0].version,
    entries: planKnowledgeBook(document).map(({ role, nodes }) => ({ role, nodeIds: nodes.map((node) => node.id) })),
  };
}
