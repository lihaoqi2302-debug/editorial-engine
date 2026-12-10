///|
#derive(@json.FromJson)
priv struct SlideMeasurement {
  slide : Int32
  layout : String
  titleHeight : Double
  bodyHeight : Double
  bodyAvailableHeight : Double
  titleOverflowPt : Double
  overflowPt : Double
  fillRatio : Double
  whitespaceRatio : Double
}

///|
#derive(@json.FromJson)
priv struct Measurement {
  status : String
  error : String?
  inProcess : Bool?
  duration : String?
  minWhitespaceRatio : Double?
  slides : Array[SlideMeasurement]
}

///|
fn check_deck(observed : Observations, findings : Findings) -> Int32 {
  if observed.isDeck {
    let logical = observed.logicalLayouts
    let mut repeated = false
    for index in 2..<logical.length() {
      if logical[index - 2] == logical[index] &&
        logical[index - 1] == logical[index] {
        repeated = true
        break
      }
    }
    if repeated {
      findings.error("deck-rhythm", "连续三页使用相同版面骨架")
    }
    findings.add(
      "deck-rhythm",
      if repeated {
        "error"
      } else {
        "pass"
      },
      "版面节奏：\{observed.slideLayouts.join(" → ")}",
    )
  }

  let mut maximum = 0
  for index, count in observed.slideCharacters {
    maximum = maximum.max(count)
    if count > 120 {
      let page = index + 1
      findings.warn(
        "slide-\{page}",
        "第 \{page} 页 \{count} 字，超过 120 字阈值",
      )
    }
  }
  findings.add(
    "slide-density",
    if maximum > 120 {
      "warn"
    } else {
      "pass"
    },
    "最大单页 \{maximum} 字",
  )
  maximum
}

///|
fn percent(value : Double) -> String {
  "\{fixed(value * 100, 1)}%"
}

///|
fn check_slide(
  slide : SlideMeasurement,
  min_whitespace : Double,
  findings : Findings,
) -> Unit {
  let page = slide.slide
  let overflow = slide.overflowPt > 0.01 || slide.titleOverflowPt > 0.01
  let crowded = slide.whitespaceRatio < min_whitespace
  let body = fixed(slide.bodyHeight, 2)
  let whitespace = percent(slide.whitespaceRatio)
  if overflow {
    let body_overflow = fixed(slide.overflowPt, 2)
    let title_overflow = fixed(slide.titleOverflowPt, 2)
    let available = fixed(slide.bodyAvailableHeight, 2)
    findings.error(
      "slide-overflow-\{page}",
      "第 \{page} 页物理溢出：正文 \{body_overflow}pt，标题 \{title_overflow}pt（正文 \{body}pt / 可用 \{available}pt）",
    )
  }
  if crowded {
    findings.warn(
      "slide-whitespace-\{page}",
      "第 \{page} 页留白 \{whitespace}，低于 \{percent(min_whitespace)}",
    )
  }
  let status = if overflow {
    "error"
  } else if crowded {
    "warn"
  } else {
    "pass"
  }
  findings.add(
    "slide-physical-\{page}",
    status,
    "第 \{page} 页 \{slide.layout}：标题 \{fixed(slide.titleHeight, 2)}pt，正文 \{body}pt，填充 \{percent(slide.fillRatio)}，留白 \{whitespace}",
  )
}

///|
fn check_measurement(measurement : Measurement, findings : Findings) -> Unit {
  match measurement.status {
    "complete" => {
      let min_whitespace = measurement.minWhitespaceRatio.unwrap_or(0.45)
      for slide in measurement.slides {
        check_slide(slide, min_whitespace, findings)
      }
      let duration = if measurement.inProcess.unwrap_or(false) {
        "（渲染进程内数据）"
      } else {
        " / \{measurement.duration.unwrap_or("0")} ms"
      }
      findings.add(
        "deck-measurement",
        "pass",
        "Typst 物理测高完成：\{measurement.slides.length()} 页\{duration}",
      )
    }
    "unavailable" => {
      findings.error(
        "deck-measurement",
        measurement.error.unwrap_or("Deck 物理测高不可用"),
      )
      findings.add("deck-measurement", "error", "Deck 物理测高不可用")
    }
    _ =>
      findings.add(
        "deck-measurement", "info", "非 Deck 或未提供 PDF，未读取物理测高",
      )
  }
}
