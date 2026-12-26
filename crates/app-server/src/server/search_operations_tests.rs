use super::*;
use crate::AppServer;
use search::Match as ContentSearchMatch;
use search::MatchRange as ContentSearchMatchRange;
use tokio::sync::Semaphore;

#[test]
fn maps_protocol_query_to_content_search_query() {
    let query = search_query(ContentSearchStartParams {
        dir_id: None,
        session_directory: None,
        query: "needle".into(),
        pattern_kind: ContentSearchPatternKind::Regex,
        freshness: Some(ContentSearchFreshness::Indexed),
        case_sensitivity: ContentSearchProtocolCaseSensitivity::Insensitive,
        include_patterns: vec!["src/**".into()],
        exclude_patterns: vec!["**/*.test.rs".into()],
        max_results: 400,
    });

    assert_eq!(
        query,
        ContentSearchQuery {
            query: "needle".into(),
            pattern: ContentSearchPattern::Regex,
            case_sensitivity: ContentSearchCaseSensitivity::Insensitive,
            include_patterns: vec!["src/**".into()],
            exclude_patterns: vec!["**/*.test.rs".into()],
            max_results: 400,
            scope: Default::default(),
            mode: search::TextSearchMode::WaitForIndex,
        }
    );
}

#[test]
fn maps_content_search_page_to_protocol_result() {
    let result = search_page(
        "search-1".into(),
        ContentSearchPage {
            matches: vec![ContentSearchMatch {
                path: "src/lib.rs".into(),
                line_number: 7,
                content: "let 搜索 = \"needle\";".into(),
                ranges: vec![ContentSearchMatchRange { start: 14, end: 20 }],
            }],
            next_match: 1,
            completed: true,
            limit_hit: false,
            error: None,
            freshness: Some(search::Freshness::Current),
            index_stats: None,
        },
    );

    assert_eq!(result.search_id, "search-1");
    assert_eq!(result.matches.len(), 1);
    assert_eq!(
        result.matches[0].path,
        std::path::PathBuf::from("src/lib.rs")
    );
    assert_eq!(
        result.matches[0].ranges,
        [ContentSearchProtocolMatchRange { start: 10, end: 16 }]
    );
    assert_eq!(result.next_match, 1);
    assert!(result.completed);
    assert!(!result.limit_hit);
    assert_eq!(result.error, None);
    assert_eq!(result.freshness, Some(ContentSearchFreshness::Current));
    assert_eq!(result.index_stats, None);
}

#[test]
fn indexed_statistics_are_exposed_in_the_read_result() {
    let result = search_page(
        "search-1".into(),
        ContentSearchPage {
            matches: vec![],
            next_match: 0,
            completed: true,
            limit_hit: false,
            error: None,
            freshness: Some(search::Freshness::Indexed),
            index_stats: Some(search::IndexStats {
                query_plan: "AND(3 trigrams)".into(),
                raw_candidates: 7,
                candidates: 2,
                total_files: 50,
            }),
        },
    );
    let json = serde_json::to_value(result).unwrap();
    assert_eq!(
        json["indexStats"],
        serde_json::json!({
            "queryPlan": "AND(3 trigrams)", "rawCandidates": 7, "candidates": 2, "totalFiles": 50,
        })
    );
}

#[test]
fn omitted_freshness_preserves_current_disk_search() {
    let params = serde_json::from_value::<ContentSearchStartParams>(serde_json::json!({
        "query": "needle", "patternKind": "literal", "caseSensitivity": "sensitive",
        "includePatterns": [], "excludePatterns": [], "maxResults": 100
    }))
    .unwrap();
    assert_eq!(search_query(params).mode, search::TextSearchMode::Current);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn file_glob_rpc_uses_authorized_roots_ignore_rules_and_limits() {
    use ash_file_access::Dir;
    use ash_file_access::Grant;
    use ash_file_access::GrantSource;
    use ash_file_access::Permissions;
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir(root.path().join(".git")).unwrap();
    std::fs::create_dir(root.path().join("src")).unwrap();
    std::fs::write(root.path().join(".gitignore"), "ignored.txt\n").unwrap();
    for path in ["root.txt", "ignored.txt", "src/中文.txt", "src/file.rs"] {
        std::fs::write(root.path().join(path), "text").unwrap();
    }
    let grant = Grant::for_environment(
        Dir::open_local(root.path()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::SearchFiles, Permission::InspectRepository]),
    );
    let server = glob_server().await;
    server
        .activate_local_dirs(vec![("folder".into(), grant.clone())])
        .await
        .unwrap();
    let mut connection = server.connection();
    glob_call(
        &server,
        &mut connection,
        1,
        "initialize",
        serde_json::json!({
            "clientInfo":{"name":"glob-test","version":"1"}, "capabilities":{}
        }),
    )
    .await;
    let params = serde_json::json!({"operationId":"enumerate", "target":{"type":"workspace","dirId":"folder"}, "includePatterns":[], "excludePatterns":[], "maxResults":100});
    let response = glob_call(
        &server,
        &mut connection,
        2,
        "file/search/glob",
        params.clone(),
    )
    .await;
    let mut paths: Vec<String> =
        serde_json::from_value(response["result"]["paths"].clone()).unwrap();
    paths.sort();
    assert_eq!(paths, ["root.txt", "src/file.rs", "src/中文.txt"]);
    assert_eq!(response["result"]["totalMatches"], 3);
    let response = glob_call(
        &server,
        &mut connection,
        3,
        "file/search/glob",
        serde_json::json!({
            "operationId":"included", "target":{"type":"workspace","dirId":"folder"}, "includePatterns":["**/*.txt"], "excludePatterns":["src/**"], "maxResults":1
        }),
    ).await;
    assert_eq!(
        response["result"]["totalMatches"], 2,
        "positive globs use rg override semantics: {response}"
    );
    assert_eq!(response["result"]["paths"].as_array().unwrap().len(), 1);
    for (index, field, value) in [
        (
            4,
            "target",
            serde_json::json!({"type":"workspace", "dirId":"ungranted"}),
        ),
        (5, "maxResults", serde_json::json!(0)),
        (6, "includePatterns", serde_json::json!(["../*.txt"])),
        (7, "includePatterns", serde_json::json!(["/tmp/**"])),
    ] {
        let mut invalid = params.clone();
        invalid["operationId"] = serde_json::json!(format!("invalid-{index}"));
        invalid[field] = value;
        let response =
            glob_call(&server, &mut connection, index, "file/search/glob", invalid).await;
        assert_eq!(response["error"]["code"], -32602, "{response}");
    }
    server
        .activate_local_dirs(vec![
            ("folder".into(), grant.clone()),
            (
                "inspect-only".into(),
                Grant::for_environment(
                    Dir::open_local(root.path()).unwrap(),
                    GrantSource::HostConfiguration,
                    Permissions::new([Permission::InspectRepository]),
                ),
            ),
        ])
        .await
        .unwrap();
    let mut denied = params.clone();
    denied["operationId"] = serde_json::json!("no-search-permission");
    denied["target"] = serde_json::json!({"type":"workspace", "dirId":"inspect-only"});
    let response = glob_call(&server, &mut connection, 8, "file/search/glob", denied).await;
    assert_eq!(
        response["error"]["message"], "PermissionRequired",
        "{response}"
    );
    grant.revoke();
    let mut params = params;
    params["operationId"] = serde_json::json!("revoked");
    let response = glob_call(&server, &mut connection, 9, "file/search/glob", params).await;
    assert_eq!(
        response["error"]["message"], "PermissionRequired",
        "{response}"
    );
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn multi_root_search_tracks_backend_changes_for_text_and_paths() {
    use ash_file_access::Dir;
    use ash_file_access::Grant;
    use ash_file_access::GrantSource;
    use ash_file_access::Permissions;
    use std::sync::Arc;
    use std::time::Duration;
    use std::time::Instant;

    let profile = tempfile::tempdir().unwrap();
    let config = ash_config::ConfigStore::open_with_paths(
        profile.path().join("config.sqlite3"),
        profile.path().join("config.toml"),
    )
    .unwrap();
    let store = Arc::new(config);
    let server = glob_server().await.with_config_store(Arc::clone(&store));
    let runtime = server.environment_runtime_control().unwrap();
    let primary = tempfile::tempdir().unwrap();
    let secondary = tempfile::tempdir().unwrap();
    let added = tempfile::tempdir().unwrap();
    let grant = |id: &str, root: &tempfile::TempDir| {
        std::fs::write(root.path().join("marker.rs"), id).unwrap();
        (
            id.to_owned(),
            Grant::for_environment(
                Dir::open_local(root.path()).unwrap(),
                GrantSource::HostConfiguration,
                Permissions::new([Permission::ReadFiles, Permission::SearchFiles]),
            ),
        )
    };
    let primary = grant("primary", &primary);
    let secondary = grant("secondary", &secondary);
    let added = grant("added", &added);
    server
        .activate_local_dirs(vec![primary.clone(), secondary.clone()])
        .await
        .unwrap();
    let service = server.grep_index_context().unwrap().0;
    let mut connection = server.connection();
    let mut id = 0;
    let mut call = async |method: &str, params: Value| {
        id += 1;
        let response = glob_call(&server, &mut connection, id, method, params).await;
        assert!(response.get("error").is_none(), "{method}: {response}");
        response["result"].clone()
    };
    call(
        "initialize",
        serde_json::json!({"clientInfo":{"name":"multi-root-search","version":"1"},"capabilities":{}}),
    ).await;
    for (revision, backend, expected) in [
        (0, "tgrep", "indexed"),
        (1, "ripgrep", "current"),
        (2, "tgrep", "indexed"),
    ] {
        // Add a root, then remove the primary and promote a retained root.
        let dirs = match revision {
            0 => vec![&primary, &secondary],
            1 => vec![&primary, &secondary, &added],
            _ => vec![&secondary, &added],
        };
        if revision > 0 {
            server
                .activate_local_dirs(dirs.iter().copied().cloned().collect())
                .await
                .unwrap();
            assert!(Arc::ptr_eq(
                &service,
                &server.grep_index_context().unwrap().0
            ));
            let config = call(
                "config/update",
                serde_json::json!({
                    "commandId": format!("change-{revision}"), "expectedRevision": revision - 1, "grepBackend": backend,
                }),
            ).await;
            assert_eq!(config["revision"], revision);
            // This standalone fixture has no local profile watcher. Apply the committed
            // configuration through the same entry point used by the running host.
            runtime
                .reconcile_environment_config(&store.committed_snapshot().values)
                .await
                .unwrap();
        }
        for (dir, _) in dirs {
            let files = call(
                "file/search/fuzzy",
                serde_json::json!({
                    "operationId":format!("{revision}-{dir}"), "target":{"type":"workspace","dirId":dir},
                    "query":"marker", "maxResults":1
                }),
            ).await;
            assert_eq!(files["freshness"], expected, "{dir} {backend}: {files}");
            assert_eq!(files["matches"][0]["path"], "marker.rs");
            let job = call(
                "grep/search/start",
                serde_json::json!({
                    "dirId":dir, "query":dir, "patternKind":"literal", "caseSensitivity":"sensitive",
                    "includePatterns":[], "excludePatterns":[], "maxResults":1, "freshness":"indexed"
                }),
            ).await;
            let deadline = Instant::now() + Duration::from_secs(30);
            let page = loop {
                let page = call(
                    "grep/search/read",
                    serde_json::json!({
                        "dirId":dir, "searchId":job["searchId"], "afterMatch":0, "maxMatches":1
                    }),
                )
                .await;
                assert!(page["error"].is_null(), "{page}");
                if page["completed"] == true {
                    break page;
                }
                assert!(Instant::now() < deadline, "{dir} {backend}: {page}");
                std::thread::sleep(Duration::from_millis(5));
            };
            call(
                "grep/search/cancel",
                serde_json::json!({"dirId":dir,"searchId":job["searchId"]}),
            )
            .await;
            assert_eq!(page["matches"][0]["preview"], dir.as_str());
            assert_eq!(page["freshness"], expected, "{dir} {backend}: {page}");
        }
    }
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn file_fuzzy_rpc_ranks_indexed_binary_paths_and_respects_configuration_and_grants() {
    use ash_file_access::Dir;
    use ash_file_access::Grant;
    use ash_file_access::GrantSource;
    use ash_file_access::Permissions;
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir(root.path().join(".git")).unwrap();
    std::fs::write(root.path().join(".gitignore"), "ignored.png\n").unwrap();
    for name in ["a_l_p_h_a.png", "中文.png", "ignored.png"] {
        std::fs::write(root.path().join(name), [0, 255, 0]).unwrap();
    }
    for index in 0..1050 {
        std::fs::write(
            root.path().join(format!("a_l_p_h_a_{index:04}.png")),
            [0, 255, 0],
        )
        .unwrap();
    }
    // The strongest name sorts beyond the first engine page and must still win top-1.
    std::fs::create_dir(root.path().join("zz")).unwrap();
    std::fs::write(root.path().join("zz/ALPHA.png"), [0, 255, 0]).unwrap();
    let grant = Grant::for_environment(
        Dir::open_local(root.path()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::SearchFiles, Permission::InspectRepository]),
    );
    let server = glob_server().await;
    server
        .activate_local_dirs(vec![
            ("folder".into(), grant.clone()),
            (
                "inspect-only".into(),
                Grant::for_environment(
                    Dir::open_local(root.path()).unwrap(),
                    GrantSource::HostConfiguration,
                    Permissions::new([Permission::InspectRepository]),
                ),
            ),
        ])
        .await
        .unwrap();
    let mut connection = server.connection();
    glob_call(
        &server,
        &mut connection,
        1,
        "initialize",
        serde_json::json!({"clientInfo":{"name":"fuzzy-test","version":"1"}, "capabilities":{}}),
    )
    .await;
    let params = serde_json::json!({"operationId":"rank", "target":{"type":"workspace","dirId":"folder"}, "query":"alpha", "maxResults":1});
    let response = glob_call(
        &server,
        &mut connection,
        2,
        "file/search/fuzzy",
        params.clone(),
    )
    .await;
    assert_eq!(
        response["result"]["matches"][0]["path"], "zz/ALPHA.png",
        "{response}"
    );
    assert!(response["result"]["matches"][0]["score"].as_u64().unwrap() > 0);
    assert_eq!(response["result"]["totalMatches"], 1052);
    assert_eq!(response["result"]["freshness"], "indexed");
    let mut unicode = params.clone();
    unicode["operationId"] = serde_json::json!("unicode");
    unicode["query"] = serde_json::json!("中文");
    let response = glob_call(
        &server,
        &mut connection,
        3,
        "file/search/fuzzy",
        unicode.clone(),
    )
    .await;
    assert_eq!(
        response["result"]["matches"][0]["path"],
        serde_json::json!("中文.png"),
        "{response}"
    );
    server
        .environment_runtime
        .read()
        .unwrap()
        .workspace
        .search
        .as_ref()
        .unwrap()
        .configure(search::Backend::Ripgrep)
        .unwrap();
    unicode["operationId"] = serde_json::json!("disk");
    let response = glob_call(&server, &mut connection, 4, "file/search/fuzzy", unicode).await;
    assert_eq!(
        response["result"]["matches"][0]["path"], "中文.png",
        "{response}"
    );
    assert!(response["result"]["matches"][0]["score"].as_u64().unwrap() > 0);
    assert_eq!(response["result"]["totalMatches"], 1);
    assert_eq!(response["result"]["freshness"], "current");
    for (id, field, value, code) in [
        (5, "maxResults", serde_json::json!(0), -32602),
        (6, "query", serde_json::json!("x".repeat(1025)), -32602),
        (
            7,
            "target",
            serde_json::json!({"type":"workspace", "dirId":"missing"}),
            -32602,
        ),
        (
            8,
            "target",
            serde_json::json!({"type":"workspace", "dirId":"inspect-only"}),
            -32043,
        ),
    ] {
        let mut invalid = params.clone();
        invalid["operationId"] = serde_json::json!(format!("invalid-{id}"));
        invalid[field] = value;
        let response = glob_call(&server, &mut connection, id, "file/search/fuzzy", invalid).await;
        assert_eq!(response["error"]["code"], code, "{response}");
    }
    grant.revoke();
    let mut revoked = params;
    revoked["operationId"] = serde_json::json!("revoked");
    assert_eq!(
        glob_call(&server, &mut connection, 9, "file/search/fuzzy", revoked).await["error"]["message"],
        "PermissionRequired"
    );
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn file_glob_cancellation_is_connection_owned_and_keeps_a_terminal_reply() {
    use ash_file_access::Dir;
    use ash_file_access::Grant;
    use ash_file_access::GrantSource;
    use ash_file_access::Permissions;
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("file.txt"), "text").unwrap();
    let server = glob_server().await;
    server
        .activate_local_dirs(vec![(
            "folder".into(),
            Grant::for_environment(
                Dir::open_local(root.path()).unwrap(),
                GrantSource::HostConfiguration,
                Permissions::new([Permission::SearchFiles, Permission::InspectRepository]),
            ),
        )])
        .await
        .unwrap();
    let mut first = server.connection();
    let mut second = server.connection();
    for connection in [&mut first, &mut second] {
        glob_call(
            &server,
            connection,
            1,
            "initialize",
            serde_json::json!({
                "clientInfo":{"name":"glob-test","version":"1"}, "capabilities":{}
            }),
        )
        .await;
    }
    for (index, (method, cancel_method, query)) in [
        (
            "file/search/glob",
            "file/search/glob/cancel",
            serde_json::json!({"operationId":"pending-glob", "target":{"type":"workspace","dirId":"folder"}, "includePatterns":[], "excludePatterns":[], "maxResults":100}),
        ),
        (
            "file/search/fuzzy",
            "file/search/fuzzy/cancel",
            serde_json::json!({"operationId":"pending-fuzzy", "target":{"type":"workspace","dirId":"folder"}, "query":"file", "maxResults":100}),
        ),
    ].into_iter().enumerate() {
        let request_id = 2 + index as u64 * 3;
        let cancelled = glob_call(
            &server,
            &mut first,
            request_id,
            cancel_method,
            serde_json::json!({"operationId":query["operationId"]}),
        ).await;
        assert_eq!(cancelled["result"], serde_json::Value::Null);
        let other = glob_call(&server, &mut second, request_id, method, query.clone()).await;
        let paths = if method == "file/search/glob" {
            other["result"]["paths"].clone()
        } else {
            serde_json::json!([other["result"]["matches"][0]["path"]])
        };
        assert_eq!(paths, serde_json::json!(["file.txt"]), "{other}");
        let terminal = glob_call(&server, &mut first, request_id + 1, method, query).await;
        assert_eq!(
            terminal["error"]["message"], "RequestCancelled",
            "{terminal}"
        );
        let invalid = glob_call(
            &server,
            &mut first,
            request_id + 2,
            cancel_method,
            serde_json::json!({"operationId":""}),
        ).await;
        assert_eq!(invalid["error"]["code"], -32602);
    }
    server.close_connection(first).await;
    server.close_connection(second).await;
}

async fn glob_server() -> AppServer {
    use crate::local::ProviderModelService;
    use crate::server::DirGrantPolicy;
    use ash_core::InMemoryThreadStore;
    use ash_core::ThreadController;
    use ash_file_access::GrantSource;
    use ash_model_provider::EchoModel;
    use std::sync::Arc;
    AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_ephemeral_environment_state()
    .with_local_environment_host(
        None,
        DirGrantPolicy::HostSelectedDirs(GrantSource::HostConfiguration),
    )
    .await
    .unwrap()
}

async fn glob_call(
    server: &AppServer,
    connection: &mut ConnectionState,
    id: u64,
    method: &str,
    params: Value,
) -> Value {
    serde_json::from_str(
        &server
            .handle_json(
                connection,
                &serde_json::json!({
                    "jsonrpc":"2.0", "id":id, "method":method, "params":params
                })
                .to_string(),
            )
            .await,
    )
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn file_glob_session_target_requires_that_sessions_directory_authorization() {
    use ash_file_access::GrantSource;
    use ash_file_access::Permissions;
    let primary = tempfile::tempdir().unwrap();
    let extra = tempfile::tempdir().unwrap();
    let ungranted = tempfile::tempdir().unwrap();
    std::fs::write(extra.path().join("session.txt"), "text").unwrap();
    let server = glob_server().await;
    server
        .switch_local_dir_root_with_permissions(
            primary.path().to_path_buf(),
            GrantSource::HostConfiguration,
            Permissions::new([Permission::BrowseFiles]),
        )
        .await
        .unwrap();
    let session = server
        .start_thread(core_api::StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: ash_protocol::CommandId::new("glob-session").unwrap(),
            title: "Glob session".into(),
        })
        .await
        .unwrap();
    let (path, _, _) = server
        .add_session_dir(
            &session.session_id,
            extra.path().to_path_buf(),
            Permissions::new([Permission::SearchFiles]),
        )
        .await
        .unwrap();
    assert!(server.content_search_service_for(None).await.is_err());
    assert!(server.grep_index_context().is_err());
    let mut connection = server.connection();
    glob_call(
        &server,
        &mut connection,
        1,
        "initialize",
        serde_json::json!({
            "clientInfo":{"name":"glob-test","version":"1"}, "capabilities":{}
        }),
    )
    .await;
    let query = serde_json::json!({
        "operationId":"session-root", "target":{"type":"session", "sessionId":session.session_id, "path":path},
        "includePatterns":[], "excludePatterns":[], "maxResults":100
    });
    let response = glob_call(
        &server,
        &mut connection,
        2,
        "file/search/glob",
        query.clone(),
    )
    .await;
    assert_eq!(
        response["result"]["paths"],
        serde_json::json!(["session.txt"]),
        "{response}"
    );
    let mut fuzzy = query.clone();
    fuzzy["operationId"] = serde_json::json!("session-fuzzy");
    fuzzy["query"] = serde_json::json!("SESSION");
    fuzzy.as_object_mut().unwrap().remove("includePatterns");
    fuzzy.as_object_mut().unwrap().remove("excludePatterns");
    let response = glob_call(
        &server,
        &mut connection,
        5,
        "file/search/fuzzy",
        fuzzy.clone(),
    )
    .await;
    assert_eq!(
        response["result"]["matches"][0]["path"], "session.txt",
        "{response}"
    );
    let mut denied = query.clone();
    denied["operationId"] = serde_json::json!("ungranted-session-root");
    denied["target"]["path"] = serde_json::json!(ungranted.path());
    let response = glob_call(&server, &mut connection, 3, "file/search/glob", denied).await;
    assert_eq!(
        response["error"]["message"], "PermissionRequired",
        "{response}"
    );
    server
        .remove_session_dir(&session.session_id, &path)
        .await
        .unwrap();
    fuzzy["operationId"] = serde_json::json!("session-fuzzy-revoked");
    assert_eq!(
        glob_call(&server, &mut connection, 6, "file/search/fuzzy", fuzzy).await["error"]["message"],
        "PermissionRequired"
    );
    let mut revoked = query;
    revoked["operationId"] = serde_json::json!("revoked-session-root");
    let response = glob_call(&server, &mut connection, 4, "file/search/glob", revoked).await;
    assert_eq!(
        response["error"]["message"], "PermissionRequired",
        "{response}"
    );
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn file_search_filters_are_applied_on_the_authorized_backend_before_limits() {
    use ash_file_access::Dir;
    use ash_file_access::Grant;
    use ash_file_access::GrantSource;
    use ash_file_access::Permission;
    use ash_file_access::Permissions;
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir(root.path().join("src")).unwrap();
    for path in [
        "needle.rs",
        "src/needle_skip.rs",
        "src/long_needle.rs",
        "src/long_needle.md",
    ] {
        std::fs::write(root.path().join(path), "not searched").unwrap();
    }
    let grant = Grant::for_environment(
        Dir::open_local(root.path()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::SearchFiles]),
    );
    let server = glob_server().await;
    server
        .activate_local_dirs(vec![("folder".into(), grant)])
        .await
        .unwrap();
    let mut connection = server.connection();
    glob_call(
        &server,
        &mut connection,
        1,
        "initialize",
        serde_json::json!({"clientInfo":{"name":"filtered-search","version":"1"},"capabilities":{}}),
    ).await;
    let response = glob_call(
        &server,
        &mut connection,
        2,
        "file/search/fuzzy",
        serde_json::json!({
            "operationId":"filtered-fuzzy", "target":{"type":"workspace","dirId":"folder"}, "query":"needle", "includePatterns":["src/**"], "excludePatterns":["**/*skip*","**/*.md"], "maxResults":1
        }),
    ).await;
    assert_eq!(
        response["result"]["matches"][0]["path"], "src/long_needle.rs",
        "{response}"
    );
    assert_eq!(response["result"]["totalMatches"], 1, "{response}");
    assert_eq!(response["result"]["freshness"], "current");
    let response = glob_call(
        &server,
        &mut connection,
        3,
        "file/search/glob",
        serde_json::json!({
            "operationId":"filtered-glob", "target":{"type":"workspace","dirId":"folder"}, "includePatterns":["**/*.rs","**/*.md"], "excludePatterns":["**/*skip*","**/*.md"], "requiredPattern":"src/**", "maxResults":1
        }),
    ).await;
    assert_eq!(
        response["result"]["paths"],
        serde_json::json!(["src/long_needle.rs"]),
        "{response}"
    );
    assert_eq!(response["result"]["totalMatches"], 1, "{response}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn file_glob_snapshot_checks_query_cancellation_and_grant_on_each_read() {
    use ash_file_access::Dir;
    use ash_file_access::Grant;
    use ash_file_access::GrantSource;
    use ash_file_access::Permissions;
    let root = tempfile::tempdir().unwrap();
    let grant = || {
        Grant::for_environment(
            Dir::open_local(root.path()).unwrap(),
            GrantSource::HostConfiguration,
            Permissions::new([Permission::SearchFiles, Permission::InspectRepository]),
        )
    };
    let first = grant();
    let server = glob_server().await;
    server
        .activate_local_dirs(vec![("folder".into(), first.clone())])
        .await
        .unwrap();
    let processor = server.search_processor();
    let reads = GlobReads::default();
    let batch = reads.join();
    let lane = Arc::new(Semaphore::new(2));
    let slots = || ReadSlots::new(&lane);
    let token = ash_async_utils::CancellationSource::new();
    let mut params = serde_json::json!({"operationId":"scan","target":{"type":"workspace","dirId":"folder"},"includePatterns":[],"excludePatterns":[],"maxResults":1});
    std::fs::write(root.path().join("a"), "a").unwrap();
    {
        // Both calls have joined before the scan begins. Hold all search
        // permits until the follower is really waiting, without a sleep.
        let busy = lane.try_acquire().unwrap();
        let free = lane.try_acquire().unwrap();
        let producer = slots();
        let delivery = slots();
        let live = token.token();
        let mut first =
            std::pin::pin!(processor.file_glob(&params, &live, Some((&reads, &batch, &producer))));
        assert!(futures::poll!(&mut first).is_pending());
        let mut second = params.clone();
        second["operationId"] = "queued".into();
        let mut follower =
            std::pin::pin!(processor.file_glob(&second, &live, Some((&reads, &batch, &delivery))));
        assert!(futures::poll!(&mut follower).is_pending());
        drop(busy);
        let read = first.await.unwrap();
        assert_eq!(read["totalMatches"], 1);
        std::fs::write(root.path().join("b"), "b").unwrap();
        let late = reads.join();
        assert!(!Arc::ptr_eq(&late, &batch));
        assert!(futures::poll!(&mut follower).is_pending());
        drop(free);
        assert_eq!(follower.await.unwrap(), read);
    }
    assert_eq!(
        processor
            .file_glob(
                &params,
                &token.token(),
                Some((&reads, &reads.join(), &slots()))
            )
            .await
            .unwrap()["totalMatches"],
        2
    );
    params["maxResults"] = 2.into();
    assert_eq!(
        processor
            .file_glob(&params, &token.token(), Some((&reads, &batch, &slots())))
            .await
            .unwrap()["paths"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    params["maxResults"] = 1.into();
    let cancelled = ash_async_utils::CancellationSource::new();
    cancelled.cancel();
    assert_eq!(
        processor
            .file_glob(
                &params,
                &cancelled.token(),
                Some((&reads, &batch, &slots()))
            )
            .await
            .unwrap_err()
            .code,
        -32800
    );
    first.revoke();
    assert_eq!(
        processor
            .file_glob(&params, &token.token(), Some((&reads, &batch, &slots())))
            .await
            .unwrap_err()
            .code,
        -32043
    );
    server
        .activate_local_dirs(vec![("folder".into(), grant())])
        .await
        .unwrap();
    assert_eq!(
        processor
            .file_glob(&params, &token.token(), Some((&reads, &batch, &slots())))
            .await
            .unwrap()["totalMatches"],
        2
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn queued_glob_can_cancel_while_another_reader_owns_the_scan() {
    use ash_file_access::Dir;
    use ash_file_access::Grant;
    use ash_file_access::GrantSource;
    use ash_file_access::Permissions;

    let root = tempfile::tempdir().unwrap();
    let grant = Grant::for_environment(
        Dir::open_local(root.path()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::inspection(),
    );
    let server = glob_server().await;
    server
        .activate_local_dirs(vec![("folder".into(), grant.clone())])
        .await
        .unwrap();
    let processor = server.search_processor();
    let lane = Arc::new(Semaphore::new(2));
    let slots = || ReadSlots::new(&lane);
    let reads = GlobReads::default();
    let batch = reads.join();
    batch
        .set(PendingGlob {
            authorization: grant.authorize(Permission::SearchFiles).unwrap(),
            query: search::GlobQuery {
                scope: Default::default(),
                include_patterns: vec![],
                exclude_patterns: vec![],
                required_pattern: None,
                max_results: 1,
            },
            result: tokio::sync::OnceCell::new(),
        })
        .unwrap();
    let params = serde_json::json!({
        "operationId":"waiting", "target":{"type":"workspace","dirId":"folder"},
        "includePatterns":[], "excludePatterns":[], "maxResults":1
    });
    {
        let producer = slots();
        let cell = &batch.get().unwrap().result;
        let mut scan = std::pin::pin!(producer.snapshot(cell, async || {
            std::future::pending::<Result<FileGlobResult, ()>>().await
        }));
        assert!(futures::poll!(&mut scan).is_pending());
        let source = ash_async_utils::CancellationSource::new();
        let token = source.token();
        let waiting = slots();
        let mut follower =
            std::pin::pin!(processor.file_glob(&params, &token, Some((&reads, &batch, &waiting))));
        assert!(futures::poll!(&mut follower).is_pending());
        assert_eq!(lane.available_permits(), 1);
        // A different limit changes the query key and may proceed now.
        let mut other = params.clone();
        other["maxResults"] = 2.into();
        let alternate = slots();
        let mut call =
            std::pin::pin!(processor.file_glob(&other, &token, Some((&reads, &batch, &alternate))));
        assert!(matches!(
            futures::poll!(&mut call),
            std::task::Poll::Ready(Ok(_))
        ));
        source.cancel();
        assert_eq!(follower.await.unwrap_err().code, -32800);
    }
    let fresh = ash_async_utils::CancellationSource::new();
    let result = processor
        .file_glob(&params, &fresh.token(), Some((&reads, &batch, &slots())))
        .await
        .unwrap();
    assert_eq!(result["totalMatches"], 0);
}
