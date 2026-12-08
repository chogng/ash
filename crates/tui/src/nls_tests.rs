use super::Language;
use super::Message;
use super::localize;
use super::text;

#[test]
fn permission_labels_and_descriptions_use_the_shared_product_copy() {
    for mode in ash_protocol::ApprovalMode::ALL {
        let definition = mode.definition();
        for message in [definition.label, definition.description] {
            for (language, expected) in [
                (Language::English, message.english),
                (Language::Chinese, message.chinese),
                (Language::Japanese, message.japanese),
                (Language::French, message.french),
            ] {
                assert_eq!(localize(language, message.english), expected);
            }
        }
    }
}

#[test]
fn product_chrome_keys_are_unique() {
    let mut keys = std::collections::BTreeSet::new();
    let mut duplicates = Vec::new();
    for translation in super::UI_TRANSLATIONS.iter().chain(super::SPINNER_VERBS) {
        if !keys.insert(translation.english) {
            duplicates.push(translation.english);
        }
        assert!(!translation.japanese.is_empty(), "{}", translation.english);
        assert!(!translation.chinese.is_empty(), "{}", translation.english);
        assert!(!translation.french.is_empty(), "{}", translation.english);
    }
    assert!(duplicates.is_empty(), "duplicate NLS keys: {duplicates:?}");
}

#[test]
fn spinner_verbs_are_distinct_in_every_language() {
    assert!(super::SPINNER_VERBS.len() >= 100);
    for language in [
        Language::English,
        Language::Japanese,
        Language::Chinese,
        Language::French,
    ] {
        let mut words = std::collections::BTreeSet::new();
        for entry in super::SPINNER_VERBS {
            let word = localize(language, entry.english);
            assert!(word.ends_with("..."), "{language:?}: {word}");
            assert!(
                words.insert(word.into_owned()),
                "duplicate {language:?} word"
            );
        }
    }
}

#[test]
fn shared_management_commands_have_translated_descriptions_and_argument_hints() {
    let commands = crate::thread::composer::built_in_slash_command_definitions();
    for command in ash_slash_commands::ProductSlashCommand::ALL {
        let definition = command.definition();
        if !commands.iter().any(|local| local.name == definition.name) {
            continue;
        }
        for language in [Language::Chinese, Language::Japanese, Language::French] {
            assert_ne!(
                localize(language, &definition.description),
                definition.description
            );
            if let Some(hint) = &definition.argument_hint {
                if command == ash_slash_commands::ProductSlashCommand::Permission {
                    // Permission arguments are persistent IDs and must stay usable in every locale.
                    assert_eq!(&*localize(language, hint), hint);
                } else {
                    assert_ne!(&*localize(language, hint), hint);
                }
            }
        }
    }
}

#[test]
fn languages_cycle_in_both_directions() {
    let languages = [
        Language::English,
        Language::Japanese,
        Language::Chinese,
        Language::French,
    ];

    assert_eq!(
        languages.map(Language::next),
        [
            Language::Japanese,
            Language::Chinese,
            Language::French,
            Language::English,
        ]
    );
    assert_eq!(
        languages.map(Language::previous),
        [
            Language::French,
            Language::English,
            Language::Japanese,
            Language::Chinese,
        ]
    );
}

#[test]
fn templates_translate_labels_and_preserve_literal_arguments_across_languages() {
    let mut text = super::Text::template(
        "Permissions: {0}",
        vec![super::Text::literal("Skills · {0} /tools/program")],
    );
    text.localize(Language::Chinese);
    assert_eq!(&*text, "权限：Skills · {0} /tools/program");
    text.localize(Language::French);
    assert_eq!(&*text, "Autorisations : Skills · {0} /tools/program");
    text.localize(Language::English);
    assert_eq!(&*text, "Permissions: Skills · {0} /tools/program");
}

#[test]
fn unknown_command_notice_translates_without_changing_command_names() {
    let mut notice = super::Text::template(
        "Unknown command: {0}. Did you mean {1}?",
        vec![
            super::Text::literal("/confg"),
            super::Text::literal("/config"),
        ],
    );
    notice.localize(Language::Chinese);
    assert_eq!(&*notice, "未知命令：/confg。你想输入 /config 吗？");
    notice.localize(Language::English);
    assert_eq!(&*notice, "Unknown command: /confg. Did you mean /config?");
}

#[test]
fn product_chrome_is_localized_without_changing_source_content() {
    assert_eq!(
        localize(Language::Chinese, "65% left (35% used)"),
        "剩余 65%（已用 35%）"
    );
    assert_eq!(localize(Language::Chinese, "5h window"), "5h 额度");
    assert_eq!(localize(Language::Chinese, "Kimi plan"), "Kimi 套餐");
    assert_eq!(localize(Language::Chinese, "Monthly limit"), "每月额度");
    assert_eq!(localize(Language::Chinese, "Dashboard"), "仪表盘");
    assert_eq!(localize(Language::Japanese, "close"), "閉じる");
    assert_eq!(
        localize(Language::Chinese, "Browser opened"),
        "已打开浏览器"
    );
    assert_eq!(
        localize(Language::Chinese, "Could not open browser"),
        "无法打开浏览器"
    );
    assert_eq!(
        localize(Language::French, "Search help"),
        "Rechercher dans l’aide"
    );
    assert_eq!(
        localize(
            Language::Chinese,
            "No configured models · Configure a provider in /config"
        ),
        "没有已配置的模型 · 请在 /config 中配置提供商"
    );
    assert_eq!(localize(Language::Chinese, "All (12)"), "全部 (12)");
    assert_eq!(
        localize(Language::Chinese, "Reading: on · Model saving: off"),
        "读取: 开启 · 模型保存: 关闭"
    );
    assert_eq!(
        localize(
            Language::Chinese,
            "Discover Skills from this directory (3 found); requires Read files"
        ),
        "从此目录发现技能（3 个）；需要读取文件权限"
    );
    assert_eq!(
        localize(Language::Chinese, "Acme Cloud"),
        "Acme Cloud",
        "server-provided content remains unchanged"
    );
}

#[test]
fn nls_exposes_language_autonyms_and_typed_config_messages() {
    assert_eq!(Language::English.label(), "English");
    assert_eq!(Language::Japanese.label(), "日本語");
    assert_eq!(Language::Chinese.label(), "中文");
    assert_eq!(Language::French.label(), "Français");
    assert_eq!(
        text(Language::Chinese, Message::ConfigLanguageDescription),
        "切换界面语言"
    );
}
