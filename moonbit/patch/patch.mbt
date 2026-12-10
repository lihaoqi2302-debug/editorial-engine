///|
pub suberror PatchError {
  PatchError(String)
}

///|
pub impl Show for PatchError with fn output(self, logger) {
  let PatchError(message) = self
  logger.write_string(message)
}

///|
priv struct Pointer {
  path : String
  parts : Array[String]
}

///|
priv enum Change {
  Add(Json)
  Remove
  Replace(Json)
}

///|
fn decode_token(raw : StringView, path : String) -> String raise PatchError {
  let token = StringBuilder()
  let mut escaped = false
  for char in raw {
    if escaped {
      match char {
        '0' => token.write_char('~')
        '1' => token.write_char('/')
        _ => raise PatchError("Invalid JSON Pointer escape: \{path}")
      }
      escaped = false
    } else if char == '~' {
      escaped = true
    } else {
      token.write_char(char)
    }
  }
  if escaped {
    raise PatchError("Invalid JSON Pointer escape: \{path}")
  }
  let part = token.to_string()
  // Keep the public patch API's restriction on addressing prototype members.
  if part == "__proto__" || part == "constructor" || part == "prototype" {
    raise PatchError("JSON Patch path must not address \"\{part}\": \{path}")
  }
  part
}

///|
fn pointer(input : Json?, field : String) -> Pointer raise PatchError {
  guard input is Some(String(path)) else {
    raise PatchError("Invalid JSON Patch \{field}: expected a string")
  }
  let parts = []
  if path != "" {
    guard path.has_prefix("/") else {
      raise PatchError("JSON Patch path must start with '/': \{path}")
    }
    for token in path[1:].split("/") {
      parts.push(decode_token(token, path))
    }
  }
  { path, parts, }
}

///|
fn array_index(
  key : String,
  path : String,
  exclusive_end : Int32,
) -> Int32 raise PatchError {
  let error = PatchError("Array index out of bounds: \{path}")
  guard key != "" && !(key.has_prefix("0") && key != "0") else { raise error }
  let mut index = 0L
  for char in key {
    guard char >= '0' && char <= '9' else { raise error }
    index = index * 10L + (char.to_int() - '0'.to_int()).to_int64()
    // Each step checks the bound before reading another digit, preventing overflow.
    guard index < exclusive_end.to_int64() else { raise error }
  }
  index.to_int()
}

///|
fn object_member(
  object : Map[String, Json],
  key : String,
  path : String,
) -> Json raise PatchError {
  guard object.get(key) is Some(value) else {
    raise PatchError("Path does not exist: \{path}")
  }
  value
}

///|
fn child_at(
  parent : Json?,
  key : String,
  path : String,
) -> Json raise PatchError {
  match parent {
    Some(Array(array)) => array[array_index(key, path, array.length())]
    Some(Object(object)) => object_member(object, key, path)
    _ => raise PatchError("Cannot traverse scalar at path: \{path}")
  }
}

///|
fn get_at(root : Json?, location : Pointer) -> Json? raise PatchError {
  let mut value = root
  for part in location.parts {
    value = Some(child_at(value, part, location.path))
  }
  value
}

///|
fn change_member(
  parent : Json?,
  key : String,
  path : String,
  change : Change,
) -> Json raise PatchError {
  match parent {
    Some(Array(array)) => {
      let next = array.copy()
      match change {
        Add(value) =>
          if key == "-" {
            next.push(value)
          } else {
            next.insert(array_index(key, path, array.length() + 1), value)
          }
        Remove => ignore(next.remove(array_index(key, path, array.length())))
        Replace(value) => next[array_index(key, path, array.length())] = value
      }
      Json::array(next)
    }
    Some(Object(object)) => {
      let next = object.copy()
      match change {
        Add(value) => next[key] = value
        Remove => {
          ignore(object_member(object, key, path))
          next.remove(key)
        }
        Replace(value) => {
          ignore(object_member(object, key, path))
          next[key] = value
        }
      }
      Json::object(next)
    }
    _ => raise PatchError("Patch parent is not a container: \{path}")
  }
}

///|
fn change_descendant(
  parent : Json?,
  location : Pointer,
  offset : Int32,
  change : Change,
) -> Json raise PatchError {
  let key = location.parts[offset]
  if offset == location.parts.length() - 1 {
    return change_member(parent, key, location.path, change)
  }
  // Rebuild only the ancestors. Copy can share the source until either path changes.
  let child = child_at(parent, key, location.path)
  let updated = change_descendant(Some(child), location, offset + 1, change)
  change_member(parent, key, location.path, Replace(updated))
}

///|
fn change_at(
  root : Json?,
  location : Pointer,
  change : Change,
) -> Json? raise PatchError {
  if location.parts.is_empty() {
    return match change {
      Add(value) | Replace(value) => Some(value)
      Remove => None
    }
  }
  Some(change_descendant(root, location, 0, change))
}

///|
fn required_value(operation : Map[String, Json]) -> Json raise PatchError {
  guard operation.get("value") is Some(value) else {
    raise PatchError("Invalid JSON Patch operation: missing value")
  }
  value
}

///|
fn apply_operation(root : Json?, input : Json) -> Json? raise PatchError {
  guard input is Object(operation) && operation.get("op") is Some(String(op)) else {
    raise PatchError("Invalid JSON Patch operation")
  }
  let path = operation.get("path")
  match op {
    "add" =>
      change_at(root, pointer(path, "path"), Add(required_value(operation)))
    "remove" => change_at(root, pointer(path, "path"), Remove)
    "replace" => {
      let location = pointer(path, "path")
      ignore(get_at(root, location))
      change_at(root, location, Replace(required_value(operation)))
    }
    "test" => {
      let location = pointer(path, "path")
      if get_at(root, location) != Some(required_value(operation)) {
        raise PatchError("JSON Patch test failed at \{location.path}")
      }
      root
    }
    "move" | "copy" => {
      let source = pointer(operation.get("from"), "from")
      let location = pointer(path, "path")
      if op == "move" && location.path.has_prefix(source.path + "/") {
        raise PatchError("Cannot move a value into its own child")
      }
      let value = get_at(root, source)
      let next = if op == "move" {
        change_at(root, source, Remove)
      } else {
        root
      }
      match value {
        Some(value) => change_at(next, location, Add(value))
        None if location.parts.is_empty() => None
        None =>
          raise PatchError("Patch parent is not a container: \{location.path}")
      }
    }
    _ => raise PatchError("Unsupported JSON Patch operation")
  }
}

///|
/// Applies a JSON Patch to the payload's value in operation order.
pub fn apply(payload : Json) -> Json raise PatchError {
  guard payload is Object(input) &&
    input.get("operations") is Some(Array(operations)) else {
    raise PatchError("patch_json must be an array")
  }
  let mut result = input.get("value")
  for operation in operations {
    result = apply_operation(result, operation)
  }
  match result {
    Some(value) => { "value": value }
    None => { "removedRoot": true }
  }
}
