use serde_json::json;

use crate::store::Archive;
use crate::store::Store;
use crate::store::file::Layer;

#[test]
fn jump_decodes_only_visible_contours_in_a_shared_block() {
    let id = |n| format!("11223344-1234-4888-9555-{n:012}");
    let nodes = json!([
        {"x":0,"y":0,"incoming":{"x":0,"y":0},"outgoing":{"x":0,"y":0}},
        {"x":1,"y":1,"incoming":{"x":1,"y":1},"outgoing":{"x":1,"y":1}}
    ]);
    let path = |n, x| {
        json!({
            "id":id(n),"x":x,"y":20,"width":50,"height":50,"rotation":0,"fill":"#008888",
            "subpaths":[{"nodes":nodes,"closed":true}],
            "kind":"path","nodes":nodes,"closed":true,"strokeWidth":2
        })
    };
    let doc = json!({"schemaVersion":2,"documentId":id(0),"artifactId":id(1),"createdAt":100,"mode":"design","assets":[],
        "shapes":[{"id":id(2),"x":0,"y":0,"width":4000,"height":100,"rotation":0,"fill":"#ffffff","kind":"frame","clip":true,
            "children":[path(3,0),path(4,1000),path(5,3000)]}]});
    let original = Store::open(&doc.to_string(), ()).unwrap();
    let root = original.checkpoint();
    let header = root.binary(0, 2, Some(&id(0)), &[]).unwrap();
    let initial = Archive::sparse(&header, &[2, 1, 2, 0], None)
        .unwrap()
        .checkpoint;
    let block = root.binary(2, 4, None, &[]).unwrap();
    let expand = |bytes| Archive::sparse(bytes, &[2, 2, 2, 1], Some(&initial));
    let mut bad = block.clone();
    let end = bad.len();
    bad[end - 8..].copy_from_slice(&f64::INFINITY.to_le_bytes());
    assert!(expand(&bad).is_err());

    let window = expand(&block).unwrap().checkpoint;
    let decoded = |n| {
        let Layer::Path(p) = window.0.leaf(&id(n)).unwrap() else {
            panic!("expected indexed path");
        };
        p.geometry.decoded.get().is_some()
    };
    let mut scene = window.scene().unwrap().unwrap();
    assert!(!decoded(4) && !decoded(5));
    let eager = Archive::read(&[header, block.clone()].concat(), false).unwrap();
    let mut full = eager.checkpoint.scene().unwrap().unwrap();
    for x in [3000., 1000.] {
        let min = [x, 0.];
        let max = [x + 100., 100.];
        assert_eq!(scene.draw(min, max), full.draw(min, max));
        if x == 3000. {
            assert!(!decoded(4) && decoded(5));
        }
        assert_eq!(
            scene.hit([x + 25., 45.], true, true),
            full.hit([x + 25., 45.], true, true)
        );
    }
    assert!(decoded(4) && decoded(5));
    assert_eq!(window.binary(2, 4, None, &[]).unwrap(), block);
    assert_eq!(window.0.encode(None), original.serialized());
}
