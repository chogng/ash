use crate::GitRuntime;
use crate::api::decode;
use crate::api::file_uri;
use crate::api::invalid;
use crate::model::Change;
use crate::model::Comparison;
use crate::model::FileContent;
use crate::model::IndexSelection;
use crate::model::Repository;
use crate::model::Status;
use crate::paths::RepoPath;
use base64::Engine;
use external_ext_sdk::CancellationToken;
use external_ext_sdk::ExtensionError;
use flate2::Compression;
use flate2::write::ZlibEncoder;
use serde_json::Value;
use serde_json::json;
use std::io::Write;

impl GitRuntime {
    pub(crate) fn show_workspace_changes(
        &self,
        repositories: &[Repository],
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        let mut items = Vec::new();
        for repository in repositories {
            let status = self.api.status(repository, Some(token))?;
            let input = self.multi_diff_for_status(repository, "uncommitted", &status, token)?;
            for mut item in input["items"].as_array().cloned().unwrap_or_default() {
                item["id"] = json!(format!(
                    "{}:{}",
                    repository.descriptor.id,
                    item["id"].as_str().unwrap_or_default()
                ));
                if repositories.len() > 1 {
                    item["label"] = json!(format!(
                        "{}: {}",
                        repository.descriptor.label,
                        item["label"].as_str().unwrap_or_default()
                    ));
                }
                items.push(item);
            }
            // Unmerged paths are excluded from the ordinary SCM multi-diff. Include their
            // current-side and working-file snapshots here so the total file count stays honest.
            let status = self.api.status(repository, Some(token))?;
            for change in status.changes.iter().filter(|change| change.conflicted) {
                let Some(file) = self.api.conflict_file(repository, &change.path, token)? else {
                    continue;
                };
                let resource = file_uri(&repository.root_uri, &change.path)?;
                let mut snapshot = url::Url::parse("git-conflict:/").expect("constant URI");
                snapshot.set_path(&change.path);
                snapshot
                    .query_pairs_mut()
                    .append_pair("repository", &repository.descriptor.id)
                    .append_pair("stream", &status.stream_instance_id)
                    .append_pair("revision", &status.revision.to_string());
                let mut current = snapshot.clone();
                current.query_pairs_mut().append_pair("side", "current");
                snapshot.query_pairs_mut().append_pair("side", "result");
                let original = content_input(&file.current, current.to_string(), &change.path);
                let modified = content_input(&file.result, snapshot.to_string(), &change.path);
                let label = if repositories.len() > 1 {
                    format!("{}: {}", repository.descriptor.label, change.path)
                } else {
                    change.path.to_string()
                };
                items.push(json!({"id":format!("{}:{}",repository.descriptor.id,change.path),"label":label,"original":original,"modified":modified,"binary":file.current.is_binary() || file.result.is_binary(),"goToFile":{"resource":resource,"label":change.path},"actions":[]}));
            }
        }
        let label = self.api.text("git.workspaceChanges", &[]);
        self.api.editor(
            json!({"method":"open","input":{
            "kind":"multiDiff","resource":"ash-scm-workspace:/changes","label":label,
            "readOnly":true,"items":items,"source":{"kind":"snapshot","label":label}
        },"options":{"pinned":true}}),
            Some(token),
        )
    }

    pub(crate) fn open_change(
        &self,
        repository: &Repository,
        payload: &Value,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        let resource = payload["resourceId"]
            .as_str()
            .ok_or_else(|| invalid("Missing Git resource"))?;
        let (group, path) = resource
            .split_once(':')
            .ok_or_else(|| invalid("Invalid Git resource"))?;
        // The selected SCM resource comes from the backend's published revision.
        // changeFile reads current contents; preview selection need not rescan
        // every file merely to recover the same resource identity.
        let status = repository
            .status
            .as_ref()
            .ok_or_else(|| invalid("Git status unavailable"))?;
        let change = status
            .changes
            .iter()
            .find(|change| change.path == path)
            .ok_or_else(|| invalid("Git change was removed"))?;
        let input = if change.conflicted && repository.configuration.boolean("mergeEditor", false) {
            json!({"kind":"merge","resource":format!("git-merge:/{}/{}",repository.descriptor.id,path),"resultResource":file_uri(&repository.root_uri,&change.path)?,"label":path,"repositoryId":repository.descriptor.id,"path":path})
        } else if change.conflicted
            || !repository.configuration.boolean("openDiffOnClick", true)
            || (group != "staged" && change.worktree_status == "untracked")
        {
            // A direct file open only needs its URI, even when Git cannot read a comparison.
            json!({"resource":file_uri(&repository.root_uri,&change.path)?,"label":path})
        } else {
            let comparison = if group == "staged" {
                Comparison::Staged
            } else {
                Comparison::Unstaged
            };
            if payload["sideBySide"] != true {
                let (original, modified, _) =
                    change_resources(repository, status, change, comparison)?;
                let mut modified_resources = vec![modified];
                if comparison == Comparison::Unstaged && change.worktree_status != "deleted" {
                    modified_resources.push(file_uri(&repository.root_uri, &change.path)?);
                }
                // The client already owns open snapshots and live working copies.
                // An exact revision match can be activated without reading either side.
                let comparisons = match payload.get("openComparisons") {
                    None => &[][..],
                    Some(Value::Array(values)) if values.len() <= 256 => values.as_slice(),
                    Some(_) => return Err(invalid("Invalid open comparisons")),
                };
                let mut is_open = false;
                for candidate in comparisons {
                    let original_resource = candidate["original"]
                        .as_str()
                        .ok_or_else(|| invalid("Invalid comparison original resource"))?;
                    let modified_resource = candidate["modified"]
                        .as_str()
                        .ok_or_else(|| invalid("Invalid comparison modified resource"))?;
                    is_open |= original_resource == original
                        && modified_resources
                            .iter()
                            .any(|resource| resource == modified_resource);
                }
                if is_open && self.api.editor(
                    json!({"method":"revealDiff","originalResource":original,"modifiedResources":modified_resources,"options":payload["options"]}),
                    Some(token),
                )? == true {
                    return Ok(Value::Null);
                }
            }
            let (original, mut modified) =
                self.change_inputs(repository, status, change, comparison, token)?;
            if comparison == Comparison::Unstaged
                && change.worktree_status != "deleted"
                && original["contentType"] != "application/octet-stream"
                && modified["contentType"] != "application/octet-stream"
            {
                // Workbench owns the live working copy, including unsaved edits and Save.
                modified =
                    json!({"resource":file_uri(&repository.root_uri,&change.path)?,"label":path});
            }
            let name = path.rsplit('/').next().unwrap_or(path);
            let title = self.api.text(
                match comparison {
                    Comparison::Staged => "git.diff.indexTitle",
                    Comparison::Unstaged => "git.diff.workingTreeTitle",
                },
                &[name],
            );
            diff_input(original, modified, &title)
        };
        self.api.editor(json!({"method":"open","input":input,"options":payload["options"],"sideBySide":payload["sideBySide"]==true}),Some(token))
    }
    fn change_inputs(
        &self,
        repository: &Repository,
        status: &Status,
        change: &Change,
        comparison: Comparison,
        token: &CancellationToken,
    ) -> Result<(Value, Value), ExtensionError> {
        let file = self
            .api
            .change_file(repository, &change.path, comparison, token)?;
        change_content_inputs(repository, status, change, comparison, &file)
    }
    pub(crate) fn multi_diff(
        &self,
        repository: &Repository,
        resource: &str,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        let scope = url::Url::parse(resource)
            .ok()
            .and_then(|uri| {
                uri.query_pairs()
                    .find(|(key, _)| key == "scope")
                    .map(|(_, value)| value.into_owned())
            })
            .unwrap_or_else(|| "uncommitted".into());
        self.multi_diff_input(repository, &scope, token)
    }
    fn multi_diff_input(
        &self,
        repository: &Repository,
        scope: &str,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        if !matches!(
            scope,
            "staged" | "unstaged" | "uncommitted" | "changes" | "untracked"
        ) {
            return Err(invalid("Invalid Git change scope"));
        }
        let status = self.api.status(repository, Some(token))?;
        let mut input = self.multi_diff_for_status(repository, scope, &status, token)?;
        // Live reviews can expand an individual pair on demand. Keep snapshots
        // and the single-file path in the standard editor input format.
        if let Some(items) = input["items"].as_array_mut()
            && items.len() > 1
        {
            for item in items {
                token.check_cancelled()?;
                compress_comparison(item);
            }
        }
        Ok(input)
    }

    fn multi_diff_for_status(
        &self,
        repository: &Repository,
        scope: &str,
        status: &Status,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        let changes = status.changes.iter().filter(|change| {
            !change.conflicted
                && (scope != "staged" || change.index_status != "unmodified")
                && (scope != "unstaged" || change.worktree_status != "unmodified")
                // Group actions follow the SCM grouping preference; the existing
                // unstaged command still compares all changes outside the index.
                && (scope != "changes"
                    || change.worktree_status != "unmodified"
                        && (change.worktree_status != "untracked"
                            || repository.configuration.text("untrackedChanges", "mixed") == "mixed"))
                && (scope != "untracked" || change.worktree_status == "untracked")
        }).collect::<Vec<_>>();
        let mut staged_inputs = vec![None; changes.len()];
        let mut unstaged_inputs = vec![None; changes.len()];
        for (comparison, inputs) in [
            (Comparison::Staged, &mut staged_inputs),
            (Comparison::Unstaged, &mut unstaged_inputs),
        ] {
            let selected = changes
                .iter()
                .enumerate()
                .filter_map(|(index, change)| {
                    let needed = match comparison {
                        Comparison::Staged => {
                            scope == "staged"
                                || scope == "uncommitted" && change.index_status != "unmodified"
                        }
                        Comparison::Unstaged => {
                            scope != "staged"
                                && (scope != "uncommitted"
                                    || change.worktree_status != "unmodified")
                        }
                    };
                    needed.then_some(index)
                })
                .collect::<Vec<_>>();
            // Bound response size and native read concurrency while avoiding a
            // synchronous extension/host round trip for every changed file.
            for indices in selected.chunks(16) {
                token.check_cancelled()?;
                let paths = indices
                    .iter()
                    .map(|&index| &changes[index].path)
                    .collect::<Vec<_>>();
                let files = self
                    .api
                    .change_files(repository, &paths, comparison, token)?;
                for (&index, file) in indices.iter().zip(files) {
                    inputs[index] = Some(change_content_inputs(
                        repository,
                        status,
                        changes[index],
                        comparison,
                        &file,
                    )?);
                }
            }
        }
        let mut items = Vec::with_capacity(changes.len());
        for (index, change) in changes.into_iter().enumerate() {
            let staged =
                matches!(scope, "staged" | "uncommitted") && change.index_status != "unmodified";
            let unstaged = change.worktree_status != "unmodified";
            let (mut original, modified) =
                if scope == "staged" || scope == "uncommitted" && !unstaged {
                    staged_inputs[index]
                        .take()
                        .expect("selected staged comparison")
                } else {
                    unstaged_inputs[index]
                        .take()
                        .expect("selected unstaged comparison")
                };
            if scope == "uncommitted" && staged && unstaged {
                original = staged_inputs[index]
                    .take()
                    .expect("selected HEAD comparison")
                    .0;
            }
            let key = if staged {
                "git.unstageChanges"
            } else {
                "git.stageChanges"
            };
            let label = self.api.text(key, &[]);
            items.push(json!({"binary":original["contentType"]=="application/octet-stream" || modified["contentType"]=="application/octet-stream","id":change.path,"label":change.path,"original":original,"modified":modified,"goToFile":{"resource":file_uri(&repository.root_uri,&change.path)?,"label":change.path},"actions":[{"id":if staged {"unstage"} else {"stage"},"label":label,"tooltip":label,"command":if staged {"git.unstageFile"} else {"git.stageFile"},"icon":if staged {"remove"} else {"add"},"arguments":[repository.descriptor.id,change.path,scope]}]}));
        }
        let label = self.api.text(
            match scope {
                "staged" => "git.stagedChanges",
                "unstaged" | "changes" => "git.changes",
                "untracked" => "git.untrackedChanges",
                _ => "git.uncommittedChanges",
            },
            &[],
        );
        let resource = format!(
            "ash-scm://ash.git/{}?scope={scope}",
            url::form_urlencoded::byte_serialize(repository.descriptor.id.as_bytes())
                .collect::<String>()
        );
        Ok(
            json!({"kind":"multiDiff","resource":resource,"label":label,"readOnly":true,"items":items,"source":{"kind":"external","providerId":"ash.git","repositoryId":repository.descriptor.id,"label":label,"branchName":status.head.name()}}),
        )
    }
    pub(crate) fn show_multi_diff(
        &self,
        repository: &Repository,
        scope: &str,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        self.api.editor(json!({"method":"open","input":self.multi_diff_input(repository,scope,token)?,"options":{"pinned":true}}),Some(token))
    }

    pub(crate) fn show_staged_commit_preview(
        &self,
        repository: &Repository,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        if repository.descriptor.parent_path.is_some() {
            return Err(invalid(
                &self.api.text("git.stagedPreviewRepositoryRoot", &[]),
            ));
        }
        let preview = self.api.staged_commit_preview(repository, token)?;
        if preview
            .status
            .changes
            .iter()
            .any(|change| change.conflicted)
        {
            return Err(invalid(&self.api.text("git.resolveConflicts", &[])));
        }
        if !preview
            .status
            .changes
            .iter()
            .any(|change| change.index_status != "unmodified")
        {
            self.api.information("git.stagedPreviewEmpty", token)?;
            return Ok(Value::Null);
        }
        let mut input = self.multi_diff_for_status(repository, "staged", &preview.status, token)?;
        if self.api.staged_commit_preview(repository, token)?.version != preview.version {
            return Err(invalid(&self.api.text("git.stagedPreviewChanged", &[])));
        }
        let label = self.api.text("git.previewStagedCommit", &[]);
        let action = self.api.text("git.menu.commitStaged", &[]);
        let resource = format!(
            "ash-scm://ash.git/{}?stagedPreview={}",
            repository.descriptor.id, preview.version
        );
        input["label"] = json!(label);
        input["resource"] = json!(resource);
        input["source"] = json!({"kind":"snapshot","label":label,"repositoryId":repository.descriptor.id,
            "actions":[{"id":"commitReviewedStaged","label":action,"tooltip":action,"command":"git.commitReviewedStaged","arguments":[repository.descriptor.id,preview.version]}]});
        for item in input["items"].as_array_mut().expect("multi-diff items") {
            item.as_object_mut()
                .expect("multi-diff item")
                .remove("actions");
            // The status revision can stay the same when the bytes of a staged file change.
            for side in ["original", "modified"] {
                let mut uri =
                    url::Url::parse(item[side]["resource"].as_str().expect("comparison URI"))
                        .expect("change content input uses an absolute URI");
                uri.set_scheme("git-staged-preview")
                    .expect("snapshot uses a non-file scheme");
                uri.query_pairs_mut()
                    .append_pair("stagedPreview", &preview.version);
                item[side]["resource"] = json!(uri.to_string());
            }
        }
        self.api.editor(
            json!({"method":"open","input":input,"options":{"pinned":true}}),
            Some(token),
        )
    }
    pub(crate) fn committed_diff(
        &self,
        repository: &Repository,
        id: &str,
        parent: Option<&str>,
        changes: &Value,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        let mut items = Vec::new();
        for change in changes.as_array().into_iter().flatten() {
            let path = change["path"]
                .as_str()
                .ok_or_else(|| invalid("Invalid history path"))?;
            let repo_path = RepoPath::parse(path)?;
            let file = self
                .api
                .commit_file(repository, id, &repo_path, parent, token)?;
            let original_path = change["originalPath"]
                .as_str()
                .map(RepoPath::parse)
                .transpose()?
                .unwrap_or_else(|| repo_path.clone());
            let mut original = content_input(
                &file.original,
                crate::history::commit_file_uri(
                    &repository.descriptor.id,
                    parent.unwrap_or("root"),
                    &original_path,
                    "original",
                ),
                &original_path,
            );
            let mut modified = content_input(
                &file.modified,
                crate::history::commit_file_uri(&repository.descriptor.id, id, path, "modified"),
                path,
            );
            original["preferredResource"] = json!(file_uri(&repository.root_uri, &original_path)?);
            modified["preferredResource"] = json!(file_uri(&repository.root_uri, &repo_path)?);
            items.push(json!({"id":path,"binary":file.original.is_binary() || file.modified.is_binary(),"label":path,"original":original,"modified":modified,"actions":[]}));
        }
        Ok(
            json!({"kind":"multiDiff","resource":format!("git-commit:/{id}?parent={}",parent.unwrap_or("root")),"label":id,"readOnly":true,"items":items}),
        )
    }
    pub(crate) fn merge(
        &self,
        repository: &Repository,
        payload: &Value,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        let args = payload["arguments"]
            .as_array()
            .ok_or_else(|| invalid("Missing merge arguments"))?;
        let path = decode(args.first().cloned().unwrap_or(Value::Null))?;
        if payload["methodName"] == "resolve" {
            return self
                .api
                .conflict_file(repository, &path, token)
                .map(|file| json!(file));
        }
        let resolution = crate::model::ResolveConflict {
            path,
            expected_stage_ids: decode(args.get(1).cloned().unwrap_or(Value::Null))?,
            expected_result_object_id: decode(args.get(2).cloned().unwrap_or(Value::Null))?,
            resolution: decode(args.get(3).cloned().unwrap_or(Value::Null))?,
        };
        let result = self.api.complete_conflict(repository, resolution, token)?;
        self.accept_status(result.status);
        self.publish()?;
        Ok(Value::Null)
    }
    pub(crate) fn quick_diff(
        &self,
        repository: &Repository,
        payload: &Value,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        let Some(path) =
            relative_resource(repository, payload["resource"].as_str().unwrap_or_default())
        else {
            return Ok(Value::Null);
        };
        let status = repository
            .status
            .as_ref()
            .ok_or_else(|| invalid("Git status unavailable"))?;
        let Some(change) = status
            .changes
            .iter()
            .find(|change| change.path == path && !change.conflicted)
        else {
            return Ok(Value::Null);
        };
        // Without a tracked baseline there are no Git changes to decorate.
        if change.worktree_status == "untracked" {
            return Ok(Value::Null);
        }
        let comparison = if change.worktree_status != "unmodified" {
            Comparison::Unstaged
        } else {
            Comparison::Staged
        };
        let file = self.api.change_file(repository, &path, comparison, token)?;
        if file.original.is_binary() || file.modified.is_binary() {
            return Ok(Value::Null);
        }
        Ok(
            json!({"label":if comparison==Comparison::Staged {"HEAD"} else {"Index"},"originalResource":format!("git-quickdiff:/{path}?revision={}:{}",status.stream_instance_id,status.revision),"revision":format!("{}:{}",status.stream_instance_id,status.revision),"text":file.original.text().unwrap_or_default()}),
        )
    }
    pub(crate) fn file_decoration(
        &self,
        repository: &Repository,
        payload: &Value,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        if !repository
            .configuration
            .boolean("decorations.enabled", true)
        {
            return Ok(Value::Null);
        }
        let Some(path) =
            relative_resource(repository, payload["resource"].as_str().unwrap_or_default())
        else {
            return Ok(Value::Null);
        };
        let status = repository
            .status
            .as_ref()
            .ok_or_else(|| invalid("Git status unavailable"))?;
        if let Some(change) = status.changes.iter().find(|change| change.path == path) {
            let data = crate::scm::decoration(
                &self.api,
                repository,
                change,
                change.worktree_status == "unmodified",
            );
            let kind = data["kind"].as_str().unwrap_or("modified");
            return Ok(
                json!({"letter":data["badge"],"tooltip":data["tooltip"],"color":format!("gitDecoration.{kind}ResourceForeground"),"weight":10,"bubble":true,"strikethrough":kind=="deleted"}),
            );
        }
        if let Some(status) = repository.incoming_change(&path) {
            let data = crate::scm::incoming_decoration(&self.api, status);
            return Ok(json!({"letter":data["badge"],"tooltip":data["tooltip"],"weight":10}));
        }
        if self.api.ignored(repository, &path, token)? {
            Ok(
                json!({"color":"gitDecoration.ignoredResourceForeground","tooltip":self.api.text("git.ignored",&[]),"weight":1}),
            )
        } else {
            Ok(Value::Null)
        }
    }
    pub(crate) fn open_reviewed_changes(
        &self,
        context: &Value,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        let id = context["status"]["repositoryId"]
            .as_str()
            .ok_or_else(|| invalid("Missing Git comparison context"))?;
        let repository = self.repository(Some(id))?;
        let status = self.api.status(&repository, Some(token))?;
        if context["status"]["streamInstanceId"] != status.stream_instance_id
            || context["status"]["revision"] != status.revision
        {
            return Ok(json!("stale"));
        }
        let input = self.multi_diff_input(
            &repository,
            context["comparison"].as_str().unwrap_or("unstaged"),
            token,
        )?;
        if input["items"].as_array().is_none_or(Vec::is_empty) {
            return Ok(json!("empty"));
        }
        self.api.editor(
            json!({"method":"open","input":input,"options":{"pinned":true}}),
            Some(token),
        )?;
        Ok(json!("opened"))
    }
    pub(crate) fn open_working_file(
        &self,
        context: &Value,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        let active = self.api.editor(
            json!({"method":"activeEditor","context":context}),
            Some(token),
        )?;
        let Some(resource) = working_file_resource(&active["input"]["modified"]) else {
            return Ok(Value::Null);
        };
        self.api.editor(json!({"method":"open","input":{"resource":resource},"options":{"pinned":false,"revealIfOpened":true,"selection":active["selection"]}}),Some(token))
    }
    pub(crate) fn timeline(
        &self,
        repository: &Repository,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        let active = self
            .api
            .editor(json!({"method":"activeEditor"}), Some(token))?;
        let Some(path) = active["input"]["resource"]
            .as_str()
            .and_then(|resource| relative_resource(repository, resource))
        else {
            return Ok(Value::Null);
        };
        let mut cursor = None;
        let mut values = Vec::new();
        let index = loop {
            let history = self
                .api
                .file_history(repository, &path, 50, cursor.as_deref(), token)?;
            values.extend(history.items.into_iter().map(|item| json!(item)));
            cursor = history.next_cursor;
            let date_key =
                if repository.configuration.text("timeline.date", "committed") == "authored" {
                    "authorTime"
                } else {
                    "commitTime"
                };
            let dates=self.api.editor(json!({"method":"formatTimestamps","timestamps":values.iter().map(|item|item[date_key].as_i64().unwrap_or(0)*1000).collect::<Vec<_>>()}),Some(token))?;
            let mut choices: Vec<_> = values
                .iter()
                .enumerate()
                .map(|(index, item)| {
                    let author = if repository
                        .configuration
                        .boolean("timeline.showAuthor", true)
                    {
                        item["authorName"].as_str().unwrap_or_default()
                    } else {
                        ""
                    };
                    (
                        item["subject"].as_str().unwrap_or_default().to_owned(),
                        Some(
                            format!(
                                "{author} {}",
                                dates[index]["date"].as_str().unwrap_or_default()
                            )
                            .trim()
                            .to_owned(),
                        ),
                    )
                })
                .collect();
            let mut pending = Vec::new();
            if repository
                .configuration
                .boolean("timeline.showUncommitted", false)
            {
                let status = self.api.status(repository, Some(token))?;
                if let Some(change) = status.changes.iter().find(|change| change.path == path) {
                    if change.index_status != "unmodified" {
                        pending.push(("staged", self.api.text("git.stagedChanges", &[])));
                    }
                    if change.worktree_status != "unmodified" {
                        pending.push(("changes", self.api.text("git.uncommittedChanges", &[])));
                    }
                }
            }
            choices.extend(pending.iter().map(|(_, label)| (label.clone(), None)));
            if cursor.is_some() {
                choices.push((self.api.text("git.timelineLoadMore", &[]), None));
            }
            let Some(index) = self.api.pick("git.timelineTitle", choices, token)? else {
                return Ok(Value::Null);
            };
            if cursor.is_some() && index == values.len() + pending.len() {
                continue;
            }
            if index >= values.len() {
                return self.open_change(
                    repository,
                    &json!({"resourceId":format!("{}:{path}",pending[index-values.len()].0)}),
                    token,
                );
            }
            break index;
        };
        let item = &values[index];
        let id = item["objectId"]
            .as_str()
            .ok_or_else(|| invalid("Missing file history ID"))?;
        let changes = json!(self.api.commit_changes(repository, id, token)?);
        let selected: Vec<_> = changes["changes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|change| change["path"] == item["path"])
            .cloned()
            .collect();
        let input = self.committed_diff(repository, id, None, &json!(selected), token)?;
        self.api.editor(
            json!({"method":"open","input":input,"options":{"pinned":true}}),
            Some(token),
        )
    }
    pub(crate) fn show_blame(
        &self,
        repository: &Repository,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        let active = self
            .api
            .editor(json!({"method":"activeEditor"}), Some(token))?;
        let Some(path) = active["input"]["resource"]
            .as_str()
            .and_then(|resource| relative_resource(repository, resource))
        else {
            return Ok(Value::Null);
        };
        let result = json!(self.api.blame(
            repository,
            &path,
            active["selection"]["startLineNumber"].as_u64().unwrap_or(1) as usize,
            active["contents"].as_str(),
            active["encoding"].as_str(),
            Some(token)
        )?);
        self.api.client.show_message(
            external_ext_sdk::client::MessageSeverity::Information,
            format!(
                "{} <{}>\n{}\n{}",
                result["authorName"].as_str().unwrap_or_default(),
                result["authorEmail"].as_str().unwrap_or_default(),
                result["subject"].as_str().unwrap_or_default(),
                result["objectId"].as_str().unwrap_or_default()
            ),
            token,
        )?;
        Ok(result)
    }
    pub(crate) fn select_index_change(
        &self,
        repository: &Repository,
        command: &str,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        let comparison = if command.starts_with("git.unstage") {
            Comparison::Staged
        } else {
            Comparison::Unstaged
        };
        if command.ends_with("Ranges") {
            let active = self
                .api
                .editor(json!({"method":"activeEditor"}), Some(token))?;
            if let Some(path) = active["input"]["resource"]
                .as_str()
                .and_then(|resource| relative_resource(repository, resource))
            {
                let reviewed = self.api.index_diff(repository, &path, comparison, token)?;
                if active["contents"].as_str() != reviewed.modified.as_deref() {
                    return Err(invalid(&self.api.text("git.reopenComparison", &[])));
                }
                let start = active["selection"]["startLineNumber"]
                    .as_u64()
                    .ok_or_else(|| invalid("Missing editor selection"))?;
                let mut end = active["selection"]["endLineNumber"]
                    .as_u64()
                    .ok_or_else(|| invalid("Missing editor selection"))?;
                if end > start && active["selection"]["endColumn"] == 1 {
                    end -= 1;
                }
                let result = self.api.edit_index(
                    repository,
                    &path,
                    comparison,
                    &reviewed,
                    IndexSelection::Lines {
                        start: start as usize,
                        end: end as usize,
                    },
                    token,
                )?;
                self.accept_status(result.status.clone());
                self.publish()?;
                self.api.information("git.indexEdited", token)?;
                return Ok(json!(result));
            }
        }
        let status = self.api.status(repository, Some(token))?;
        let values: Vec<_> = status
            .changes
            .iter()
            .filter(|change| {
                !change.conflicted
                    && (if comparison == Comparison::Staged {
                        &change.index_status
                    } else {
                        &change.worktree_status
                    }) != "unmodified"
            })
            .map(|change| json!({"path":change.path}))
            .collect();
        let Some(index) = self.choose("git.diff.chooseFile", &values, "path", token)? else {
            return Ok(Value::Null);
        };
        let path: RepoPath = decode(values[index]["path"].clone())?;
        let reviewed = self.api.index_diff(repository, &path, comparison, token)?;
        let hunks: Vec<_> = reviewed.hunks.iter().map(|hunk| json!(hunk)).collect();
        let Some(hunk) = self.choose("git.diff.chooseHunk", &hunks, "preview", token)? else {
            return Ok(Value::Null);
        };
        let selection = if command.ends_with("Ranges") {
            let Some(start) = self.api.input(
                "git.diff.startLine",
                &hunks[hunk]["newStart"].to_string(),
                token,
            )?
            else {
                return Ok(Value::Null);
            };
            let Some(end) = self.api.input("git.diff.endLine", &start, token)? else {
                return Ok(Value::Null);
            };
            IndexSelection::Lines {
                start: start
                    .parse::<usize>()
                    .map_err(|_| invalid("Invalid line number"))?,
                end: end
                    .parse::<usize>()
                    .map_err(|_| invalid("Invalid line number"))?,
            }
        } else {
            IndexSelection::Hunk {
                index: reviewed.hunks[hunk].index,
            }
        };
        let result = self
            .api
            .edit_index(repository, &path, comparison, &reviewed, selection, token)?;
        self.accept_status(result.status.clone());
        self.publish()?;
        self.api.information("git.indexEdited", token)?;
        Ok(json!(result))
    }
    pub(crate) fn diff_action(
        &self,
        repository: &Repository,
        command: &str,
        context: &Value,
        token: &CancellationToken,
    ) -> Result<Value, ExtensionError> {
        let original = url::Url::parse(
            context["originalUri"]
                .as_str()
                .ok_or_else(|| invalid("Missing diff context"))?,
        )
        .map_err(|_| invalid("Invalid diff context"))?;
        let modified = url::Url::parse(
            context["modifiedUri"]
                .as_str()
                .ok_or_else(|| invalid("Missing diff context"))?,
        )
        .map_err(|_| invalid("Invalid diff context"))?;
        let modified_query: std::collections::BTreeMap<_, _> = modified
            .query_pairs()
            .map(|(key, value)| (key.into_owned(), value.into_owned()))
            .collect();
        let original_query: std::collections::BTreeMap<_, _> = original
            .query_pairs()
            .map(|(key, value)| (key.into_owned(), value.into_owned()))
            .collect();
        let comparison = if command.contains("unstage") {
            Comparison::Staged
        } else {
            Comparison::Unstaged
        };
        let live_worktree = comparison == Comparison::Unstaged
            && original_query.get("resource").map(String::as_str) == Some(modified.as_str());
        let query = if live_worktree {
            &original_query
        } else {
            &modified_query
        };
        let prefix = format!("/{comparison}/");
        if original.scheme() != "git-change"
            || !original.path().starts_with(&prefix)
            || query.get("repository") != Some(&repository.descriptor.id)
            || original_query.get("side").map(String::as_str) != Some("original")
            || (!live_worktree
                && (modified.scheme() != "git-change"
                    || !modified.path().starts_with(&prefix)
                    || query.get("side").map(String::as_str) != Some("modified")
                    || ["repository", "stream", "revision"]
                        .iter()
                        .any(|key| query.get(*key) != original_query.get(*key))))
        {
            return Err(invalid(&self.api.text("git.reopenComparison", &[])));
        }
        // The original snapshot retains comparison provenance when the modified side is live.
        let path = if live_worktree {
            relative_resource(repository, modified.as_str())
                .ok_or_else(|| invalid(&self.api.text("git.reopenComparison", &[])))?
        } else {
            RepoPath::parse(&percent_decode_path(&modified.path()[prefix.len()..])?)?
        };
        let capture = || {
            self.api.editor(
                json!({"method":"diffChange","context":context}),
                Some(token),
            )
        };
        let state = capture()?;
        if !state.is_object() {
            return Err(invalid(&self.api.text("git.reopenComparison", &[])));
        }
        let status = self.api.status(repository, Some(token))?;
        if query.get("stream") != Some(&status.stream_instance_id)
            || (!live_worktree && query.get("revision") != Some(&status.revision.to_string()))
        {
            return Err(invalid(&self.api.text("git.reopenComparison", &[])));
        }
        let reviewed = self.api.index_diff(repository, &path, comparison, token)?;
        let still_current = |latest: &Value| {
            latest["originalVersion"] == state["originalVersion"]
                && latest["modifiedVersion"] == state["modifiedVersion"]
                && latest["originalText"] == state["originalText"]
                && latest["modifiedText"] == state["modifiedText"]
        };
        if reviewed.original.as_deref().unwrap_or_default()
            != state["originalFileText"].as_str().unwrap_or_default()
            || reviewed.modified.as_deref().unwrap_or_default()
                != state["modifiedFileText"].as_str().unwrap_or_default()
            || !still_current(&capture()?)
        {
            return Err(invalid(&self.api.text("git.reopenComparison", &[])));
        }
        if !command.contains("revert") {
            if state["contiguous"] != true {
                return Err(invalid(&self.api.text("git.diff.contiguousSelection", &[])));
            }
            let result = self.api.edit_index(
                repository,
                &path,
                comparison,
                &reviewed,
                IndexSelection::Lines {
                    start: decode(state["start"].clone())?,
                    end: decode(state["end"].clone())?,
                },
                token,
            )?;
            self.accept_status(result.status.clone());
            self.publish()?;
            return Ok(json!(result));
        }
        let resource = file_uri(&repository.root_uri, &path)?;
        if query.get("resource") != Some(&resource) {
            return Err(invalid(&self.api.text("git.diff.noWorktree", &[])));
        }
        let dirty = || {
            self.api
                .editor(json!({"method":"dirty","uri":resource}), Some(token))
                .map(|value| {
                    value
                        .as_array()
                        .is_some_and(|copies| copies.iter().any(|copy| copy["isDirty"] == true))
                })
        };
        if dirty()? {
            return Err(invalid(&self.api.text("git.diff.dirtyWorktree", &[])));
        }
        let file = self
            .api
            .editor(json!({"method":"readTextFile","uri":resource}), Some(token))?;
        let confirmed=self.api.editor(json!({"method":"confirm","message":self.api.text("git.diff.revertConfirm",&[&path]),"primaryButton":self.api.text("git.diff.revertButton",&[])}),Some(token))?;
        if confirmed["confirmed"] != true {
            return Ok(Value::Null);
        }
        let latest = self.api.index_diff(repository, &path, comparison, token)?;
        if file["text"] != state["modifiedText"]
            || !file["revision"].is_string()
            || dirty()?
            || !still_current(&capture()?)
            || latest.original != reviewed.original
            || latest.modified != reviewed.modified
        {
            return Err(invalid(&self.api.text("git.reopenComparison", &[])));
        }
        let mut text: Vec<u16> = state["modifiedText"]
            .as_str()
            .unwrap_or_default()
            .encode_utf16()
            .collect();
        let mut edits = state["edits"].as_array().cloned().unwrap_or_default();
        edits.sort_by_key(|edit| std::cmp::Reverse(edit["start"].as_u64().unwrap_or(0)));
        for edit in edits {
            let start = edit["start"]
                .as_u64()
                .ok_or_else(|| invalid("Invalid diff edit range"))?
                as usize;
            let end = edit["end"]
                .as_u64()
                .ok_or_else(|| invalid("Invalid diff edit range"))? as usize;
            if start > end || end > text.len() {
                return Err(invalid("Invalid diff edit range"));
            }
            text.splice(
                start..end,
                edit["text"].as_str().unwrap_or_default().encode_utf16(),
            );
        }
        let result=self.api.editor(json!({"method":"saveTextFile","uri":resource,"text":String::from_utf16(&text).map_err(|_|invalid("Invalid UTF-16 diff edit"))?,"encoding":file["encoding"],"expectedRevision":file["revision"]}),Some(token))?;
        self.accept_status(self.api.status(repository, Some(token))?);
        self.publish()?;
        Ok(result)
    }
}
// Preserve the exact reviewed bytes even if the index or worktree changes
// without advancing the status revision. Skip small or incompressible pairs.
fn compress_comparison(item: &mut Value) {
    let (Some(before), Some(after)) = (
        item["original"]["initialText"].as_str(),
        item["modified"]["initialText"].as_str(),
    ) else {
        return;
    };
    let size = before.len() + after.len();
    if size < 32 * 1024 || before.len().max(after.len()) > 2 * 1024 * 1024 {
        return;
    }
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
    if encoder.write_all(before.as_bytes()).is_err() || encoder.write_all(after.as_bytes()).is_err()
    {
        return;
    }
    let Ok(compressed) = encoder.finish() else {
        return;
    };
    if compressed.len().div_ceil(3) * 4 >= size {
        return;
    }
    let pair = json!({
        "originalBytes": before.len(),
        "modifiedBytes": after.len(),
        "data": base64::engine::general_purpose::STANDARD.encode(compressed),
    });
    for side in ["original", "modified"] {
        item[side]
            .as_object_mut()
            .expect("text input")
            .remove("initialText");
    }
    item["compressedTexts"] = pair;
}

fn change_content_inputs(
    repository: &Repository,
    status: &Status,
    change: &Change,
    comparison: Comparison,
    file: &crate::model::FileComparison,
) -> Result<(Value, Value), ExtensionError> {
    let (original_uri, modified_uri, original_path) =
        change_resources(repository, status, change, comparison)?;
    let mut original = content_input(&file.original, original_uri, original_path);
    let mut modified = content_input(&file.modified, modified_uri, &change.path);
    // Snapshot URIs own versioned contents; labels and navigation follow the file.
    original["preferredResource"] = json!(file_uri(
        &repository.root_uri,
        &RepoPath::parse(original_path)?
    )?);
    modified["preferredResource"] = json!(file_uri(&repository.root_uri, &change.path)?);
    Ok((original, modified))
}

/// Comparison identity is independent of loading its potentially large contents.
fn change_resources<'a>(
    repository: &Repository,
    status: &Status,
    change: &'a Change,
    comparison: Comparison,
) -> Result<(String, String, &'a str), ExtensionError> {
    let original_path = if matches!(
        (if comparison == Comparison::Staged {
            &change.index_status
        } else {
            &change.worktree_status
        })
        .as_str(),
        "renamed" | "copied"
    ) {
        change.original_path.as_deref().unwrap_or(&change.path)
    } else {
        &change.path
    };
    let mut modified = url::Url::parse("git-change:/").expect("constant URI");
    modified.set_path(&format!("/{comparison}/{}", change.path));
    modified
        .query_pairs_mut()
        .append_pair("repository", &repository.descriptor.id)
        .append_pair("stream", &status.stream_instance_id)
        .append_pair("revision", &status.revision.to_string())
        .append_pair("resource", &file_uri(&repository.root_uri, &change.path)?);
    let mut original = modified.clone();
    original.set_path(&format!("/{comparison}/{original_path}"));
    original.query_pairs_mut().append_pair("side", "original");
    modified.query_pairs_mut().append_pair("side", "modified");
    Ok((original.to_string(), modified.to_string(), original_path))
}

pub(crate) fn content_input(content: &FileContent, resource: String, label: &str) -> Value {
    if let FileContent::Binary { data } = content {
        let mut input = json!({"resource":resource,"label":label,"readOnly":true,"contentType":"application/octet-stream"});
        if let Some(bytes) = data
            .as_deref()
            .and_then(|data| base64::engine::general_purpose::STANDARD.decode(data).ok())
        {
            input["initialBytes"] = json!(bytes);
        }
        return input;
    }
    let text = content.text().unwrap_or_default();
    let mut input = json!({"resource":resource,"label":label,"readOnly":true,"initialText":text.strip_prefix('\u{feff}').unwrap_or(text)});
    if text.starts_with('\u{feff}') {
        input["encoding"] = json!("utf8bom");
    }
    input
}
fn diff_input(original: Value, modified: Value, label: &str) -> Value {
    json!({"kind":if original["contentType"]=="application/octet-stream" || modified["contentType"]=="application/octet-stream" {"binaryDiff"} else {"diff"},"resource":modified["resource"],"label":label,"original":original,"readOnly":modified["readOnly"]==true,"modified":modified})
}
pub(crate) fn relative_resource(
    repository: &Repository,
    resource: &str,
) -> Option<crate::paths::RepoPath> {
    let resource = crate::paths::ResourceUri::parse(resource).ok()?;
    crate::paths::RepoPath::from_resource(&repository.root_uri, &resource)
}
fn percent_decode_path(path: &str) -> Result<String, ExtensionError> {
    // This is a repository-relative URI path, not an OS file path. Converting
    // it through file:/// requires a drive on Windows and loses Git's separators.
    urlencoding::decode(path)
        .map(|path| path.into_owned())
        .map_err(|_| invalid("Invalid encoded path"))
}

fn working_file_resource(input: &Value) -> Option<String> {
    let uri = url::Url::parse(input["resource"].as_str()?).ok()?;
    // Unstaged text diffs use the live working copy; staged snapshots retain
    // their working-file identity in the Git resource URI.
    if uri.scheme() != "git-change" {
        return Some(uri.into());
    }
    let resource = uri.query_pairs().find(|(key, _)| key == "resource")?.1;
    url::Url::parse(&resource).ok().map(Into::into)
}

#[cfg(test)]
#[path = "changes_tests.rs"]
mod tests;
