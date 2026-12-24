use super::*;

fn ms(value: u64) -> Duration {
    Duration::from_millis(value)
}

#[test]
fn in_flight_snapshots_partition_time_without_mutating_the_path() {
    let start = Instant::now();
    let path = CriticalPath::new(start);
    let mut branch = path.lock();
    let at = |value| start + ms(value);
    branch.begin(Work::Sampling, at(3));
    let first = branch.at(at(7));
    branch.end(Work::Sampling, at(10));
    branch.begin(Work::SamplingRetry, at(12));
    branch.end(Work::SamplingRetry, at(15));
    branch.begin(Work::Compaction, at(15));
    branch.end(Work::Compaction, at(17));
    branch.begin(Work::Tools, at(17));
    branch.begin(Work::ToolSelection, at(18));
    branch.end(Work::ToolSelection, at(20));
    branch.begin(Work::AutoReview, at(20));
    branch.begin(Work::UserWait, at(22));
    branch.end(Work::AutoReview, at(23));
    branch.end(Work::UserWait, at(27));
    branch.end(Work::Tools, at(30));
    assert_eq!(first.durations.sampling, ms(4));
    assert_eq!(first.durations.elapsed(), ms(7));
    assert_eq!(first.durations.sampling_requests, 1);
    let totals = branch.at(at(31)).durations;
    assert_eq!(
        totals,
        PathDurations {
            sampling: ms(10),
            compaction: ms(2),
            auto_review: ms(2),
            auto_review_overhead: None,
            user_wait: ms(5),
            tool_selection: ms(2),
            tools: ms(4),
            overhead: ms(6),
            sampling_requests: 2,
            sampling_retries: 1,
        }
    );
    assert_eq!(totals.inference(), ms(12));
    assert_eq!(totals.elapsed(), ms(31));
}

#[test]
fn join_keeps_the_full_releasing_branch_and_ignores_background_completions() {
    let start = Instant::now();
    let at = |value| start + ms(value);
    let path = CriticalPath::new(start);
    let mut parent = path.lock();
    parent.begin(Work::Sampling, start);
    parent.end(Work::Sampling, at(5));
    parent.begin(Work::Tools, at(5));
    let child = |work, end| {
        let mut branch = Branch {
            prefix: parent.prefix,
            active: parent.active.clone(),
            sealed: false,
        };
        branch.begin(work, at(6));
        branch.end(work, at(end));
        branch.prefix
    };
    let fast = child(Work::AutoReview, 8);
    let slow = child(Work::UserWait, 18);
    parent.end(Work::Tools, at(7));
    parent.begin(Work::Sampling, at(7));
    parent.end(Work::Sampling, at(12));
    parent.begin(Work::Tools, at(12));
    parent.join(fast);
    assert_eq!(parent.at(at(13)).durations.sampling, ms(10));
    parent.join(slow);
    parent.join(fast);
    let totals = parent.at(at(20)).durations;
    assert_eq!(totals.sampling, ms(5));
    assert_eq!(totals.tools, ms(3));
    assert_eq!(totals.user_wait, ms(12));
    assert_eq!(totals.auto_review, Duration::ZERO);
    assert_eq!(totals.elapsed(), ms(20));
}

#[test]
fn cancellation_seals_active_work_once_and_ignores_late_guards() {
    let start = Instant::now();
    let path = CriticalPath::new(start);
    let _tool = path.measure(Work::Tools);
    let cell = path.fork_tool();
    let child = cell.fork_tool();
    let wait = child.measure(Work::UserWait);
    cell.complete_child(&child);
    drop(wait);
    path.join_tool(&cell);
    let frozen = path.finish(None).unwrap();
    assert_eq!(frozen.durations.elapsed(), frozen.cutoff - start);
    drop(path.measure(Work::Sampling));
    assert!(path.snapshot().is_none());
    assert!(path.finish(None).is_none());
    assert_eq!(path.lock().prefix, frozen);
}

#[test]
fn closing_a_nested_wait_keeps_the_dependency_even_after_its_worker_exits() {
    let start = Instant::now();
    let path = CriticalPath::new(start);
    let _tool = path.measure(Work::Tools);
    let cell = path.fork_tool();
    let child = cell.fork_tool();
    let wait = child.measure(Work::UserWait);
    cell.complete_child(&child);
    let snapshot = path.finish(Some(&wait)).unwrap();
    assert!(snapshot.durations.user_wait > Duration::ZERO);
    assert_eq!(snapshot.durations.elapsed(), snapshot.cutoff - start);
    drop(wait);
    assert!(path.finish(None).is_none());
}

#[test]
fn review_overhead_excludes_the_union_of_children_and_human_waits() {
    let path = CriticalPath::new(Instant::now());
    let outer = path.start_review();
    let first = outer.execution().start_attempt();
    let inner = path.start_review();
    let second = inner.execution().start_attempt();
    let wait = path.measure(Work::UserWait);
    drop(first);
    drop(wait);
    assert_eq!(
        path.snapshot().unwrap().durations.auto_review_overhead,
        None
    );
    drop(second);
    drop(inner);
    drop(outer);
    let totals = path.snapshot().unwrap().durations;
    assert!(totals.user_wait > Duration::ZERO);
    let overhead = totals.auto_review_overhead.unwrap();
    assert!(overhead > Duration::ZERO);
    assert!(overhead < totals.auto_review);
    let cached = path.start_review();
    cached.execution().observe();
    drop(cached);
    let done = path.finish(None).unwrap().durations;
    assert_eq!(
        done.auto_review - totals.auto_review,
        done.auto_review_overhead.unwrap() - overhead
    );
}

#[test]
fn late_children_cannot_reopen_reviews_or_repair_unknown_execution() {
    let path = CriticalPath::new(Instant::now());
    let review = path.start_review();
    let observer = review.execution();
    let unfinished = observer.start_attempt();
    drop(review);
    drop(unfinished);
    drop(observer.start_attempt());
    let next = path.start_review();
    next.execution().observe();
    drop(next);
    assert_eq!(
        path.finish(None).unwrap().durations.auto_review_overhead,
        None
    );
}
