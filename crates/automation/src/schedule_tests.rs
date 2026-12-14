use super::*;
use chrono::TimeZone;
use chrono::Utc;

fn at(year: i32, month: u32, day: u32, hour: u32, minute: u32) -> UnixMillis {
    UnixMillis::new(
        Utc.with_ymd_and_hms(year, month, day, hour, minute, 0)
            .single()
            .unwrap()
            .timestamp_millis() as u64,
    )
    .unwrap()
}

fn weekly(timezone: &str, hour: u8, minute: u8) -> AutomationSchedule {
    AutomationSchedule::Weekly {
        range: None,
        timezone: timezone.into(),
        weekdays: vec![7],
        hour,
        minute,
    }
}

#[test]
fn weekly_skips_missing_spring_clock_time() {
    let rule = weekly("America/New_York", 2, 30);
    assert_eq!(
        next_occurrence(&rule, at(2024, 3, 10, 0, 0)).unwrap(),
        Some(at(2024, 3, 17, 6, 30))
    );
}

#[test]
fn weekly_uses_only_the_first_repeated_autumn_clock_time() {
    let rule = weekly("America/New_York", 1, 30);
    assert_eq!(
        next_occurrence(&rule, at(2024, 11, 3, 0, 0)).unwrap(),
        Some(at(2024, 11, 3, 5, 30))
    );
    assert_eq!(
        next_occurrence(&rule, at(2024, 11, 3, 5, 31)).unwrap(),
        Some(at(2024, 11, 10, 6, 30))
    );
}

#[test]
fn local_daily_rules_cross_leap_day_and_utc_date() {
    let rule = AutomationSchedule::Weekly {
        range: None,
        timezone: "Asia/Shanghai".into(),
        weekdays: (1..=7).collect(),
        hour: 0,
        minute: 30,
    };
    assert_eq!(
        next_occurrence(&rule, at(2024, 2, 28, 16, 31)).unwrap(),
        Some(at(2024, 2, 29, 16, 30))
    );
}

#[test]
fn interval_keeps_its_anchor_and_handles_exact_boundaries() {
    let rule = AutomationSchedule::Interval {
        range: None,
        anchor: UnixMillis::new(10_000).unwrap(),
        minutes: 3,
    };
    for (from, expected) in [
        (0, 10_000),
        (10_000, 10_000),
        (10_001, 190_000),
        (190_000, 190_000),
    ] {
        assert_eq!(
            next_occurrence(&rule, UnixMillis::new(from).unwrap()).unwrap(),
            Some(UnixMillis::new(expected).unwrap())
        );
    }
}

#[test]
fn invalid_rules_and_out_of_range_timestamps_are_rejected() {
    let zero = UnixMillis::new(0).unwrap();
    for rule in [
        AutomationSchedule::Interval {
            range: None,
            anchor: zero,
            minutes: 0,
        },
        weekly("Unknown/Zone", 9, 0),
        weekly("america/new_york", 9, 0),
        weekly("UTC", 24, 0),
        weekly("UTC", 9, 60),
        AutomationSchedule::Weekly {
            range: None,
            timezone: "UTC".into(),
            weekdays: vec![1, 1],
            hour: 9,
            minute: 0,
        },
    ] {
        assert!(next_occurrence(&rule, zero).is_err());
    }
    assert!(serde_json::from_str::<UnixMillis>("-1").is_err());
    assert!(serde_json::from_str::<UnixMillis>("253402300800000").is_err());
    assert_eq!(serde_json::to_string(&zero).unwrap(), "0");
}

#[test]
fn weekly_occurrences_respect_the_last_supported_day() {
    let rule = AutomationSchedule::Weekly {
        range: None,
        timezone: "UTC".into(),
        weekdays: (1..=7).collect(),
        hour: 23,
        minute: 59,
    };
    let last = at(9999, 12, 31, 23, 59);
    assert_eq!(next_occurrence(&rule, last).unwrap(), Some(last));
    assert_eq!(
        next_occurrence(&rule, UnixMillis::new(UnixMillis::MAX).unwrap()).unwrap(),
        None
    );
}

#[test]
fn previews_share_dst_rules_and_do_not_repeat_once_or_interval_occurrences() {
    assert_eq!(
        preview_occurrences(&weekly("America/New_York", 1, 30), at(2024, 11, 3, 0, 0)).unwrap(),
        vec![
            at(2024, 11, 3, 5, 30),
            at(2024, 11, 10, 6, 30),
            at(2024, 11, 17, 6, 30)
        ]
    );
    let once = AutomationSchedule::Once {
        at: UnixMillis::new(1000).unwrap(),
    };
    assert_eq!(
        preview_occurrences(&once, UnixMillis::new(0).unwrap()).unwrap(),
        vec![UnixMillis::new(1000).unwrap()]
    );
    assert!(
        preview_occurrences(&once, UnixMillis::new(1001).unwrap())
            .unwrap()
            .is_empty()
    );
    let interval = AutomationSchedule::Interval {
        range: None,
        anchor: UnixMillis::new(1000).unwrap(),
        minutes: 1,
    };
    assert_eq!(
        preview_occurrences(&interval, UnixMillis::new(1001).unwrap())
            .unwrap()
            .iter()
            .map(|time| time.get())
            .collect::<Vec<_>>(),
        vec![61000, 121000, 181000]
    );
    assert!(
        preview_occurrences(&weekly("Invalid/Zone", 9, 0), UnixMillis::new(0).unwrap()).is_err()
    );
}

fn range(start: &str, end: &str) -> ash_protocol::AutomationDateRange {
    ash_protocol::AutomationDateRange {
        timezone: "America/New_York".into(),
        starts_on: Some(start.into()),
        ends_on: Some(end.into()),
    }
}

#[test]
fn interval_range_includes_the_whole_local_dst_day_and_preserves_anchor() {
    let rule = AutomationSchedule::Interval {
        anchor: at(2024, 1, 1, 0, 15),
        minutes: 60,
        range: Some(range("2024-03-10", "2024-03-10")),
    };
    assert_eq!(
        next_occurrence(&rule, at(2024, 1, 1, 0, 0)).unwrap(),
        Some(at(2024, 3, 10, 5, 15))
    );
    assert_eq!(
        preview_occurrences(&rule, at(2024, 3, 11, 3, 0)).unwrap(),
        vec![at(2024, 3, 11, 3, 15)]
    );
    assert_eq!(next_occurrence(&rule, at(2024, 3, 11, 4, 0)).unwrap(), None);
}

#[test]
fn monthly_skips_short_months_and_stops_after_end_date() {
    let rule = AutomationSchedule::Monthly {
        timezone: "America/New_York".into(),
        day: 31,
        hour: 9,
        minute: 0,
        range: Some(range("2024-01-31", "2024-03-31")),
    };
    assert_eq!(
        preview_occurrences(&rule, at(2023, 10, 1, 0, 0)).unwrap(),
        vec![at(2024, 1, 31, 14, 0), at(2024, 3, 31, 13, 0)]
    );
}

#[test]
fn weekly_range_rejects_reversed_or_invalid_dates_and_supports_open_ends() {
    let mut rule = weekly("America/New_York", 9, 0);
    for end in ["2024-02-29", "2024-02-31"] {
        if let AutomationSchedule::Weekly { range: field, .. } = &mut rule {
            *field = Some(range("2024-03-01", end));
        }
        assert!(next_occurrence(&rule, at(2024, 1, 1, 0, 0)).is_err());
    }
    if let AutomationSchedule::Weekly {
        range: Some(field), ..
    } = &mut rule
    {
        field.ends_on = None;
    }
    assert_eq!(
        next_occurrence(&rule, at(2024, 1, 1, 0, 0)).unwrap(),
        Some(at(2024, 3, 3, 14, 0))
    );
}

#[test]
fn end_only_range_preserves_an_unset_start_and_includes_the_last_day() {
    let json = serde_json::json!({
        "type": "weekly", "weekdays": [7], "timezone": "America/New_York",
        "hour": 23, "minute": 30,
        "range": { "timezone": "America/New_York", "endsOn": "2024-03-10" }
    });
    let rule: AutomationSchedule = serde_json::from_value(json.clone()).unwrap();
    assert_eq!(serde_json::to_value(&rule).unwrap(), json);
    assert_eq!(
        preview_occurrences(&rule, at(2024, 3, 1, 0, 0)).unwrap(),
        vec![at(2024, 3, 4, 4, 30), at(2024, 3, 11, 3, 30)]
    );
}
