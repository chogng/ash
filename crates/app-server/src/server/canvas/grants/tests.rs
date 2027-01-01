use super::*;
use ash_protocol::{ArtifactKind, SessionId, ThreadId};

const ID: &str = "6f4cb028-a1b8-4e37-b560-a7b64d1e7677";
const DOCUMENT: &str = "5e87c5a0-b0e1-48ac-a643-a22fa803aba7";
fn target() -> Target {
    Target {
        session_id: SessionId::new("session").unwrap(),
        thread_id: ThreadId::new("thread").unwrap(),
        binding_id: "binding".into(),
        document_id: DOCUMENT.into(),
        kind: ArtifactKind::Design,
    }
}

fn request() -> Request {
    let t = target();
    Request {
        session_id: t.session_id,
        thread_id: t.thread_id,
        kind: t.kind,
        binding_id: t.binding_id,
        turn_id: Some(TurnId::new("first").unwrap()),
        action: Action::Locate {},
    }
}

fn intent() -> ArtifactIntent {
    ArtifactIntent::Bound {
        binding_id: "binding".into(),
        kind: ArtifactKind::Design,
        origin: ArtifactOrigin::Chat,
        asset_grant: Some(ID.into()),
    }
}

fn grant(expires: Instant) -> Grant {
    let entries = vec![
        Entry::Text {
            id: "explicit".into(),
            title: "Story".into(),
            collections: vec![],
            text: "a".repeat(4001),
        },
        Entry::Text {
            id: "pinned".into(),
            title: "Note".into(),
            collections: vec!["Shared".into()],
            text: "🌏".repeat(12000),
        },
    ];
    let (cost, data) = prepare(Params::Assets {
        target: target(),
        grant_id: ID.into(),
        source: Some(CanvasAssetSource {
            collections: vec!["folder".into()],
            pinned: true,
        }),
        entries,
    })
    .unwrap();
    Grant {
        target: target(),
        assignment: Mutex::new(Assignment::Available),
        expires,
        revoked: AtomicBool::new(false),
        cost,
        data,
    }
}

#[tokio::test]
async fn selection_is_bound_to_the_resource_and_first_turn_and_revokes_in_flight() {
    let grants = Arc::new(Grants::default());
    grants
        .insert(ID.into(), grant(Instant::now() + TTL))
        .unwrap();
    assert!(
        grants
            .insert(ID.into(), grant(Instant::now() + TTL))
            .is_err()
    );
    let request = request();
    let intent = intent();
    assert!(grants.reserve(&request, Some("wrong"), &intent).is_err());
    assert!(grants.selection(&request, "wrong", &intent).is_err());
    for bad in [
        Request {
            session_id: SessionId::new("wrong").unwrap(),
            ..request.clone()
        },
        Request {
            thread_id: ThreadId::new("wrong").unwrap(),
            ..request.clone()
        },
        Request {
            binding_id: "wrong".into(),
            ..request.clone()
        },
        Request {
            kind: ArtifactKind::Motion,
            ..request.clone()
        },
        Request {
            turn_id: None,
            ..request.clone()
        },
    ] {
        assert!(grants.selection(&bad, DOCUMENT, &intent).is_err());
    }
    let reserve = || grants.reserve(&request, Some(DOCUMENT), &intent);
    let pending = reserve().unwrap().unwrap();
    assert!(reserve().is_err());
    assert!(grants.selection(&request, DOCUMENT, &intent).is_err());
    drop(pending);
    reserve()
        .unwrap()
        .unwrap()
        .admit(request.turn_id.as_ref().unwrap());
    assert!(reserve().is_err());
    let first = grants.selection(&request, DOCUMENT, &intent).unwrap();
    let page = first.search("", 0).unwrap();
    assert_eq!(page["nextOffset"], 4);
    assert_eq!(page["items"][1]["text"], "a");
    assert_eq!(first.search("", 4).unwrap()["items"][0]["part"], 3);
    assert_eq!(
        first.search("SHARED", 0).unwrap()["items"][0]["id"],
        "pinned"
    );
    assert!(
        first
            .images(
                &json!([{"type":"add","shape":{"kind":"libraryImage","asset":"explicit"}}]),
                &mut BTreeMap::new()
            )
            .is_err()
    );
    let mut later = request.clone();
    later.turn_id = Some(TurnId::new("second").unwrap());
    assert!(grants.selection(&later, DOCUMENT, &intent).is_err());
    assert!(grants.reserve(&request, Some(DOCUMENT), &intent).is_err());
    grants.revoke(ID);
    assert!(first.check().is_err());
    assert!(first.search("", 0).is_err());
    assert!(grants.selection(&request, DOCUMENT, &intent).is_err());
}

#[tokio::test]
async fn library_mutations_only_cancel_the_affected_selections() {
    for change in [
        Change::Asset {
            id: "explicit".into(),
        },
        Change::Collection {
            id: "folder".into(),
        },
        Change::Pin {
            document_id: DOCUMENT.into(),
        },
    ] {
        let grants = Arc::new(Grants::default());
        grants
            .insert(ID.into(), grant(Instant::now() + TTL))
            .unwrap();
        grants
            .reserve(&request(), None, &intent())
            .unwrap()
            .unwrap()
            .admit(request().turn_id.as_ref().unwrap());
        let first = grants.selection(&request(), DOCUMENT, &intent()).unwrap();
        grants.invalidate(&Change::Asset { id: "other".into() });
        grants.invalidate(&Change::Pin {
            document_id: "other".into(),
        });
        grants.invalidate(&Change::Collection { id: "other".into() });
        first.check().unwrap();
        grants.invalidate(&change);
        assert!(first.check().is_err());
        assert!(grants.selection(&request(), DOCUMENT, &intent()).is_err());
    }
}

#[tokio::test]
async fn expired_grants_and_invalid_images_never_authorize_a_tool() {
    let grants = Arc::new(Grants::default());
    grants.insert(ID.into(), grant(Instant::now())).unwrap();
    assert!(grants.selection(&request(), DOCUMENT, &intent()).is_err());
    let image = Entry::Image {
        id: "missing".into(),
        title: "invalid".into(),
        collections: vec![],
        base64: STANDARD.encode("not an image"),
    };
    assert!(
        prepare(Params::Assets {
            target: target(),
            grant_id: ID.into(),
            source: None,
            entries: vec![image]
        })
        .is_err()
    );
    grants
        .insert(ID.into(), grant(Instant::now() + TTL))
        .unwrap();
    assert!(grants.selection(&request(), DOCUMENT, &intent()).is_err());
    grants
        .reserve(&request(), Some(DOCUMENT), &intent())
        .unwrap()
        .unwrap()
        .admit(request().turn_id.as_ref().unwrap());
    let acquired = grants.selection(&request(), DOCUMENT, &intent()).unwrap();
    grants.clear();
    assert!(acquired.check().is_err());
}
