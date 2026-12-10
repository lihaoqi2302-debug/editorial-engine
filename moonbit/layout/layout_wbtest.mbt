///|
test "table demand preserves a regular grid and expands long CJK columns" {
  assert_true(table_widths(["编号", "说明"], [["A", "短"]]) is None)
  assert_true(
    table_widths(["编号", "说明"], [
      ["A", "按项目的实际状态核对每项阶段性交付材料"],
    ])
    is Some([10, 36]),
  )
}

///|
test "book groups only compact outcomes and retains node positions" {
  let nodes_source =
    #|[{"type":"heading","depth":2,"runs":[{"type":"text","text":"交付物"}]},
    #| {"type":"paragraph","runs":[{"type":"text","text":"项目报告。"}]},
    #| {"type":"heading","depth":2,"sectionRole":"acceptance-criteria","runs":[{"type":"text","text":"评阅"}]},
    #| {"type":"paragraph","runs":[{"type":"text","text":"附上校样。"}]}]
  let nodes = @json.parse(nodes_source)
  @json.json_inspect(book_plan(nodes), content=[
    { "role": "paired-outcomes", "indices": [0, 1, 2, 3] },
  ])
  let left = items(nodes)[1]
  if left is Object(fields) {
    fields["runs"] = [
      { "type": "text", "text": "编号 SUPPLEMENTALRECORDIDENTIFIER" },
    ]
  }
  assert_true(items(book_plan(nodes)).length() == 4)
}

///|
test "deck boundaries keep title indices and the layout rhythm respects continuations" {
  let doc_source =
    #|{"subtitle":"概览","children":[{"type":"paragraph"},
    #| {"type":"heading","depth":2,"runs":[{"type":"text","text":"结果"}]},
    #| {"type":"table"}]}
  let doc = @json.parse(doc_source)
  @json.json_inspect(deck_split(doc), content=[
    { "title": "概览", "nodeIndices": [0] },
    { "title": "结果", "nodeIndices": [2], "titleIndex": 1 },
  ])
  let slides_source =
    #|[{"nodes":[{"type":"paragraph"}]},
    #| {"nodes":[{"type":"paragraph"}]},
    #| {"continued":true,"nodes":[{"type":"paragraph"}]},
    #| {"nodes":[{"type":"paragraph"}]}]
  let slides = @json.parse(slides_source)
  @json.json_inspect(deck_layouts(slides), content=[
    "standard", "standard", "standard", "statement",
  ])
}
