///|
// Format the exact binary float to preserve the report's Number.toFixed
// rounding, including values whose scaled float lands on a half by rounding.
fn fixed(value : Double, digits : Int32) -> String {
  if value.is_nan() {
    return "NaN"
  }
  if value.is_pos_inf() {
    return "Infinity"
  }
  if value.is_neg_inf() {
    return "-Infinity"
  }
  let magnitude = value.abs()
  if magnitude >= 1.0e21 {
    return value.to_string()
  }
  let bits = magnitude.reinterpret_as_uint64()
  let exponent = (bits >> 52).to_int()
  let fraction = bits & 0xFFFFFFFFFFFFFUL
  let significand = if exponent == 0 {
    fraction
  } else {
    fraction | (1UL << 52)
  }
  let shift = exponent.max(1) - 1075
  let scale = match digits {
    0 => 1N
    1 => 10N
    _ => 100N
  }
  let exact = @bigint.BigInt::from_uint64(significand) * scale
  let rounded = if shift < 0 {
    (exact + (1N << (-shift - 1))) >> -shift
  } else {
    exact << shift
  }
  let sign = if value < 0 { "-" } else { "" }
  if digits == 0 {
    "\{sign}\{rounded}"
  } else {
    let whole = rounded / scale
    let decimals = (rounded % scale).to_string().pad_start(digits, '0')
    "\{sign}\{whole}.\{decimals}"
  }
}
