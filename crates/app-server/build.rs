use ash_tool_catalog::Source;

fn main() {
    println!("cargo:rustc-check-cfg=cfg(ash_chatgpt_web)");
    println!("cargo:rerun-if-changed=../chatgpt/src");
    if std::env::var_os("ASH_BAZEL_CHATGPT_WEB_SOURCE").map_or_else(
        || std::path::Path::new("../chatgpt/src/web/mod.rs").is_file(),
        |source| std::path::Path::new(&source).ends_with("src/web/mod.rs"),
    ) {
        println!("cargo:rustc-cfg=ash_chatgpt_web");
    }
    ash_tool_catalog::write_descriptions(
        "tool_descriptions.rs",
        &[
            Source {
                path: "tools/browser/tools.yaml",
                tool_set: Some("core.browser"),
                bindings: &[
                    ("canvas_list", "list_schema"),
                    ("canvas_open", "canvas_open_schema"),
                    ("browser_cdp", "cdp_schema"),
                    ("browser_cdp_events", "target_schema"),
                    ("browser_cdp_close", "target_schema"),
                    ("browser_list_pages", "list_schema"),
                    ("browser_hover", "element_schema"),
                    ("browser_drag", "drag_schema"),
                    ("browser_handle_dialog", "dialog_schema"),
                    ("browser_run_playwright", "script_schema"),
                    ("browser_open", "open_schema"),
                    ("browser_observe", "observe_schema"),
                    ("browser_navigate", "navigate_schema"),
                    ("browser_request_user_control", "target_schema"),
                    ("browser_download", "element_schema"),
                    ("browser_click", "element_schema"),
                    ("browser_type", "type_schema"),
                    ("browser_scroll", "scroll_schema"),
                    ("browser_back", "target_schema"),
                    ("browser_reload", "target_schema"),
                    ("browser_screenshot", "target_schema"),
                    ("browser_close", "target_schema"),
                ],
            },
            Source {
                path: "tools/discovery/tools.yaml",
                tool_set: None,
                bindings: &[
                    ("tool_search", "tool_search"),
                    ("search_tools", "search_tools"),
                    ("call_mcp_tool", "call_mcp_tool"),
                ],
            },
            Source {
                path: "tools/environments/tools.yaml",
                tool_set: None,
                bindings: &[("environment", "environment")],
            },
            Source {
                path: "tools/files/tools.yaml",
                tool_set: None,
                bindings: &[
                    ("read_file", "read_file"),
                    ("write_file", "write_file"),
                    ("edit", "edit"),
                ],
            },
            Source {
                path: "../../extensions/github/agent/tools.yaml",
                tool_set: None,
                bindings: &[
                    ("github_pr_read", "github_pr_read"),
                    ("github_pr_checks", "github_pr_checks"),
                    ("github_pr_check_details", "github_pr_check_details"),
                    ("github_repository_read", "github_repository_read"),
                    ("github_issue_list", "github_issue_list"),
                    ("github_issue_read", "github_issue_read"),
                    ("github_issue_comments", "github_issue_comments"),
                    ("github_issue_labels", "github_issue_labels"),
                    ("github_issue_assignees", "github_issue_assignees"),
                    ("github_issue_create", "github_issue_create"),
                    ("github_issue_update", "github_issue_update"),
                    ("github_issue_comment", "github_issue_comment"),
                    ("github_pr_list", "github_pr_list"),
                    ("github_pr_files", "github_pr_files"),
                    ("github_pr_reviews", "github_pr_reviews"),
                    ("github_pr_create", "github_pr_create"),
                ],
            },
            Source {
                path: "tools/instructions/tools.yaml",
                tool_set: None,
                bindings: &[("read_instruction", "read_instruction")],
            },
            Source {
                path: "tools/pdf/tools.yaml",
                tool_set: None,
                bindings: &[("pdf_read", "pdf_read"), ("pdf_annotate", "pdf_annotate")],
            },
            Source {
                path: "tools/permissions/tools.yaml",
                tool_set: None,
                bindings: &[("request_permissions", "request_permissions")],
            },
            Source {
                path: "tools/planning/tools.yaml",
                tool_set: None,
                bindings: &[("update_plan", "update_plan")],
            },
            Source {
                path: "tools/process/tools.yaml",
                tool_set: None,
                bindings: &[("shell-session", "shell_session")],
            },
            Source {
                path: "tools/remote_tasks/tools.yaml",
                tool_set: None,
                bindings: &[
                    ("remote_task_targets", "remote_task_targets"),
                    ("remote_task_list", "remote_task_list"),
                    ("remote_task_send", "remote_task_send"),
                    ("remote_task_read", "remote_task_read"),
                ],
            },
            Source {
                path: "tools/retrieval/tools.yaml",
                tool_set: None,
                bindings: &[("search_code", "search_code")],
            },
            Source {
                path: "tools/search/tools.yaml",
                tool_set: None,
                bindings: &[
                    ("grep", "grep"),
                    ("glob", "glob"),
                    ("find_symbol_references", "find_symbol_references"),
                    ("rename_symbol", "rename_symbol"),
                ],
            },
        ],
    );
    ash_tool_catalog::write_descriptions(
        "computer_use_tool_descriptions.rs",
        &[Source {
            path: "tools/computer_use/tools.yaml",
            tool_set: Some("core.computer-use"),
            bindings: &[
                ("computer_use_select_window", "computer_use_select_window"),
                ("computer_use_observe", "computer_use_observe"),
                ("computer_use_act", "computer_use_act"),
                ("computer_use_release", "computer_use_release"),
            ],
        }],
    );
}
