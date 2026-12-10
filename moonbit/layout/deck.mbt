///|
fn deck_split(document : Json) -> Json {
  let subtitle = match field(document, "subtitle") {
    String(value) => value
    _ => "概览"
  }
  let slides : Array[Json] = []
  let mut title = subtitle
  let mut title_index = None
  let mut indices : Array[Int32] = []
  fn emit() {
    let slide : Map[String, Json] = {
      "title": Json::string(title),
      "nodeIndices": @json.to_json(indices),
    }
    if title_index is Some(index) {
      slide["titleIndex"] = @json.to_json(index)
    }
    slides.push(Json::object(slide))
  }
  for index, node in items(field(document, "children")) {
    let depth = number(field(node, "depth"))
    if node_type(node) == "heading" && (depth == 1 || depth == 2) {
      if title_index is Some(_) || !indices.is_empty() {
        emit()
      }
      title = inline_text(node)
      title_index = Some(index)
      indices = []
    } else {
      indices.push(index)
    }
  }
  emit()
  Json::array(slides)
}

///|
priv struct DeckGroup {
  start : Int32
  slides : Array[Json]
  nodes : Array[Json]
}

///|
fn deck_groups(input : Json) -> Array[DeckGroup] {
  let groups : Array[DeckGroup] = []
  for index, slide in items(input) {
    let nodes = items(field(slide, "nodes"))
    if field(slide, "continued") is True && !groups.is_empty() {
      let group = groups[groups.length() - 1]
      group.slides.push(slide)
      nodes.each(node => group.nodes.push(node))
    } else {
      groups.push({ start: index, slides: [slide], nodes: nodes.copy(), })
    }
  }
  groups
}

///|
fn preferred_layout(nodes : Array[Json]) -> String {
  if nodes.any(node => {
      node_type(node) == "diagram" &&
      (match text(field(node, "kind")) {
        "cetz" | "svg" | "flow" => false
        _ => true
      })
    }) {
    return "standard"
  }
  if nodes.is_empty() || nodes.any(node => node_type(node) == "quote") {
    return "statement"
  }
  if nodes.any(node => {
      match node_type(node) {
        "diagram" | "image" | "table" => true
        _ => false
      }
    }) {
    return "evidence"
  }
  "standard"
}

///|
fn rhythm_safe(nodes : Array[Json]) -> Bool {
  nodes.all(node => {
    match node_type(node) {
      "heading"
      | "paragraph"
      | "list"
      | "quote"
      | "callout"
      | "code"
      | "divider" => true
      _ => false
    }
  })
}

///|
fn deck_layouts(input : Json) -> Json {
  let layouts : Array[String] = []
  let history : Array[String] = []
  for group in deck_groups(input) {
    let mut preferred = preferred_layout(group.nodes)
    let index = history.length()
    if index >= 2 &&
      history[index - 1] == preferred &&
      history[index - 2] == preferred {
      if rhythm_safe(group.nodes) {
        preferred = if preferred == "standard" {
          "statement"
        } else {
          "standard"
        }
      } else if preferred == "evidence" {
        preferred = "standard"
      }
    }
    history.push(preferred)
    for _ in group.slides {
      layouts.push(preferred)
    }
  }
  @json.to_json(layouts)
}
