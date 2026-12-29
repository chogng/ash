use super::*;

struct Backend {
    display_only: bool,
}

#[async_trait::async_trait]
impl WebSearchBackend for Backend {
    fn service_name(&self) -> &str {
        "Test"
    }

    fn network_scopes(&self) -> Vec<String> {
        Vec::new()
    }

    fn credential_reference(&self) -> Option<String> {
        None
    }

    fn requires_display(&self) -> bool {
        self.display_only
    }

    async fn search(
        &self,
        _: &WebSearchRequest,
        _: &CancellationToken,
    ) -> Result<WebSearchResponse, WebSearchError> {
        panic!("route selection cannot execute a search")
    }
}

fn backend(display_only: bool) -> Arc<dyn WebSearchBackend> {
    Arc::new(Backend { display_only })
}

#[test]
fn selects_one_native_route_before_a_fallback() {
    let native = backend(true);
    let fallback = backend(false);
    let route = ModelWebSearch::Backend(native.clone());
    assert!(matches!(
        route.clone().for_turn(true, Some(&fallback)),
        ModelWebSearch::Backend(chosen) if Arc::ptr_eq(&chosen, &native)
    ));
    assert!(matches!(
        route.for_turn(false, Some(&fallback)),
        ModelWebSearch::Backend(chosen) if Arc::ptr_eq(&chosen, &fallback)
    ));
    assert!(matches!(
        ModelWebSearch::Hosted.for_turn(false, Some(&fallback)),
        ModelWebSearch::Hosted
    ));
}

#[test]
fn a_fallback_cannot_bypass_display_requirements() {
    let fallback = backend(true);
    assert!(matches!(
        ModelWebSearch::Unavailable.for_turn(false, Some(&fallback)),
        ModelWebSearch::Unavailable
    ));
    assert!(matches!(
        ModelWebSearch::Unavailable.for_turn(true, Some(&fallback)),
        ModelWebSearch::Backend(chosen) if Arc::ptr_eq(&chosen, &fallback)
    ));
}
