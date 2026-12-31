use super::*;
use serde_json::json;

#[test]
fn github_access_is_bound_to_an_account_and_a_known_capability() {
    for access in ["repository", "notifications"] {
        let wire = json!({"type":"gitHubAccess", "accountId":"git.example/42", "access":access});
        let method: AccountLoginMethodDto = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(method).unwrap(), wire);
    }
    assert!(
        serde_json::from_value::<AccountLoginMethodDto>(
            json!({"type":"gitHubAccess", "accountId":"42", "access":"custom"})
        )
        .is_err()
    );
}

#[test]
fn independent_chatgpt_login_uses_camel_case_account_identity() {
    for account_id in [None, Some("ash-registration".to_owned())] {
        let method = AccountLoginMethodDto::ChatGptPlanBrowser {
            account_id: account_id.clone(),
        };
        let wire = json!({"type":"chatGptPlanBrowser", "accountId":account_id});
        assert_eq!(serde_json::to_value(&method).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<AccountLoginMethodDto>(wire).unwrap(),
            method
        );
    }
}
