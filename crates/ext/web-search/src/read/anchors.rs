//! Keep HTML anchor positions through Markdown serialization and line wrapping.

use std::collections::BTreeMap;
use std::collections::BTreeSet;

use dom_query::Document;
use dom_query::Selection;

const MAX_ANCHORS: usize = 4096;
const MARKERS: std::ops::RangeInclusive<char> = '\u{f0000}'..='\u{ffffd}';

/// Place temporary private-use characters at the first visible text of each target.
/// The page cannot supply its own markers, including via HTML character references.
pub(super) fn mark(doc: &Document, content: &Selection<'_>) -> BTreeMap<char, String> {
    let used: BTreeSet<_> = doc.html().chars().filter(|c| MARKERS.contains(c)).collect();
    let mut available = MARKERS.filter(|c| !used.contains(c));
    let mut markers = BTreeMap::new();
    for element in content
        .select("[id], a[name]")
        .nodes()
        .iter()
        .take(MAX_ANCHORS)
    {
        let Some(name) = element.attr("id").or_else(|| element.attr("name")) else {
            continue;
        };
        if name.is_empty() || name.len() > 512 {
            continue;
        }
        // Bound work even for deeply nested markup with IDs on each element.
        let text = element
            .descendants_it()
            .take(64)
            .find(|n| n.is_text() && !n.text().trim().is_empty());
        let Some(node) = text else { continue };
        let Some(marker) = available.next() else {
            break;
        };
        node.insert_before(&doc.tree.new_text(marker.to_string()));
        markers.insert(marker, name.to_string());
    }
    markers
}
