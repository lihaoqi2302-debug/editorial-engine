export interface EditorialPrimitive {
  name: string;
  purpose: string;
  source: string;
}

export const editorialPrimitives: EditorialPrimitive[] = [
  {
    name: "editorial-cover",
    purpose: "极简封面：左侧标题、强调线与元信息。",
    source: "primitives.typ",
  },
  {
    name: "editorial-marginalia",
    purpose: "侧边批注：64% 正文与 36% 批注安全槽位。",
    source: "primitives.typ",
  },
  {
    name: "editorial-pull-quote",
    purpose: "非对称引文：大字号、左侧强调线与归属。",
    source: "primitives.typ",
  },
  {
    name: "editorial-thesis-box",
    purpose: "核心论点：单一关键句的高对比容器。",
    source: "primitives.typ",
  },
  {
    name: "editorial-table",
    purpose: "学术三线表：表头实底、细分隔线。",
    source: "primitives.typ",
  },
  {
    name: "editorial-slide",
    purpose: "16:9 幻灯片：固定标题区与自适应内容区。",
    source: "primitives.typ",
  },
];
