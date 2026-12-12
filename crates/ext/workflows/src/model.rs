use core_api::CoreError;
use protocol::DelegationId;
use protocol::TurnId;
use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Team,
    ParallelDevelop,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Command {
    pub(crate) mode: Mode,
    pub(crate) action: Action,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub enum Action {
    Start(String),
    Status,
    Resume(String),
    Cancel,
}

impl Command {
    /// Recognizes exact product commands; ordinary conversation is never interpreted as a workflow.
    pub fn parse(text: &str) -> Result<Option<Self>, CoreError> {
        let (name, tail) = text
            .trim()
            .split_once(char::is_whitespace)
            .unwrap_or((text.trim(), ""));
        if name != "/team" {
            return Ok(None);
        }
        let tail = tail.trim();
        let (verb, argument) = tail.split_once(char::is_whitespace).unwrap_or((tail, ""));
        let argument = argument.trim();
        if verb == "develop" {
            if argument.is_empty() {
                return Err(invalid("Use /team develop <task>"));
            }
            return Ok(Some(Self {
                mode: Mode::ParallelDevelop,
                action: Action::Start(argument.into()),
            }));
        }
        let action = match verb {
            "" => Action::Resume(String::new()),
            "status" if argument.is_empty() => Action::Status,
            "cancel" if argument.is_empty() => Action::Cancel,
            "resume" => Action::Resume(argument.into()),
            "status" | "cancel" | "accept" | "revise" => {
                return Err(invalid("Invalid workflow command arguments"));
            }
            _ => Action::Start(tail.into()),
        };
        Ok(Some(Self {
            mode: Mode::Team,
            action,
        }))
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct Work {
    pub id: String,
    pub mode: Mode,
    pub task: String,
    pub anchor_sequence: u64,
    pub status: Status,
    pub attempts: Vec<Attempt>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Status {
    Active,
    Completed,
    Cancelled,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct Attempt {
    pub revision: u32,
    pub delegation: DelegationId,
    pub parent_turn: Option<TurnId>,
    pub candidate: Option<Candidate>,
    pub feedback: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct Candidate {
    pub outcome: Outcome,
    pub content: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Outcome {
    Ready,
    Failed,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct Transition {
    pub work: Work,
    pub launch: Option<u32>,
    pub cancel: Vec<DelegationId>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct Plan {
    pub turn: Option<TurnId>,
    pub response_sequence: Option<u64>,
    pub transition: Transition,
    pub agent: Option<protocol::AgentConfiguration>,
    pub submission: Submission,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct Submission {
    /// Authority is retained across recovery of a prepared but not yet accepted Turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub precondition: Option<ash_core::ThreadEventPrecondition>,
    pub command_id: protocol::CommandId,
    pub sequence: u64,
    pub policy: String,
    pub command: protocol::ThreadCommand,
}

impl Submission {
    pub fn new(
        request: ash_core::StartTurnRequest,
        sequence: u64,
        model_routing: Option<protocol::TurnModelRouting>,
        precondition: Option<ash_core::ThreadEventPrecondition>,
    ) -> Self {
        Self {
            precondition,
            command_id: request.command_id,
            sequence,
            policy: request.policy_revision,
            command: protocol::ThreadCommand::StartTurn {
                context_policy: request.context_policy,
                kind: request.kind,
                instructions: Some(request.instructions),
                model: request.model,
                model_routing,
                reasoning_effort: request.reasoning_effort,
                advisor: request.advisor,
                activated_skills: request.activated_skills.clone(),
                host_activated_skills: Some(request.activated_skills),
                approval_mode: request.approval_mode,
                tool_mode: request.tool_mode,
                tool_profile: request.tool_profile.map(Box::new),
                input: request.input,
            },
        }
    }

    pub fn model_routing(&self) -> Option<protocol::TurnModelRouting> {
        match &self.command {
            protocol::ThreadCommand::StartTurn { model_routing, .. } => *model_routing,
            _ => unreachable!("workflow submissions only start control Turns"),
        }
    }

    pub fn request(&self) -> ash_core::StartTurnRequest {
        let protocol::ThreadCommand::StartTurn {
            context_policy,
            kind,
            instructions,
            model,
            reasoning_effort,
            advisor,
            activated_skills,
            approval_mode,
            tool_mode,
            tool_profile,
            input,
            ..
        } = &self.command
        else {
            unreachable!("workflow submissions only start control Turns")
        };
        ash_core::StartTurnRequest {
            context_policy: context_policy.clone(),
            command_id: self.command_id.clone(),
            expected_sequence: core_api::SequenceExpectation::Exact(self.sequence),
            model: model.clone(),
            reasoning_effort: *reasoning_effort,
            advisor: advisor.clone(),
            kind: *kind,
            instructions: instructions.clone().expect("frozen command instructions"),
            policy_revision: self.policy.clone(),
            approval_mode: *approval_mode,
            tool_mode: *tool_mode,
            tool_profile: tool_profile.as_deref().cloned(),
            activated_skills: activated_skills.clone(),
            input: input.clone(),
        }
    }
}

impl Work {
    pub fn start(id: String, task: String, sequence: u64) -> Self {
        Self {
            id,
            mode: Mode::Team,
            task,
            anchor_sequence: sequence,
            status: Status::Active,
            attempts: Vec::new(),
        }
    }

    pub fn apply(mut self, action: &Action) -> Result<Transition, CoreError> {
        let mut cancel = Vec::new();
        let feedback = match action {
            Action::Status => None,
            Action::Cancel => {
                if self.status == Status::Active {
                    cancel.extend(
                        self.attempts
                            .last()
                            .map(|attempt| attempt.delegation.clone()),
                    );
                    self.status = Status::Cancelled;
                }
                None
            }
            Action::Start(_) => Some(String::new()),
            Action::Resume(answer) => {
                if self.status != Status::Active {
                    return Err(invalid("This work has ended; start a new work with a task"));
                }
                Some(answer.clone())
            }
        };
        let launch = if let Some(feedback) = feedback {
            if let Some(current) = self
                .attempts
                .last()
                .filter(|attempt| attempt.candidate.is_none())
            {
                Some(current.revision)
            } else {
                let revision = u32::try_from(self.attempts.len() + 1)
                    .map_err(|_| invalid("Too many workflow attempts"))?;
                self.attempts.push(Attempt {
                    revision,
                    delegation: DelegationId::new(format!("workflow:{}:{revision}", self.id))
                        .map_err(|error| invalid(&error.to_string()))?,
                    parent_turn: None,
                    candidate: None,
                    feedback,
                });
                Some(revision)
            }
        } else {
            None
        };
        Ok(Transition {
            work: self,
            launch,
            cancel,
        })
    }

    pub fn context(&self, attempt: &Attempt) -> Result<String, CoreError> {
        serde_json::to_string(&serde_json::json!({
            "work": self.id, "task": self.task, "anchor_sequence": self.anchor_sequence,
            "candidate_revision": attempt.revision, "user_feedback": attempt.feedback,
            "previous_candidate": self.attempts.iter().rev().find(|previous| previous.revision < attempt.revision)
                .map(|previous| serde_json::json!({"revision": previous.revision, "candidate": previous.candidate})),
        })).map_err(|error| CoreError::Journal(error.to_string()))
    }

    pub fn render(&self) -> String {
        let state = match self.status {
            Status::Completed => "completed",
            Status::Cancelled => "cancelled",
            Status::Active => "active",
        };
        let mut result = format!("Team {} · {state}\n", self.id);
        if let Some(attempt) = self.attempts.last() {
            result.push_str(&format!(
                "Candidate revision {} · Agent delegation {}\n",
                attempt.revision, attempt.delegation
            ));
            if let Some(candidate) = &attempt.candidate {
                result.push_str(&format!(
                    "{:?}\n\n{}\n",
                    candidate.outcome, candidate.content
                ));
            } else if self.status == Status::Active {
                result.push_str("Agent running. Read progress with /team status.");
            }
        }
        result
    }
}

pub(crate) fn invalid(message: &str) -> CoreError {
    CoreError::InvalidInput(message.into())
}
