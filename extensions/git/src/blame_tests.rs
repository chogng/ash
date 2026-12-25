use super::format_blame;
use crate::model::BlameLine;
use crate::model::Configuration;
use serde_json::json;

#[test]
fn both_blame_templates_distinguish_the_commit_from_the_author_date() {
    let line: BlameLine = serde_json::from_value(json!({
        "objectId": "123456789", "authorName": "Pat", "authorEmail": "pat@example.org",
        "authorTime": 100, "commitTime": 200, "subject": "Change"
    }))
    .unwrap();
    let dates = json!([
        {"date": "Monday", "relative": "last week"},
        {"date": "Friday", "relative": "yesterday"}
    ]);
    let configuration = Configuration(json!({
        "blame.editorDecoration.template": "${authorDate} -> ${committerDate} (${committerDateAgo})",
        "blame.statusBarItem.template": "${committerDate} / ${authorDateAgo} / ${committerDateAgo}"
    }));
    let (annotation, label, _) = format_blame(&line, &dates, &configuration);
    assert_eq!(annotation, "Monday -> Friday (yesterday)");
    assert_eq!(label, "Friday / last week / yesterday");
}
