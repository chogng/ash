use crate::ApiProvider;
use crate::managed_settings::ManagedSettingsStore;
use crate::services::CoreServices;
use ash_async_utils::CancellationSource;
use external_ext_sdk::Extension;
use external_ext_sdk::ExtensionContext;
use external_ext_sdk::ExtensionError;
use github::GitHubInvocation;
use github::GitHubProvider;
use std::sync::Arc;

/// GitHub API provider; grant-scoped refresh results live for this activation.
#[derive(Default)]
pub struct GitHubExtension;
impl Extension for GitHubExtension {
    fn id(&self) -> &str {
        "ash.github"
    }
    fn activate(&mut self, context: &mut ExtensionContext) -> Result<(), ExtensionError> {
        let managed_settings = Arc::new(ManagedSettingsStore::default());
        for channel in ["github.api.v2", "github.api.v3", "github.api.v4"] {
            let client = context.client.clone();
            let managed_settings = managed_settings.clone();
            context.data_channels.register_async(
                channel,
                move |invocation: GitHubInvocation, token| {
                    let client = client.clone();
                    let managed_settings = managed_settings.clone();
                    async move {
                        token.check_cancelled()?;
                        if invocation.request.channel() != channel {
                            return Ok(Err(github::Error::Unavailable(
                                "Unsupported GitHub operation for this channel".into(),
                            )));
                        }
                        let services = Arc::new(CoreServices {
                            client,
                            token: token.clone(),
                            authorization: invocation.authorization.clone(),
                        });
                        let provider = ApiProvider::with_managed_settings(
                            services.clone(),
                            services,
                            managed_settings,
                        );
                        let source = CancellationSource::new();
                        let cancellation = source.token();
                        let call = provider.call(
                            invocation.authorization,
                            invocation.request,
                            &cancellation,
                        );
                        let result = match futures::future::select(
                            call,
                            Box::pin(token.cancelled()),
                        )
                        .await
                        {
                            futures::future::Either::Left((result, _)) => result,
                            futures::future::Either::Right((_, pending)) => {
                                source.cancel();
                                pending.await
                            }
                        };
                        Ok(result)
                    }
                },
            )?;
        }
        Ok(())
    }
}
