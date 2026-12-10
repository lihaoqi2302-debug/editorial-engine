///|
test "structural errors and warnings keep their order and penalize the score" {
  let report = @quality.evaluate({
    "title": "\uFEFF　 ",
    "ink": [0, 0, 0],
    "muted": [50, 50, 50],
    "background": [255, 255, 255],
    "headings": [{ "id": "intro", "depth": 1 }, { "id": "detail", "depth": 3 }],
    "tables": [{ "id": "bad", "headerColumns": 2, "rowColumns": [2, 1] }],
    "images": [
      {
        "nodeId": "image",
        "src": "image.png",
        "kind": "raster",
        "width": 1200,
        "height": 1000,
        "widthInches": 6,
        "placements": [],
      },
    ],
    "isDeck": false,
    "slideCharacters": [],
    "slideLayouts": [],
    "logicalLayouts": [],
    "measurement": { "status": "not-run", "slides": [] },
  })
  guard report
    is {
      "score": 50,
      "status": "fail",
      "errors": [{ "id": "title", .. }, { "id": "table-bad", .. }],
      "warnings": [
        { "id": "heading-detail", .. },
        { "id": "image-size-image", .. },
      ],
      "checks": [.., { "id": "visual-review", .. }],
      ..
    } else {
    fail(report.stringify())
  }
}

///|
test "overflow and whitespace have independent strict thresholds" {
  let report = @quality.evaluate({
    "title": "Pages",
    "ink": [0, 0, 0],
    "muted": [50, 50, 50],
    "background": [255, 255, 255],
    "headings": [],
    "tables": [],
    "images": [],
    "isDeck": true,
    "slideCharacters": [120, 121],
    "slideLayouts": ["standard", "standard"],
    "logicalLayouts": ["standard", "standard"],
    "measurement": {
      "status": "complete",
      "inProcess": true,
      "slides": [
        {
          "slide": 1,
          "layout": "standard",
          "titleHeight": 40.125,
          "bodyHeight": 100,
          "bodyAvailableHeight": 100,
          "titleOverflowPt": 0.01,
          "overflowPt": 0,
          "fillRatio": 0.55,
          "whitespaceRatio": 0.45,
        },
        {
          "slide": 2,
          "layout": "standard",
          "titleHeight": 40,
          "bodyHeight": 100.125,
          "bodyAvailableHeight": 100,
          "titleOverflowPt": 0.011,
          "overflowPt": 0.125,
          "fillRatio": 0.6,
          "whitespaceRatio": 0.4,
        },
      ],
    },
  })
  guard report
    is {
      "score": 70,
      "maxSlideCharacters": 121,
      "errors": [
        {
          "id": "slide-overflow-2",
          "message": "第 2 页物理溢出：正文 0.13pt，标题 0.01pt（正文 100.13pt / 可用 100.00pt）",
          ..
        },
      ],
      "warnings": [{ "id": "slide-2", .. }, { "id": "slide-whitespace-2", .. }],
      ..
    } else {
    fail(report.stringify())
  }
}

///|
test "A4 markers diagnose each page while retaining source coverage" {
  let report = @quality.evaluate({
    "title": "Layout",
    "ink": [0, 0, 0],
    "muted": [50, 50, 50],
    "background": [255, 255, 255],
    "headings": [],
    "tables": [],
    "a4": {
      "status": "loaded",
      "targets": [
        { "id": "table", "kind": "table-header" },
        { "id": "feature", "kind": "feature-text", "count": 2 },
      ],
      "markers": [
        { "id": "table", "kind": "table-row", "page": 2, "y": 80 },
        { "id": "table", "kind": "table-header", "page": 1, "y": 40 },
        { "id": "table", "kind": "table-row", "page": 1, "y": 80 },
        { "id": "table", "kind": "table-row", "page": 2, "y": 100 },
        {
          "id": "feature",
          "kind": "feature-text",
          "page": 1,
          "y": 80,
          "height": 100.5,
          "available": 100,
        },
        {
          "id": "feature",
          "kind": "feature-text",
          "page": 2,
          "y": 80,
          "height": 101.125,
          "available": 100,
        },
        { "id": "note-long", "kind": "note-start", "page": 1, "y": 400 },
        { "id": "note-short", "kind": "note-start", "page": 1, "y": 600 },
        { "id": "note-long", "kind": "note-end", "page": 1, "y": 810 },
        { "id": "note-short", "kind": "note-end", "page": 1, "y": 700 },
      ],
    },
    "images": [],
    "isDeck": false,
    "slideCharacters": [],
    "slideLayouts": [],
    "logicalLayouts": [],
    "measurement": { "status": "not-run", "slides": [] },
  })
  guard report
    is {
      "score": 20,
      "errors": [
        { "id": "a4-feature-overflow-feature-2", "page": 2, .. },
        { "id": "a4-table-header-table-2", "page": 2, .. },
        { "id": "a4-note-bounds-note-long-1", "page": 1, .. },
        { "id": "a4-note-overlap-note-short-1", "page": 1, .. },
      ],
      "a4Layout": {
        "status": "complete",
        "notes": 2,
        "featurePanes": 2,
        "tables": [
          { "nodeId": "table", "pages": [1, 2], "headerPages": [1], .. },
        ],
        ..
      },
      ..
    } else {
    fail(report.stringify())
  }
}
