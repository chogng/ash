use super::*;
use crate::CancellationSource;
use std::future::pending;
use std::future::poll_fn;
use std::future::ready;
use std::task::Context;
use std::task::Waker;
use std::time::Duration;

#[test]
fn blocking_wait_preserves_wakes_consumed_by_synchronous_code() {
    let (finished, result) = std::sync::mpsc::channel();
    let worker = std::thread::spawn(move || {
        let mut first_poll = true;
        crate::block_on(poll_fn(|context| {
            if first_poll {
                first_poll = false;
                context.waker().wake_by_ref();
                // Contended Once initialization can consume the thread's park token during
                // a poll. The executor must retain its wake independently of that token.
                std::thread::park_timeout(Duration::ZERO);
                Poll::Pending
            } else {
                Poll::Ready(())
            }
        }));
        finished.send(()).unwrap();
    });
    let completed = result.recv_timeout(Duration::from_secs(2));
    // Release a broken executor before asserting, so a regression leaves no parked worker.
    worker.thread().unpark();
    worker.join().unwrap();
    completed.expect("blocking executor lost the wake consumed by synchronous code");
}

#[tokio::test]
async fn cancellation_precedes_ready_condition_and_deadline() {
    let source = CancellationSource::new();
    source.cancel();
    assert!(
        wait_until(ready(7), Instant::now(), &source.token())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn ready_condition_precedes_expiry() {
    assert_eq!(
        wait_until(ready(7), Instant::now(), &CancellationSource::new().token())
            .await
            .unwrap(),
        WaitOutcome::Ready(7)
    );
}

#[tokio::test]
async fn expired_deadline_returns_without_condition() {
    assert_eq!(
        wait_until(
            pending::<()>(),
            Instant::now(),
            &CancellationSource::new().token()
        )
        .await
        .unwrap(),
        WaitOutcome::TimedOut
    );
}

#[tokio::test]
async fn notification_between_subscription_and_poll_is_retained() {
    let notify = Notify::default();
    let listener = notify.listen();
    notify.notify();
    assert_eq!(
        wait_until(listener, Instant::now(), &CancellationSource::new().token())
            .await
            .unwrap(),
        WaitOutcome::Ready(())
    );
}

#[test]
fn pending_wait_yields_and_can_be_cancelled() {
    let source = CancellationSource::new();
    let token = source.token();
    let mut wait = Box::pin(wait_until(
        pending::<()>(),
        Instant::now() + Duration::from_secs(3600),
        &token,
    ));
    assert!(
        wait.as_mut()
            .poll(&mut Context::from_waker(Waker::noop()))
            .is_pending()
    );
    source.cancel();
    assert!(matches!(
        wait.as_mut().poll(&mut Context::from_waker(Waker::noop())),
        Poll::Ready(Err(_))
    ));
}

#[tokio::test]
async fn timer_wakes_at_deadline() {
    let start = Instant::now();
    let duration = Duration::from_millis(10);
    assert_eq!(
        wait_until(
            pending::<()>(),
            start + duration,
            &CancellationSource::new().token()
        )
        .await
        .unwrap(),
        WaitOutcome::TimedOut
    );
    assert!(start.elapsed() >= duration);
}

#[cfg(feature = "runtime")]
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn synchronous_adapter_leaves_the_only_worker_available() {
    let received = tokio::spawn(async {
        let (send, receive) = std::sync::mpsc::channel();
        tokio::spawn(async move {
            let _ = send.send(());
        });
        crate::block_on(async { receive.recv_timeout(Duration::from_secs(2)) })
    })
    .await
    .unwrap();
    received.expect("the sibling task must run while the adapter is blocked");
}

#[cfg(feature = "runtime")]
#[tokio::test]
async fn adapter_io_uses_its_own_driver_inside_a_current_thread_host() {
    let adapter = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .build()
        .unwrap();
    let host = tokio::runtime::Handle::current().id();
    let driver = crate::runtime::wait_for_io(&adapter, async {
        tokio::spawn(async { tokio::runtime::Handle::current().id() })
            .await
            .unwrap()
    });
    let expected = adapter.handle().id();
    adapter.shutdown_background();
    assert_eq!(driver, expected);
    assert_ne!(driver, host);
    assert_eq!(tokio::runtime::Handle::current().id(), host);
}
