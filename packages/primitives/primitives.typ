#import "../tokens/tokens.typ": *
#import "artwork.typ": *
#import "knowledge-book.typ": *

#let editorial-cover(title, subtitle: none, author: none, theme: "paper") = {
  let t = editorial-themes.at(theme)
  block(width: 100%, height: 100%, {
    grid(
      rows: (1fr, auto),
      align(left + horizon, {
        text(size: 42pt, weight: "bold", fill: t.ink, title)
        v(7mm)
        rect(width: 34mm, height: 2pt, fill: t.accent, stroke: none)
        if subtitle != none {
          v(5mm)
          text(size: 16pt, fill: t.muted, subtitle)
        }
      }),
      {
        if author != none {
          text(size: 10pt, fill: t.muted, author)
        }
      },
    )
  })
}

// Notes stay in normal flow. Typst splits a tall row across pages instead of
// placing notes at absolute positions, so consecutive notes cannot collide.
#let editorial-marginalia-note(id, note, label: none, theme: "paper") = {
  let t = editorial-themes.at(theme)
  block(width: 34mm, above: 2mm, below: 4mm, {
    context [#metadata((
      id: id,
      page: counter(page).get().first(),
      position: here().position(),
    )) <editorial-marginalia-anchor>]
    if label != none {
      text(size: 7pt, weight: "bold", fill: t.accent, label)
      v(1.2mm)
    }
    set text(size: 8pt, fill: t.muted)
    set par(justify: false, leading: 0.72em, spacing: 0.6em)
    note
    context [#metadata((
      id: id,
      page: counter(page).get().first(),
      position: here().position(),
      end: true,
    )) <editorial-marginalia-anchor>]
  })
}

#let editorial-marginalia(id, blocks, note, label: none, mode: "a4", theme: "paper") = {
  if mode == "deck" {
    for item in blocks { item }
    block(width: 100%, inset: (left: 4mm, y: 2mm), stroke: (left: 1pt + editorial-themes.at(theme).accent), {
      if label != none { text(size: 0.55em, weight: "bold", label); linebreak() }
      text(size: 0.65em, note)
    })
  } else {
    grid(
      columns: (1fr, 34mm),
      column-gutter: 7mm,
      align: (left + top, left + top),
      block(width: 100%, {
        set list(spacing: 0.35em)
        set enum(spacing: 0.35em)
        for item in blocks {
          block(above: 0mm, below: 4mm, item)
        }
      }),
      editorial-marginalia-note(id, note, label: label, theme: theme),
    )
  }
}

#let editorial-pull-quote(body, attribution: none, theme: "paper") = {
  let t = editorial-themes.at(theme)
  block(
    width: 100%,
    inset: (x: 6mm, y: 5mm),
    fill: t.accent-tint,
    stroke: (left: 2pt + t.accent),
    {
      text(size: 16pt, weight: "medium", fill: t.ink, body)
      if attribution != none {
        v(3mm)
        align(right, text(size: 9pt, fill: t.muted, attribution))
      }
    },
  )
}

#let editorial-thesis-box(body, theme: "paper") = {
  let t = editorial-themes.at(theme)
  block(
    width: 100%,
    inset: 5mm,
    fill: t.surface,
    stroke: 0.6pt + t.rule,
    {
      text(size: 8pt, weight: "bold", fill: t.accent, "CORE THESIS")
      v(2mm)
      text(size: 12pt, weight: "medium", fill: t.ink, body)
    },
  )
}

#let editorial-callout(title, body, tone: "neutral", theme: "paper") = {
  let t = editorial-themes.at(theme)
  let accent = if tone == "accent" { t.accent } else if tone == "muted" { t.muted } else { t.ink }
  block(
    width: 100%,
    inset: 4mm,
    fill: t.surface,
    stroke: (left: 1.5pt + accent),
    {
      text(size: 9pt, weight: "bold", fill: accent, title)
      v(1.5mm)
      text(size: 10pt, fill: t.ink, body)
    },
  )
}

#let editorial-table(headers, rows, widths: none, suggested-widths: none, theme: "paper", id: none) = {
  let t = editorial-themes.at(theme)
  let inset = 2.2mm
  let header-text(value) = text(size: 9pt, weight: "bold", fill: t.ink, value)
  let cell-text(value) = text(size: 9pt, fill: t.ink, value)
  let draw(selected) = table(
    columns: if selected == none { (1fr,) * headers.len() } else { selected.map(width => width * 1fr) },
    column-gutter: 0mm,
    row-gutter: 0mm,
    stroke: none,
    inset: (x: inset, y: 1.8mm),
    table.hline(y: 0, stroke: 1.5pt + t.ink),
    table.header(..headers.enumerate().map(((index, header)) => {
      let label = header-text(header)
      if id != none and index == 0 { editorial-a4-marker(id, "table-header") + label } else { label }
    })),
    table.hline(y: 1, stroke: 0.9pt + t.ink),
    ..rows.map(row => row.enumerate().map(((index, cell)) => {
      let value = cell-text(cell)
      if id != none and index == 0 { editorial-a4-marker(id, "table-row") + value } else { value }
    })).flatten(),
    table.hline(y: rows.len() + 1, stroke: 1.5pt + t.ink),
  )
  if widths != none or suggested-widths == none {
    draw(widths)
  } else {
    layout(size => {
      let total = suggested-widths.sum()
      // A column may shrink only if its cells fit the reduced width at their actual font size.
      let fits = suggested-widths.enumerate().all(((index, weight)) => {
        if weight * headers.len() >= total { return true }
        let available = size.width * (weight / total) - 2 * inset
        let header-fits = measure(header-text(headers.at(index))).width <= available
        header-fits and rows.all(row => measure(cell-text(row.at(index, default: ""))).width <= available)
      })
      draw(if fits { suggested-widths } else { none })
    })
  }
}

#let editorial-slide-title-width(layout) = if layout == "evidence" {
  68mm
} else {
  editorial-page-size("deck").at(0) - 32mm
}

// Oversized titles step their font size down instead of squeezing the body.
// The line budget keeps short titles at full size; the floor bounds the search.
#let editorial-slide-title-size(title, layout) = {
  let (max-size, min-size, max-lines) = if layout == "statement" {
    (28pt, 20pt, 3)
  } else {
    (25pt, 16pt, 2)
  }
  let width = editorial-slide-title-width(layout)
  let one-line(size) = measure(block(width: width, text(size: size, weight: "bold", "国"))).height
  let whole(size) = measure(block(width: width, text(size: size, weight: "bold", title))).height
  let budget(size) = one-line(size) + (max-lines - 1) * (one-line(size) + 0.72 * size)
  let size = max-size
  while size > min-size and whole(size) > budget(size) + 0.01pt {
    size -= 1pt
  }
  size
}

#let editorial-slide-title-text(title, layout, theme) = context {
  let t = editorial-themes.at(theme)
  text(size: editorial-slide-title-size(title, layout), weight: "bold", fill: t.ink, title)
}

// Keep rendering and physical measurement on the same geometry primitives.
#let editorial-slide-title(title, layout, theme: "paper") = {
  let t = editorial-themes.at(theme)
  if layout == "statement" {
    text(size: 9pt, weight: "bold", fill: t.accent, "KEY IDEA")
    v(5mm)
    editorial-slide-title-text(title, layout, theme)
    v(12mm)
    line(length: 34mm, stroke: 1.5pt + t.accent)
    v(10mm)
  } else {
    rect(width: 18mm, height: 1.2pt, fill: t.accent, stroke: none)
    v(if layout == "evidence" { 4mm } else { 2mm })
    editorial-slide-title-text(title, layout, theme)
  }
}

#let editorial-slide-body(body, layout) = {
  if layout == "statement" {
    text(size: 20pt, body)
  } else {
    body
  }
}

#let editorial-slide-content-width() = editorial-page-size("deck").at(0) - 32mm
#let editorial-slide-content-height() = editorial-page-size("deck").at(1) - 26mm
#let editorial-slide-body-width(layout) = if layout == "evidence" {
  editorial-slide-content-width() - 68mm - 12mm
} else {
  editorial-slide-content-width()
}

#let editorial-slide-measurement(slide, title, body, layout, body-width, theme: "paper") = context {
  let title-width = editorial-slide-title-width(layout)
  let title-size = measure(block(width: title-width, editorial-slide-title(title, layout, theme: theme)))
  let body-content = editorial-slide-body(body, layout)
  let body-size = measure(block(width: body-width, body-content))
  let gap = if layout == "standard" { 6mm } else { 0mm }
  let available-height = editorial-slide-content-height()
  let body-available-height = if layout == "evidence" {
    available-height
  } else {
    available-height - title-size.height - gap
  }
  [#metadata((
    slide: slide,
    layout: layout,
    titleHeight: title-size.height.pt(),
    bodyHeight: body-size.height.pt(),
    bodyWidth: body-size.width.pt(),
    availableHeight: available-height.pt(),
    bodyAvailableHeight: body-available-height.pt(),
  )) <editorial-slide-measure>]
}

// Vertical distribution of the slide content group.
//
// A short slide used to strand its content in the top third of the page: the
// body row was `1fr`, so the cell stretched to the full page height while the
// text stayed top-aligned inside that cell, leaving one large hole at the
// bottom. The fix centres the *group* (title + body together), never the body
// alone: the outer grid reserves two `1fr` spacer rows around one `auto` row
// that holds the content at its natural height, so the leftover space is split
// evenly above and below the whole group.
//
// Why spacer rows instead of `align(center + horizon, ...)`:
//  - `align(...)` wraps the content in a shrink-to-fit region, which moved the
//    standard slide's left edge off the 16mm margin (measured: 5.4% vs 4.7% of
//    the page width) and made the title rule start inside the margin.
//  - an `align(horizon, ...)` region re-centres overflowing content above the
//    top margin (measured: ink starts at 0% of the page instead of 6.9%), which
//    would change the behaviour of slides that already overflow.
// Spacer rows keep the horizontal geometry byte-identical and collapse to zero
// when the content is taller than the page, so an overflowing slide still
// starts at the top margin and is detected exactly as before.
#let editorial-slide(title, body, theme: "paper") = {
  block(width: 100%, height: 100%, {
    grid(
      columns: (1fr,),
      rows: (1fr, auto, 1fr),
      [],
      // Same 6mm title/body gutter as before: only the distribution changed.
      grid(
        rows: (auto, auto),
        row-gutter: 6mm,
        editorial-slide-title(title, "standard", theme: theme),
        body,
      ),
      [],
    )
  })
}

#let editorial-slide-statement(title, body, theme: "paper") = {
  block(width: 100%, height: 100%, {
    editorial-slide-title(title, "statement", theme: theme)
    editorial-slide-body(body, "statement")
  })
}

// The evidence slide keeps its 68mm title column + body column, but the whole
// two-column block is now distributed vertically like `editorial-slide`: short
// evidence pages (image, small table) used to sit against the top margin.
#let editorial-slide-evidence(title, body, theme: "paper") = {
  block(width: 100%, height: 100%, {
    grid(
      columns: (1fr,),
      rows: (1fr, auto, 1fr),
      [],
      grid(
        columns: (68mm, 1fr),
        column-gutter: 12mm,
        editorial-slide-title(title, "evidence", theme: theme),
        body,
      ),
      [],
    )
  })
}

// Advanced A4 layouts. Keep these independent from the base and slide primitives.
// Images are already asset-root-resolved by the caller; no URL fetching belongs here.
#let editorial-adv-page-size = (210mm, 297mm)
#let editorial-adv-margin = (top: 20mm, right: 18mm, bottom: 20mm, left: 22mm)
#let editorial-adv-content-width = 210mm - 22mm - 18mm
#let editorial-adv-content-height = 297mm - 20mm - 20mm
#let editorial-adv-fits = ("cover", "contain", "stretch")

// A positive inset bounds the optional crop offset and keeps artwork out of the frame.
#let editorial-adv-fit-inset(fit) = if fit == "contain" { 0pt } else { 0.75pt }

#let editorial-adv-image(
  src,
  width: 100%,
  height: 60mm,
  fit: "cover",
  align-x: "center",
  align-y: "center",
  caption: none,
  alt: "",
  border: auto,
  background: none,
  report-image: none,
  theme: "paper",
) = {
  assert(editorial-adv-fits.contains(fit), message: "editorial-adv-image fit must be cover, contain, or stretch")
  assert((align-x == "left" or align-x == "center" or align-x == "right"), message: "editorial-adv-image align-x must be left, center, or right")
  assert((align-y == "top" or align-y == "center" or align-y == "bottom"), message: "editorial-adv-image align-y must be top, center, or bottom")
  let t = editorial-themes.at(theme)
  let frame = if border == auto { 0.75pt + t.rule } else { border }
  let inset = editorial-adv-fit-inset(fit)
  let horizontal = if align-x == "left" { left } else if align-x == "right" { right } else { center }
  let vertical = if align-y == "top" { top } else if align-y == "bottom" { bottom } else { horizon }
  let artwork = if fit == "stretch" {
    image(src, width: 100%, height: 100%, fit: "stretch", alt: alt)
  } else {
    box(
      width: 100%,
      height: 100%,
      clip: fit == "cover",
      fill: background,
      align(horizontal + vertical, image(src, width: 100%, height: 100%, fit: fit, alt: alt)),
    )
  }
  block(width: width, breakable: false, {
    let measured = report-image != none and report-image.at("raster", default: false)
    // The outer box, not the decoded image's aspect ratio, owns the geometry.
    box(
      width: 100%,
      height: height,
      stroke: frame,
      inset: inset,
      clip: true,
      fill: if fit == "stretch" { background } else { none },
      if report-image != none {
        layout(size => {
          // Zero-extent pin at the viewport origin: never infer it from a figure label
          // (which can point at the caption). The intended "cover" crop is not an error.
          place(top + left, editorial-a4-marker(report-image.node-id, "frame", details: (
            width: size.width.pt(), height: size.height.pt(),
          )))
          if measured { editorial-image-geometry(report-image, src, size, fit: fit) }
          else { editorial-a4-marker(report-image.node-id, "image", details: (source: report-image.source)) }
          artwork
        })
      } else { artwork },
    )
    if caption != none {
      v(2.2mm)
      text(size: 8pt, fill: t.muted, caption)
    }
  })
}

#let editorial-adv-section-label(label, theme: "paper") = {
  let t = editorial-themes.at(theme)
  text(size: 8pt, weight: "bold", fill: t.accent, upper(label))
}

// Both the text and image panes share one explicit height and column contract.
#let editorial-adv-feature-pane(
  kicker,
  title,
  body,
  src,
  image-side: "right",
  theme: "paper",
  fit: "cover",
  height: 211mm,
  image-ratio: 0.58,
  gap: 10mm,
  caption: none,
  id: none,
  image-source: none,
  image-raster: false,
) = {
  assert(image-side == "left" or image-side == "right", message: "editorial-adv-feature-pane image-side must be left or right")
  assert(image-ratio > 0 and image-ratio < 1, message: "editorial-adv-feature-pane image-ratio must be between 0 and 1")
  let t = editorial-themes.at(theme)
  let gutter = if type(gap) == ratio { gap * editorial-adv-content-width } else { gap }
  // Feature spreads always start on fresh A4 pages inside the 20 mm top and bottom margins.
  let body-height = editorial-page-size("a4").at(1) - 40mm
  let pane-height = if type(height) == ratio { height * body-height } else { height }
  let image-width = (editorial-adv-content-width - gutter) * image-ratio
  let text-width = editorial-adv-content-width - gutter - image-width
  let copy = {
    editorial-adv-section-label(kicker, theme: theme)
    v(5mm)
    text(size: 25pt, weight: "bold", fill: t.ink, title)
    v(6mm)
    rect(width: 22mm, height: 1.4pt, fill: t.accent, stroke: none)
    v(7mm)
    set text(size: 10pt, fill: t.ink)
    body
  }
  let text-pane = block(width: 100%, height: pane-height, {
    if id != none {
      context {
        let used = measure(copy, width: text-width).height
        place(top + left, editorial-a4-marker(id, "feature-text", details: (width: text-width.pt(), height: used.pt(), available: pane-height.pt())))
      }
    }
    copy
  })
  let image-pane = editorial-adv-image(
    src,
    width: image-width,
    height: pane-height,
    fit: fit,
    align-x: "center",
    align-y: "center",
    caption: caption,
    report-image: if id == none or image-source == none { none } else { (node-id: id, source: image-source, raster: image-raster) },
    theme: theme,
  )
  block(width: editorial-adv-content-width, height: pane-height, breakable: false, {
    grid(
      columns: if image-side == "left" { (image-width, text-width) } else { (text-width, image-width) },
      column-gutter: gutter,
      if image-side == "left" { image-pane } else { text-pane },
      if image-side == "left" { text-pane } else { image-pane },
    )
  })
}

// A feature spread always emits two complete pages: narrative, then visual.
#let editorial-adv-feature-spread(
  kicker,
  title,
  body,
  src,
  continuation: none,
  theme: "paper",
  fit: "cover",
  height: 211mm,
  image-ratio: 0.58,
  gap: 10mm,
  caption: none,
  continuation-title: none,
  id: none,
  image-source: none,
  image-raster: false,
) = {
  editorial-adv-feature-pane(
    kicker,
    title,
    body,
    src,
    image-side: "right",
    id: id,
    image-source: image-source,
    image-raster: image-raster,
    theme: theme,
    fit: fit,
    height: height,
    image-ratio: image-ratio,
    gap: gap,
    caption: none,
  )
  pagebreak()
  editorial-adv-feature-pane(
    kicker,
    if continuation-title == none { title } else { continuation-title },
    if continuation == none { body } else { continuation },
    src,
    image-side: "left",
    id: id,
    image-source: image-source,
    image-raster: image-raster,
    theme: theme,
    fit: fit,
    height: height,
    image-ratio: image-ratio,
    gap: gap,
    caption: caption,
  )
}

// A self-contained statement page; caller decides where its page break belongs.
#let editorial-adv-thesis-page(
  statement,
  kicker: "CORE THESIS",
  title: none,
  support: none,
  attribution: none,
  number: none,
  theme: "paper",
  height: 211mm,
) = {
  let t = editorial-themes.at(theme)
  block(width: 100%, height: height, breakable: false, {
    grid(
      rows: (auto, 1fr, auto),
      {
        grid(
          columns: (1fr, auto),
          editorial-adv-section-label(kicker, theme: theme),
          if number != none {
            text(size: 34pt, weight: "bold", fill: t.accent, number)
          },
        )
        v(3mm)
        line(length: 100%, stroke: 0.75pt + t.rule)
      },
      align(left + horizon, block(width: 88%, {
        if title != none {
          text(size: 12pt, weight: "medium", fill: t.muted, title)
          v(5mm)
        }
        text(size: 30pt, weight: "bold", fill: t.ink, statement)
        v(9mm)
        rect(width: 30mm, height: 2pt, fill: t.accent, stroke: none)
        if support != none {
          v(8mm)
          text(size: 11pt, fill: t.muted, support)
        }
      })),
      {
        line(length: 100%, stroke: 0.75pt + t.rule)
        v(3mm)
        if attribution != none {
          align(right, text(size: 9pt, fill: t.muted, attribution))
        }
      },
    )
  })
}

// A strict two-by-two newspaper grid. Images and text can be composed in cells,
// while the cross remains continuous across the full content rectangle.
#let editorial-adv-cross-grid(
  north-west,
  north-east,
  south-west,
  south-east,
  theme: "paper",
  height: 211mm,
  gutter: 8mm,
  row-ratio: 1,
) = {
  assert(row-ratio > 0, message: "editorial-adv-cross-grid row-ratio must be positive")
  let t = editorial-themes.at(theme)
  let cell-width = (editorial-adv-content-width - gutter) / 2
  let cell-height = (height - gutter) / (row-ratio + 1)
  block(width: editorial-adv-content-width, height: height, breakable: false, {
    place(top + left, dx: cell-width + gutter / 2, line(length: height, angle: 90deg, stroke: 0.6pt + t.rule))
    place(top + left, dy: cell-height * row-ratio + gutter / 2, line(length: 100%, stroke: 0.6pt + t.rule))
    grid(
      columns: (1fr, 1fr),
      rows: (row-ratio * 1fr, 1fr),
      column-gutter: gutter,
      row-gutter: gutter,
      inset: 0pt,
      north-west,
      north-east,
      south-west,
      south-east,
    )
  })
}

#let editorial-adv-grid-cell(label, title, body, theme: "paper") = {
  let t = editorial-themes.at(theme)
  block(width: 100%, height: 100%, inset: 1mm, {
    editorial-adv-section-label(label, theme: theme)
    v(2.5mm)
    text(size: 14pt, weight: "bold", fill: t.ink, title)
    v(3mm)
    set text(size: 9pt, fill: t.ink)
    body
  })
}
