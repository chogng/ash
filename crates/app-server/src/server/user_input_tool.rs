use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_async_utils::CancellationToken;
use ash_core::ToolInteractionService;
use ash_core::ToolService;
use ash_core::ToolServiceFuture;
use ash_core::ToolUserInputOutcome;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::CapabilitySet;
use ash_protocol::RequestUserInput;
use ash_protocol::ToolCall;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolName;
use ash_protocol::UserInputOption;
use ash_protocol::UserInputPreview;
use ash_protocol::UserInputQuestion;
use ash_protocol::UserInputValidation;
use core_api::CoreError;
use serde::Deserialize;
use serde_json::Value;
use serde_json::json;
use std::sync::Arc;

pub(crate) const NAME: &str = "request_user_input";
pub(crate) const ASYNC_NAME: &str = "request_user_input_async";
pub(crate) const MESSAGE_NAME: &str = "send_message_to_user_async";
const CHOICE: &str = "ash.choice";

pub(super) struct UserInputTool(pub(super) ActionPolicyRevision);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Choice {
    question: String,
    options: Vec<ChoiceOption>,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum ChoiceOption {
    Label(String),
    Detailed {
        label: String,
        description: String,
        preview: Option<UserInputPreview>,
    },
}

impl Choice {
    fn parse(arguments: &Value) -> Result<UserInputQuestion, CoreError> {
        let choice: Self = serde_json::from_value(arguments.clone())
            .map_err(|error| CoreError::InvalidInput(error.to_string()))?;
        let valid = |text: &str, max| {
            !text.is_empty()
                && text.trim() == text
                && text.chars().count() <= max
                && !text.contains(char::is_control)
        };
        if !valid(&choice.question, 240) || !matches!(choice.options.len(), 0 | 2..=4) {
            return Err(CoreError::InvalidInput(
                "Provide one short question with 2 to 4 options or an empty list for text.".into(),
            ));
        }
        let mut options = Vec::<UserInputOption>::new();
        for entry in choice.options {
            let (label, description, preview) = match entry {
                ChoiceOption::Label(label) => (label, String::new(), None),
                ChoiceOption::Detailed {
                    label,
                    description,
                    preview,
                } => (label, description, preview),
            };
            if !valid(&label, 60)
                || options.iter().any(|other| other.label == label)
                || (!description.is_empty() && !valid(&description, 160))
                || preview.as_ref().is_some_and(|p| {
                    !valid(&p.kind, 48)
                        || !p
                            .kind
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
                        || p.value.trim().is_empty()
                        || p.value.chars().count() > 1024
                        || p.value
                            .contains(|c: char| c.is_control() && !matches!(c, '\n' | '\t'))
                })
            {
                return Err(CoreError::InvalidInput(
                    "Use distinct short option labels and bounded declarative previews.".into(),
                ));
            }
            options.push(UserInputOption {
                label,
                description,
                preview,
            });
        }
        Ok(UserInputQuestion {
            id: CHOICE.into(),
            header: String::new(),
            question: choice.question,
            required: true,
            allow_free_form: options.is_empty(),
            validation: options.is_empty().then(|| UserInputValidation::String {
                min: Some("1".into()),
                max: Some("4096".into()),
            }),
            options,
        })
    }
}

fn answer(question: &UserInputQuestion, outcome: ToolUserInputOutcome) -> Result<Value, CoreError> {
    match outcome {
        ToolUserInputOutcome::Answered(response) => {
            let value = response
                .answers
                .get(&question.id)
                .filter(|a| {
                    if question.allow_free_form {
                        !a.value.trim().is_empty() && a.value.chars().count() <= 4096
                    } else {
                        question
                            .options
                            .iter()
                            .any(|option| option.label == a.value)
                    }
                })
                .ok_or_else(|| {
                    CoreError::InvalidInput("Invalid answer for this question".into())
                })?;
            Ok(json!({ "answer": value.value }))
        }
        ToolUserInputOutcome::Cancelled(_) => Ok(json!({ "cancelled": true })),
    }
}

fn message_text(arguments: &Value) -> Result<&str, CoreError> {
    arguments
        .as_object()
        .filter(|args| args.len() == 1)
        .and_then(|args| args.get("message"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .ok_or_else(|| {
            CoreError::InvalidInput("Provide a nonempty message and no other arguments".into())
        })
}

async fn ask(
    call: &ToolCall,
    interactions: &dyn ToolInteractionService,
) -> Result<ToolExecutionOutput, CoreError> {
    if call.name.as_str() == MESSAGE_NAME {
        interactions
            .send_message_to_user_async(message_text(&call.arguments)?.to_owned())
            .await?;
        return Ok(ToolExecutionOutput::Success(
            json!({"accepted": true}).to_string(),
        ));
    }
    let question = Choice::parse(&call.arguments)?;
    let request = RequestUserInput {
        questions: vec![question],
        plan_review: None,
    };
    let result = match call.name.as_str() {
        NAME => {
            let outcome = interactions
                .request_user_input_async(request.clone())
                .await?;
            answer(&request.questions[0], outcome)?
        }
        // The committed result is the durable prompt. A later reply is a normal
        // user message, never a second result or a pending approval on the Turn.
        ASYNC_NAME => json!({ "accepted": true, "request": request, "id": call.id }),
        _ => return Err(CoreError::Policy("Unknown question tool".into())),
    };
    Ok(ToolExecutionOutput::Success(result.to_string()))
}

impl ToolService for UserInputTool {
    fn tool_set(&self, _: &ToolName) -> Option<&'static str> {
        Some("agent.control")
    }

    fn tool_category(&self, _: &ToolName) -> Option<ash_protocol::ToolCategory> {
        Some(ash_protocol::ToolCategory::Agent)
    }

    fn definitions(&self) -> Vec<ToolDefinition> {
        let parameters = json!({
            "type": "object",
            "properties": {
                "question": { "type": "string", "maxLength": 240 },
                "options": {
                    "type": "array", "maxItems": 4,
                    "items": { "anyOf": [
                        { "type": "string", "maxLength": 60 },
                        {
                            "type": "object",
                            "properties": {
                                "label": { "type": "string", "maxLength": 60 },
                                "description": { "type": "string", "maxLength": 160 },
                                "preview": { "anyOf": [
                                    {
                                        "type": "object",
                                        "properties": {
                                            "kind": { "type": "string", "maxLength": 48 },
                                            "value": { "type": "string", "maxLength": 1024 }
                                        },
                                        "required": ["kind", "value"],
                                        "additionalProperties": false
                                    },
                                    { "type": "null" }
                                ] }
                            },
                            "required": ["label", "description", "preview"],
                            "additionalProperties": false
                        }
                    ] }
                }
            },
            "required": ["question", "options"],
            "additionalProperties": false
        });
        [
            (NAME, crate::tool_descriptions::REQUEST_USER_INPUT),
            (
                ASYNC_NAME,
                crate::tool_descriptions::REQUEST_USER_INPUT_ASYNC,
            ),
        ]
        .into_iter()
        .map(|(name, description)| ToolDefinition {
            name: ToolName::new(name).expect("static tool name is valid"),
            description: description.into(),
            parameters: parameters.clone(),
            strict: true,
        })
        .chain([ToolDefinition {
            name: ToolName::new(MESSAGE_NAME).expect("static tool name is valid"),
            description: crate::tool_descriptions::SEND_MESSAGE_TO_USER_ASYNC.into(),
            parameters: json!({
                "type": "object",
                "properties": { "message": { "type": "string", "minLength": 1 } },
                "required": ["message"],
                "additionalProperties": false
            }),
            strict: true,
        }])
        .collect()
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a ash_core::ToolExecutionFacts,
    ) -> ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move {
            let description = match call.name.as_str() {
                NAME | ASYNC_NAME => {
                    Choice::parse(&call.arguments)?;
                    "ask the user to choose an option"
                }
                MESSAGE_NAME => {
                    message_text(&call.arguments)?;
                    "show an update in the current conversation"
                }
                _ => {
                    return Err(CoreError::Policy(format!(
                        "tool is not available: {}",
                        call.name
                    )));
                }
            };
            let canonical =
                serde_json::to_vec(&json!({"tool":call.name,"arguments":call.arguments}))
                    .map_err(|error| CoreError::Policy(error.to_string()))?;
            Ok(ActionReviewRequest::new(
                ResolvedAction::new(
                    ActionDigest::from_canonical_bytes(canonical),
                    ActionKind::SystemOperation,
                    description,
                    CapabilitySet::new([]),
                ),
                ActionProvenance::new(ActionSource::BuiltInTool, call.name.as_str()),
                SandboxCompatibility::NotApplicable {
                    reason: "Only communicates with the current user in this turn".into(),
                },
                self.0.clone(),
            ))
        })
    }

    fn execute_async<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a ash_core::ToolAuthorization,
        cancellation: &'a CancellationToken,
        _: &'a ash_core::ToolExecutionFacts,
        interactions: Arc<dyn ToolInteractionService>,
        _: &'a mut dyn ash_core::ToolOutputSink,
    ) -> ToolServiceFuture<'a> {
        Box::pin(async move {
            cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
            ask(call, interactions.as_ref()).await
        })
    }
}

#[cfg(test)]
#[path = "user_input_tool_tests.rs"]
mod tests;
