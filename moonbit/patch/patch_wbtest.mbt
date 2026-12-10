///|
test "applies array and object edits against successive values" {
  let input : Json = {
    "value": { "runs": [{ "text": "甲" }, { "text": "乙" }] },
    "operations": [
      { "op": "move", "from": "/runs/0", "path": "/runs/1" },
      { "op": "copy", "from": "/runs/0", "path": "/runs/-" },
      { "op": "replace", "path": "/runs/2/text", "value": "丙" },
      { "op": "add", "path": "/runs/0/strong", "value": true },
      {
        "op": "test",
        "path": "/runs/0",
        "value": { "strong": true, "text": "乙" },
      },
      { "op": "remove", "path": "/runs/1" },
    ],
  }
  let expected : Json = {
    "value": { "runs": [{ "text": "乙", "strong": true }, { "text": "丙" }] },
  }
  assert_true(apply(input) == expected)
}

///|
test "a failed operation leaves the input unchanged" {
  let value : Json = { "runs": [{ "text": "甲" }] }
  let input : Json = {
    "value": value,
    "operations": [
      { "op": "replace", "path": "/runs/0/text", "value": "乙" },
      { "op": "remove", "path": "/runs/01" },
    ],
  }
  try ignore(apply(input)) catch {
    PatchError(message) =>
      assert_eq(message, "Array index out of bounds: /runs/01")
  } noraise {
    _ => fail("expected the patch to fail")
  }
  assert_true(value == { "runs": [{ "text": "甲" }] })
}
