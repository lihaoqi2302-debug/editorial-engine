// Markers have zero extent. The critic reads these from the same source as the PDF.
#let editorial-a4-marker(id, kind, details: (:)) = context {
  let pos = here().position()
  [#metadata((id: id, kind: kind, page: pos.page, x: pos.x.pt(), y: pos.y.pt(), ..details)) <editorial-a4-layout>]
}

// Capture the fitted viewport alongside its visible artwork.
#let editorial-image-geometry(report-image, src, size, fit: "contain") = {
  if report-image != none and size.width > 0pt and size.height > 0pt {
    // Typst applies the raster's orientation metadata before scaling.
    let intrinsic = measure(image(src, width: 72pt))
    editorial-a4-marker(report-image.node-id, "image", details: (
      source: report-image.source,
      geometry: (
        widthPt: size.width.pt(),
        heightPt: size.height.pt(),
        fit: fit,
        intrinsicAspect: intrinsic.width / intrinsic.height,
      ),
    ))
  }
}

#let editorial-measured-image(src, width: 88%, alt: "", report-image: none) = layout(size => {
  let drawing = image(src, width: width, alt: alt)
  let placed = measure(drawing, width: size.width, height: size.height)
  editorial-image-geometry(report-image, src, placed)
  align(center, drawing)
})
