//! Packaged stdio server for the shared-profile connector revocation test.
use std::fs;
use std::io::BufRead;
use std::io::Write;
use std::path::Path;

use serde_json::Value;
use serde_json::json;

const FIXTURE_TOKEN: &str = "fixture-token";
const READ_LOG: &str = "mcp-reads";

fn main() {
    let token = std::env::var("ASH_REVOCATION_FIXTURE_TOKEN").unwrap();
    assert_eq!(token, FIXTURE_TOKEN);
    let reads = Path::new(&std::env::var_os("PLUGIN_DATA").unwrap()).join(READ_LOG);
    let mut stdout = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let request: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let Some(id) = request.get("id") else {
            continue;
        };
        let result = match request["method"].as_str().unwrap() {
            "initialize" => json!({
                "protocolVersion": request["params"]["protocolVersion"],
                "capabilities": {"tools":{}, "resources":{}},
                "serverInfo": {"name":"connector-fixture", "version":"1"}
            }),
            "tools/list" => json!({"tools":[{
                "name":"revocation_probe", "inputSchema":{"type":"object","properties":{}}
            }]}),
            "resources/read" => {
                let mut log = fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&reads)
                    .unwrap();
                writeln!(log, "read").unwrap();
                json!({"contents":[{
                    "uri":request["params"]["uri"], "mimeType":"text/plain", "text":"fixture data"
                }]})
            }
            method => panic!("unexpected fixture request: {method}"),
        };
        writeln!(
            stdout,
            "{}",
            json!({"jsonrpc":"2.0", "id":id, "result":result})
        )
        .unwrap();
        stdout.flush().unwrap();
    }
}
