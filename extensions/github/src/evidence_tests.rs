use super::*;

#[test]
fn review_decisions_replace_only_that_reviewers_active_request() {
    let mut reviews = Reviews::default();
    let review = |id, login: &str, state: &str| {
        serde_json::from_value(serde_json::json!({
            "id":id,"user":{"login":login},"commit_id":"a".repeat(40),"state":state,"body":"untrusted","html_url":""
        })).unwrap()
    };
    for (id, login, state) in [
        (1, "Alice", "CHANGES_REQUESTED"),
        (2, "Bob", "CHANGES_REQUESTED"),
        (3, "alice", "COMMENTED"),
        (4, "BOB", "DISMISSED"),
    ] {
        reviews.record(review(id, login, state)).unwrap();
    }
    assert_eq!(reviews.requests.len(), 1);
    assert_eq!(reviews.requests["alice"].0, "1");
    reviews.record(review(5, "ALICE", "APPROVED")).unwrap();
    assert!(reviews.requests.is_empty());
}

#[test]
fn automatic_merge_requires_current_non_bot_approval_and_complete_history() {
    let review = |login: &str, state: &str, head: &str| github::PullRequestReview {
        id: 1,
        user: Some(github::ReviewAuthor {
            login: login.into(),
        }),
        body: String::new(),
        state: state.into(),
        html_url: String::new(),
        commit_id: head.into(),
        submitted_at: None,
    };
    let mut reviews = github::Page {
        items: vec![
            review("ci[bot]", "APPROVED", "new"),
            review("reader", "APPROVED", "old"),
        ],
        next_page: None,
    };
    assert!(!approved(reviews.clone(), "new").unwrap());
    reviews.items.push(review("Reader", "APPROVED", "new"));
    assert!(approved(reviews.clone(), "new").unwrap());
    reviews.next_page = Some(2);
    assert!(!approved(reviews.clone(), "new").unwrap());
    reviews.next_page = None;
    reviews.items.push(review("reader", "DISMISSED", "new"));
    assert!(!approved(reviews.clone(), "new").unwrap());
}
