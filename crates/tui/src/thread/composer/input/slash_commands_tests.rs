use super::{TuiSlashCommandAction, built_in_slash_command_definitions};
use ash_slash_commands::ProductSlashCommand;
use ash_slash_commands::SlashCommandArgumentMode;
use ash_slash_commands::SlashCommandCatalog;
use ash_slash_commands::SlashCommandInput;
use ash_slash_commands::SlashCommandOrigin;

#[test]
fn product_commands_share_definitions_and_bind_to_local_actions() {
    let catalog =
        SlashCommandCatalog::with_local_and_server(built_in_slash_command_definitions(), [])
            .unwrap();
    for shared in ProductSlashCommand::ALL {
        let definition = shared.definition();
        let expected = (shared != ProductSlashCommand::Guardian).then_some(&definition);
        assert_eq!(catalog.command_named(&definition.name), expected);
    }
    for (shared, action, argument) in [
        (
            ProductSlashCommand::Extensions,
            TuiSlashCommandAction::Extensions,
            "rust tools",
        ),
        (
            ProductSlashCommand::Plugins,
            TuiSlashCommandAction::Plugins,
            "",
        ),
        (
            ProductSlashCommand::Skills,
            TuiSlashCommandAction::Skills,
            "",
        ),
        (ProductSlashCommand::Lsp, TuiSlashCommandAction::Lsp, "rust"),
        (
            ProductSlashCommand::Side,
            TuiSlashCommandAction::Side,
            "side question",
        ),
        (
            ProductSlashCommand::Btw,
            TuiSlashCommandAction::Btw,
            "inline question",
        ),
    ] {
        let definition = shared.definition();
        assert_eq!(catalog.command_named(&definition.name), Some(&definition));
        for arguments in ["", argument] {
            let text = format!("/{} {arguments}", definition.name);
            let invocation = SlashCommandInput::for_submission(&text, &catalog)
                .invocation()
                .unwrap();
            assert_eq!(invocation.origin, SlashCommandOrigin::Local);
            assert_eq!(
                invocation.command.name.parse::<TuiSlashCommandAction>(),
                Ok(action)
            );
            assert_eq!(&text[invocation.arguments_range], arguments);
        }
        if definition.argument_mode == SlashCommandArgumentMode::None {
            let text = format!("/{} extra", definition.name);
            assert!(
                SlashCommandInput::for_submission(&text, &catalog)
                    .invocation()
                    .is_none()
            );
        }
    }
}

#[test]
fn builtins_follow_enum_presentation_order() {
    let definitions = built_in_slash_command_definitions();
    assert_eq!(
        definitions
            .iter()
            .map(|definition| definition.name.as_str())
            .collect::<Vec<_>>(),
        {
            let mut names = vec![
                "status",
                "usage",
                "statusline",
                "skills",
                "memories",
                "mcp",
                "hooks",
                "side",
                "btw",
                "resume",
                "archive",
                "connectors",
                "ide",
                "desktop",
                "diff",
                "rewind",
                "config",
                "home",
                "add-dir",
                "cd",
                "branch",
                "fork",
                "help",
                "shortcuts",
                "export",
                "recap",
                "model",
                "effort",
                "permission",
                "theme",
                "new",
                "quit",
                "dashboard",
                "subagents",
                "issue",
                "pr",
                "extensions",
                "plugins",
                "lsp",
            ];
            names.push("voice");
            if cfg!(debug_assertions) {
                names.push("debug-context");
            }
            names
        }
    );
}

#[test]
fn hooks_is_a_local_command_without_inline_arguments() {
    let catalog =
        SlashCommandCatalog::with_local_and_server(built_in_slash_command_definitions(), [])
            .unwrap();
    let invocation = SlashCommandInput::for_submission("/hooks", &catalog)
        .invocation()
        .unwrap();
    assert_eq!(invocation.origin, SlashCommandOrigin::Local);
    assert_eq!(
        invocation.command.name.parse(),
        Ok(TuiSlashCommandAction::Hooks)
    );
    assert!(
        SlashCommandInput::for_submission("/hooks extra", &catalog)
            .invocation()
            .is_none()
    );
}

#[test]
fn builtins_declare_argument_support() {
    assert_eq!(
        TuiSlashCommandAction::Branch.definition().argument_mode,
        SlashCommandArgumentMode::Optional
    );
    assert_eq!(
        TuiSlashCommandAction::Cd.definition().argument_mode,
        SlashCommandArgumentMode::Optional
    );
    assert_eq!(
        TuiSlashCommandAction::Model.definition().argument_mode,
        SlashCommandArgumentMode::Optional
    );
    assert_eq!(
        TuiSlashCommandAction::Fork.definition().argument_mode,
        SlashCommandArgumentMode::Optional
    );
    assert_eq!(
        TuiSlashCommandAction::Rewind.definition().argument_mode,
        SlashCommandArgumentMode::Optional
    );
    assert_eq!(
        TuiSlashCommandAction::AddDir.definition().argument_mode,
        SlashCommandArgumentMode::Optional
    );
    assert_eq!(
        TuiSlashCommandAction::Theme.definition().argument_mode,
        SlashCommandArgumentMode::Optional
    );
    assert_eq!(
        TuiSlashCommandAction::Export.definition().argument_mode,
        SlashCommandArgumentMode::Optional
    );
    assert_eq!(
        TuiSlashCommandAction::Quit.definition().argument_mode,
        SlashCommandArgumentMode::None
    );
    assert_eq!(
        TuiSlashCommandAction::Archive.definition().argument_mode,
        SlashCommandArgumentMode::None
    );
}

#[test]
fn builtins_declare_argument_hints() {
    assert_eq!(
        TuiSlashCommandAction::Branch
            .definition()
            .argument_hint
            .as_deref(),
        Some("<name>")
    );
    assert_eq!(
        TuiSlashCommandAction::Cd
            .definition()
            .argument_hint
            .as_deref(),
        Some("<path>")
    );
    assert_eq!(
        TuiSlashCommandAction::AddDir
            .definition()
            .argument_hint
            .as_deref(),
        Some("<path>")
    );
    assert_eq!(
        TuiSlashCommandAction::Export
            .definition()
            .argument_hint
            .as_deref(),
        Some("<path>")
    );
    assert_eq!(
        TuiSlashCommandAction::Model
            .definition()
            .argument_hint
            .as_deref(),
        Some("<model> [effort]")
    );
    assert_eq!(
        TuiSlashCommandAction::Theme
            .definition()
            .argument_hint
            .as_deref(),
        Some("<theme>")
    );
    assert_eq!(
        TuiSlashCommandAction::Resume
            .definition()
            .argument_hint
            .as_deref(),
        Some("<session-id>")
    );
    assert_eq!(
        TuiSlashCommandAction::Rewind
            .definition()
            .argument_hint
            .as_deref(),
        Some("<checkpoint>")
    );
    assert_eq!(
        TuiSlashCommandAction::Fork
            .definition()
            .argument_hint
            .as_deref(),
        Some("<prompt>")
    );
    assert_eq!(
        TuiSlashCommandAction::New
            .definition()
            .argument_hint
            .as_deref(),
        Some("<prompt>")
    );
    assert_eq!(
        TuiSlashCommandAction::Status
            .definition()
            .argument_hint
            .as_deref(),
        None
    );
    assert_eq!(
        TuiSlashCommandAction::Quit
            .definition()
            .argument_hint
            .as_deref(),
        None
    );
}

#[test]
fn context_diagnostics_registration_and_parsing_follow_build_availability() {
    let catalog =
        SlashCommandCatalog::with_local_and_server(built_in_slash_command_definitions(), [])
            .unwrap();
    assert_eq!(
        catalog.command_named("debug-context").is_some(),
        cfg!(debug_assertions)
    );
    assert_eq!(
        "debug-context".parse::<TuiSlashCommandAction>().is_ok(),
        cfg!(debug_assertions)
    );
    assert!(catalog.command_named("context").is_none());
}
