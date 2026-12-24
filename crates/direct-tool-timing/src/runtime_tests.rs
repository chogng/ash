use super::*;
use crate::DirectToolTimings;
use ash_async_utils::CancellationSource;
use ash_async_utils::FutureCancellationExt;
use ash_async_utils::block_on;
use ash_utils_critical_path::CriticalPath;
use ash_utils_critical_path::Work;
use std::future::Future;
use std::task::Context;
use std::task::Waker;
use std::time::Duration;

#[test]
fn waiting_calls_inherit_only_conflicting_executions() {
    for (first, next) in [
        (ToolAdmission::Exclusive, ToolAdmission::Parallel),
        (ToolAdmission::Parallel, ToolAdmission::Exclusive),
        (ToolAdmission::Exclusive, ToolAdmission::Exclusive),
    ] {
        let gate = ToolGateTiming::default();
        let calls = Arc::new(DirectToolTimings::new(CriticalPath::new(Instant::now())));
        let held = block_on(gate.admit(first, Some(calls.start_direct_call())));
        let mut waiter = Box::pin(gate.admit(next, Some(calls.start_direct_call())));
        assert!(
            waiter
                .as_mut()
                .poll(&mut Context::from_waker(Waker::noop()))
                .is_pending()
        );
        drop(held.call.as_ref().unwrap().path().measure(Work::AutoReview));
        drop(held);
        let admitted = block_on(waiter);
        let snapshot = admitted.call.as_ref().unwrap().snapshot().unwrap();
        assert!(snapshot.durations.auto_review > Duration::ZERO);
    }
}

#[test]
fn concurrent_readers_and_cancelled_writer_leave_gate_usable_without_timing() {
    let gate = ToolGateTiming::default();
    let reader = block_on(gate.admit(ToolAdmission::Parallel, None));
    let mut context = Context::from_waker(Waker::noop());
    let mut second = Box::pin(gate.admit(ToolAdmission::Parallel, None));
    assert!(second.as_mut().poll(&mut context).is_ready());
    let source = CancellationSource::new();
    let mut writer = Box::pin(
        gate.admit(ToolAdmission::Exclusive, None)
            .with_cancellation(source.token()),
    );
    assert!(writer.as_mut().poll(&mut context).is_pending());
    source.cancel();
    assert!(block_on(writer).is_err());
    drop(reader);
    assert!(
        Box::pin(gate.admit(ToolAdmission::Exclusive, None))
            .as_mut()
            .poll(&mut context)
            .is_ready()
    );
}

#[test]
fn waiting_writer_inherits_the_last_reader_only() {
    let gate = ToolGateTiming::default();
    let calls = Arc::new(DirectToolTimings::new(CriticalPath::new(Instant::now())));
    let fast = block_on(gate.admit(ToolAdmission::Parallel, Some(calls.start_direct_call())));
    let slow = block_on(gate.admit(ToolAdmission::Parallel, Some(calls.start_direct_call())));
    let mut writer =
        Box::pin(gate.admit(ToolAdmission::Exclusive, Some(calls.start_direct_call())));
    let mut context = Context::from_waker(Waker::noop());
    assert!(writer.as_mut().poll(&mut context).is_pending());
    drop(fast.call.as_ref().unwrap().path().measure(Work::AutoReview));
    drop(fast);
    assert!(writer.as_mut().poll(&mut context).is_pending());
    drop(slow.call.as_ref().unwrap().path().measure(Work::UserWait));
    drop(slow);
    let admitted = block_on(writer);
    let durations = admitted
        .call
        .as_ref()
        .unwrap()
        .snapshot()
        .unwrap()
        .durations;
    assert_eq!(durations.auto_review, Duration::ZERO);
    assert!(durations.user_wait > Duration::ZERO);
}
