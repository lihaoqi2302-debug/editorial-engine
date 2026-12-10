///|
// A synchronous JSON boundary for Node's filesystem and renderer.
#export_name("run")
pub fn run(operation : String, input : String) -> String {
  let result : Json = try {
    let payload = @json.parse(input)
    let value = match operation {
      "patch" => @patch.apply(payload)
      "quality" => @quality.evaluate(payload)
      "reflow" => @reflow.plan(payload)
      _ => @layout.plan(operation, payload)
    }
    { "value": value }
  } catch {
    error => { "error": Json::string(error.to_string()) }
  }
  result.stringify()
}
