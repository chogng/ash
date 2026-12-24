use super::*;

#[test]
fn turn_milestones_preserve_wall_time_and_report_disjoint_components() {
    let metrics = Metrics::default();
    let text = PathDurations {
        sampling: Duration::from_micros(12_500),
        ..PathDurations::default()
    };
    let tool = PathDurations {
        user_wait: Duration::from_millis(63),
        ..text
    };
    metrics.turn_first_assistant_text(text);
    metrics.turn_first_direct_tool_start(tool);
    metrics.turn_profile(
        "coding",
        MetricOutcome::Succeeded,
        Some(PathDurations {
            sampling: Duration::from_millis(25),
            compaction: Duration::from_millis(10),
            tools: Duration::from_millis(18),
            auto_review: Duration::from_millis(4),
            auto_review_overhead: Some(Duration::from_millis(3)),
            tool_selection: Duration::from_millis(2),
            overhead: Duration::from_millis(1),
            sampling_requests: 2,
            sampling_retries: 1,
            ..tool
        }),
    );
    metrics.turn_profile("coding", MetricOutcome::Cancelled, None);
    let snapshot = metrics.snapshot();
    let initial: Vec<_> = snapshot
        .iter()
        .filter(|s| s.name.starts_with("ash.turn.first_"))
        .collect();
    assert_eq!(initial.len(), 2);
    for (series, (name, elapsed)) in initial.into_iter().zip([
        ("ash.turn.first_assistant_text_ms", 12),
        ("ash.turn.first_direct_tool_start_ms", 75),
    ]) {
        assert_eq!(series.name, name);
        assert_eq!(series.kind, MetricKind::Histogram);
        assert!(series.tags.is_empty());
        assert_eq!((series.count, series.total), (1, elapsed));
    }
    let mut totals = BTreeMap::new();
    for series in &snapshot {
        if series.name == "ash.turn.critical_path.component_ms" {
            assert_eq!(series.count, 1);
            totals.insert(
                (
                    series.tags["checkpoint"].as_str(),
                    series.tags["component"].as_str(),
                ),
                series.total,
            );
        }
    }
    assert_eq!(totals.len(), 21);
    assert_eq!(totals[&("first_assistant_text", "user_wait")], 0);
    assert_eq!(totals[&("first_direct_tool_start", "user_wait")], 63);
    assert_eq!(totals[&("terminal", "tool_selection")], 2);
    assert_eq!(totals[&("terminal", "tools")], 18);
    assert_eq!(totals[&("terminal", "auto_review")], 4);
    for (name, expected) in [
        ("duration_ms", 123),
        ("inference_ms", 35),
        ("auto_review_overhead_ms", 3),
        ("sampling_requests", 2),
        ("sampling_retries", 1),
    ] {
        let series = snapshot
            .iter()
            .find(|s| {
                s.name == format!("ash.turn.critical_path.{name}")
                    && s.tags.contains_key("turn_kind")
            })
            .unwrap();
        assert_eq!(series.total, expected);
    }
    for status in ["complete", "missing_start"] {
        assert!(
            snapshot
                .iter()
                .any(|s| s.name == "ash.turn.critical_path.capture"
                    && s.tags["capture_status"] == status
                    && s.count == 1)
        );
    }
}

#[test]
fn sdk_snapshots_are_cumulative_sanitized_and_isolated() {
    let metrics = Metrics::default();
    metrics
        .start(
            MetricOperation::McpCall,
            &[("server", "test server!"), ("tool", "工具/read")],
        )
        .finish(MetricOutcome::Succeeded, None);
    metrics
        .start(
            MetricOperation::McpCall,
            &[("server", "test server!"), ("tool", "工具/read")],
        )
        .finish(MetricOutcome::Failed, Some("tool_result"));
    let snapshot = metrics.snapshot();
    assert_eq!(
        snapshot
            .iter()
            .filter(|s| s.name == "ash.mcp.call")
            .map(|s| s.count)
            .sum::<u64>(),
        2
    );
    assert!(
        snapshot
            .iter()
            .any(|s| s.name == "ash.mcp.call.error" && s.tags["error_type"] == "tool_result")
    );
    assert!(
        snapshot
            .iter()
            .all(|s| s.tags["server"] == "test_server" && s.tags["tool"] == "/read")
    );
    assert_eq!(snapshot, metrics.snapshot());
    for series in snapshot.iter().filter(|s| s.kind == MetricKind::Histogram) {
        let distribution = series.distribution.as_ref().unwrap();
        assert_eq!(
            distribution.bucket_counts.len(),
            distribution.bounds.len() + 1
        );
        assert_eq!(distribution.bucket_counts.iter().sum::<u64>(), series.count);
        assert!(distribution.min <= distribution.max);
    }
    assert!(Metrics::default().snapshot().is_empty());
}

#[test]
fn dropped_operations_and_cardinality_overflow_keep_totals() {
    let metrics = Metrics::default();
    for id in 0..300 {
        drop(metrics.start(
            MetricOperation::McpCall,
            &[("server", &format!("server-{id}"))],
        ));
    }
    let snapshot = metrics.snapshot();
    let counts: Vec<_> = snapshot
        .iter()
        .filter(|s| s.name == "ash.mcp.call")
        .collect();
    assert!(counts.len() <= 129);
    assert_eq!(counts.iter().map(|s| s.count).sum::<u64>(), 300);
}

#[test]
fn goal_creation_counts_each_reasoning_effort_separately() {
    let metrics = Metrics::default();
    for effort in ["medium", "high", "high", "unknown"] {
        metrics.goal_created(effort);
    }
    let counts: BTreeMap<_, _> = metrics
        .snapshot()
        .into_iter()
        .filter(|series| series.name == "ash.goal.created")
        .map(|series| (series.tags["reasoning_effort"].clone(), series.count))
        .collect();
    assert_eq!(
        counts,
        BTreeMap::from([
            ("high".into(), 2),
            ("medium".into(), 1),
            ("unknown".into(), 1)
        ])
    );
}

#[test]
fn incomplete_review_keeps_total_but_omits_overhead() {
    let metrics = Metrics::default();
    metrics.turn_first_direct_tool_start(PathDurations {
        auto_review: Duration::from_millis(12),
        auto_review_overhead: None,
        ..PathDurations::default()
    });
    let series = metrics.snapshot();
    assert!(
        !series
            .iter()
            .any(|s| s.name == "ash.turn.critical_path.auto_review_overhead_ms")
    );
    assert!(
        series
            .iter()
            .any(|s| s.name == "ash.turn.critical_path.duration_ms" && s.total == 12)
    );
}
