use ash_app_server_protocol::protocol::initialize::ProtocolVersion;
use ash_app_server_protocol::schema_hash;

#[test]
fn compiled_protocol_matches_generated_metadata_and_client() {
    let metadata: serde_json::Value =
        serde_json::from_str(include_str!("../../../.build/protocol/metadata.json")).unwrap();
    let version = ProtocolVersion::current();
    assert_eq!(
        metadata,
        serde_json::json!({
            "major": version.major,
            "schemaHash": schema_hash(),
        })
    );
    let typescript = include_str!("../../../.build/protocol/typescript/protocol.ts");
    let expected = format!(
        "export const APP_SERVER_SCHEMA_HASH = {:?} as const;",
        schema_hash()
    );
    assert!(typescript.lines().any(|line| line == expected));
}

#[cfg(feature = "export")]
#[test]
fn prepared_contract_matches_the_rust_generators() {
    use ash_app_server_protocol::json_schema;
    use ash_app_server_protocol::protocol_metadata;
    use ash_app_server_protocol::typescript_files;
    use sha2::Digest;
    use sha2::Sha256;
    use std::collections::BTreeMap;
    use std::path::Path;

    let build = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.build");
    let directory = build.join("protocol");
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(build.join("protocol-sources.json")).unwrap())
            .unwrap();
    let mut declared: BTreeMap<String, String> =
        serde_json::from_value(manifest["artifacts"].clone()).unwrap();

    let typescript = typescript_files().into_iter().map(|(path, contents)| {
        (
            format!("typescript/{}", path.display()).replace('\\', "/"),
            contents,
        )
    });
    let expected = [
        ("json/schema.json".to_owned(), json_schema()),
        ("metadata.json".to_owned(), protocol_metadata()),
    ];
    for (name, expected) in expected.into_iter().chain(typescript) {
        let actual = std::fs::read_to_string(directory.join(&name)).unwrap();
        assert_eq!(
            actual.replace("\r\n", "\n"),
            expected.replace("\r\n", "\n"),
            "{name}"
        );
        assert_eq!(
            declared.remove(&name),
            Some(format!("{:x}", Sha256::digest(actual.as_bytes()))),
            "{name}"
        );
    }
    assert!(
        declared.is_empty(),
        "unexpected protocol artifacts: {declared:?}"
    );
}
