//! Native and browser scenes use the same faces, in the same fallback order.
use std::sync::Arc;
use std::sync::OnceLock;

use resvg::usvg::fontdb::Database;
use resvg::usvg::fontdb::Source;

pub(super) fn database() -> Arc<Database> {
    static FONTS: OnceLock<Arc<Database>> = OnceLock::new();
    Arc::clone(FONTS.get_or_init(|| {
        let mut db = Database::new();
        let faces: &[&[u8]] = &[
            include_bytes!("../../../resources/fonts/runtime/AshSans-Regular.ttf"),
            include_bytes!("../../../resources/fonts/runtime/AshSans-Medium.ttf"),
            include_bytes!("../../../resources/fonts/runtime/AshSans-SemiBold.ttf"),
            include_bytes!("../../../resources/fonts/runtime/AshSansSC-Regular.ttf"),
            include_bytes!("../../../resources/fonts/reference/AshSerif-Regular.ttf"),
            include_bytes!("../../../resources/fonts/reference/AshSerif-Medium.ttf"),
            include_bytes!("../../../resources/fonts/reference/AshMono-Regular.ttf"),
        ];
        for &face in faces {
            db.load_font_source(Source::Binary(Arc::new(face)));
        }
        db.set_sans_serif_family("Ash Sans");
        db.set_serif_family("Ash Serif");
        db.set_monospace_family("Ash Mono");
        Arc::new(db)
    }))
}
