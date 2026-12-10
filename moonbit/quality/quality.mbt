///|
#derive(@json.FromJson)
priv struct Heading {
  id : String
  depth : Int32
}

///|
#derive(@json.FromJson)
priv struct Table {
  id : String
  headerColumns : Int32
  rowColumns : Array[Int32]
}

///|
#derive(@json.FromJson)
priv struct Pdf {
  pages : Int32
  bytes : Double
}

///|
#derive(@json.FromJson)
priv struct Observations {
  title : String
  ink : (Double, Double, Double)
  muted : (Double, Double, Double)
  background : (Double, Double, Double)
  headings : Array[Heading]
  tables : Array[Table]
  a4 : A4Observation?
  images : Array[Image]
  isDeck : Bool
  slideCharacters : Array[Int32]
  slideLayouts : Array[String]
  logicalLayouts : Array[String]
  measurement : Measurement
  pdf : Pdf?
}

///|
priv struct Findings {
  errors : Array[Json]
  warnings : Array[Json]
  checks : Array[Json]
}

///|
fn Findings::add(
  self : Findings,
  id : String,
  status : String,
  message : String,
) -> Unit {
  self.checks.push({ "id": id, "status": status, "message": message })
}

///|
fn Findings::error(
  self : Findings,
  id : String,
  message : String,
  node_id? : String,
  page? : Int32,
) -> Unit {
  let issue : Map[String, Json] = {
    "id": id,
    "status": "error",
    "message": message,
  }
  if node_id is Some(value) {
    issue.set("nodeId", @json.to_json(value))
  }
  if page is Some(value) {
    issue.set("page", @json.to_json(value))
  }
  self.errors.push(Json::object(issue))
}

///|
fn Findings::warn(self : Findings, id : String, message : String) -> Unit {
  self.warnings.push({ "id": id, "status": "warn", "message": message })
}

///|
// Match the whitespace removed by JavaScript String.trim in the public API.
fn title_is_empty(title : String) -> Bool {
  title
  .iter()
  .all(char => {
    match char.to_int() {
      9..<=13
      | 32
      | 160
      | 5760
      | 8192..<=8202
      | 8232
      | 8233
      | 8239
      | 8287
      | 12288
      | 65279 => true
      _ => false
    }
  })
}

///|
fn linear_channel(channel : Double) -> Double {
  let scaled = channel / 255
  if scaled <= 0.03928 {
    scaled / 12.92
  } else {
    @math.pow((scaled + 0.055) / 1.055, 2.4)
  }
}

///|
fn luminance(color : (Double, Double, Double)) -> Double {
  let (red, green, blue) = color
  linear_channel(red) * 0.2126 +
  linear_channel(green) * 0.7152 +
  linear_channel(blue) * 0.0722
}

///|
fn contrast(first : Double, second : Double) -> Double {
  (first.max(second) + 0.05) / (first.min(second) + 0.05)
}

///|
fn check_document(observed : Observations, findings : Findings) -> Unit {
  let empty_title = title_is_empty(observed.title)
  if empty_title {
    findings.error("title", "Document title is empty")
  }
  findings.add(
    "title",
    if empty_title {
      "error"
    } else {
      "pass"
    },
    "文档标题存在性",
  )

  let background = luminance(observed.background)
  let ink = contrast(luminance(observed.ink), background)
  let muted = contrast(luminance(observed.muted), background)
  let ink_text = fixed(ink, 2)
  if ink < 10 {
    findings.error("contrast-ink", "正文对比度 \{ink_text}:1 低于 10:1")
  }
  if muted < 4.5 {
    findings.warn(
      "contrast-muted",
      "次级文字对比度 \{fixed(muted, 2)}:1 低于 4.5:1",
    )
  }
  findings.add(
    "contrast",
    if ink >= 10 {
      "pass"
    } else {
      "error"
    },
    "正文对比度 \{ink_text}:1",
  )

  let mut previous = 0
  let mut skipped = false
  for heading in observed.headings {
    if previous != 0 && heading.depth > previous + 1 {
      skipped = true
      findings.warn(
        "heading-\{heading.id}",
        "标题层级从 \{previous} 跳至 \{heading.depth}",
      )
    }
    previous = heading.depth
  }
  findings.add(
    "heading-hierarchy",
    if skipped {
      "warn"
    } else {
      "pass"
    },
    "标题层级连续性",
  )

  for table in observed.tables {
    if table.rowColumns.any(columns => columns != table.headerColumns) {
      findings.error(
        "table-\{table.id}",
        "表格 \{table.id} 存在列数不一致",
      )
    } else {
      findings.add(
        "table-\{table.id}",
        "pass",
        "表格 \{table.id} 列数一致",
      )
    }
  }
}

///|
pub fn evaluate(payload : Json) -> Json raise {
  let observed : Observations = @json.from_json(payload)
  let findings : Findings = { errors: [], warnings: [], checks: [], }
  check_document(observed, findings)
  let placements : ImagePlacements = { pages: {}, boxes: {}, evaluated: {}, }
  let a4_layout = observed.a4.map(layout => {
    check_a4_layout(layout, placements, findings)
  })
  for image in observed.images {
    check_image(image, placements, findings)
  }
  let max_slide_characters = check_deck(observed, findings)
  check_measurement(observed.measurement, findings)

  if observed.pdf is Some(pdf) {
    if pdf.pages < 1 {
      findings.error("pdf-pages", "PDF 无有效页面")
    } else {
      findings.add(
        "pdf-pages",
        "pass",
        "PDF \{pdf.pages} 页 / \{fixed(pdf.bytes, 0)} bytes",
      )
    }
  }

  findings.add(
    "visual-review", "info", "当前分数仅覆盖确定性结构规则，不代表视觉复核或出版就绪",
  )
  let errors = findings.errors.length()
  let warnings = findings.warnings.length()
  let report : Map[String, Json] = {
    "score": (100 - errors * 20 - warnings * 5).max(0),
    "status": if errors != 0 {
      "fail"
    } else if warnings != 0 {
      "warn"
    } else {
      "pass"
    },
    "errors": Json::array(findings.errors),
    "warnings": Json::array(findings.warnings),
    "checks": Json::array(findings.checks),
    "maxSlideCharacters": max_slide_characters,
  }
  if a4_layout is Some(metrics) {
    report.set("a4Layout", @json.to_json(metrics))
  }
  Json::object(report)
}
