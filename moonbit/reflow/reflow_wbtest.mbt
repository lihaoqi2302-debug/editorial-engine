///|
test "measurements distinguish fitting pages, title overflow and unmeasured pages" {
  @json.json_inspect(
    plan([
      {
        "nodeCount": 2,
        "measurement": {
          "overflowPt": 0.01,
          "titleOverflowPt": 0,
          "bodyHeight": 400,
          "bodyAvailableHeight": 100,
        },
      },
      {
        "nodeCount": 2,
        "measurement": {
          "overflowPt": 300,
          "titleOverflowPt": 0.02,
          "bodyHeight": 400,
          "bodyAvailableHeight": 100,
        },
      },
      { "nodeCount": 2 },
    ]),
    content=[{ "kind": "keep" }, { "kind": "unresolved" }, { "kind": "keep" }],
  )
}

///|
test "physical overflow sizes consecutive groups using body height and available space" {
  @json.json_inspect(
    plan([
      {
        "nodeCount": 7,
        "measurement": {
          "overflowPt": 110,
          "titleOverflowPt": 0,
          "bodyHeight": 210,
          "bodyAvailableHeight": 100,
        },
      },
    ]),
    content=[{ "kind": "node-boundary", "groups": [[0, 3], [3, 6], [6, 7]] }],
  )
}

///|
test "splits list items and table rows at their midpoint with the first half rounded up" {
  @json.json_inspect(
    plan([
      {
        "nodeCount": 1,
        "measurement": {
          "overflowPt": 110,
          "titleOverflowPt": 0,
          "bodyHeight": 210,
          "bodyAvailableHeight": 100,
        },
        "node": { "kind": "list", "length": 5, "ordered": true, "start": 3 },
      },
      {
        "nodeCount": 1,
        "measurement": {
          "overflowPt": 110,
          "titleOverflowPt": 0,
          "bodyHeight": 210,
          "bodyAvailableHeight": 100,
        },
        "node": { "kind": "table", "length": 3 },
      },
      {
        "nodeCount": 1,
        "measurement": {
          "overflowPt": 110,
          "titleOverflowPt": 0,
          "bodyHeight": 210,
          "bodyAvailableHeight": 100,
        },
        "node": { "kind": "list", "length": 1, "ordered": false },
      },
    ]),
    content=[
      { "kind": "list-items", "at": 3, "nextStart": 6 },
      { "kind": "table-rows", "at": 2 },
      { "kind": "unresolved" },
    ],
  )
}

///|
test "text split chooses a grapheme inside the correct run and declines image runs" {
  @json.json_inspect(
    plan([
      {
        "nodeCount": 1,
        "measurement": {
          "overflowPt": 110,
          "titleOverflowPt": 0,
          "bodyHeight": 210,
          "bodyAvailableHeight": 100,
        },
        "node": { "kind": "text", "runLengths": [0, 1, 2, 1] },
      },
      {
        "nodeCount": 1,
        "measurement": {
          "overflowPt": 110,
          "titleOverflowPt": 0,
          "bodyHeight": 210,
          "bodyAvailableHeight": 100,
        },
        "node": { "kind": "text", "runLengths": [2, 0, 2] },
      },
      {
        "nodeCount": 1,
        "measurement": {
          "overflowPt": 110,
          "titleOverflowPt": 0,
          "bodyHeight": 210,
          "bodyAvailableHeight": 100,
        },
        "node": { "kind": "text", "runLengths": [1, null, 3] },
      },
      {
        "nodeCount": 1,
        "measurement": {
          "overflowPt": 110,
          "titleOverflowPt": 0,
          "bodyHeight": 210,
          "bodyAvailableHeight": 100,
        },
        "node": { "kind": "text", "runLengths": [0, 1] },
      },
    ]),
    content=[
      { "kind": "text-runs", "run": 2, "graphemesBeforeCut": 1 },
      { "kind": "text-runs", "run": 0, "graphemesBeforeCut": 2 },
      { "kind": "unresolved" },
      { "kind": "unresolved" },
    ],
  )
}

///|
test "undefined group size leaves the overflowing page unresolved" {
  @json.json_inspect(
    plan([
      {
        "nodeCount": 3,
        "measurement": {
          "overflowPt": 110,
          "titleOverflowPt": 0,
          "bodyHeight": "NaN",
          "bodyAvailableHeight": 100,
        },
      },
      {
        "nodeCount": 3,
        "measurement": {
          "overflowPt": 110,
          "titleOverflowPt": 0,
          "bodyHeight": 210,
          "bodyAvailableHeight": "NaN",
        },
      },
    ]),
    content=[{ "kind": "unresolved" }, { "kind": "unresolved" }],
  )
}
