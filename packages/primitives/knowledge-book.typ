#import "../tokens/tokens.typ": editorial-themes
#import "artwork.typ": editorial-image-geometry

#let apply-knowledge-book(theme: "paper", language: "zh", running-title: "", body) = {
  let t = editorial-themes.at(theme)
  set page(
    paper: "a4",
    margin: (top: 20mm, bottom: 20mm, left: 22mm, right: 18mm),
    fill: t.bg,
    header: context {
      if counter(page).get().first() > 1 and running-title != "" {
        align(left, text(size: 8pt, fill: t.muted, font: "Noto Sans SC", running-title))
        v(1.8mm)
        line(length: 100%, stroke: 0.55pt + t.rule)
      }
    },
    footer: context {
      line(length: 100%, stroke: 0.55pt + t.rule)
      v(1.4mm)
      align(right, text(size: 8pt, fill: t.muted, font: "Noto Sans SC", counter(page).display("1")))
    },
  )
  set text(font: ("Noto Serif SC", "Noto Sans SC"), size: 11.25pt, fill: t.ink, lang: language, cjk-latin-spacing: auto)
  set par(leading: 0.77em, spacing: 0.70em, justify: true)
  set list(spacing: 4.8pt, indent: 2mm, body-indent: 2mm, marker: text(fill: t.accent)[•])
  set enum(spacing: 3pt, indent: 2mm, body-indent: 2mm)
  show heading: item => {
    set align(left)
    set text(
      font: ("Noto Sans SC", "Noto Serif SC"),
      size: if item.level == 1 { 25pt } else if item.level == 2 { 13.4pt } else { 11.4pt },
      weight: "bold",
      fill: if item.level <= 2 { t.ink } else { t.muted },
    )
    block(sticky: true, width: 100%, above: if item.level <= 2 { 9pt } else { 6pt }, {
      item
      v(4pt)
    })
  }
  show figure.caption: item => {
    set text(size: 9pt, fill: t.muted)
    item
  }
  body
}

// A chapter starts with its own title and opening text on the same page.
#let knowledge-book-chapter(title, marker: none, description: none, subtitle: none, author: none, theme: "paper") = {
  let t = editorial-themes.at(theme)
  block(width: 100%, below: 11pt, {
    if marker != none {
      text(size: 11pt, fill: t.accent, weight: "bold", font: "Noto Sans SC", marker)
      v(2mm)
    } else {
      rect(width: 21mm, height: 1.5pt, fill: t.accent, stroke: none)
      v(4mm)
    }
    block(width: 100%, {
      set align(left)
      set text(font: ("Noto Serif SC", "Noto Sans SC"), size: 26pt, weight: "bold", fill: t.ink)
      title
    })
    if description != none {
      v(2mm)
      block(width: 100%, {
        set align(left)
        text(size: 16pt, fill: t.muted, font: ("Noto Serif SC", "Noto Sans SC"), description)
      })
    }
    if subtitle != none or author != none {
      v(2.5mm)
      set text(size: 9pt, fill: t.muted, font: "Noto Sans SC")
      if subtitle != none { subtitle }
      if subtitle != none and author != none { h(5mm) }
      if author != none { author }
    }
    v(4mm)
    line(length: 100%, stroke: 0.55pt + t.rule)
  })
}

#let knowledge-book-lead(body, theme: "paper") = {
  let t = editorial-themes.at(theme)
  block(width: 100%, above: 2pt, below: 8pt, {
    set text(size: 11.4pt, fill: t.ink)
    body
  })
}

#let knowledge-book-actions(body, theme: "paper") = {
  let t = editorial-themes.at(theme)
  block(width: 100%, inset: (left: 4mm, right: 2mm, y: 2mm), stroke: (left: 0.75pt + t.accent), breakable: true, {
    set list(spacing: 5.2pt)
    set enum(spacing: 5.2pt)
    body
  })
}

#let knowledge-book-outcomes(left, right, theme: "paper") = {
  let t = editorial-themes.at(theme)
  block(width: 100%, above: 8pt, below: 6pt, breakable: false, {
    line(length: 100%, stroke: 0.55pt + t.rule)
    v(2mm)
    grid(columns: (1fr, 1fr), column-gutter: 9mm, left, right)
  })
}

// Keep all technical figure content visible and cap very tall assets.
#let knowledge-book-artwork(src, width: 88%, alt: "", report-image: none) = layout(size => {
  let natural = image(src, width: width, alt: alt, fit: "contain")
  let height = measure(natural, width: size.width).height
  let drawing = if height <= 96mm { natural }
                else { image(src, width: width, height: 96mm, alt: alt, fit: "contain") }
  if report-image != none {
    editorial-image-geometry(report-image, src, measure(drawing, width: size.width, height: size.height))
  }
  drawing
})

// Professional documents use the same physical page, figure and table contracts as
// the book. Use sticky, compact labels rather than locking an entire section to a page.
#let professional-title(title, label, subtitle: none, author: none, theme: "paper") = {
  let t = editorial-themes.at(theme)
  block(width: 100%, below: 10pt, {
    text(font: "Noto Sans SC", size: 9pt, weight: "bold", fill: t.accent, label)
    v(4mm)
    block(width: 100%, text(font: "Noto Sans SC", size: 25pt, weight: "bold", fill: t.ink, title))
    if subtitle != none { v(2mm); text(size: 11pt, fill: t.muted, subtitle) }
    if author != none { v(2mm); text(size: 9pt, fill: t.muted, author) }
    v(4mm)
    line(length: 100%, stroke: 1pt + t.rule)
  })
}
#let professional-heading(label, body, theme: "paper") = {
  let t = editorial-themes.at(theme)
  block(width: 100%, sticky: true, above: 5pt, {
    text(font: "Noto Sans SC", size: 8pt, weight: "bold", fill: t.accent, label)
    body
  })
}
