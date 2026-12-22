use super::MAX_WORKERS;
use super::Reaper;
use mxc_sdk::v1::NetworkReaper;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

#[test]
fn saturated_reaper_runs_inline_and_joins_all_workers_on_drop() {
    let reaper = Reaper::default();
    let caller = thread::current().id();
    let (finished, completed) = mpsc::channel();
    let mut release = Vec::new();
    for _ in 0..MAX_WORKERS {
        let (send, recv) = mpsc::channel();
        release.push(send);
        let finished = finished.clone();
        reaper.reap(Box::new(move || {
            recv.recv_timeout(Duration::from_secs(5)).unwrap();
            finished.send(thread::current().id()).unwrap();
            String::new()
        }));
    }

    reaper.reap(Box::new(move || {
        finished.send(thread::current().id()).unwrap();
        String::new()
    }));
    assert_eq!(completed.try_recv().unwrap(), caller);

    for send in release {
        send.send(()).unwrap();
    }
    drop(reaper);
    let workers = completed.try_iter().collect::<Vec<_>>();
    assert_eq!(workers.len(), MAX_WORKERS);
    assert!(!workers.contains(&caller));
}
