// Keep the distribution's icon profile identical across publishers and consumers.
// Only geometry and literal colors can reach a standalone browser image.
pub(in crate::registry) fn valid_icon(bytes: &[u8]) -> bool {
    if bytes.len() > 64 * 1024 {
        return false;
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    if text.contains("<!") || text.contains("<?") {
        return false;
    }
    let options = roxmltree::ParsingOptions {
        nodes_limit: 1024,
        ..Default::default()
    };
    let Ok(doc) = roxmltree::Document::parse_with_options(text, options) else {
        return false;
    };
    let root = doc.root_element();
    if !root.has_tag_name(("http://www.w3.org/2000/svg", "svg")) {
        return false;
    }
    let Some(view_box) = root.attribute("viewBox") else {
        return false;
    };
    let dimensions: Vec<_> = view_box.split_ascii_whitespace().collect();
    let [x, y, width, height] = dimensions.as_slice() else {
        return false;
    };
    if !number(x)
        || !number(y)
        || !number(width)
        || width != height
        || !width.parse::<f64>().is_ok_and(|v| v > 0.0)
    {
        return false;
    }
    let mut geometry = false;
    for node in root.descendants() {
        if node.is_text() && node.text().is_some_and(|text| text.trim().is_empty()) {
            continue;
        }
        let tag = node.tag_name();
        if tag.namespace() != Some("http://www.w3.org/2000/svg")
            || node.ancestors().take(17).count() > 16
        {
            return false;
        }
        match tag.name() {
            "svg" if node == root => (),
            "g" => (),
            "path"
                if node
                    .attribute("d")
                    .is_some_and(|d| d.trim_start().starts_with(['M', 'm'])) =>
            {
                geometry = true
            }
            "rect" | "circle" => geometry = true,
            _ => return false,
        }
        for attr in node.attributes() {
            let value = attr.value();
            if attr.namespace().is_some()
                || !match attr.name() {
                    "viewBox" => node == root,
                    "d" => {
                        tag.name() == "path"
                            && value.bytes().all(|c| {
                                c.is_ascii_digit()
                                    || b"MmZzLlHhVvCcSsQqTtAaEe+-,. \n\r\t".contains(&c)
                            })
                    }
                    "fill" | "stroke" => {
                        value == "none"
                            || value.strip_prefix('#').is_some_and(|hex| {
                                matches!(hex.len(), 3 | 6)
                                    && hex.bytes().all(|c| c.is_ascii_hexdigit())
                            })
                    }
                    "stroke-width" | "width" | "height" | "x" | "y" | "rx" | "ry" | "r" | "cx"
                    | "cy" | "opacity" => number(value),
                    "stroke-linecap" => matches!(value, "round" | "square" | "butt"),
                    "stroke-linejoin" => matches!(value, "round" | "bevel" | "miter"),
                    "fill-rule" => matches!(value, "evenodd" | "nonzero"),
                    _ => false,
                }
            {
                return false;
            }
        }
    }
    geometry
}

fn number(value: &str) -> bool {
    value
        .parse::<f64>()
        .is_ok_and(|n| n.is_finite() && n.abs() <= 1_000_000.0)
}

#[cfg(test)]
mod tests {
    use super::valid_icon;

    #[test]
    fn only_static_svg_geometry_is_accepted() {
        let wrap = |body: &str| {
            format!(r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">{body}</svg>"#)
        };
        assert!(valid_icon(
            wrap(r##"<g fill="#047"><path d="M0 0h10v10Z"/></g>"##).as_bytes()
        ));
        for body in [
            r#"<script/>"#,
            r#"<circle r="8" onclick="alert(1)"/>"#,
            r#"<rect fill="url(https://example.org/a)"/>"#,
            r#"<image href="x"/>"#,
            r#"<g><animate/></g>"#,
            r#"<path style="fill:red" d="M0 0h10v10Z"/>"#,
            r#"<circle xmlns="urn:other"/>"#,
            r#"<foreignObject/>"#,
            "",
        ] {
            assert!(!valid_icon(wrap(body).as_bytes()), "{body}");
        }
        assert!(!valid_icon(
            wrap("<circle/>").replace("64 64", "32 64").as_bytes()
        ));
        assert!(!valid_icon(wrap(&" ".repeat(65536)).as_bytes()));
        assert!(!valid_icon(
            br#"<circle xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>"#
        ));
        assert!(!valid_icon(b"\x89PNG\r\n\x1a\n"));
    }
}
