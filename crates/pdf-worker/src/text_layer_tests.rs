use super::*;
use lopdf::Stream;
use lopdf::dictionary;

fn fonts(shared: bool, peer: &[u8], name: &str) -> (Vec<u8>, lopdf::ObjectId, lopdf::ObjectId) {
    let mut doc = Document::with_version("1.5");
    let stream = || Stream::new(dictionary! {}, Vec::new());
    let cmap = doc.add_object(stream());
    let peer_cmap = if shared {
        cmap
    } else {
        doc.add_object(stream())
    };
    let file = doc.add_object(stream());
    let latin = doc.add_object(dictionary! {
        "Type" => "Font", "Subtype" => "Type1", "BaseFont" => name,
        "ToUnicode" => cmap,
        "FontDescriptor" => dictionary! {
            "FontFile" => file, "CharSet" => Object::string_literal(b"/A/B/zero/one/two".to_vec()),
        },
    });
    let ideographic = doc.add_object(dictionary! {
        "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "AAAAAA+Example",
        "ToUnicode" => peer_cmap,
        "FontDescriptor" => dictionary! {
            "CharSet" => Object::string_literal(peer.to_vec()),
        },
    });
    let root = doc.add_object(dictionary! {"Type"=>"Catalog"});
    doc.trailer.set("Root", root);
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    (bytes, latin, ideographic)
}

#[test]
fn shared_ideograph_map_is_removed_only_from_the_conflicting_latin_subset() {
    let name = "ABCDEF+CMR10";
    let glyphs = b"/uni5900/uni5912";
    let (bytes, latin, other) = fonts(true, glyphs, name);
    let original = Document::load_mem(&bytes).unwrap();
    let repaired = Document::load_mem(&text_copy(bytes).unwrap()).unwrap();
    assert!(original.get_dictionary(latin).unwrap().has(b"ToUnicode"));
    assert!(!repaired.get_dictionary(latin).unwrap().has(b"ToUnicode"));
    assert!(repaired.get_dictionary(other).unwrap().has(b"ToUnicode"));
    assert!(text_copy(fonts(false, glyphs, name).0).is_none());
    assert!(text_copy(fonts(true, b"/uni0041/uni0042", name).0).is_none());
    assert!(text_copy(fonts(true, glyphs, "CMRUnrelated").0).is_none());
}
