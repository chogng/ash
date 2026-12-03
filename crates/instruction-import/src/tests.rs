use super::*;

#[test]
fn instruction_import_rebases_links_without_changing_code_or_external_urls() {
    let mappings = BTreeMap::from([(
        PathBuf::from(".github/instructions/rust.instructions.md"),
        PathBuf::from(".ash/instructions/copilot-rust.md"),
    )]);
    let body = "[Rust](rust.instructions.md#tests) [Docs](../../docs/build.md) [Web](https://example.com)\n\n[reference][rule]\n\n[rule]: rust.instructions.md\n\n```md\n[code](rust.instructions.md)\n```";
    let rewritten = rewrite_links(
        body,
        Path::new(".github/instructions/main.instructions.md"),
        Path::new(".ash/instructions/main.md"),
        &mappings,
    );
    assert!(
        rewritten.contains("[Rust](copilot-rust.md#tests)"),
        "{rewritten}"
    );
    assert!(rewritten.contains("[Docs](../../docs/build.md)"));
    assert!(rewritten.contains("[Web](https://example.com)"));
    assert!(rewritten.contains("[rule]: copilot-rust.md"));
    assert!(rewritten.contains("[code](rust.instructions.md)"));
}

fn authorized(root: &Path) -> (Authorization, ash_file_system::LocalFileSystem) {
    use ash_file_access::Grant;
    use ash_file_access::GrantSource;
    use ash_file_access::Permissions;
    let grant = Grant::for_environment(
        Dir::open_local(root).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([
            Permission::ReadFiles,
            Permission::BrowseFiles,
            Permission::WriteFiles,
        ]),
    );
    (
        grant.authorize(Permission::ReadFiles).unwrap(),
        ash_file_system::LocalFileSystem::new(grant),
    )
}

#[test]
fn instruction_import_does_not_publish_rules_that_exceed_catalog_capacity() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join(".github/instructions")).unwrap();
    std::fs::write(root.path().join(".github/copilot-instructions.md"), "Root").unwrap();
    std::fs::write(
        root.path()
            .join(".github/instructions/rust.instructions.md"),
        "---\napplyTo: '**/*.rs'\n---\nRule",
    )
    .unwrap();
    let rules = root.path().join(ash_instructions::DIRECTORY_INSTRUCTIONS);
    std::fs::create_dir_all(&rules).unwrap();
    for index in 0..ash_instructions::MAX_ENTRIES {
        std::fs::write(
            rules.join(format!("rule-{index}.md")),
            "---\nload: on-demand\n---\nExisting",
        )
        .unwrap();
    }
    let (authorization, files) = authorized(root.path());
    let prepare = || {
        InstructionImport::prepare(
            ImportScope::Project,
            ExternalAgent::Copilot,
            &[],
            &authorization,
            authorization.dir(),
            &files,
            &files,
        )
        .unwrap()
    };
    let preview = prepare().into_preview();
    assert_eq!(preview.items.len(), 2);
    assert!(
        preview
            .items
            .iter()
            .all(|item| item.status == ImportStatus::Unsupported)
    );
    assert!(matches!(
        prepare().review(&preview.digest),
        Ok(ReviewOutcome::Blocked(_))
    ));
    assert!(!root.path().join("ASH.md").exists());
}
#[test]
fn instruction_import_uses_one_pipeline_for_claude_codex_and_cursor() {
    for (source, path, body, target, automatic) in [
        (
            ExternalAgent::Claude,
            ".claude/rules/global.md",
            "Claude global",
            ".ash/instructions/claude-global.md",
            "Claude global",
        ),
        (
            ExternalAgent::Cursor,
            ".cursor/rules/ui.mdc",
            "---\nglobs: '**/*.ts'\nalwaysApply: false\n---\nCursor scoped",
            ".ash/instructions/cursor-ui.md",
            "Cursor scoped",
        ),
        (
            ExternalAgent::Codex,
            "AGENTS.override.md",
            "Codex rule",
            "ASH.md",
            "Codex rule",
        ),
    ] {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, body).unwrap();
        let (authorization, files) = authorized(root.path());
        let prepare = || {
            InstructionImport::prepare(
                ImportScope::Project,
                source,
                &[],
                &authorization,
                authorization.dir(),
                &files,
                &files,
            )
            .unwrap()
        };
        let preview = prepare().into_preview();
        assert_eq!(preview.items.len(), 1);
        assert_eq!(preview.items[0].target, target);
        let ReviewOutcome::Ready(approved) = prepare().review(&preview.digest).unwrap() else {
            panic!("valid rule should import")
        };
        assert_eq!(approved.publish(&files)[0].status, ImportStatus::Imported);
        let catalog = ash_instructions::InstructionCatalog::discover(root.path()).snapshot();
        assert!(catalog.diagnostics().is_empty());
        assert!(
            catalog
                .automatic_content(&[PathBuf::from("src/main.ts")])
                .unwrap()
                .contains(automatic)
        );
        if source == ExternalAgent::Cursor {
            assert!(
                catalog
                    .automatic_content(&[PathBuf::from("src/main.rs")])
                    .is_none()
            );
        }
    }
}
