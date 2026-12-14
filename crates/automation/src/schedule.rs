use crate::AutomationError;
use ash_protocol::AutomationDefinition;
use ash_protocol::AutomationSchedule;
use ash_protocol::UnixMillis;
use chrono::DateTime;
use chrono::Datelike;
use chrono::Days;
use chrono::FixedOffset;
use tz::TimeZoneRef;
use tz::datetime::FoundDateTimeKind;

#[cfg(test)]
#[path = "schedule_tests.rs"]
mod tests;

pub fn validate_definition(definition: &AutomationDefinition) -> Result<(), AutomationError> {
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
    if definition.session == ash_protocol::AutomationSession::NewChat {
        if !definition.directory.is_empty() {
            return Err(AutomationError::Invalid(
                "Chat schedules do not accept an execution directory".into(),
            ));
        }
    } else if definition.project_id.is_some() {
        return Err(AutomationError::Invalid(
            "only new Chat schedules accept a project".into(),
        ));
    } else if definition.directory.len() > 4_096
        || definition.directory.contains('\0')
        || !std::path::Path::new(&definition.directory).is_absolute()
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
    validate_schedule(&definition.schedule)
}

fn validate_schedule(schedule: &AutomationSchedule) -> Result<(), AutomationError> {
    match schedule {
        AutomationSchedule::Once { .. } => Ok(()),
        AutomationSchedule::Interval { minutes, .. } if (1..=525_600).contains(minutes) => Ok(()),
        AutomationSchedule::Weekly {
            timezone,
            weekdays,
            hour,
            minute,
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
    }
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
    validate_schedule(schedule)?;
    match schedule {
        AutomationSchedule::Once { at } => Ok((*at >= from).then_some(*at)),
        AutomationSchedule::Interval { anchor, minutes } => {
            let interval = u64::from(*minutes) * 60_000;
            let count = from.get().saturating_sub(anchor.get()).div_ceil(interval);
            let next = count
                .checked_mul(interval)
                .and_then(|offset| anchor.get().checked_add(offset));
            Ok(next.and_then(|value| UnixMillis::new(value).ok()))
        }
        AutomationSchedule::Weekly {
            timezone,
            weekdays,
            hour,
            minute,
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
            // Weekly rules have at least one selected day. Two weeks spans a skipped DST date.
            for _ in 0..15 {
                if weekdays.contains(&(date.weekday().number_from_monday() as u8)) {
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
                "no occurrence within the supported weekly window".into(),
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
