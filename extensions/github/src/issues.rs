use super::Comment;
use super::Error;
use super::GitHub;
use super::Issue;
use super::Repository;
use super::Result;
use crate::api::Operation;
use ash_http_client::HttpMethod;
use github::*;
use serde_json::json;

/// Parse the same query for local cache admission and remote reads.
pub(super) fn issue_number(query: &str, page: u32) -> Result<Option<u64>> {
    let query = query.trim();
    if query.len() > 256
        || query
            .chars()
            .any(|c| c.is_control() || c == '"' || c == '\\')
    {
        return Err(Error::InvalidInput("Search accepts up to 256 bytes of keywords or #number; quotes and control characters are not supported".into()));
    }
    let maximum = if query.is_empty() { 10_000 } else { 10 };
    if page == 0 || page > maximum {
        return Err(Error::InvalidInput(format!(
            "Issue page must be between 1 and {maximum}"
        )));
    }
    if !query.is_empty() {
        let number = query.strip_prefix('#').unwrap_or(query);
        if query.starts_with('#') || number.bytes().all(|c| c.is_ascii_digit()) {
            let number: u64 = number
                .parse()
                .map_err(|_| Error::InvalidInput("Use a positive issue number".into()))?;
            if number == 0 || page != 1 {
                return Err(Error::InvalidInput(
                    "Exact issue lookup requires a positive number and page 1".into(),
                ));
            }
            return Ok(Some(number));
        }
    }
    Ok(None)
}

/// Parents can be in another repository. Extract only the stable identifier,
/// without following the URL or forwarding its query to the board.
fn parent_identifier(value: &str) -> Option<String> {
    let url = url::Url::parse(value).ok()?;
    if !matches!(url.scheme(), "https" | "http") {
        return None;
    }
    let mut parts = url.path_segments()?.rev();
    let number = parts.next()?.parse::<u64>().ok()?;
    if number == 0 || parts.next()? != "issues" {
        return None;
    }
    let repo = parts.next()?;
    let owner = parts.next()?;
    match owner {
        "repositories" if repo.parse::<u64>().is_ok() => Some(format!("{repo}#{number}")),
        _ if parts.next()? == "repos" && !owner.is_empty() && !repo.is_empty() => {
            Some(format!("{owner}/{repo}#{number}"))
        }
        _ => None,
    }
}

/// GitHub returns a URL for the parent. No raw parent link leaves the API adapter.
#[derive(serde::Deserialize)]
pub(super) struct RemoteIssue {
    #[serde(flatten)]
    issue: Issue,
    parent_issue_url: Option<String>,
    node_id: Option<String>,
}

impl RemoteIssue {
    pub(super) fn into_issue(mut self) -> Issue {
        self.issue.parent_issue_id = self.parent_issue_url.as_deref().and_then(parent_identifier);
        self.issue
    }
}

// Compare the returned state, including partial successes where GitHub ignored a field.
pub(super) fn applied(issue: &Issue, update: UpdateIssue<'_>) -> bool {
    fn same_names<'a>(expected: &[String], actual: impl Iterator<Item = &'a str>) -> bool {
        let mut names: Vec<_> = expected
            .iter()
            .map(|name| name.to_ascii_lowercase())
            .collect();
        let mut saved: Vec<_> = actual.map(str::to_ascii_lowercase).collect();
        names.sort_unstable();
        saved.sort_unstable();
        names == saved
    }
    update.title.is_none_or(|title| title.trim() == issue.title)
        && update
            .body
            .is_none_or(|body| body == issue.body.as_deref().unwrap_or_default())
        && update
            .state
            .is_none_or(|state| state.as_str() == issue.state)
        && update.labels.is_none_or(|names| {
            same_names(names, issue.labels.iter().map(|label| label.name.as_str()))
        })
        && update.assignees.is_none_or(|names| {
            same_names(
                names,
                issue.assignees.iter().map(|user| user.login.as_str()),
            )
        })
}

impl GitHub {
    pub async fn comments(
        &self,
        repository: &Repository,
        number: u64,
        page: u32,
    ) -> Result<crate::Page<Comment>> {
        if number == 0 || !(1..=10_000).contains(&page) {
            return Err(Error::InvalidInput(
                "Comments require a positive issue or PR number and a valid page".into(),
            ));
        }
        let items: Vec<Comment> = self
            .api(
                repository,
                HttpMethod::Get,
                &crate::endpoint(
                    repository,
                    &format!("issues/{number}/comments?per_page=100&page={page}"),
                ),
                None,
            )
            .await?;
        let next_page = (items.len() == 100).then_some(page + 1);
        Ok(crate::Page { items, next_page })
    }
    pub async fn create_issue(
        &self,
        repository: &Repository,
        request: CreateIssue<'_>,
    ) -> Result<Issue> {
        validate_text(request.title, 256, "Issue title")?;
        validate_body(request.body)?;
        validate_names(request.labels, request.assignees)?;
        let issue: RemoteIssue = self.api(repository, HttpMethod::Post, &crate::endpoint(repository, "issues"),
            Some(json!({"title":request.title.trim(),"body":request.body,"labels":request.labels,"assignees":request.assignees}))).await?;
        let issue = issue.into_issue();
        validate_created_issue(repository, &issue)?;
        Ok(issue)
    }

    pub async fn issue_access(&self, repository: &Repository, number: u64) -> Result<IssueAccess> {
        let metadata = self.issue_metadata(repository, number).await?;
        validate_created_issue(repository, &metadata.issue).map_err(|_| {
            Error::InvalidResponse("Issue does not belong to this repository".into())
        })?;
        let response = self.graphql(
            repository,
            "query($id:ID!){node(id:$id){... on Issue{viewerCanUpdate viewerCanClose viewerCanReopen viewerCanLabel viewerCanAssign}}}",
            json!({"id":metadata.node_id}),
            Operation::Read,
        ).await?;
        let mut permissions: IssuePermissions =
            serde_json::from_value(response["data"]["node"].clone())
                .map_err(|_| Error::InvalidResponse("Missing GitHub issue permissions".into()))?;
        permissions.viewer_can_close &= metadata.issue.state == "open";
        permissions.viewer_can_reopen &= metadata.issue.state == "closed";
        Ok(IssueAccess {
            metadata,
            permissions,
        })
    }

    pub async fn update_issue(
        &self,
        repository: &Repository,
        number: u64,
        update: UpdateIssue<'_>,
        expected: Option<&IssueMetadata>,
    ) -> Result<Issue> {
        let mut body = serde_json::Map::new();
        if let Some(title) = update.title {
            validate_text(title, 256, "Issue title")?;
            body.insert("title".into(), json!(title.trim()));
        }
        if let Some(text) = update.body {
            validate_body(text)?;
            body.insert("body".into(), json!(text));
        }
        if let Some(state) = update.state {
            body.insert("state".into(), json!(state.as_str()));
        }
        if let Some(labels) = update.labels {
            validate_names(labels, &[])?;
            body.insert("labels".into(), json!(labels));
        }
        if let Some(assignees) = update.assignees {
            validate_names(&[], assignees)?;
            body.insert("assignees".into(), json!(assignees));
        }
        if body.is_empty() {
            return Err(Error::InvalidInput("Issue update is empty".into()));
        }
        // GitHub shares the Issue mutation endpoint with PRs. This domain operation
        // explicitly resolves an Issue before sending any change.
        let current = self.issue_metadata(repository, number).await?;
        if expected.is_some_and(|before| before != &current) {
            return Err(Error::Conflict("GitHub issue changed before saving".into()));
        }
        let issue: RemoteIssue = self
            .api(
                repository,
                HttpMethod::Patch,
                &crate::endpoint(repository, &format!("issues/{number}")),
                Some(body.into()),
            )
            .await?;
        let issue = issue.into_issue();
        if issue.number != number {
            return Err(Error::SubmissionUncertain);
        }
        validate_created_issue(repository, &issue)?;
        Ok(issue)
    }

    /// Discussion comments are shared by Issues and PRs in GitHub's API.
    pub async fn create_comment(
        &self,
        repository: &Repository,
        number: u64,
        body: &str,
    ) -> Result<super::Comment> {
        if number == 0 {
            return Err(Error::InvalidInput(
                "Issue or PR number must be positive".into(),
            ));
        }
        validate_text(body, 65_536, "Comment")?;
        let comment: super::Comment = self
            .api(
                repository,
                HttpMethod::Post,
                &crate::endpoint(repository, &format!("issues/{number}/comments")),
                Some(json!({"body":body})),
            )
            .await?;
        if comment.id == 0 {
            return Err(Error::SubmissionUncertain);
        }
        Ok(comment)
    }

    pub async fn update_comment(
        &self,
        repository: &Repository,
        comment_id: u64,
        body: &str,
    ) -> Result<super::Comment> {
        if comment_id == 0 {
            return Err(Error::InvalidInput("Comment ID must be positive".into()));
        }
        validate_text(body, 65_536, "Comment")?;
        let comment: super::Comment = self
            .api(
                repository,
                HttpMethod::Patch,
                &crate::endpoint(repository, &format!("issues/comments/{comment_id}")),
                Some(json!({"body":body})),
            )
            .await?;
        if comment.id != comment_id {
            return Err(Error::SubmissionUncertain);
        }
        Ok(comment)
    }

    pub async fn delete_comment(&self, repository: &Repository, comment_id: u64) -> Result<()> {
        if comment_id == 0 {
            return Err(Error::InvalidInput("Comment ID must be positive".into()));
        }
        self.api::<serde_json::Value>(
            repository,
            HttpMethod::Delete,
            &crate::endpoint(repository, &format!("issues/comments/{comment_id}")),
            None,
        )
        .await?;
        Ok(())
    }
    pub async fn update_issue_label_color(
        &self,
        repository: &Repository,
        name: &str,
        color: &str,
    ) -> Result<IssueLabel> {
        if name.trim().is_empty()
            || name.len() > 50
            || name.chars().any(char::is_control)
            || color.len() != 6
            || !color.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(Error::InvalidInput(
                "Label requires a name and a six-digit RGB color".into(),
            ));
        }
        let name = url::form_urlencoded::byte_serialize(name.as_bytes())
            .collect::<String>()
            .replace('+', "%20");
        self.api(
            repository,
            HttpMethod::Patch,
            &crate::endpoint(repository, &format!("labels/{name}")),
            Some(json!({"color":color})),
        )
        .await
    }

    pub async fn automatic_issue_candidates(
        &self,
        repository: &Repository,
        labels: &[String],
        assignee: Option<&str>,
        limit: usize,
    ) -> Result<Vec<IssueMetadata>> {
        let mut issues = Vec::new();
        for page in 1..=100 {
            let query = url::form_urlencoded::Serializer::new(String::new())
                .append_pair("state", "open")
                .append_pair("labels", &labels.join(","))
                .append_pair("assignee", assignee.unwrap_or("none"))
                .append_pair("sort", "updated")
                .append_pair("direction", "desc")
                .append_pair("per_page", "100")
                .append_pair("page", &page.to_string())
                .finish();
            let rows: Vec<IssueMetadata> = self
                .api(
                    repository,
                    HttpMethod::Get,
                    &crate::endpoint(repository, &format!("issues?{query}")),
                    None,
                )
                .await?;
            let complete = rows.len() < 100;
            issues.extend(rows.into_iter().filter(|issue| {
                issue.issue.pull_request.is_none()
                    && issue.issue.state == "open"
                    && labels
                        .iter()
                        .all(|name| issue.issue.labels.iter().any(|label| &label.name == name))
                    && match assignee {
                        Some(name) => {
                            !issue.issue.assignees.is_empty()
                                && issue
                                    .issue
                                    .assignees
                                    .iter()
                                    .all(|account| account.login.eq_ignore_ascii_case(name))
                        }
                        None => issue.issue.assignees.is_empty(),
                    }
            }));
            if complete || issues.len() >= limit {
                issues.truncate(limit);
                return Ok(issues);
            }
        }
        Err(Error::OperationFailed(
            "Automatic Issue discovery exceeded its page limit; narrow the label filter".into(),
        ))
    }

    pub async fn unassign_issue(
        &self,
        repository: &Repository,
        number: u64,
        owner: &str,
    ) -> Result<()> {
        let before = self.issue_metadata(repository, number).await?;
        if !before
            .issue
            .assignees
            .iter()
            .any(|assignee| assignee.login.eq_ignore_ascii_case(owner))
        {
            return Ok(());
        }
        let after: IssueMetadata = self
            .api(
                repository,
                HttpMethod::Delete,
                &crate::endpoint(repository, &format!("issues/{number}/assignees")),
                Some(json!({"assignees":[owner]})),
            )
            .await?;
        if after
            .issue
            .assignees
            .iter()
            .any(|assignee| assignee.login.eq_ignore_ascii_case(owner))
        {
            return Err(Error::InvalidResponse(
                "GitHub did not release the requested assignee".into(),
            ));
        }
        Ok(())
    }

    pub async fn close_completed_issue(&self, repository: &Repository, number: u64) -> Result<()> {
        let closed: IssueMetadata = self
            .api(
                repository,
                HttpMethod::Patch,
                &crate::endpoint(repository, &format!("issues/{number}")),
                Some(json!({"state":"closed","state_reason":"completed"})),
            )
            .await?;
        if closed.issue.state != "closed" {
            return Err(Error::InvalidResponse(
                "GitHub did not confirm Issue closure".into(),
            ));
        }
        Ok(())
    }

    pub async fn issue_repository(&self, repository: &Repository) -> Result<IssueRepositoryInfo> {
        self.api(
            repository,
            HttpMethod::Get,
            &format!("repos/{}/{}", repository.owner, repository.name),
            None,
        )
        .await
    }

    pub async fn issue_metadata(
        &self,
        repository: &Repository,
        number: u64,
    ) -> Result<IssueMetadata> {
        issue_metadata(repository, number, |endpoint| async move {
            self.api(repository, HttpMethod::Get, &endpoint, None).await
        })
        .await
    }

    pub async fn issue_labels(&self, repository: &Repository) -> Result<Vec<IssueLabel>> {
        label_pages(repository, |endpoint| async move {
            self.api(repository, HttpMethod::Get, &endpoint, None).await
        })
        .await
    }

    pub async fn issue_assignees(&self, repository: &Repository) -> Result<Vec<IssueAssignee>> {
        let mut assignees = Vec::new();
        for page in 1..=100 {
            let rows: Vec<IssueAssignee> = self
                .api(
                    repository,
                    HttpMethod::Get,
                    &crate::endpoint(repository, &format!("assignees?per_page=100&page={page}")),
                    None,
                )
                .await?;
            let complete = rows.len() < 100;
            assignees.extend(rows);
            if complete {
                return Ok(assignees);
            }
        }
        Err(Error::OperationFailed(
            "Repository assignee list exceeds 10000 accounts".into(),
        ))
    }

    pub async fn create_issue_label(
        &self,
        repository: &Repository,
        name: &str,
        color: &str,
    ) -> Result<IssueLabel> {
        if name.trim().is_empty()
            || name.len() > 50
            || name.chars().any(char::is_control)
            || color.len() != 6
            || !color.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err(Error::InvalidInput(
                "Label requires a name and a six-digit RGB color".into(),
            ));
        }
        self.api(
            repository,
            HttpMethod::Post,
            &crate::endpoint(repository, "labels"),
            Some(json!({"name":name,"color":color})),
        )
        .await
    }

    pub async fn assign_issue(
        &self,
        repository: &Repository,
        number: u64,
        login: &str,
    ) -> Result<()> {
        let before = self.issue_metadata(repository, number).await?;
        if before
            .issue
            .assignees
            .iter()
            .any(|assignee| !assignee.login.eq_ignore_ascii_case(login))
        {
            return Err(Error::Conflict(
                "Issue is already assigned to another account".into(),
            ));
        }
        if before
            .issue
            .assignees
            .iter()
            .any(|assignee| assignee.login.eq_ignore_ascii_case(login))
        {
            return Ok(());
        }
        let response: IssueMetadata = self
            .api(
                repository,
                HttpMethod::Post,
                &crate::endpoint(repository, &format!("issues/{number}/assignees")),
                Some(json!({"assignees":[login]})),
            )
            .await?;
        if response.issue.assignees.len() != 1
            || !response.issue.assignees[0]
                .login
                .eq_ignore_ascii_case(login)
        {
            return Err(Error::InvalidResponse(
                "GitHub did not assign the requested account exclusively".into(),
            ));
        }
        Ok(())
    }

    /// Replaces only explicitly managed stage labels; unrelated labels are never submitted for replacement.
    pub async fn sync_issue_labels(
        &self,
        repository: &Repository,
        number: u64,
        managed: &[String],
        desired: Option<&str>,
        expected: &[String],
    ) -> Result<Vec<String>> {
        let issue = self.issue_metadata(repository, number).await?;
        let mut actual = issue
            .issue
            .labels
            .iter()
            .filter(|label| managed.contains(&label.name))
            .map(|label| label.name.clone())
            .collect::<Vec<_>>();
        actual.sort();
        let mut expected = expected.to_vec();
        expected.sort();
        let target = desired
            .map(|label| vec![label.to_owned()])
            .unwrap_or_default();
        if actual == target {
            return Ok(actual);
        }
        // The empty set is the recoverable midpoint after removing the previous managed label.
        if actual != expected && !actual.is_empty() {
            return Err(Error::Conflict(
                "Issue stage labels changed outside this assignment".into(),
            ));
        }
        for name in &actual {
            if desired == Some(name.as_str()) {
                continue;
            }
            let segment: String = url::form_urlencoded::byte_serialize(name.as_bytes())
                .collect::<String>()
                .replace('+', "%20");
            let _: serde_json::Value = self
                .api(
                    repository,
                    HttpMethod::Delete,
                    &crate::endpoint(repository, &format!("issues/{number}/labels/{segment}")),
                    None,
                )
                .await?;
        }
        if let Some(label) = desired {
            let _: serde_json::Value = self
                .api(
                    repository,
                    HttpMethod::Post,
                    &crate::endpoint(repository, &format!("issues/{number}/labels")),
                    Some(json!({"labels":[label]})),
                )
                .await?;
        }
        let after = self.issue_metadata(repository, number).await?;
        let mut actual = after
            .issue
            .labels
            .into_iter()
            .filter(|label| managed.contains(&label.name))
            .map(|label| label.name)
            .collect::<Vec<_>>();
        actual.sort();
        if actual != target {
            return Err(Error::Conflict(
                "Issue labels changed during synchronization".into(),
            ));
        }
        Ok(actual)
    }

    pub async fn linked_issue_branches(
        &self,
        repository: &Repository,
        issue_id: &str,
    ) -> Result<Vec<LinkedIssueBranch>> {
        let response: serde_json::Value = self.graphql(repository, "query($id:ID!){node(id:$id){... on Issue{linkedBranches(first:100){nodes{id ref{name target{oid}}} pageInfo{hasNextPage}}}}}", json!({"id":issue_id}), Operation::Read).await?;
        let branches = response
            .pointer("/data/node/linkedBranches")
            .ok_or_else(|| Error::InvalidResponse("GitHub did not return issue branches".into()))?;
        if branches
            .pointer("/pageInfo/hasNextPage")
            .and_then(serde_json::Value::as_bool)
            != Some(false)
        {
            return Err(Error::OperationFailed(
                "Issue has more than 100 linked branches".into(),
            ));
        }
        branches
            .get("nodes")
            .and_then(serde_json::Value::as_array)
            .ok_or_else(|| Error::InvalidResponse("Missing linked branch list".into()))?
            .iter()
            .map(|value| {
                Ok(LinkedIssueBranch {
                    id: string(value, "/id")?,
                    name: string(value, "/ref/name")?,
                    commit: string(value, "/ref/target/oid")?,
                })
            })
            .collect()
    }

    pub async fn create_linked_issue_branch(
        &self,
        repository: &Repository,
        issue_id: &str,
        name: &str,
        commit: &str,
    ) -> Result<LinkedIssueBranch> {
        if !(40..=64).contains(&commit.len()) || !commit.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(Error::InvalidInput(
                "Linked branch requires an exact commit".into(),
            ));
        }
        if let Some(existing) = self
            .linked_issue_branches(repository, issue_id)
            .await?
            .into_iter()
            .find(|branch| branch.name == name)
        {
            if existing.commit != commit {
                return Err(Error::Conflict(
                    "Existing linked branch moved from the requested starting commit".into(),
                ));
            }
            return Ok(existing);
        }
        let response: serde_json::Value = self.graphql(repository, "mutation($input:CreateLinkedBranchInput!){createLinkedBranch(input:$input){linkedBranch{id ref{name target{oid}}}}}", json!({"input":{"issueId":issue_id,"name":name,"oid":commit}}), Operation::Write).await?;
        let value = response
            .pointer("/data/createLinkedBranch/linkedBranch")
            .ok_or_else(|| {
                Error::InvalidResponse("GitHub did not return the linked branch".into())
            })?;
        let branch = LinkedIssueBranch {
            id: string(value, "/id")?,
            name: string(value, "/ref/name")?,
            commit: string(value, "/ref/target/oid")?,
        };
        if branch.name != name || branch.commit != commit {
            return Err(Error::InvalidResponse(
                "GitHub created a different branch or commit".into(),
            ));
        }
        Ok(branch)
    }
}

pub(super) async fn issue_page<F>(
    repository: &Repository,
    labels: &[String],
    state: IssueState,
    page: u32,
    fetch: impl Fn(String) -> F,
) -> Result<IssuePage>
where
    F: Future<Output = Result<Vec<Issue>>> + Send,
{
    if page == 0 || page > 10_000 {
        return Err(Error::InvalidInput(
            "Issue page must be between 1 and 10000".into(),
        ));
    }
    validate_names(labels, &[])?;
    let endpoint = {
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query
            .append_pair("state", state.as_str())
            .append_pair("sort", "updated")
            .append_pair("direction", "desc")
            .append_pair("per_page", "100")
            .append_pair("page", &page.to_string());
        if !labels.is_empty() {
            query.append_pair("labels", &labels.join(","));
        }
        crate::endpoint(repository, &format!("issues?{}", query.finish()))
    };
    let rows = fetch(endpoint).await?;
    let next_page = (rows.len() == 100 && page < 10_000).then_some(page + 1);
    Ok(IssuePage {
        issues: rows
            .into_iter()
            .filter(|issue| issue.pull_request.is_none())
            .collect(),
        next_page,
        notice: String::new(),
    })
}

pub(super) async fn issue_metadata<F>(
    repository: &Repository,
    number: u64,
    fetch: impl Fn(String) -> F,
) -> Result<IssueMetadata>
where
    F: Future<Output = Result<RemoteIssue>> + Send,
{
    if number == 0 {
        return Err(Error::InvalidInput("Issue number must be positive".into()));
    }
    let mut raw = fetch(crate::endpoint(repository, &format!("issues/{number}"))).await?;
    let issue = IssueMetadata {
        node_id: raw.node_id.take().unwrap_or_default(),
        issue: raw.into_issue(),
    };
    if issue.issue.number != number
        || issue.node_id.is_empty()
        || issue.issue.pull_request.is_some()
    {
        return Err(Error::InvalidResponse(
            "Expected a GitHub issue with a stable identity".into(),
        ));
    }
    Ok(issue)
}

pub(super) async fn label_pages<F>(
    repository: &Repository,
    fetch: impl Fn(String) -> F,
) -> Result<Vec<IssueLabel>>
where
    F: Future<Output = Result<Vec<IssueLabel>>> + Send,
{
    let mut labels = Vec::new();
    for page in 1..=100 {
        let endpoint = crate::endpoint(repository, &format!("labels?per_page=100&page={page}"));
        let rows = fetch(endpoint).await?;
        let complete = rows.len() < 100;
        labels.extend(rows);
        if complete {
            return Ok(labels);
        }
    }
    Err(Error::OperationFailed(
        "Repository label list exceeds 10000 labels".into(),
    ))
}

fn string(value: &serde_json::Value, pointer: &str) -> Result<String> {
    value
        .pointer(pointer)
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| Error::InvalidResponse(format!("Missing GitHub field {pointer}")))
}

pub(crate) fn validate_text(value: &str, maximum: usize, name: &str) -> Result<()> {
    if value.trim().is_empty() || value.chars().count() > maximum || value.contains('\0') {
        return Err(Error::InvalidInput(format!(
            "{name} must contain 1–{maximum} characters"
        )));
    }
    Ok(())
}

pub(crate) fn validate_body(value: &str) -> Result<()> {
    if value.chars().count() > 65_536 || value.contains('\0') {
        return Err(Error::InvalidInput(
            "Body exceeds 65536 characters or contains NUL".into(),
        ));
    }
    Ok(())
}

pub(super) fn validate_names(labels: &[String], assignees: &[String]) -> Result<()> {
    if labels.len() > 100 || assignees.len() > 10 {
        return Err(Error::InvalidInput("Too many labels or assignees".into()));
    }
    for label in labels {
        validate_text(label, 50, "Label")?;
        if label.chars().any(char::is_control) {
            return Err(Error::InvalidInput("Invalid label".into()));
        }
    }
    if assignees.iter().any(|name| !super::valid_component(name)) {
        return Err(Error::InvalidInput("Invalid GitHub assignee".into()));
    }
    Ok(())
}

fn validate_created_issue(repository: &Repository, issue: &Issue) -> Result<()> {
    if issue.number == 0
        || issue.pull_request.is_some()
        || !issue.html_url.eq_ignore_ascii_case(&format!(
            "https://{}/{}/{}/issues/{}",
            repository.host, repository.owner, repository.name, issue.number
        ))
    {
        return Err(Error::SubmissionUncertain);
    }
    Ok(())
}

#[cfg(test)]
#[path = "issues_tests.rs"]
mod tests;
