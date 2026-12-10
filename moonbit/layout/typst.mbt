///|
fn rendered_source(payload : Json, bucket : String) -> Array[String] {
  items(field(payload, bucket)).map(text)
}

///|
fn apply_page_boundaries(source : String) -> String {
  "#pagebreak(weak: true)\n\n\{source}\n\n#pagebreak(weak: true)"
}

///|
fn compose_report(payload : Json) -> String {
  let cover = text(field(payload, "cover"))
  let sources = rendered_source(payload, "sources")
  let nodes = items(field(payload, "nodes"))
  let body = sources
    .mapi((index, source) => {
      if is_full_page(nodes[index]) {
        apply_page_boundaries(source)
      } else {
        source
      }
    })
    .join("\n\n")
  "\{cover}\n\n#pagebreak()\n\n\{body}"
}

///|
fn compose_book(payload : Json) -> String {
  let chapter = text(field(payload, "chapter"))
  let theme = text(field(payload, "theme"))
  let sources = rendered_source(payload, "sources")
  let body : Array[String] = [chapter]
  for group in items(book_plan(field(payload, "nodes"))) {
    let selection = items(field(group, "indices")).map(index => {
      sources[number(index)]
    })
    let first = selection[0]
    let source = match text(field(group, "role")) {
      "paired-outcomes" => {
        let deliverable = selection[0:2].join("\n\n")
        let criteria = selection[2:4].join("\n\n")
        "#knowledge-book-outcomes([\n\{deliverable}\n], [\n\{criteria}\n], theme: \{theme})"
      }
      "chapter-lead" => "#knowledge-book-lead([\n\{first}\n], theme: \{theme})"
      "actions" => "#knowledge-book-actions([\n\{first}\n], theme: \{theme})"
      _ =>
        if field(group, "fullPage") is True {
          apply_page_boundaries(first)
        } else {
          first
        }
    }
    body.push(source)
  }
  body.join("\n\n")
}

///|
fn compose_deck(payload : Json) -> String {
  let theme = text(field(payload, "theme"))
  let forced_layout = field(payload, "override")
  let slides = items(field(payload, "slides"))
  let layouts = items(deck_layouts(field(payload, "slides")))
  slides
  .mapi((index, slide) => {
    let layout = if forced_layout is String(value) {
      value
    } else {
      text(layouts[index])
    }
    let primitive = match layout {
      "statement" => "editorial-slide-statement"
      "evidence" => "editorial-slide-evidence"
      _ => "editorial-slide"
    }
    let title = text(field(slide, "title"))
    let body = text(field(slide, "body"))
    "#\{primitive}(\{title}, [\n\{body}\n], theme: \{theme})"
  })
  .join("\n\n#pagebreak()\n\n")
}
