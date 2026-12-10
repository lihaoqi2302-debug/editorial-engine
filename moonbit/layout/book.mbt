///|
fn heading_role(node : Json) -> String {
  match field(node, "sectionRole") {
    String(role) => return role
    _ => ()
  }
  let title = trim_editorial_space(inline_text(node))
  let mut start = title.length()
  for index, char in title.iter2() {
    if !is_editorial_space(char) && !"▶►◆●".contains_char(char) {
      start = index
      break
    }
  }
  let title = title[start:]
  let title = match title.strip_suffix("：") {
    Some(value) => value
    None => title.strip_suffix(":").unwrap_or(title)
  }
  match trim_editorial_space(title.to_owned()).to_owned() {
    "产出" | "交付物" | "预期产出" => "deliverable"
    "完成标准" | "验收标准" => "acceptance-criteria"
    "最小行动"
    | "行动步骤"
    | "操作步骤"
    | "练习步骤"
    | "实践步骤"
    | "执行步骤" => "actions"
    _ => ""
  }
}

///|
fn compact_text(node : Json, limit : Int32) -> Bool {
  let value = inline_text(node)
  if value.char_length() > limit {
    return false
  }
  let mut consecutive = 0
  for char in value {
    if char == '\u{2060}' || char == '\u{feff}' {
      return false
    }
    if char == ' ' || char == '\t' || is_east_asian_script(char) {
      consecutive = 0
    } else {
      consecutive += 1
      if consecutive >= 17 {
        return false
      }
    }
  }
  items(field(node, "runs")).all(run => {
    match node_type(run) {
      "text" | "strong" | "emphasis" =>
        !text(field(run, "text")).contains_char('\n')
      _ => false
    }
  })
}

///|
fn outcome_pair(nodes : Array[Json], index : Int32) -> Bool {
  if index + 3 >= nodes.length() {
    return false
  }
  let left = nodes[index]
  let body = nodes[index + 1]
  let right = nodes[index + 2]
  let standard = nodes[index + 3]
  let depth = field(right, "depth")
  if node_type(left) != "heading" ||
    node_type(right) != "heading" ||
    field(left, "depth") != depth ||
    heading_role(left) != "deliverable" ||
    heading_role(right) != "acceptance-criteria" ||
    node_type(body) != "paragraph" ||
    node_type(standard) != "paragraph" {
    return false
  }
  if index + 4 < nodes.length() {
    let next = nodes[index + 4]
    if node_type(next) != "heading" ||
      number(field(next, "depth")) > number(depth) {
      return false
    }
  }
  compact_text(left, 48) &&
  compact_text(right, 48) &&
  compact_text(body, 100) &&
  compact_text(standard, 100)
}

///|
fn is_full_page(node : Json) -> Bool {
  match node_type(node) {
    "advanced-image" | "feature-spread" | "thesis-page" | "cross-grid" => true
    _ => false
  }
}

///|
fn book_plan(input : Json) -> Json {
  let nodes = items(input)
  let result : Array[Json] = []
  let mut first_content = true
  let mut section_role = ""
  let mut index = 0
  while index < nodes.length() {
    if outcome_pair(nodes, index) {
      result.push({
        "role": "paired-outcomes",
        "indices": @json.to_json([index, index + 1, index + 2, index + 3]),
      })
      first_content = false
      section_role = "acceptance-criteria"
      index += 4
      continue
    }
    let node = nodes[index]
    let kind = node_type(node)
    let role = match kind {
      "heading" => {
        section_role = heading_role(node)
        "section"
      }
      "paragraph" => if first_content { "chapter-lead" } else { "narrative" }
      "list" =>
        if field(node, "ordered") is True || section_role == "actions" {
          "actions"
        } else {
          "list"
        }
      "image" | "diagram" => "figure"
      "quote" | "table" | "marginalia" => kind
      _ => "native"
    }
    let entry : Map[String, Json] = {
      "role": Json::string(role),
      "indices": @json.to_json([index]),
    }
    if is_full_page(node) {
      entry["fullPage"] = Json::boolean(true)
    }
    result.push(Json::object(entry))
    if kind != "heading" {
      first_content = false
    }
    index += 1
  }
  Json::array(result)
}
