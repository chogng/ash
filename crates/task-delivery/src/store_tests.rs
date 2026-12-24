use super::*;
use crate::CodeSnapshot;
use crate::SourceTask;
use crate::digest;
use protocol::SessionId;

fn package() -> TaskPackage {
    TaskPackage {
        delivery_id: digest(b"delivery"),
        source: SourceTask {
            profile_id: digest(b"win"),
            session_id: SessionId::new("source-session").unwrap(),
            thread_id: ThreadId::new("source-thread").unwrap(),
        },
        title: "Mac 验收".into(),
        instructions: "验证启动".into(),
        context: "Windows 已通过".into(),
        code: CodeSnapshot {
            head: "a".repeat(40),
            tree: "b".repeat(40),
            prerequisite: None,
            pack: "cGFjaw==".into(),
            pack_digest: digest(b"pack"),
        },
    }
}

#[test]
fn concurrent_open_preserves_existing_v1_packages() {
    let directory = tempfile::tempdir().unwrap();
    for legacy in [false, true] {
        let path = directory.path().join(format!("state-{legacy}.sqlite3"));
        let task = OutgoingTask {
            host: "mac".into(),
            root: "/work/project".into(),
            request: "verify".into(),
            package: package(),
        };
        if legacy {
            let store = ash_async_utils::block_on(Store::open(&path)).unwrap();
            ash_async_utils::block_on(store.save_outgoing(&task)).unwrap();
        }
        let barrier = std::sync::Barrier::new(4);
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| {
                    barrier.wait();
                    let store = ash_async_utils::block_on(Store::open(&path)).unwrap();
                    let package = &task.package;
                    let result = ash_async_utils::block_on(
                        store.outgoing(&package.source.thread_id, &package.delivery_id),
                    );
                    if legacy {
                        assert_eq!(result.unwrap(), task);
                    } else {
                        assert!(matches!(result, Err(Error::NotFound)));
                    }
                });
            }
        });
    }
}

#[test]
fn outgoing_package_is_durable_immutable_and_scoped_to_its_thread() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.sqlite3");
    let store = ash_async_utils::block_on(Store::open(&path)).unwrap();
    let task = OutgoingTask {
        host: "mac".into(),
        root: "/work/project".into(),
        request: "request".into(),
        package: package(),
    };
    assert_eq!(
        ash_async_utils::block_on(store.save_outgoing(&task)).unwrap(),
        task
    );
    drop(store);
    let store = ash_async_utils::block_on(Store::open(&path)).unwrap();
    assert_eq!(
        ash_async_utils::block_on(
            store.outgoing(&task.package.source.thread_id, &task.package.delivery_id)
        )
        .unwrap(),
        task
    );
    let links =
        ash_async_utils::block_on(store.outgoing_links(&task.package.source.thread_id)).unwrap();
    assert_eq!(
        links["tasks"][0]["delivery_id"],
        task.package.delivery_id.as_str()
    );
    assert!(links["tasks"][0].get("pack").is_none());
    let route = ash_async_utils::block_on(
        store.outgoing_target(&task.package.source.thread_id, &task.package.delivery_id),
    )
    .unwrap();
    assert_eq!(route.host().as_str(), "mac");
    assert_eq!(route.dir().as_str(), "/work/project");
    assert!(matches!(
        ash_async_utils::block_on(
            store.outgoing(&ThreadId::new("other").unwrap(), &task.package.delivery_id)
        ),
        Err(Error::NotFound)
    ));
    assert!(matches!(
        ash_async_utils::block_on(
            store.outgoing_target(&ThreadId::new("other").unwrap(), &task.package.delivery_id)
        ),
        Err(Error::NotFound)
    ));
    let mut changed = task.clone();
    changed.package.code.tree = "c".repeat(40);
    assert!(matches!(
        ash_async_utils::block_on(store.save_outgoing(&changed)),
        Err(Error::Conflict)
    ));
    assert_eq!(
        ash_async_utils::block_on(store.save_outgoing(&task)).unwrap(),
        task
    );
}

#[test]
fn receive_reservation_survives_a_crash_before_acceptance_and_replays_one_receipt() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.sqlite3");
    let task = package();
    let store = ash_async_utils::block_on(Store::open(&path)).unwrap();
    ash_async_utils::block_on(store.reserve_incoming(&task)).unwrap();
    drop(store);
    let store = ash_async_utils::block_on(Store::open(&path)).unwrap();
    assert!(
        ash_async_utils::block_on(store.receipt(&task.delivery_id))
            .unwrap()
            .is_none()
    );
    ash_async_utils::block_on(store.reserve_incoming(&task)).unwrap();
    let receipt = TaskReceipt {
        delivery_id: task.delivery_id.clone(),
        source: task.source.clone(),
        session_id: SessionId::new("destination").unwrap(),
        thread_id: ThreadId::new("destination").unwrap(),
        directory: "/isolated/worktree".into(),
        head: task.code.head.clone(),
        tree: task.code.tree.clone(),
    };
    ash_async_utils::block_on(store.accept(&receipt)).unwrap();
    ash_async_utils::block_on(store.accept(&receipt)).unwrap();
    assert_eq!(
        ash_async_utils::block_on(store.receipt(&task.delivery_id)).unwrap(),
        Some(receipt)
    );
    let mut changed = task;
    changed.instructions = "different work".into();
    assert!(matches!(
        ash_async_utils::block_on(store.reserve_incoming(&changed)),
        Err(Error::Conflict)
    ));
}
