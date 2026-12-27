use crate::AutomationError;
use ash_protocol::AutomationDefinition;
use ash_protocol::AutomationSchedule;
use ash_protocol::UnixMillis;
use chrono::DateTime;
use chrono::Datelike;
use chrono::Days;
use chrono::FixedOffset;
use chrono::NaiveDate;
use tz::TimeZoneRef;
use tz::datetime::FoundDateTimeKind;

#[cfg(test)]
#[path = "schedule_tests.rs"]
mod tests;

pub fn validate_definition(definition: &AutomationDefinition) -> Result<(), AutomationError> {
    if definition.reasoning_effort.is_some() && definition.model.is_none() {
        return Err(AutomationError::Invalid(
            "reasoning effort requires an explicit model".into(),
        ));
    }
    if let Some(description) = &definition.description
        && (description.contains('\0') || description.chars().count() > 1_000)
    {
        return Err(AutomationError::Invalid(
            "description contains a null character or exceeds 1000 characters".into(),
        ));
    }
    for (label, value, max) in [
        ("title", definition.title.as_str(), 200),
        ("prompt", definition.prompt.as_str(), 100_000),
    ] {
        if value.trim().is_empty() || value.len() > max || value.contains('\0') {
            return Err(AutomationError::Invalid(format!(
                "{label} is empty or exceeds its limit"
            )));
        }
    }
    if let ash_protocol::AutomationSession::Workflow { destination, .. } = &definition.session {
        use ash_protocol::WorkflowDestination;
        let folder = match destination {
            None => None,
            Some(WorkflowDestination::Session {
                team: Some(team),
                project_id,
                root,
            }) if team.revision > 0 && (root.is_none() || project_id.is_some()) => root.as_deref(),
            Some(WorkflowDestination::Issue { directory, .. }) => Some(directory.as_str()),
            _ => {
                return Err(AutomationError::Invalid(
                    "invalid workflow destination".into(),
                ));
            }
        };
        if !definition.directory.is_empty()
            || definition.project_id.is_some()
            || definition.condition.is_some()
            || definition.model.is_some()
            || definition.prompt.len() > 4000
            || folder.is_some_and(|p| {
                p.contains('\0') || p.len() > 4096 || !std::path::Path::new(p).is_absolute()
            })
        {
            return Err(AutomationError::Invalid("invalid workflow schedule".into()));
        }
    } else if definition.session == ash_protocol::AutomationSession::NewChat {
        if !definition.directory.is_empty() {
            return Err(AutomationError::Invalid(
                "Chat schedules do not accept an execution directory".into(),
            ));
        }
    } else if matches!(
        definition.session,
        ash_protocol::AutomationSession::Continue { .. }
    ) && definition.project_id.is_some()
    {
        return Err(AutomationError::Invalid(
            "only new sessions accept a project".into(),
        ));
    } else if definition.directory.len() > 4_096
        || definition.directory.contains('\0')
        || (!std::path::Path::new(&definition.directory).is_absolute()
            && !(definition.directory.is_empty()
                && definition.session == ash_protocol::AutomationSession::New))
    {
        return Err(AutomationError::Invalid(
            "directory must be absolute".into(),
        ));
    }
    if let Some(condition) = &definition.condition {
        use ash_protocol::AutomationCondition::*;
        let (
            host,
            owner,
            repository,
            number,
            account_id,
            credential_revision,
            artifact_id,
            agent_merge,
        ) = match condition {
            GitHubChecks {
                host,
                owner,
                repository,
                number,
                account_id,
                credential_revision,
                artifact_id,
                agent_merge,
            } => {
                if agent_merge.is_some() && artifact_id.is_none() {
                    return Err(AutomationError::Invalid(
                        "Agent Merge requires an attached artifact".into(),
                    ));
                }
                (
                    host,
                    owner,
                    repository,
                    Some(*number),
                    account_id,
                    credential_revision,
                    artifact_id.as_ref(),
                    agent_merge.as_ref(),
                )
            }
            GitHubPullRequestCreation {
                host,
                owner,
                repository,
                account_id,
                credential_revision,
                agent_merge,
                ..
            } => (
                host,
                owner,
                repository,
                None,
                account_id,
                credential_revision,
                None,
                Some(agent_merge),
            ),
        };
        if !matches!(
            definition.session,
            ash_protocol::AutomationSession::Continue { .. }
        ) || !matches!(definition.schedule, AutomationSchedule::Interval { .. })
            || number.is_some_and(|n| n == 0 || n > 9_007_199_254_740_991)
            || host.is_empty()
            || host.len() > 253
            || !host
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b".-".contains(&c))
            || [owner, repository].iter().any(|value| {
                value.is_empty()
                    || value.len() > 100
                    || value.as_str() == "."
                    || value.as_str() == ".."
                    || !value.bytes().all(|c| {
                        c.is_ascii_lowercase() || c.is_ascii_digit() || b"-_.".contains(&c)
                    })
            })
            || agent_merge.as_ref().is_some_and(|policy| {
                !matches!(policy.approved_head.len(), 40 | 64)
                    || !policy.approved_head.bytes().all(|c| c.is_ascii_hexdigit())
                    || [
                        &policy.head_repository,
                        &policy.head_branch,
                        &policy.base_branch,
                    ]
                    .iter()
                    .any(|value| {
                        value.is_empty() || value.len() > 255 || value.chars().any(char::is_control)
                    })
            })
            || account_id.is_empty()
            || account_id.len() > 256
            || account_id.contains('\0')
            || credential_revision.parse::<u64>().is_err()
            || artifact_id.as_ref().is_some_and(|id| {
                id.len() != 32
                    || !id
                        .bytes()
                        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            })
        {
            return Err(AutomationError::Invalid(
                "invalid PR follow-up condition".into(),
            ));
        }
    }
    validate_schedule(&definition.schedule).map(|_| ())
}

fn midnight(date: NaiveDate, zone: TimeZoneRef<'_>) -> Result<i64, AutomationError> {
    let candidates = tz::DateTime::find(
        date.year(),
        date.month() as u8,
        date.day() as u8,
        0,
        0,
        0,
        0,
        zone,
    )
    .map_err(|_| AutomationError::Invalid("invalid midnight".into()))?;
    let first = candidates
        .into_inner()
        .into_iter()
        .next()
        .ok_or_else(|| AutomationError::Invalid("missing midnight".into()))?;
    let instant = match first {
        FoundDateTimeKind::Normal(value) => value,
        FoundDateTimeKind::Skipped {
            after_transition, ..
        } => after_transition,
    };
    Ok(instant.unix_time() * 1000)
}

fn calendar_date(value: &str) -> Result<NaiveDate, AutomationError> {
    value
        .parse::<NaiveDate>()
        .ok()
        .filter(|date| date.year() > 0 && date.to_string() == value && value.len() == 10)
        .ok_or_else(|| AutomationError::Invalid("expected YYYY-MM-DD".into()))
}

fn validate_schedule(
    schedule: &AutomationSchedule,
) -> Result<std::ops::Range<i64>, AutomationError> {
    let (range, zone) = match schedule {
        AutomationSchedule::Once { .. } | AutomationSchedule::Manual => (None, None),
        AutomationSchedule::Interval { range, .. } => (range.as_ref(), None),
        AutomationSchedule::Weekly {
            range, timezone, ..
        }
        | AutomationSchedule::Monthly {
            range, timezone, ..
        } => (range.as_ref(), Some(timezone)),
    };
    let mut bounds = 0..UnixMillis::MAX as i64 + 1;
    if let Some(range) = range {
        if zone.is_some_and(|name| name != &range.timezone) {
            return Err(AutomationError::Invalid(
                "date range timezone mismatch".into(),
            ));
        }
        let zone = parse_timezone(&range.timezone)?;
        if let Some(start) = &range.starts_on {
            bounds.start = midnight(calendar_date(start)?, zone)?;
        }
        if let Some(end) = &range.ends_on {
            let after = calendar_date(end)?
                .succ_opt()
                .ok_or_else(|| AutomationError::Invalid("invalid end date".into()))?;
            bounds.end = midnight(after, zone)?;
            if bounds.is_empty() {
                return Err(AutomationError::Invalid("invalid date range".into()));
            }
        }
    }
    match schedule {
        AutomationSchedule::Manual | AutomationSchedule::Once { .. } => Ok(()),
        AutomationSchedule::Monthly {
            timezone,
            day,
            hour,
            minute,
            ..
        } => {
            parse_timezone(timezone)?;
            if !(1..=31).contains(day) || *hour > 23 || *minute > 59 {
                return Err(AutomationError::Invalid(
                    "invalid monthly clock or day".into(),
                ));
            }
            Ok(())
        }
        AutomationSchedule::Interval { minutes, .. } if (1..=525_600).contains(minutes) => Ok(()),
        AutomationSchedule::Weekly {
            timezone,
            weekdays,
            hour,
            minute,
            ..
        } => {
            parse_timezone(timezone)?;
            if *hour > 23
                || *minute > 59
                || weekdays.is_empty()
                || weekdays.len() > 7
                || weekdays.iter().any(|day| !(1..=7).contains(day))
                || weekdays
                    .iter()
                    .enumerate()
                    .any(|(index, day)| weekdays[..index].contains(day))
            {
                return Err(AutomationError::Invalid(
                    "invalid weekly clock or weekdays".into(),
                ));
            }
            Ok(())
        }
        _ => Err(AutomationError::Invalid(
            "interval must be at least one minute".into(),
        )),
    }?;
    Ok(bounds)
}

fn parse_timezone(value: &str) -> Result<TimeZoneRef<'static>, AutomationError> {
    // Preserve exact IANA spelling because the database lookup ignores case.
    tzdb::tz_by_name(value)
        .filter(|_| tzdb::TZ_NAMES.contains(&value))
        .ok_or_else(|| AutomationError::Invalid("unknown IANA timezone".into()))
}

/// Returns the first occurrence at or after `from`, selecting the earlier ambiguous local time
/// and skipping nonexistent local times. Persisted rules retain their timezone and anchor.
pub fn next_occurrence(
    schedule: &AutomationSchedule,
    from: UnixMillis,
) -> Result<Option<UnixMillis>, AutomationError> {
    let bounds = validate_schedule(schedule)?;
    let start = bounds.start.max(from.get() as i64);
    if start >= bounds.end || start > UnixMillis::MAX as i64 {
        return Ok(None);
    }
    let from = UnixMillis::new(start as u64).map_err(|e| AutomationError::Invalid(e.into()))?;
    Ok(next_unbounded(schedule, from)?.filter(|next| (next.get() as i64) < bounds.end))
}

fn next_unbounded(
    schedule: &AutomationSchedule,
    from: UnixMillis,
) -> Result<Option<UnixMillis>, AutomationError> {
    match schedule {
        AutomationSchedule::Manual => Ok(None),
        AutomationSchedule::Once { at } => Ok((*at >= from).then_some(*at)),
        AutomationSchedule::Interval {
            anchor, minutes, ..
        } => {
            let interval = u64::from(*minutes) * 60_000;
            let count = from.get().saturating_sub(anchor.get()).div_ceil(interval);
            let next = count
                .checked_mul(interval)
                .and_then(|offset| anchor.get().checked_add(offset));
            Ok(next.and_then(|value| UnixMillis::new(value).ok()))
        }
        AutomationSchedule::Weekly {
            timezone,
            hour,
            minute,
            ..
        }
        | AutomationSchedule::Monthly {
            timezone,
            hour,
            minute,
            ..
        } => {
            let timezone = parse_timezone(timezone)?;
            let now = DateTime::from_timestamp_millis(from.get() as i64)
                .ok_or_else(|| AutomationError::Invalid("unsupported timestamp".into()))?;
            let offset = timezone
                .find_local_time_type(now.timestamp())
                .ok()
                .and_then(|local| FixedOffset::east_opt(local.ut_offset()))
                .ok_or_else(|| AutomationError::Invalid("unsupported time zone offset".into()))?;
            let mut date = now.with_timezone(&offset).date_naive();
            // Skip short months and nonexistent wall times, including a DST gap on the 31st.
            let limit = if matches!(schedule, AutomationSchedule::Monthly { .. }) {
                150
            } else {
                15
            };
            for _ in 0..limit {
                let selected = match schedule {
                    AutomationSchedule::Weekly { weekdays, .. } => {
                        weekdays.contains(&(date.weekday().number_from_monday() as u8))
                    }
                    AutomationSchedule::Monthly { day, .. } => date.day() == u32::from(*day),
                    _ => unreachable!(),
                };
                if selected {
                    let candidates = tz::DateTime::find(
                        date.year(),
                        date.month() as u8,
                        date.day() as u8,
                        *hour,
                        *minute,
                        0,
                        0,
                        timezone,
                    )
                    .map_err(|_| AutomationError::Invalid("invalid local time".into()))?;
                    // Results are ordered by instant. A skipped wall time has no occurrence.
                    let first_valid =
                        candidates
                            .into_inner()
                            .into_iter()
                            .find_map(|result| match result {
                                FoundDateTimeKind::Normal(candidate) => Some(candidate),
                                FoundDateTimeKind::Skipped { .. } => None,
                            });
                    if let Some(candidate) = first_valid {
                        let millis = candidate.unix_time() * 1_000;
                        if millis >= from.get() as i64 {
                            return Ok(UnixMillis::new(millis as u64).ok());
                        }
                    }
                }
                let Some(next) = date.checked_add_days(Days::new(1)) else {
                    return Ok(None);
                };
                date = next;
            }
            Err(AutomationError::Invalid(
                "no occurrence within the supported calendar window".into(),
            ))
        }
    }
}

/// Previews the next three trigger times with the same calendar rules used for execution.
/// This read does not reserve a run or advance any saved schedule.
pub fn preview_occurrences(
    schedule: &AutomationSchedule,
    from: UnixMillis,
) -> Result<Vec<UnixMillis>, AutomationError> {
    let mut occurrences = Vec::with_capacity(3);
    let mut cursor = from;
    for _ in 0..3 {
        let Some(next) = next_occurrence(schedule, cursor)? else {
            break;
        };
        occurrences.push(next);
        let Ok(after) = UnixMillis::new(next.get().saturating_add(1)) else {
            break;
        };
        cursor = after;
    }
    Ok(occurrences)
}

pub(crate) fn has_ended(
    schedule: &AutomationSchedule,
    now: UnixMillis,
) -> Result<bool, AutomationError> {
    Ok(now.get() as i64 >= validate_schedule(schedule)?.end)
}
