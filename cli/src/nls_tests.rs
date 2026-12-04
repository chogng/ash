use super::Message;
use super::localized;

#[test]
fn unavailable_model_connection_names_the_provider_in_chinese() {
    assert_eq!(
        localized(Message::ExecModelConnectionUnavailable, "zh_CN.UTF-8").replace("{0}", "OpenAI"),
        "模型提供商 OpenAI 的连接不可用。请在 Ash 中登录或配置该提供商后重试。"
    );
}

#[test]
fn installation_messages_support_the_terminal_locale() {
    for message in [
        Message::InstallFailed,
        Message::Installed,
        Message::InstallLauncherKept,
    ] {
        let english = localized(message, "en_US.UTF-8");
        let chinese = localized(message, "zh_CN.UTF-8");
        assert_ne!(english, chinese);
        assert!(chinese.contains("{0}"));
    }
}

#[test]
fn update_package_failure_uses_the_clients_language_and_keeps_the_detail() {
    let detail = "package file digest does not match: bin/ash";
    assert_eq!(
        localized(Message::UpdatePackageFailed, "zh_CN.UTF-8").replace("{0}", detail),
        "无法准备更新包：package file digest does not match: bin/ash"
    );
    for language in ["en", "ja", "fr"] {
        assert!(localized(Message::UpdatePackageFailed, language).contains("{0}"));
    }
}
