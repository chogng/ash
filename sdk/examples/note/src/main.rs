use external_ext_sdk::Extension;
use external_ext_sdk::ExtensionContext;
use external_ext_sdk::ExtensionError;
use external_ext_sdk::editor_client::DOCUMENT_CLIENT_CHANNEL;
use external_ext_sdk::editor_client::DescribeClientRequest;
use external_ext_sdk::editor_client::DocumentClientContribution;
use external_ext_sdk::editor_client::DocumentClientEditor;

pub struct NoteExtension;

impl Extension for NoteExtension {
    fn id(&self) -> &str {
        "ash.note"
    }

    fn activate(&mut self, context: &mut ExtensionContext) -> Result<(), ExtensionError> {
        context.data_channels.register(
            DOCUMENT_CLIENT_CHANNEL,
            |request: DescribeClientRequest, token| {
                token.check_cancelled()?;
                DocumentClientContribution::new(
                    "dist/editor.js",
                    env!("ASH_EDITOR_CLIENT_DIGEST"),
                    vec![DocumentClientEditor {
                        editor_id: "sample.note".into(),
                        display_name: if request.language == "zh-CN" { "笔记" } else { "Note" }.into(),
                        selectors: vec!["*.note".into()],
                        document_type: "note".into(),
                        content_type: "text/x-note".into(),
                    }],
                )
            },
        )
    }
}

fn main() {
    if external_ext_sdk::run_stdio(NoteExtension).is_err() {
        std::process::exit(1);
    }
}
