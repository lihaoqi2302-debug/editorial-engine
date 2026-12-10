///|
#derive(@json.FromJson)
priv struct A4Target {
  id : String
  kind : String
  count : Int32?
}

///|
#derive(@json.FromJson)
priv struct A4Marker {
  id : String
  kind : String
  page : Int32
  y : Double
  source : String?
  geometry : Geometry?
  height : Double?
  available : Double?
}

///|
#derive(@json.FromJson)
priv struct A4Observation {
  status : String
  error : String?
  targets : Array[A4Target]?
  markers : Array[A4Marker]?
}

///|
#derive(@json.ToJson)
priv struct TableCoverage {
  nodeId : String
  pages : Array[Int32]
  headerPages : Array[Int32]
}

///|
#derive(@json.ToJson)
priv struct A4Metrics {
  status : String
  tables : Array[TableCoverage]
  mut notes : Int32
  mut featurePanes : Int32
}

///|
priv struct TablePages {
  rows : Map[Int32, Unit]
  headers : Map[Int32, Unit]
}

///|
priv struct NotePositions {
  mut start : A4Marker?
  mut end : A4Marker?
}

///|
let tolerance_pt : Double = 0.5

///|
let a4_page_bottom : Double = 277 / 25.4 * 72

///|
fn Findings::a4_issue(
  self : Findings,
  kind : String,
  node : String,
  page : Int32,
  message : String,
) -> Unit {
  self.error(
    "a4-\{kind}-\{node}-\{page}",
    "第 \{page} 页 \{message}",
    node_id=node,
    page~,
  )
}

///|
fn a4_availability(
  observed : A4Observation,
  markers : Array[A4Marker],
) -> (String, String?) {
  if observed.status != "loaded" {
    return (observed.status, observed.error)
  }
  let counts : Map[(String, String), Int32] = Map([])
  for marker in markers {
    let key = (marker.kind, marker.id)
    counts.set(key, counts.get_or_default(key, 0) + 1)
  }
  for target in observed.targets.unwrap_or([]) {
    if counts.get_or_default((target.kind, target.id), 0) <
      target.count.unwrap_or(1) {
      return (
        "unavailable",
        Some("缺少 \{target.id} 的 \{target.kind} 定位数据"),
      )
    }
  }
  ("complete", None)
}

///|
fn check_notes(notes : Map[String, NotePositions], findings : Findings) -> Unit {
  // Retain marker order when two notes start at the same point.
  let ordered : Array[(Int32, NotePositions)] = []
  for _, note in notes {
    ordered.push((ordered.length(), note))
  }
  ordered.sort_by_key(item => {
    let (index, note) = item
    match note.start {
      Some(start) => (start.page, start.y, index)
      None => (0, 0.0, index)
    }
  })
  let mut previous_end : A4Marker? = None
  for item in ordered {
    let (_, note) = item
    match (note.start, note.end) {
      (Some(start), Some(end)) => {
        if end.y > a4_page_bottom + tolerance_pt {
          findings.a4_issue(
            "note-bounds",
            end.id,
            end.page,
            "边注越过页底安全区",
          )
        }
        if previous_end is Some(previous) &&
          (
            start.page < previous.page ||
            (start.page == previous.page && start.y + tolerance_pt < previous.y)
          ) {
          findings.a4_issue(
            "note-overlap",
            start.id,
            start.page,
            "边注与上一条边注重叠",
          )
        }
        if previous_end is Some(previous) &&
          (
            end.page < previous.page ||
            (end.page == previous.page && end.y <= previous.y)
          ) {
          continue
        }
        previous_end = Some(end)
      }
      (Some(marker), None) | (None, Some(marker)) =>
        findings.a4_issue(
          "note-bounds",
          marker.id,
          marker.page,
          "边注定位不完整",
        )
      (None, None) => ()
    }
  }
}

///|
fn check_a4_layout(
  observed : A4Observation,
  placements : ImagePlacements,
  findings : Findings,
) -> A4Metrics {
  let markers = observed.markers.unwrap_or([])
  let (status, error) = a4_availability(observed, markers)
  let metrics : A4Metrics = { status, tables: [], notes: 0, featurePanes: 0, }
  if error is Some(message) {
    findings.error("a4-layout", "无法复核 A4 版面：\{message}")
  }
  if status != "complete" {
    return metrics
  }

  let tables : Map[String, TablePages] = Map([])
  let notes : Map[String, NotePositions] = Map([])
  for marker in markers {
    let { id, kind, page, .. } = marker
    match kind {
      "image" => {
        let source = marker.source.unwrap_or("")
        let key = (id, source)
        if !placements.pages.contains(key) {
          placements.pages.set(key, page)
        }
        if marker.geometry is Some(geometry) {
          placements.boxes.get_or_init(key, () => []).push({ page, geometry, })
        }
      }
      "feature-text" => {
        metrics.featurePanes += 1
        if (marker.height, marker.available) is (Some(height), Some(available)) &&
          height > available + tolerance_pt {
          let overflow = fixed(height - available, 1)
          findings.a4_issue(
            "feature-overflow",
            id,
            page,
            "图文跨页的文本栏超出 \{overflow} pt",
          )
        }
      }
      "table-header" | "table-row" => {
        let table = tables.get_or_init(id, () => { rows: {}, headers: {}, })
        let pages = if kind == "table-header" {
          table.headers
        } else {
          table.rows
        }
        pages.set(page, ())
      }
      "note-start" | "note-end" => {
        let note = notes.get_or_init(id, () => { start: None, end: None, })
        if kind == "note-start" {
          note.start = Some(marker)
        } else {
          note.end = Some(marker)
        }
      }
      _ => ()
    }
  }

  for node, table in tables {
    for page in table.rows.keys() {
      if !table.headers.contains(page) {
        findings.a4_issue(
          "table-header", node, page, "跨页表格缺少表头",
        )
      }
    }
    let pages = table.rows.keys().collect()
    let headers = table.headers.keys().collect()
    pages.sort()
    headers.sort()
    metrics.tables.push({ nodeId: node, pages, headerPages: headers, })
  }

  metrics.notes = notes.length()
  check_notes(notes, findings)
  metrics
}
