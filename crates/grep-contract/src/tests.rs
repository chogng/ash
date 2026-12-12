use super::*;

#[test]
fn engine_independent_limits_and_relative_scope() {
    let mut query = Query {
        query: "x".repeat(16_384),
        pattern: Pattern::Literal,
        case_sensitivity: CaseSensitivity::Smart,
        scope: "src/ui".into(),
        include_patterns: vec!["**/*.rs".into(); 64],
        exclude_patterns: Vec::new(),
        max_results: 5000,
        freshness: Freshness::Current,
    };
    query.validate().unwrap();
    query.scope = "../outside".into();
    assert!(query.validate().is_err());
    query.scope.clear();
    for bad in [
        r"..\outside",
        "src/../outside",
        "/root",
        "C:/root",
        "!src",
        "a\0b",
    ] {
        query.exclude_patterns = vec![bad.into()];
        assert!(
            matches!(query.validate(), Err(Error::InvalidInput(_))),
            "{bad}"
        );
    }
    query.exclude_patterns.clear();
    query.max_results += 1;
    assert!(query.validate().is_err());
    query.max_results = 1;
    query.query.push('x');
    assert!(query.validate().is_err());
}
