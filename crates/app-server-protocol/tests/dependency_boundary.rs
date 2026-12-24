use std::process::Command;

fn dependency_tree(selection: &[&str]) -> String {
    // Inspect selected normal dependencies: workspace metadata also contains the
    // optional execution graph and cannot establish the client's build boundary.
    let output = Command::new(env!("CARGO"))
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .args([
            "tree",
            "--locked",
            "--offline",
            "--edges",
            "normal",
            "--prefix",
            "none",
            "--format",
            "{p}\t{f}",
        ])
        .args(selection)
        .output()
        .expect("inspect the protocol's selected Cargo dependencies");
    assert!(
        output.status.success(),
        "cargo tree failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).expect("Cargo package names are UTF-8")
}

#[test]
fn default_protocol_build_does_not_compile_service_implementations() {
    let tree = dependency_tree(&["-p", "ash-app-server-protocol"]);
    for forbidden in [
        "ash-queue",
        "ash-call",
        "ash-collab",
        "ash-task-delivery",
        "ash-core",
        "ash-extension-api",
        "ash-tools",
        "ash-file-system",
        "arboard",
        "image",
        "rusqlite",
        "sqlx",
        "libsqlite3-sys",
    ] {
        assert!(
            !tree
                .lines()
                .any(|line| line.split_whitespace().next() == Some(forbidden)),
            "protocol compilation includes service dependency {forbidden}:\n{tree}"
        );
    }
    let (_, pdf_features) = tree
        .lines()
        .find(|line| line.split_whitespace().next() == Some("ash-pdf"))
        .and_then(|line| line.split_once('\t'))
        .expect("the protocol uses the shared PDF domain types");
    assert!(
        !pdf_features.split(',').any(|feature| feature == "runtime"),
        "standalone protocol compilation enables the PDF document service: {pdf_features}"
    );
}

#[test]
fn service_features_do_not_make_protocol_depend_on_queue_execution() {
    // The App Server enables task delivery's runtime feature. Cargo unifies
    // features, so a default-only tree would miss this execution dependency.
    let tree = dependency_tree(&["-p", "ash-app-server", "--invert", "ash-queue"]);
    assert!(
        tree.lines()
            .any(|line| line.split_whitespace().next() == Some("ash-app-server")),
        "expected the real server's queue execution graph: {tree}"
    );
    assert!(
        !tree
            .lines()
            .any(|line| line.split_whitespace().next() == Some("ash-app-server-protocol")),
        "service features pull queue execution into protocol compilation: {tree}"
    );
}

#[test]
fn shared_runtime_does_not_depend_on_the_product_diff_implementation() {
    let runtime = dependency_tree(&["-p", "ash-app-server-runtime"]);
    assert!(
        !runtime
            .lines()
            .any(|line| { line.split_whitespace().next() == Some("ash-app-server-diff") }),
        "a concrete adapter edit would invalidate the shared runtime: {runtime}"
    );
    let product = dependency_tree(&["-p", "ash-app-server"]);
    for required in ["ash-app-server-runtime", "ash-app-server-diff"] {
        assert!(
            product
                .lines()
                .any(|line| line.split_whitespace().next() == Some(required)),
            "the product must compose {required}: {product}"
        );
    }
}
