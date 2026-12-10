///|
// Unicode ranges for Han, Hiragana, Katakana and Hangul (same Script classes
// used by the layout model before migration). They also cover supplementary ideographs.
let east_asian_scripts : Array[(Int32, Int32)] = [
  (0x1100, 0x11ff),
  (0x2e80, 0x2e99),
  (0x2e9b, 0x2ef3),
  (0x2f00, 0x2fd5),
  (0x3005, 0x3005),
  (0x3007, 0x3007),
  (0x3021, 0x3029),
  (0x302e, 0x302f),
  (0x3038, 0x303b),
  (0x3041, 0x3096),
  (0x309d, 0x309f),
  (0x30a1, 0x30fa),
  (0x30fd, 0x30ff),
  (0x3131, 0x318e),
  (0x31f0, 0x321e),
  (0x3260, 0x327e),
  (0x32d0, 0x32fe),
  (0x3300, 0x3357),
  (0x3400, 0x4dbf),
  (0x4e00, 0x9fff),
  (0xa960, 0xa97c),
  (0xac00, 0xd7a3),
  (0xd7b0, 0xd7c6),
  (0xd7cb, 0xd7fb),
  (0xf900, 0xfa6d),
  (0xfa70, 0xfad9),
  (0xff66, 0xff6f),
  (0xff71, 0xff9d),
  (0xffa0, 0xffbe),
  (0xffc2, 0xffc7),
  (0xffca, 0xffcf),
  (0xffd2, 0xffd7),
  (0xffda, 0xffdc),
  (0x16fe2, 0x16fe3),
  (0x16ff0, 0x16ff6),
  (0x1aff0, 0x1aff3),
  (0x1aff5, 0x1affb),
  (0x1affd, 0x1affe),
  (0x1b000, 0x1b122),
  (0x1b132, 0x1b132),
  (0x1b150, 0x1b152),
  (0x1b155, 0x1b155),
  (0x1b164, 0x1b167),
  (0x1f200, 0x1f200),
  (0x20000, 0x2a6df),
  (0x2a700, 0x2b81d),
  (0x2b820, 0x2cead),
  (0x2ceb0, 0x2ebe0),
  (0x2ebf0, 0x2ee5d),
  (0x2f800, 0x2fa1d),
  (0x30000, 0x3134a),
  (0x31350, 0x33479),
]

///|
fn is_east_asian_script(char : Char) -> Bool {
  let code = char.to_int()
  east_asian_scripts.any(fn(range) { code >= range.0 && code <= range.1 })
}

///|
fn is_editorial_space(char : Char) -> Bool {
  match char.to_int() {
    0x0009..<=0x000d
    | 0x0020
    | 0x00a0
    | 0x1680
    | 0x2000..<=0x200a
    | 0x2028
    | 0x2029
    | 0x202f
    | 0x205f
    | 0x3000
    | 0xfeff => true
    _ => false
  }
}

///|
fn trim_editorial_space(text : String) -> StringView {
  let mut from = 0
  let mut to = text.length()
  for index, char in text.iter2() {
    if !is_editorial_space(char) {
      from = index
      break
    }
    from = to
  }
  for char in text.rev_iter() {
    if to <= from || !is_editorial_space(char) {
      break
    }
    to -= if char.to_int() >= 0x10000 { 2 } else { 1 }
  }
  text[from:to]
}

///|
fn field(json : Json, key : String) -> Json {
  match json {
    Object(fields) => fields.get(key).unwrap_or(Json::null())
    _ => Json::null()
  }
}

///|
fn items(value : Json) -> Array[Json] {
  match value {
    Array(values) => values
    _ => []
  }
}

///|
fn text(value : Json) -> String {
  match value {
    String(value) => value
    _ => ""
  }
}

///|
fn number(value : Json) -> Int32 {
  match value {
    Number(value, ..) => value.to_int()
    _ => 0
  }
}

///|
fn node_type(node : Json) -> String {
  text(field(node, "type"))
}

///|
fn inline_text(node : Json) -> String {
  let result = StringBuilder()
  for run in items(field(node, "runs")) {
    result.write_string(
      text(field(run, if node_type(run) == "image" { "alt" } else { "text" })),
    )
  }
  result.to_string()
}
