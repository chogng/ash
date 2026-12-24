use super::*;

#[test]
fn aggregate_usage_preserves_partial_reports_and_unknown_invocations() {
    let first = ModelUsage {
        input_tokens: Some(10),
        output_tokens: Some(3),
        cached_input_tokens: Some(2),
        cache_write_input_tokens: Some(1),
        reasoning_tokens: None,
    };
    let second = ModelUsage {
        input_tokens: Some(7),
        output_tokens: None,
        cached_input_tokens: None,
        cache_write_input_tokens: None,
        reasoning_tokens: Some(1),
    };
    let summary = checked_record_usage(&ModelUsageSummary::default(), Some(&first)).unwrap();
    let summary = checked_record_usage(&summary, Some(&second)).unwrap();
    let summary = checked_record_usage(&summary, None).unwrap();

    assert_eq!(summary.model_invocations, 3);
    assert_eq!(summary.input_tokens.reported, 17);
    assert!(!summary.input_tokens.complete);
    assert_eq!(summary.output_tokens.reported, 3);
    assert!(!summary.output_tokens.complete);
    assert_eq!(summary.cached_input_tokens.reported, 2);
    assert!(!summary.cached_input_tokens.complete);
    assert_eq!(summary.cache_write_input_tokens.reported, 1);
    assert!(!summary.cache_write_input_tokens.complete);
    assert_eq!(summary.reasoning_tokens.reported, 1);
    assert!(!summary.reasoning_tokens.complete);
}

#[tokio::test]
async fn historical_costs_group_by_currency_and_retain_unknown_calls_until_cleared() {
    let store = crate::InMemoryThreadStore::default();
    let amount = |currency: &str, pico_units: &str| ash_protocol::ModelMoneyAmount {
        currency: currency.into(),
        pico_units: pico_units.into(),
    };
    for (index, cost) in [
        Some(amount("USD", "9")),
        Some(amount("CNY", "2")),
        Some(amount("USD", "10000000000000000000")),
        None,
    ]
    .into_iter()
    .enumerate()
    {
        let event = ash_usage_store::ModelUsageEvent {
            invocation_id: Some(
                ash_protocol::ModelInvocationId::new(format!("historical-{index}")).unwrap(),
            ),
            label: None,
            reference_cost: cost.map(|amount| ash_protocol::ModelReferenceCostRecord::Complete {
                cost: ash_protocol::RatedModelCost {
                    amount,
                    revision: "historical".into(),
                    line_items: Vec::new(),
                },
            }),
            purpose: ash_protocol::ModelUsagePurpose::Conversation,
            completed_at_ms: 7,
            provider: None,
            model: None,
            usage: None,
        };
        store
            .record_usage(SessionAccess::Profile, event.clone())
            .await
            .unwrap();
        store
            .record_usage(SessionAccess::Profile, event)
            .await
            .unwrap();
    }
    let rows = session_usage(&store, &[0, 10], None).await.unwrap();
    assert_eq!(rows.len(), 1);
    assert!(rows[0].label.is_none());
    assert_eq!(rows[0].usage.model_invocations, 4);
    assert!(!rows[0].reference_cost.complete);
    assert_eq!(
        rows[0].reference_cost.known_amounts,
        [amount("CNY", "2"), amount("USD", "10000000000000000009"),]
    );
    assert!(
        session_usage(&store, &[0, 10], Some(SessionAccess::Workspace))
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(store.clear_usage().await.unwrap(), 4);
    assert!(
        session_usage(&store, &[0, 10], None)
            .await
            .unwrap()
            .is_empty()
    );
}
