///|
const MIN_COLUMN_WEIGHT = 10

///|
const MAX_COLUMN_WEIGHT = 36

///|
fn cell_width_weight(cell : String) -> Int32 {
  let mut weight = 0
  for char in trim_editorial_space(cell) {
    let wide = match char.to_int() {
      0x3000..<=0x303f | 0xff01..<=0xff60 => true
      _ => is_east_asian_script(char)
    }
    weight += if wide { 2 } else { 1 }
    if weight >= MAX_COLUMN_WEIGHT {
      return MAX_COLUMN_WEIGHT
    }
  }
  @cmp.maximum(MIN_COLUMN_WEIGHT, weight)
}

///|
fn table_widths(
  headers : Array[String],
  rows : Array[Array[String]],
) -> Array[Int32]? {
  if headers.length() < 2 {
    return None
  }
  let weights = headers.map(cell_width_weight)
  for row in rows {
    for column, weight in weights {
      if weight < MAX_COLUMN_WEIGHT && column < row.length() {
        weights[column] = @cmp.maximum(weight, cell_width_weight(row[column]))
      }
    }
  }
  let mut narrowest = MAX_COLUMN_WEIGHT
  let mut widest = MIN_COLUMN_WEIGHT
  for weight in weights {
    narrowest = @cmp.minimum(narrowest, weight)
    widest = @cmp.maximum(widest, weight)
  }
  if widest >= 24 && widest >= 2 * narrowest {
    Some(weights)
  } else {
    None
  }
}
