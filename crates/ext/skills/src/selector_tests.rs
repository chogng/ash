use std::sync::Arc;

use ash_extension_api::ExtensionRegistryBuilder;
use ash_extension_api::SkillActivationContext;
use ash_protocol::SkillActivationReason;
use ash_protocol::UserInput;

use super::super::runtime::NoSkillRuntimeEvents;
use super::super::tests::TestConfig;
use super::super::tests::test_directory;
use super::super::tests::write_skill;
use crate::BuiltInSkillSource;
use crate::SkillRuntime;

#[test]
fn selector_input_remains_within_its_byte_ceiling_across_text_items() {
    let text = "a".repeat(super::MAX_SELECTOR_INPUT_BYTES - 1);
    let input = super::selector_text(&[
        UserInput::Text { text },
        UserInput::Text {
            text: "second".into(),
        },
    ]);

    assert!(input.len() <= super::MAX_SELECTOR_INPUT_BYTES);
}

#[tokio::test]
async fn built_in_theme_creator_matches_desktop_requests_in_chinese_and_english() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../skills/assets");
    let runtime = SkillRuntime::new(
        BuiltInSkillSource::Root(root.canonicalize().unwrap()),
        Arc::new(TestConfig::new()),
        Arc::new(NoSkillRuntimeEvents),
    )
    .unwrap();
    let mut builder = ExtensionRegistryBuilder::new();
    crate::install(&mut builder, runtime);
    let registry = builder.build();
    for text in [
        "给 Ash 做一个带选择命令的主题插件",
        "给 Ash 做一个带按钮回调的输入框面板",
        "帮我给 Ash 做一个第三方 Mod，把计数器放进侧栏",
        "为 Ash 的标题栏增加一个界面插槽",
        "Create an Ash slash command with an interactive composer panel",
        "给 Ash 的命令添加参数补全",
        "给 Ash 的斜杠命令加动态候选，根据上一个参数提示下一个",
        "给 Ash 的斜杠命令做关键词搜索，根据当前输入返回候选项",
        "Add dependent choices to my Ash slash command",
        "帮我开发一个 Ash Mod，包含两个场景",
        "Create a reusable Ash Mod with a scene gallery",
        "给 Ash 做一个跟随鼠标的新对话特效",
        "调整 Ash 的 homeEffect，让飘雪对鼠标更不敏感",
        "Build a new chat effect for the Agent Window",
    ] {
        let input = [UserInput::Text { text: text.into() }];
        let selected = registry
            .contribute_skill_activations(SkillActivationContext::new(&input))
            .await
            .unwrap();
        assert_eq!(
            selected.first().map(|entry| entry.id.name.as_str()),
            Some("ash-mod-creator"),
            "{text}"
        );
    }
    for (text, expected) in [
        ("我要创建自己的主题，然后应用", true),
        ("我要创建自己的主题，然后应用，纯色就好", true),
        ("我要创建一个纯色主题，然后应用", true),
        ("帮我做一个纯色主题", true),
        ("把 Ash 的聊天背景改成纯色", true),
        ("Create a solid color theme", true),
        ("我要创建自己的主题并应用", true),
        ("我想创建自己的主题。", true),
        ("I want to create my own theme and apply it.", true),
        ("帮我创建一个动态主题", true),
        ("我要给 Ash 创建自己的主题，然后应用", true),
        ("给 Ash 创建并应用一个自定义主题", true),
        ("调整 Ash 的界面配色", true),
        ("动态背景", false),
        ("帮我做一个动态背景，想要安静一点的", true),
        ("界面配色", false),
        ("帮我设计一套界面配色", true),
        ("给Ash做一个樱花飘落的动态主题", true),
        ("让整个窗口显示极光动态背景", true),
        ("让这个窗口下雪", true),
        ("我希望标题栏和侧边栏有花瓣飘落", true),
        ("Create an animated theme for the Ash desktop window", true),
        ("用 CSS 实现樱花飘落的网页", false),
        ("给我的游戏做一个 Mod", false),
        ("请修复侧边栏的滚动问题", false),
        ("给网站做一个动态背景", false),
        ("给网站做一个首页特效", false),
        ("Open a new chat in Ash", false),
        ("给网站做一个纯色主题", false),
        ("Create a solid color theme for a website", false),
        ("给 Bash 演示页做个动态背景", false),
        ("给网站创建自己的主题，然后应用", false),
        ("Create my own theme for a website", false),
        ("动态背景 CSS 怎么写", false),
        ("我要创建自己的主题网站", false),
        ("解释这句话：我要创建自己的主题，然后应用", false),
        ("修改网页的界面配色", false),
        ("我要创建自己的主题插件", false),
        ("让 Ash 总结这篇文章的主题", false),
    ] {
        let input = [UserInput::Text { text: text.into() }];
        let selected = registry
            .contribute_skill_activations(SkillActivationContext::new(&input))
            .await
            .unwrap();
        assert_eq!(
            selected.first().map(|entry| entry.id.name.as_str()),
            expected.then_some("ash-theme-creator"),
            "{text}"
        );
    }
}

#[tokio::test]
async fn unique_high_confidence_builtin_metadata_freezes_an_automatic_activation() {
    let root = test_directory("selector-builtin");
    write_skill(
        &root,
        "skill-creator",
        "Creates Agent Skills. Use to design, scaffold, validate, or revise reusable Skill workflows.",
    );
    let runtime = SkillRuntime::new(
        BuiltInSkillSource::Root(root.clone()),
        Arc::new(TestConfig::new()),
        Arc::new(NoSkillRuntimeEvents),
    )
    .unwrap();
    let mut builder = ExtensionRegistryBuilder::new();
    crate::install(&mut builder, runtime);
    let registry = builder.build();

    let activations = registry
        .contribute_skill_activations(SkillActivationContext::new(&[UserInput::Text {
            text: "Please design and scaffold a reusable Skill workflow".into(),
        }]))
        .await
        .unwrap();

    assert_eq!(activations.len(), 1);
    assert_eq!(activations[0].id.name.as_str(), "skill-creator");
    assert_eq!(activations[0].catalog_generation, 1);
    assert_eq!(activations[0].reason, SkillActivationReason::Automatic);
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
async fn tied_builtin_candidates_are_not_activated() {
    let root = test_directory("selector-ambiguous");
    write_skill(
        &root,
        "review-alpha",
        "Review and validate source code changes",
    );
    write_skill(
        &root,
        "review-beta",
        "Review and validate source code changes",
    );
    let runtime = SkillRuntime::new(
        BuiltInSkillSource::Root(root.clone()),
        Arc::new(TestConfig::new()),
        Arc::new(NoSkillRuntimeEvents),
    )
    .unwrap();
    let mut builder = ExtensionRegistryBuilder::new();
    crate::install(&mut builder, runtime);

    let activations = builder
        .build()
        .contribute_skill_activations(SkillActivationContext::new(&[UserInput::Text {
            text: "Review and validate these source code changes".into(),
        }]))
        .await
        .unwrap();

    assert!(activations.is_empty());
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
async fn dir_skill_metadata_is_never_automatically_activated() {
    let dir = test_directory("selector-dir");
    write_skill(
        &dir.join(".ash/skills"),
        "deploy-service",
        "Deploy and publish the service to production",
    );
    let runtime = SkillRuntime::new(
        BuiltInSkillSource::Omitted,
        Arc::new(TestConfig::new()),
        Arc::new(NoSkillRuntimeEvents),
    )
    .unwrap();
    runtime.bind_dir_root(dir.clone()).unwrap();
    let mut builder = ExtensionRegistryBuilder::new();
    crate::install(&mut builder, runtime);

    let activations = builder
        .build()
        .contribute_skill_activations(SkillActivationContext::new(&[UserInput::Text {
            text: "Deploy and publish the service to production".into(),
        }]))
        .await
        .unwrap();

    assert!(activations.is_empty());
    let _ = std::fs::remove_dir_all(dir);
}
