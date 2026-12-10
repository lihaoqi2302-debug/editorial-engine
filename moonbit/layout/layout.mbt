///|
pub fn plan(operation : String, payload : Json) -> Json raise {
  match operation {
    "table-widths" => {
      let headers : Array[String] = @json.from_json(field(payload, "headers"))
      let rows : Array[Array[String]] = @json.from_json(field(payload, "rows"))
      match table_widths(headers, rows) {
        Some(widths) => @json.to_json(widths)
        None => Json::null()
      }
    }
    "book-plan" => book_plan(payload)
    "compose-report" => Json::string(compose_report(payload))
    "compose-book" => Json::string(compose_book(payload))
    "compose-deck" => Json::string(compose_deck(payload))
    "deck-split" => deck_split(payload)
    "deck-layouts" => deck_layouts(payload)
    "deck-groups" =>
      @json.to_json(deck_groups(payload).map(group => group.start))
    _ => fail("Unknown layout operation: " + operation)
  }
}
