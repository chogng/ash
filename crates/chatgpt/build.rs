fn main() {
    println!("cargo:rustc-check-cfg=cfg(ash_export_chatgpt_web)");
    println!("cargo:rustc-check-cfg=cfg(ash_chatgpt_web)");
    println!("cargo:rerun-if-changed=src");
    if std::path::Path::new("src/web/mod.rs").is_file() {
        println!("cargo:rustc-cfg=ash_chatgpt_web");
    }
}
