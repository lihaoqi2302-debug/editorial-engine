#let editorial-themes = (
  paper: (
    bg: rgb("#FAF8F5"),
    surface: rgb("#F3EFE6"),
    ink: rgb("#242321"),
    muted: rgb("#5C5852"),
    rule: rgb("#D5CEC2"),
    accent: rgb("#B85032"),
    accent-tint: rgb("#F2DED6"),
  ),
  swiss: (
    bg: rgb("#F8F9FA"),
    surface: rgb("#ECEFF3"),
    ink: rgb("#181A1F"),
    muted: rgb("#4E5663"),
    rule: rgb("#C9D0D8"),
    accent: rgb("#2B5B84"),
    accent-tint: rgb("#DCE8F2"),
  ),
  dark: (
    bg: rgb("#191817"),
    surface: rgb("#242220"),
    ink: rgb("#F2EEE7"),
    muted: rgb("#B8B0A4"),
    rule: rgb("#383430"),
    accent: rgb("#D47253"),
    accent-tint: rgb("#3A2A24"),
  ),
)

#let editorial-page-size(mode) = {
  if mode == "deck" {
    (338.667mm, 190.5mm)
  } else {
    (210mm, 297mm)
  }
}

// `language` is the document's ISO 639 code. It reaches Typst's `text.lang`, which drives
// script-dependent typography; it used to be pinned to "zh" whatever the document declared.
#let apply-editorial-base(theme: "paper", mode: "a4", body, language: "zh") = {
  let t = editorial-themes.at(theme)
  let (width, height) = editorial-page-size(mode)
  let is-deck = mode == "deck"

  set page(
    width: width,
    height: height,
    margin: if is-deck {
      (top: 13mm, bottom: 13mm, left: 16mm, right: 16mm)
    } else {
      (top: 20mm, bottom: 20mm, left: 22mm, right: 18mm)
    },
    fill: t.bg,
    // Page numbers live in the header only, as "current / total" (e.g. 1 / 3).
    // The old header formatted the page counter with a two-slot pattern that only
    // had one number to fill, so it printed the current page alone (page 2 showed
    // just "2", never the document length), and the footer printed the same number
    // a second time. The total now comes from the final value of the page counter.
    header: if is-deck {
      none
    } else {
      context {
        set text(size: 8pt, fill: t.muted)
        let current = numbering("1", counter(page).get().first())
        let total = numbering("1", counter(page).final().first())
        grid(
          columns: (1fr, 1fr),
          align: (left, right),
          [EDITORIAL ENGINE],
          [#current / #total],
        )
        line(length: 100%, stroke: 0.5pt + t.rule)
      }
    },
    footer: none,
  )

  set text(
    font: ("Noto Sans SC", "Noto Serif SC"),
    size: if is-deck { 18pt } else { 10.5pt },
    fill: t.ink,
    lang: language,
    cjk-latin-spacing: auto,
  )
  set par(
    justify: not is-deck,
    leading: if is-deck { 0.72em } else { 0.98em },
    spacing: if is-deck { 0.55em } else { 0.72em },
  )

  show heading.where(level: 1): it => {
    set align(left)
    set text(size: if is-deck { 34pt } else { 27pt }, weight: "bold", fill: t.ink)
    it
  }

  show heading.where(level: 2): it => {
    set align(left)
    set text(size: if is-deck { 25pt } else { 17pt }, weight: "bold", fill: t.ink)
    block(width: 100%, {
      rect(width: 18mm, height: 1.2pt, fill: t.accent, stroke: none)
      v(2mm)
      it
    })
  }

  show heading.where(level: 3): it => {
    set align(left)
    set text(size: if is-deck { 20pt } else { 13pt }, weight: "bold", fill: t.accent)
    it
  }

  show heading.where(level: 4): it => {
    set align(left)
    set text(size: if is-deck { 17pt } else { 11.5pt }, weight: "bold", fill: t.ink)
    it
  }

  show heading.where(level: 5): it => {
    set align(left)
    set text(size: if is-deck { 15pt } else { 10.5pt }, weight: "bold", fill: t.muted)
    it
  }

  show heading.where(level: 6): it => {
    set align(left)
    set text(size: if is-deck { 14pt } else { 10pt }, weight: "bold", fill: t.muted)
    it
  }

  body
}
