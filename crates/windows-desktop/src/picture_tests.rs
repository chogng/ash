use super::*;
use std::path::Path;

const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGNUzuxgYGAAAAUNARa/vdbBAAAAAElFTkSuQmCC";

fn target(interface: Interface) -> Target {
    Target {
        publisher_name: String::new(),
        product_name: String::new(),
        binary_name: String::new(),
        window_class: String::new(),
        interface,
    }
}

#[test]
fn only_powerpoint_can_stage_an_embedded_picture_for_one_request() -> Result<()> {
    let call = json!({"name":"add_image","arguments":{"png":PNG,"path":"other.png"}});
    let word = target(Interface::WordDocumentV1);
    assert!(
        word.prepare_request(call.clone(), None)?
            .0
            .get("attachment")
            .is_none()
    );
    let ppt = target(Interface::PowerPointPresentationV1);
    let (request, files) = ppt.prepare_request(call, Some("stamp"))?;
    assert!(request["call"]["arguments"].get("png").is_none());
    assert_eq!(request["attachment"]["width"], 2);
    assert_eq!(request["attachment"]["height"], 1);
    let path = Path::new(request["attachment"]["path"].as_str().unwrap());
    assert!(path.is_absolute());
    assert_eq!(std::fs::read(path)?, STANDARD.decode(PNG)?);
    assert!(OpenOptions::new().write(true).open(path).is_err());
    assert!(std::fs::remove_file(path).is_err());
    drop(files);
    assert!(!path.exists());
    Ok(())
}

#[test]
fn malformed_png_and_caller_paths_cannot_supply_a_bridge_attachment() -> Result<()> {
    let ppt = target(Interface::PowerPointPresentationV1);
    let mut corrupt = STANDARD.decode(PNG)?;
    corrupt[43] ^= 1;
    let forged = json!({"path":"other.png","width":1,"height":1});
    for png in [
        json!("other.png"),
        json!("A".repeat(122884)),
        json!(STANDARD.encode(corrupt)),
        json!(forged),
    ] {
        let call = json!({"name":"add_image","attachment":forged,
            "arguments":{"png":png,"attachment":forged,"path":"other.png"}});
        let (message, _files) = ppt.prepare_request(call, None)?;
        assert!(message.get("attachment").is_none());
    }
    Ok(())
}
