///|
#derive(@json.FromJson)
priv struct Geometry {
  widthPt : Double
  heightPt : Double
  fit : String
  intrinsicAspect : Double?
}

///|
priv struct Placement {
  page : Int32
  geometry : Geometry
}

///|
priv struct ImagePlacements {
  pages : Map[(String, String), Int32]
  boxes : Map[(String, String), Array[Placement]]
  evaluated : Map[(String, String), Unit]
}

///|
#derive(@json.FromJson)
priv struct Image {
  nodeId : String
  src : String
  kind : String
  detail : String?
  width : Double?
  height : Double?
  widthInches : Double?
}

///|
fn rendered_dpi(
  width : Double,
  height : Double,
  placement : Geometry,
) -> Double {
  let source_aspect = width / height
  let swap_axes = match placement.intrinsicAspect {
    Some(aspect) =>
      @math.ln(aspect * source_aspect).abs() <
      @math.ln(aspect / source_aspect).abs()
    None => false
  }
  let horizontal = (if swap_axes { height } else { width }) *
    72 /
    placement.widthPt
  let vertical = (if swap_axes { width } else { height }) *
    72 /
    placement.heightPt
  if placement.fit == "contain" {
    horizontal.max(vertical)
  } else {
    horizontal.min(vertical)
  }
}

///|
fn check_image(
  image : Image,
  placements : ImagePlacements,
  findings : Findings,
) -> Unit {
  let key = (image.nodeId, image.src)
  let boxes = placements.boxes.get_or_default(key, [])
  if image.kind == "raster" || image.kind == "unreadable" {
    if placements.evaluated.contains(key) {
      return
    }
    if !boxes.is_empty() {
      placements.evaluated.set(key, ())
    }
  }
  let id = "image-\{image.nodeId}"
  match image.kind {
    "remote" =>
      findings.error(id, "离线管线拒绝远程图像: \{image.src}")
    "unavailable" =>
      findings.error(id, "图像不可用或越界: \{image.src}")
    "vector" => findings.add(id, "pass", "矢量图像: \{image.src}")
    "unreadable" =>
      findings.warn(
        id,
        "无法解析图像尺寸: \{image.detail.unwrap_or("")}",
      )
    _ => {
      let width = image.width.unwrap_or(0)
      let height = image.height.unwrap_or(0)
      let mut measured : (Double, Int32)? = None
      for placement in boxes {
        let dpi = rendered_dpi(width, height, placement.geometry)
        if measured is Some((lowest, _)) && !(dpi < lowest) {
          continue
        }
        measured = Some((dpi, placement.page))
      }
      let (dpi, page) = match measured {
        Some((dpi, page)) => (dpi, Some(page))
        None => {
          let dpi = match image.widthInches {
            Some(inches) => width / inches
            None => 0.0 / 0.0
          }
          let page = match placements.pages.get(key) {
            Some(page) => Some(page)
            None => placements.pages.get((image.nodeId, ""))
          }
          (dpi, page)
        }
      }
      let result = "图像 \{image.src} 有效分辨率 \{fixed(dpi, 0)} DPI"
      // Allow the numerical noise of a placement at exactly 200 DPI.
      if dpi + 1.0e-6 < 200 {
        let location = match page {
          Some(number) => "第 \{number} 页 "
          None => ""
        }
        findings.error(
          id,
          "\{location}\{result} 低于 200",
          node_id=image.nodeId,
          page?,
        )
      } else {
        findings.add(id, "pass", result)
      }
      let long_edge = width.max(height)
      if long_edge < 1600 {
        findings.warn(
          "image-size-\{image.nodeId}",
          "图像 \{image.src} 长边 \{fixed(long_edge, 0)} px 低于 1600 px",
        )
      }
    }
  }
}
