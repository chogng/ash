use super::*;
use ash_protocol::{ModelRequest, ModelResponse, ResponseItem, StopReason, ToolChoice};
use serde_json::json;

#[derive(Default)]
struct LearningModel {
    reviews: Mutex<Vec<Value>>,
}

impl LearningModel {
    fn respond(&self, request: &ModelRequest) -> String {
        let instructions = request.instructions.as_deref().unwrap_or_default();
        if !matches!(
            instructions,
            ORGANIZE_INSTRUCTIONS | TRIAL_INSTRUCTIONS | GRADING_INSTRUCTIONS
        ) {
            return "Changes and their impact.".into();
        }
        assert_eq!(request.tool_choice, ToolChoice::None);
        assert!(request.tools.is_empty());
        let input = request
            .input
            .iter()
            .find_map(|input| {
                let ash_protocol::InputItem::Message(message) = input else {
                    return None;
                };
                message.content.iter().find_map(|c| {
                    if let ash_protocol::ContentPart::Text(text) = c {
                        serde_json::from_str::<Value>(text).ok()
                    } else {
                        None
                    }
                })
            })
            .unwrap();
        if instructions == TRIAL_INSTRUCTIONS {
            assert!(input.get("tasks").is_none());
            assert!(input.get("criterion").is_none());
            let trained = !input["method"].is_null();
            return json!(input["requests"].as_array().unwrap().iter().map(|request| {
                json!({"trigger":trained && request != "Write a poem","answer":if trained {"checked"}else{"partial"}})
            }).collect::<Vec<_>>()).to_string();
        }
        if instructions == GRADING_INSTRUCTIONS {
            return json!(
                input
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|task| {
                        assert!(task.get("method").is_none());
                        let passed = task["answers"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|a| a == "checked")
                            .collect::<Vec<_>>();
                        json!({"passed":passed,"reason":"A complete check was included."})
                    })
                    .collect::<Vec<_>>()
            )
            .to_string();
        }
        self.reviews.lock().unwrap().push(input.clone());
        let ids = input["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|task| &task["id"])
            .collect::<Vec<_>>();
        if input["enabled"]["skills"] == true {
            return json!({"skills":[{
                "title":"release-checks","description":"Review release announcements only.",
                "tasks":ids, "body":"Identify changes and omissions, then check dates.",
                "reason":"Two approved reviews followed the same steps.",
                "cases":[
                    {"request":"Check launch notes","should_trigger":true,"criterion":"Check dates"},
                    {"request":"Write a poem","should_trigger":false,"criterion":"Skip the method"},
                    {"request":"Review this release","should_trigger":true,"criterion":"Find omissions"}
                ]
            }]}).to_string();
        }
        if input["enabled"]["memories"] == true {
            return json!({"memories":[{
                "task":ids[0], "title":"Release formatting", "body":"Use Markdown for release notes.",
                "quote":"Always use Markdown for release notes"
            }]}).to_string();
        }
        json!({"pages":[{
            "tasks":ids,"title":"Release checklist","collection":"Guides",
            "body":"Document changes and their impact.",
            "reason":"The project uses a release checklist.","confirmed":true
        }]})
        .to_string()
    }
}

impl core_api::ModelService for LearningModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            Ok(ModelResponse {
                output: vec![ResponseItem::Text(self.respond(request))],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

struct EmptySkillConfig;

impl ash_skills_extension::SkillConfigSnapshotProvider for EmptySkillConfig {
    fn snapshot(&self) -> Result<ash_config::SkillsConfig, String> {
        Ok(ash_config::SkillsConfig::default())
    }
}

struct Profile {
    server: AppServer,
    host: ConnectionState,
    model: Arc<LearningModel>,
    session: SessionId,
    thread: ThreadId,
    sequence: u64,
    _root: tempfile::TempDir,
}

fn space() -> Value {
    json!({"mode":"code","project":null})
}

fn query() -> Value {
    json!({"space":space(),"query":"","page":null,"revision":null,"offset":0})
}

impl Profile {
    async fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let store = Arc::new(
            LearningStore::open(&root.path().join("learning.sqlite"))
                .await
                .unwrap(),
        );
        let config =
            Arc::new(ash_config::ConfigStore::open(root.path().join("config.sqlite")).unwrap());
        config
            .apply(ash_config::ConfigCommandRequest {
                command_id: ash_protocol::CommandId::new("enable-memories").unwrap(),
                expected_revision: config.read_snapshot().unwrap().revision,
                command: ash_config::UserConfigCommand::UpdatePreferences(
                    ash_config::PreferencesUpdate {
                        features: ash_protocol::Patch::Value(
                            [(features::Feature::Memories, true)].into_iter().collect(),
                        ),
                        ..Default::default()
                    },
                ),
            })
            .unwrap();
        let model = Arc::new(LearningModel::default());
        let server = AppServer::new(
            Arc::new(ThreadController::with_store(Arc::new(
                ash_core::InMemoryThreadStore::default(),
            ))),
            model.clone(),
            ash_app_server_diff::compute,
        )
        .await
        .unwrap()
        .with_ephemeral_environment_state()
        .with_config_store(config)
        .with_skill_runtime(
            ash_skills_extension::BuiltInSkillSource::Omitted,
            Arc::new(EmptySkillConfig),
            None,
        )
        .unwrap()
        .with_local_projects(&root.path().join("state.sqlite"))
        .await
        .unwrap()
        .with_local_memories(&root.path().join("memories.sqlite"))
        .await
        .unwrap()
        .with_learning(Some(store), true)
        .unwrap();
        let host = server.product_host_connection();
        let mut profile = Self {
            host,
            server,
            model,
            session: SessionId::new("pending").unwrap(),
            thread: ThreadId::new("pending").unwrap(),
            sequence: 0,
            _root: root,
        };
        profile
            .call(
                "initialize",
                json!({"clientInfo":{"name":"test","version":"1"}}),
            )
            .await;
        let created=profile.call("session/create",json!({
            "commandId":"learning-session","access":"workspace","title":"Learning session","executionTarget":null
        })).await;
        profile.session = serde_json::from_value(created["session"]["sessionId"].clone()).unwrap();
        let root=profile.call("session/request",json!({
            "commandId":"learning-thread","sessionId":profile.session,"request":{"type":"createThread","title":"root"}
        })).await;
        profile.thread = serde_json::from_value(root["value"]["threadId"].clone()).unwrap();
        profile
    }

    async fn call(&mut self, method: &str, params: Value) -> Value {
        self.sequence += 1;
        let reply = crate::tests::call(
            &self.server,
            &mut self.host,
            json!({"jsonrpc":"2.0","id":self.sequence,"method":method,"params":params}),
        )
        .await;
        assert!(reply.get("result").is_some(), "{reply}");
        reply["result"].clone()
    }

    async fn write(&mut self, revision: u32, action: Value) -> Value {
        self.call(
            "learning/write",
            json!({
                "commandId":format!("write-{}",self.sequence),
                "space":space(),"expectedRevision":revision,"action":action
            }),
        )
        .await
    }

    async fn configure(&mut self, revision: u32, organize: bool, memory: bool, skills: bool) {
        self.write(
            revision,
            json!({"type":"configure","policy":{
                "organize":organize,"recall":true,"maintainMemory":memory,
                "suggestSkills":skills,"idleMinutes":30,"dailyCalls":12
            }}),
        )
        .await;
    }

    async fn memory_permissions(&mut self, revision: u32, write: bool) {
        self.call("memory/policy/update",json!({
            "commandId":format!("permission-{revision}"),"expectedRevision":revision,"scope":{"type":"profile"},
            "automaticRead":"firstInvocation","modelWrite":if write {"enabled"}else{"disabled"}
        })).await;
        assert_eq!(
            self.call("learning/read", query()).await["memoryReady"],
            write
        );
    }

    async fn sees_release_skill(&self) -> bool {
        self.server
            .skills
            .as_ref()
            .unwrap()
            .list_context_for_session(&self.session)
            .await
            .unwrap()
            .entries
            .iter()
            .any(|e| e.catalog_entry.id().name.as_str() == "release-checks")
    }

    async fn task(&mut self, user: &str) -> Value {
        let before = self.call("learning/read", query()).await["metrics"]["completed"]
            .as_u64()
            .unwrap();
        let sequence = self
            .server
            .threads()
            .read_thread(&self.thread)
            .await
            .unwrap()
            .sequence;
        self.call("session/request",json!({
            "commandId":format!("turn-{}",self.sequence),"sessionId":self.session,
            "request":{"type":"startTurn","threadId":self.thread,"expectedSequence":sequence,
            "model":{"provider":"test","model":"learning"},"input":[{"type":"text","text":user}]}
        })).await;
        for _ in 0..150 {
            let snapshot = self
                .server
                .threads()
                .read_thread(&self.thread)
                .await
                .unwrap();
            if let Some(turn) = snapshot.turns.last()
                && turn.status == TurnStatus::Completed
                && snapshot.sequence > sequence
                && let Some((item, _)) = final_answer(&snapshot, &turn.turn_id)
            {
                let view = self.call("learning/read", query()).await;
                if view["metrics"]["completed"] == before + 1 {
                    self.call("learning/feedback",json!({
                        "commandId":format!("vote-{}",self.sequence),"session":self.session,"thread":self.thread,
                        "turn":turn.turn_id,"item":item,"vote":"up"
                    })).await;
                    return view;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        panic!("Turn was not recorded");
    }

    async fn organize(&mut self, revision: u32) -> Value {
        let before = self.call("learning/read", query()).await["activity"]
            .as_array()
            .unwrap()
            .len();
        self.write(revision, json!({"type":"organize"})).await;
        for _ in 0..150 {
            let latest = self.call("learning/read", query()).await;
            if latest["activity"]
                .as_array()
                .is_some_and(|a| a.len() > before)
            {
                return latest;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        panic!("Learning did not complete");
    }
}

#[test]
fn learning_credits_instruction_reads_but_never_unrelated_tool_output() {
    let body=json!({"target":"instructions","source":"user:skill-source:example","name":"examples","skill_content_digest":"sha256:test"}).to_string();
    assert!(read_references("shell", &body).is_empty());
    assert!(read_references("skills-read", &body.replace("instructions", "resource")).is_empty());
    let refs = read_references("skills-read", &body);
    assert_eq!(refs[0].reference, "user:skill-source:example:examples");
    assert_eq!(refs[0].revision, "sha256:test");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn learning_rpc_is_private_and_a_real_turn_records_budgeted_knowledge() {
    let mut profile = Profile::new().await;
    let server = &profile.server;
    let mut client = server.connection();
    crate::tests::call(server,&mut client,
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"test","version":"1"}}})
    ).await;
    let denied = crate::tests::call(
        server,
        &mut client,
        json!({"jsonrpc":"2.0","id":2,"method":"learning/read","params":query()}),
    )
    .await;
    assert_eq!(denied["error"]["code"], -32073, "{denied}");
    let mut chat = query();
    chat["space"]["mode"] = json!("chat");
    assert!(
        server
            .learning_read(&server.product_host_connection(), &chat)
            .await
            .is_err()
    );
    let gateway = server.agents_gateway_connection();
    assert!(server.learning_read(&gateway, &chat).await.unwrap()["memoryReady"].is_null());

    let initial = profile.call("learning/read", query()).await;
    assert_eq!(initial["policy"]["organize"], false);
    assert_eq!(initial["memoryReady"], false);
    profile.configure(0, true, false, false).await;
    profile.write(0,json!({
        "type":"save","id":null,"title":"Release notes","collection":"Guides","body":"Check all changes.","links":[]
    })).await;
    let before = profile.task("Review release notes.").await;
    assert_eq!(before["metrics"]["exposures"], 1);
    assert_eq!(before["metrics"]["unknown"], 1);
    let latest = profile.organize(1).await;
    assert_eq!(latest["activity"][0]["outcome"], "completed", "{latest}");
    assert_eq!(latest["queued"], 0);
    assert_eq!(latest["callsToday"], 1);
    assert_eq!(latest["metrics"]["up"], 1);
    assert_eq!(latest["metrics"]["helpful"], 0);
    assert_eq!(latest["total"], 2);
    let entry = latest["pages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["title"] == "Release checklist")
        .unwrap();
    assert_eq!(entry["status"], "current");
    let reviews = profile.model.reviews.lock().unwrap();
    assert_eq!(reviews.len(), 1);
    assert_eq!(reviews[0]["tasks"][0]["user"], "Review release notes.");
    assert_eq!(reviews[0]["tasks"][0]["vote"], 1);
    assert_eq!(reviews[0]["tasks"][0]["references"][0]["loaded"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn learning_memory_uses_live_permissions_and_the_existing_memory_store() {
    let mut profile = Profile::new().await;
    profile.memory_permissions(0, true).await;
    profile.configure(0, false, true, false).await;
    profile.task("Always use Markdown for release notes.").await;
    profile.memory_permissions(1, false).await;
    let paused = profile.organize(1).await;
    assert_eq!(paused["activity"][0]["outcome"], "unavailable", "{paused}");
    assert_eq!(paused["callsToday"], 0);
    assert!(profile.model.reviews.lock().unwrap().is_empty());
    profile.memory_permissions(2, true).await;
    let result = profile.organize(1).await;
    assert_eq!(result["activity"][0]["memories"], 1, "{result}");
    assert_eq!(result["total"], 0);
    let memories = profile
        .server
        .memories
        .as_ref()
        .unwrap()
        .list(memories::ListMemoriesRequest {
            scope: memories::MemoryScope::Profile,
            limit: 10,
            cursor: None,
        })
        .await
        .unwrap();
    assert_eq!(memories.memories.len(), 1);
    assert_eq!(memories.memories[0].title, "Release formatting");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn learning_skill_trials_are_isolated_and_session_discovery_follows_approval() {
    let mut profile = Profile::new().await;
    profile.configure(0, false, false, true).await;
    profile.task("Review the release announcement.").await;
    profile.task("Check the second launch draft.").await;
    let result = profile.organize(1).await;
    assert_eq!(result["activity"][0]["skills"], 1, "{result}");
    assert_eq!(result["callsToday"], 4);
    let id = &result["pages"][0]["id"];
    assert_eq!(result["pages"][0]["status"], "suggested");
    assert!(!profile.sees_release_skill().await);
    profile
        .write(1, json!({"type":"accept","id":id,"pending":false}))
        .await;
    assert!(profile.sees_release_skill().await);
    profile.write(2, json!({"type":"archive","id":id})).await;
    assert!(!profile.sees_release_skill().await);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn learning_respects_idle_time_and_activity_in_other_directory_hosts() {
    let mut profile = Profile::new().await;
    profile.configure(0, true, false, false).await;
    profile.task("Review release notes.").await;
    let runtime = profile.server.learning.get().unwrap().clone();
    let other = profile.server.updates.fork_scope();
    assert!(Arc::ptr_eq(
        &runtime.observations,
        &other.learning_observations
    ));
    let now = now_ms();
    assert!(runtime.store.claim(now).await.unwrap().is_none());
    let mut job = runtime
        .store
        .claim(now + 31 * 60_000)
        .await
        .unwrap()
        .unwrap();
    assert!(!job.manual);
    let source = ash_async_utils::CancellationSource::new();
    let focus = |state| {
        other
            .recap_presence
            .set(Weak::new(), profile.thread.clone(), 1, "view".into(), state)
    };
    focus(Some(true));
    assert!(matches!(
        runtime.run(&mut job, &source.token()).await,
        Err(Interruption::Busy)
    ));
    assert!(profile.model.reviews.lock().unwrap().is_empty());
    focus(None);
    runtime.run(&mut job, &source.token()).await.unwrap();
    assert_eq!(profile.model.reviews.lock().unwrap().len(), 1);
}

#[test]
fn learning_accepts_only_finished_direct_validation_commands() {
    let command = |program: &str, args: Vec<&str>| {
        json!({"program":program, "arguments":args, "working_directory":"/checkout"}).to_string()
    };
    assert!(worker::check_command(&command(
        "/usr/bin/cargo",
        vec!["test", "-p", "app"]
    )));
    assert!(worker::check_command(&command(
        "python3",
        vec!["-m", "pytest"]
    )));
    assert!(worker::check_command(&command(
        "pnpm",
        vec!["run", "test:unit"]
    )));
    for invalid in [
        command("echo", vec!["cargo test"]),
        command("bash", vec!["-c", "cargo test"]),
        command("cargo", vec!["test", "--no-run"]),
        command("python3", vec!["test.py"]),
        command("pytest", vec!["--collect-only"]),
        command("npm", vec!["install", "test"]),
    ] {
        assert!(!worker::check_command(&invalid), "{invalid}");
    }
    let result = |details: Value| json!({"tool":"shell-command","result":details}).to_string();
    assert_eq!(worker::check_exit(&result(json!({"exit_code":0}))), Some(0));
    assert_eq!(worker::check_exit(&result(json!({"exit_code":1}))), Some(1));
    assert_eq!(
        worker::check_exit(&result(json!({"stdout":"exit_code: 0"}))),
        None
    );
    assert_eq!(
        worker::check_exit(&result(json!({"process_id":"pending"}))),
        None
    );
    assert_eq!(worker::check_exit("success"), None);
}
