//! Read-only transport for opt-in GitHub workflow tests. Credentials stay with gh.
use ash_http_client::{HttpClient, HttpMethod, HttpRequest, HttpResponse};
use std::io::Write;
use std::process::{Command, Stdio};
// gh follows the artifact redirect itself. Replay the downloaded bytes
// on the extension's separate unauthenticated read without exposing a URL.
#[derive(Default)]
pub(crate) struct LiveRead(std::sync::Mutex<Option<Vec<u8>>>);
const DOWNLOAD: &str = "https://fixture.blob.core.windows.net/artifact";
impl HttpClient for LiveRead {
    fn send_async<'a>(
        &'a self,
        request: &'a HttpRequest,
        _: &'a ash_http_client::CancellationToken,
        _: Option<&'a mut (dyn ash_http_client::HttpBodySink + Send)>,
    ) -> ash_http_client::HttpFuture<'a> {
        Box::pin(async move {
            if request.url() == DOWNLOAD {
                assert_eq!(request.method(), HttpMethod::Get);
                assert!(
                    request
                        .headers()
                        .iter()
                        .all(|h| !h.name().eq_ignore_ascii_case("authorization"))
                );
                return Ok(HttpResponse::new(
                    200,
                    vec![],
                    self.0.lock().unwrap().take().unwrap(),
                ));
            }
            let path = request
                .url()
                .strip_prefix("https://api.github.com/")
                .unwrap();
            let mut cmd = Command::new("gh");
            cmd.args(["api", "--hostname", "github.com", path]);
            if path == "graphql" {
                let body: serde_json::Value = serde_json::from_slice(request.body()).unwrap();
                let query = body["query"].as_str().unwrap().trim();
                assert!(
                    (query.starts_with("query AshPullRequestChecks(")
                        || query.starts_with("query(") && query.contains("reviewThreads(first:50"))
                        && !query.contains("mutation")
                );
                cmd.args(["--input", "-"]);
            } else {
                assert!(
                    path.starts_with("repos/")
                        && request.method() == HttpMethod::Get
                        && request.body().is_empty()
                );
            }
            let mut child = cmd
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(request.body())
                .unwrap();
            let output = child.wait_with_output().unwrap();
            assert!(output.status.success(), "GitHub read failed");
            if path.contains("/actions/artifacts/") && path.ends_with("/zip") {
                *self.0.lock().unwrap() = Some(output.stdout);
                return Ok(HttpResponse::new(
                    302,
                    vec![ash_http_client::HttpHeader::new("Location", DOWNLOAD)],
                    vec![],
                ));
            }
            Ok(HttpResponse::new(200, vec![], output.stdout))
        })
    }
}
