//! Native registrations shared by the catalog compiler and runtime schema dispatcher.

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Domain {
    Application,
    Artifacts,
    Automations,
    ModelComparisons,
    Projects,
    Sessions,
    Tasks,
    Workbench,
}

impl Domain {
    pub(crate) const ALL: [Self; 8] = [
        Self::Application,
        Self::Artifacts,
        Self::Automations,
        Self::ModelComparisons,
        Self::Projects,
        Self::Sessions,
        Self::Tasks,
        Self::Workbench,
    ];

    pub(crate) const fn name(self) -> &'static str {
        match self {
            Self::Application => "application",
            Self::Artifacts => "artifacts",
            Self::Automations => "automations",
            Self::ModelComparisons => "model_comparisons",
            Self::Projects => "projects",
            Self::Sessions => "sessions",
            Self::Tasks => "tasks",
            Self::Workbench => "workbench",
        }
    }

    pub(crate) const fn tool_set(self) -> &'static str {
        match self {
            Self::Application => "app.application",
            Self::Artifacts => "app.artifacts",
            Self::Automations => "app.automations",
            Self::ModelComparisons | Self::Sessions => "app.sessions",
            Self::Projects => "app.projects",
            Self::Tasks => "core.execution",
            Self::Workbench => "app.workbench",
        }
    }
}

// One roster drives both build-time validation and the exhaustive Rust schema match.
macro_rules! declare_tools {
    ($($tool:ident => ($name:literal, $domain:ident, $schema:literal)),+ $(,)?) => {
        #[derive(Clone, Copy)]
        pub(crate) enum AppTool { $($tool),+ }

        impl AppTool {
            pub(crate) const ALL: &'static [Self] = &[$(Self::$tool),+];

            pub(crate) fn named(name: &str) -> Option<Self> {
                match name {
                    $($name => Some(Self::$tool),)+
                    _ => None,
                }
            }

            pub(crate) const fn binding(self) -> (&'static str, Domain, &'static str) {
                match self {
                    $(Self::$tool => ($name, Domain::$domain, $schema)),+
                }
            }
        }
    };
}

// Preserve model-visible tool order independently of the domain layout on disk.
declare_tools! {
    ReadAttemptComparison => ("read_attempt_comparison", ModelComparisons, "empty"),
    CompleteAttemptComparison => ("complete_attempt_comparison", ModelComparisons, "comparison_verdict"),
    GetComparisonModels => ("get_comparison_models", ModelComparisons, "comparison_workspace"),
    CreateModelComparison => ("create_model_comparison", ModelComparisons, "create_comparison"),
    ListModelComparisons => ("list_model_comparisons", ModelComparisons, "comparison_filters"),
    ReadModelComparison => ("read_model_comparison", ModelComparisons, "comparison_id"),
    CloudTest => ("cloud_test", Tasks, "cloud_test"),
    CloudTestResult => ("cloud_test_result", Tasks, "cloud_test_result"),
    TasksList => ("tasks_list", Tasks, "workspace_directory"),
    TasksRun => ("tasks_run", Tasks, "task_revision"),
    TasksStatus => ("tasks_status", Tasks, "task_run"),
    TasksOutput => ("tasks_output", Tasks, "task_output_page"),
    TasksCancel => ("tasks_cancel", Tasks, "task_run"),
    ListThreads => ("list_threads", Sessions, "thread_filters"),
    ReadThread => ("read_thread", Sessions, "session_thread"),
    CreateThread => ("create_thread", Sessions, "thread_title"),
    ForkThread => ("fork_thread", Sessions, "fork_thread"),
    SetThreadArchived => ("set_thread_archived", Sessions, "session_archive"),
    RecordPullRequestArtifact => ("record_pull_request_artifact", Sessions, "pull_request"),
    ProposeWorkflowTask => ("propose_workflow_task", Projects, "workflow_task"),
    StartBackgroundTask => ("start_background_task", Projects, "background_task"),
    ListProjects => ("list_projects", Projects, "empty"),
    OpenInAsh => ("open_in_ash", Workbench, "open_target"),
    AshExtensionCreate => ("ash_extension_create", Workbench, "extension_project"),
    AshExtensionCheck => ("ash_extension_check", Workbench, "extension_directory"),
    AshExtensionRun => ("ash_extension_run", Workbench, "extension_launch"),
    NavigateToAshPage => ("navigate_to_ash_page", Sessions, "session_thread"),
    ListSidebarSections => ("list_sidebar_sections", Sessions, "empty"),
    CreateSidebarSection => ("create_sidebar_section", Sessions, "section_name"),
    RenameSidebarSection => ("rename_sidebar_section", Sessions, "rename_section"),
    DeleteSidebarSection => ("delete_sidebar_section", Sessions, "section_id"),
    MoveThreadToSidebarSection => ("move_thread_to_sidebar_section", Sessions, "session_section"),
    ReorderSection => ("reorder_section", Sessions, "section_order"),
    CheckAppUpdate => ("check_app_update", Application, "empty"),
    FireConfetti => ("fire_confetti", Application, "empty"),
    AutomationList => ("automation_list", Automations, "empty"),
    AutomationView => ("automation_view", Automations, "automation_id"),
    AutomationRuns => ("automation_runs", Automations, "automation_id"),
    AutomationSave => ("automation_save", Automations, "automation_save"),
    AutomationDelete => ("automation_delete", Automations, "automation_revision"),
    AutomationRun => ("automation_run", Automations, "automation_id"),
    AutomationStop => ("automation_stop", Automations, "automation_run_id"),
    CreateArtifact => ("create_artifact", Artifacts, "artifact_create"),
    SearchArtifactAssets => ("search_artifact_assets", Artifacts, "artifact_assets"),
    ListDesignSystems => ("list_design_systems", Artifacts, "design_system_list"),
    DraftDesignSystem => ("draft_design_system", Artifacts, "design_system_draft"),
    ReadBoundArtifact => ("read_bound_artifact", Artifacts, "artifact_read"),
    EditBoundDocument => ("edit_bound_document", Artifacts, "document_edit"),
    ReadBoundData => ("read_bound_data", Artifacts, "data_read"),
    EditBoundData => ("edit_bound_data", Artifacts, "data_edit"),
    EditBoundSheet => ("edit_bound_sheet", Artifacts, "sheet_edit"),
    EditBoundCanvas => ("edit_bound_canvas", Artifacts, "canvas_edit"),
    ExportBoundCanvas => ("export_bound_canvas", Artifacts, "canvas_export"),
}
