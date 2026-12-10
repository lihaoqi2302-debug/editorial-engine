///|
#derive(FromJson)
struct Measurement {
  overflowPt : Double
  titleOverflowPt : Double
  bodyHeight : Double
  bodyAvailableHeight : Double
}

///|
#derive(FromJson)
struct Slide {
  nodeCount : Int32
  measurement : Measurement?
  node : Json?
}

///|
#derive(FromJson)
struct ListShape {
  length : Int32
  ordered : Bool
  start : Double?
}

///|
const OVERFLOW_TOLERANCE : Double = 0.01

///|
fn plan_node_groups(node_count : Int32, measurement : Measurement) -> Json {
  let available = measurement.bodyAvailableHeight * 0.8
  let body_capacity = if available < 1.0 { 1.0 } else { available }
  let target_count = (measurement.bodyHeight / body_capacity).ceil()
  if target_count.is_nan() {
    return { "kind": "unresolved" }
  }

  let count = target_count.max(2.0).min(node_count.to_double()).to_int()
  let group_size = (node_count - 1) / count + 1
  let groups : Array[Json] = []
  for start = 0; start < node_count; {
    let end = start + group_size.min(node_count - start)
    groups.push([start, end])
    continue end
  }
  { "kind": "node-boundary", "groups": Json::array(groups) }
}

///|
// The adapter supplies one grapheme count for each run and null for an inline image.
fn plan_text_split(run_lengths : Array[Json]) -> Json raise {
  let mut total = 0L
  let lengths : Array[Int32] = []
  for value in run_lengths {
    if value is Null {
      return { "kind": "unresolved" }
    }
    let length : Int32 = @json.from_json(value)
    lengths.push(length)
    total += length.to_int64()
  }
  if total < 2L {
    return { "kind": "unresolved" }
  }

  let mut remaining = total / 2L
  for index, length in lengths {
    let length = length.to_int64()
    if remaining <= length {
      return {
        "kind": "text-runs",
        "run": index,
        "graphemesBeforeCut": remaining.to_int(),
      }
    }
    remaining -= length
  }
  { "kind": "unresolved" }
}

///|
fn plan_single_node(node : Json?) -> Json raise {
  match node {
    Some({ "kind": "list", .. } as node) => {
      let list : ListShape = @json.from_json(node)
      if list.length < 2 {
        return { "kind": "unresolved" }
      }
      let middle = (list.length - 1) / 2 + 1
      if list.ordered {
        let start = list.start.unwrap_or(1.0)
        {
          "kind": "list-items",
          "at": middle,
          "nextStart": start + middle.to_double(),
        }
      } else {
        { "kind": "list-items", "at": middle }
      }
    }
    Some({ "kind": "table", "length": length, .. }) => {
      let length : Int32 = @json.from_json(length)
      if length < 2 {
        return { "kind": "unresolved" }
      }
      { "kind": "table-rows", "at": (length - 1) / 2 + 1 }
    }
    Some({ "kind": "text", "runLengths": run_lengths, .. }) =>
      plan_text_split(@json.from_json(run_lengths))
    _ => { "kind": "unresolved" }
  }
}

///|
fn plan_slide(slide : Slide) -> Json raise {
  guard slide.measurement is Some(measurement) else {
    return { "kind": "keep" }
  }
  if measurement.titleOverflowPt > OVERFLOW_TOLERANCE {
    return { "kind": "unresolved" }
  }
  if !(measurement.overflowPt > OVERFLOW_TOLERANCE) {
    return { "kind": "keep" }
  }
  if slide.nodeCount > 1 {
    return plan_node_groups(slide.nodeCount, measurement)
  }
  plan_single_node(slide.node)
}

///|
pub fn plan(payload : Json) -> Json raise {
  let slides : Array[Slide] = @json.from_json(payload)
  let decisions = []
  for slide in slides {
    decisions.push(plan_slide(slide))
  }
  Json::array(decisions)
}
