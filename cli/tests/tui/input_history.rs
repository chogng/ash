use crate::scenario_http::HttpResponse;
use crate::scenario_http::ScenarioServer;
use crate::tui_process::Fixture;
use crate::tui_process::LARGE_SIZE;
use crate::tui_process::TuiProcess;

#[test]
fn actual_tui_recalls_input_history_after_process_restart() {
    let fixture = Fixture::new();
    let server =
        ScenarioServer::start([HttpResponse::streaming(["Input saved and answered."], None)]);
    fixture.write_config(&server.base_url());
    let mut first = TuiProcess::start(&fixture, &[], LARGE_SIZE);
    first.wait_for_stable_screen("Ash Code v");
    first.submit("Remember this input across restarts");
    first.wait_for_stable_screen("Input saved and answered.");
    first.quit();

    let mut second = TuiProcess::start(&fixture, &[], LARGE_SIZE);
    second.wait_for_stable_screen("Ash Code v");
    second.up();
    second.wait_for_stable_screen("> Remember this input across restarts");
    second.wait_for_stable_screen("⏸ Manual");
    second.wait_for_screen_to_omit("Type a task to begin, or use Tab to choose an action.");
    second.assert_snapshot("real/14-input-history/recalled-after-restart");
    assert_eq!(server.request_count(), 1);
    second.down();
    second.send(&[0x12]);
    second.type_text("across");
    second.wait_for_stable_screen("History search: across · ↑/↓ browse");
    second.enter();
    second.wait_for_stable_screen("> Remember this input across restarts");
    assert_eq!(server.request_count(), 1);
    second.quit();
}
