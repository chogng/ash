use super::*;
use serde_json::json;

fn output() -> Turn {
    serde_json::from_value(json!({"turnId":"turn", "status":"completed", "kind":"coding", "items":[
        {"type":"userContext", "itemId":"context", "turnId":"turn", "name":"ash.creation.docs", "content":"Write"},
        {"type":"agentMessage", "itemId":"final", "turnId":"turn", "phase":"final_answer", "text":"# Retained\n\nOriginal"}
    ]})).unwrap()
}

#[tokio::test]
async fn native_document_replay_keeps_user_edits_and_metadata_after_restart() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("state.sqlite");
    let catalog = Arc::new(SqliteArtifactCatalog::open(&path).await.unwrap());
    let directory = dunce::canonicalize(temp.path()).unwrap().join("documents");
    let documents = Documents::new(catalog.clone(), directory.clone());
    let session = SessionId::new("session").unwrap();
    let thread = ThreadId::new("thread").unwrap();
    assert!(
        documents
            .accept_completed_turn(&session, &thread, &output())
            .unwrap()
    );
    let before = catalog
        .list(ash_artifact_catalog::NATIVE_ARTIFACT_CLIENT, &[])
        .unwrap();
    let file = documents.file_path(&before[0].file.id).unwrap();
    assert_eq!(file.extension().unwrap(), "docx");
    assert_eq!(before[0].file.content_type, DOCX_CONTENT_TYPE);
    let xml = document_xml(&std::fs::read(&file).unwrap());
    assert!(xml.contains(r#"<w:pStyle w:val="Heading1"/>"#));
    assert!(xml.contains(">Original</w:t>"));
    let edited = word::encode("# User edit").unwrap();
    std::fs::write(&file, &edited).unwrap();
    drop(documents);
    let documents = Documents::new(catalog.clone(), directory);
    assert!(
        !documents
            .accept_completed_turn(&session, &thread, &output())
            .unwrap()
    );
    assert_eq!(std::fs::read(&file).unwrap(), edited);
    assert_eq!(
        catalog
            .list(ash_artifact_catalog::NATIVE_ARTIFACT_CLIENT, &[])
            .unwrap(),
        before
    );
    assert_eq!(
        documents.resource_id(&file),
        Some(before[0].file.id.as_str())
    );
    assert!(documents.file_system(&"b".repeat(64)).is_err());
    assert!(documents.file_path("../outside").is_none());
}

#[tokio::test]
async fn document_routes_exclude_other_native_artifact_kinds() {
    let temp = tempfile::tempdir().unwrap();
    let catalog = Arc::new(
        SqliteArtifactCatalog::open(&temp.path().join("state.sqlite"))
            .await
            .unwrap(),
    );
    let id = "a".repeat(64);
    catalog
        .register_native(&ArtifactRegistration {
            id: id.clone(),
            resource: "file:///chart.svg".into(),
            title: "Chart".into(),
            content_type: "image/svg+xml".into(),
            source: ArtifactSource {
                provider_id: "local-agent-host".into(),
                account_id: None,
                session_id: "session".into(),
                thread_id: "thread".into(),
                item_id: "item".into(),
                part_id: "svg".into(),
            },
        })
        .unwrap();
    let documents = Documents::new(catalog, temp.path().to_owned());
    assert!(documents.file_path(&id).is_none());
}

fn document_xml(bytes: &[u8]) -> String {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
    for part in [
        "[Content_Types].xml",
        "_rels/.rels",
        "word/styles.xml",
        "word/_rels/document.xml.rels",
    ] {
        assert!(archive.by_name(part).is_ok());
    }
    std::io::read_to_string(archive.by_name("word/document.xml").unwrap()).unwrap()
}

#[test]
fn reply_becomes_word_paragraphs_runs_lists_and_tables() {
    let file = word::encode("**中文 & text**\n\n3. first\n4. next\n\n|a|b|\n|--|--|\n|one|two|\n\n<script>\u{1}</script>").unwrap();
    let xml = document_xml(&file);
    assert!(xml.contains("<w:b/>"));
    assert!(xml.contains("中文 &amp; text"));
    assert!(xml.contains(">3. </w:t>"));
    assert!(xml.contains(">4. </w:t>"));
    assert_eq!(xml.matches("<w:tc>").count(), 4);
    assert!(xml.contains("&lt;script&gt;�&lt;/script&gt;"));
    assert_eq!(xml.matches("<w:p>").count(), xml.matches("</w:p>").count());
}

#[tokio::test]
async fn removal_requires_the_original_session_and_an_exclusive_native_publication() {
    let temp = tempfile::tempdir().unwrap();
    let catalog = Arc::new(
        SqliteArtifactCatalog::open(&temp.path().join("state.sqlite"))
            .await
            .unwrap(),
    );
    let directory = dunce::canonicalize(temp.path()).unwrap().join("documents");
    let documents = Documents::new(catalog.clone(), directory);
    let session = SessionId::new("owner").unwrap();
    for thread in ["exclusive", "shared"] {
        documents
            .accept_completed_turn(&session, &ThreadId::new(thread).unwrap(), &output())
            .unwrap();
    }
    for record in catalog
        .list(ash_artifact_catalog::NATIVE_ARTIFACT_CLIENT, &[])
        .unwrap()
    {
        let file = record.file;
        let path = documents.file_path(&file.id).unwrap();
        assert!(!documents.remove_document("other", &file.id).unwrap());
        assert!(path.exists());
        if file.source.thread_id == "shared" {
            catalog.register("ui", &file).unwrap();
            assert!(!documents.remove_document("owner", &file.id).unwrap());
            assert!(path.exists());
        } else {
            assert!(documents.remove_document("owner", &file.id).unwrap());
            assert!(!path.exists());
            assert!(catalog.native_resource(&file.id).unwrap().is_none());
            assert!(!documents.remove_document("owner", &file.id).unwrap());
        }
    }
    assert!(documents.remove_document("owner", "../outside").is_err());
}
