use std::sync::Arc;
use std::sync::Mutex;

use ash_async_utils::CancellationSource;
use ash_attachments::Attachments;
use ash_protocol::ContentPart;
use ash_protocol::ImageDetail;
use ash_protocol::InputItem;
use ash_protocol::ModelRequest;
use ash_protocol::ModelResponse;
use ash_protocol::ResponseItem;
use ash_protocol::StopReason;
use ash_utils_image::PromptImageResizeLimits;

use super::AttachmentModelService;
use crate::ContextTokenMeasurementOutcome;
use crate::CoreError;
use crate::ModelSelection;
use crate::ModelService;
use crate::PromptImageDetailLimits;
use attachment_store::FileAttachmentStore;

#[tokio::test]
async fn provider_receives_ephemeral_data_url_instead_of_durable_attachment_reference() {
    let attachments = Arc::new(Attachments::in_memory());
    let attachment = attachments
        .import_data_url(&crate::test_image::one_pixel_png_data_url())
        .unwrap();
    let mut request = ModelRequest::text("describe this image");
    let InputItem::Message(message) = &mut request.input[0] else {
        panic!("text request must contain one message");
    };
    message.content.push(ContentPart::ImageAttachment {
        attachment,
        detail: ImageDetail::High,
    });
    let provider = Arc::new(RecordingModel::default());
    let service = AttachmentModelService::new(provider.clone(), attachments);

    service
        .execute_async(
            ModelSelection::ConfiguredDefault,
            &request,
            &CancellationSource::new().token(),
            None,
        )
        .await
        .unwrap();

    assert!(matches!(
        &provider.request.lock().unwrap().as_ref().unwrap().input[0],
        InputItem::Message(message)
            if matches!(
                &message.content[1],
                ContentPart::ImageUrl { url, detail: ImageDetail::High }
                    if url.starts_with("data:image/png;base64,")
            )
    ));
    assert!(matches!(
        &request.input[0],
        InputItem::Message(message)
            if matches!(&message.content[1], ContentPart::ImageAttachment { .. })
    ));
}

#[tokio::test]
async fn audio_is_materialized_only_in_the_provider_request() {
    let attachments = Arc::new(Attachments::in_memory());
    let attachment = attachments
        .import_audio_bytes(
            include_bytes!("../../utils/audio/tests/fixtures/tone.wav").to_vec(),
            ash_protocol::AudioMediaType::Wav,
        )
        .unwrap();
    let mut request = ModelRequest::text("describe the recording");
    let InputItem::Message(message) = &mut request.input[0] else {
        panic!("expected message")
    };
    message
        .content
        .push(ContentPart::AudioAttachment { attachment });
    let original = request.clone();
    let provider = Arc::new(RecordingModel::default());
    let service = AttachmentModelService::new(provider.clone(), attachments);
    service
        .execute_async(
            ModelSelection::ConfiguredDefault,
            &request,
            &CancellationSource::new().token(),
            None,
        )
        .await
        .unwrap();
    assert_eq!(request, original);
    let captured = provider.request.lock().unwrap();
    let InputItem::Message(message) = &captured.as_ref().unwrap().input[0] else {
        panic!("expected message")
    };
    assert!(
        matches!(&message.content[1], ContentPart::AudioUrl { url } if url.starts_with("data:audio/wav;base64,"))
    );
}

#[tokio::test]
async fn inline_audio_measurement_and_invocation_do_not_write_attachment_storage() {
    let root = tempfile::tempdir().unwrap();
    let attachments = Arc::new(Attachments::new(Arc::new(
        FileAttachmentStore::open(root.path()).unwrap(),
    )));
    let source = audio::load_bytes(
        include_bytes!("../../utils/audio/tests/fixtures/tone.wav")
            .as_slice()
            .into(),
        audio::AudioFormat::Wav,
    )
    .unwrap()
    .data_url();
    let mut request = ModelRequest::text("describe the recording");
    let InputItem::Message(message) = &mut request.input[0] else {
        panic!("expected message")
    };
    message.content.push(ContentPart::AudioUrl { url: source });
    let original = request.clone();
    let provider = Arc::new(RecordingModel::default());
    let service = AttachmentModelService::new(provider.clone(), attachments);
    let cancellation = CancellationSource::new().token();

    service
        .measure_input_async(ModelSelection::ConfiguredDefault, &request, &cancellation)
        .await
        .unwrap();
    assert_eq!(provider.request.lock().unwrap().as_ref(), Some(&original));
    assert!(std::fs::read_dir(root.path()).unwrap().next().is_none());

    service
        .execute_async(
            ModelSelection::ConfiguredDefault,
            &request,
            &cancellation,
            None,
        )
        .await
        .unwrap();
    assert_eq!(provider.request.lock().unwrap().as_ref(), Some(&original));
    assert!(std::fs::read_dir(root.path()).unwrap().next().is_none());
    assert_eq!(request, original);

    let InputItem::Message(message) = &mut request.input[0] else {
        panic!("expected message")
    };
    message.content[1] = ContentPart::AudioUrl {
        url: "data:audio/wav;base64,Y29ycnVwdA==".into(),
    };
    *provider.request.lock().unwrap() = None;
    assert!(
        service
            .measure_input_async(ModelSelection::ConfiguredDefault, &request, &cancellation)
            .await
            .is_err()
    );
    assert!(
        service
            .execute_async(
                ModelSelection::ConfiguredDefault,
                &request,
                &cancellation,
                None
            )
            .await
            .is_err()
    );
    assert!(provider.request.lock().unwrap().is_none());
    assert!(std::fs::read_dir(root.path()).unwrap().next().is_none());
}

#[tokio::test]
async fn selected_model_policy_downsamples_only_the_provider_request_clone() {
    let attachments = Arc::new(Attachments::in_memory());
    let attachment = attachments
        .import_bytes(test_png(2_400, 1_200), ash_protocol::ImageMediaType::Png)
        .unwrap();
    let mut request = ModelRequest::text("describe this image");
    let InputItem::Message(message) = &mut request.input[0] else {
        panic!("text request must contain one message");
    };
    message.content.push(ContentPart::ImageAttachment {
        attachment: attachment.clone(),
        detail: ImageDetail::Auto,
    });
    let limited = PromptImageResizeLimits::new(1_000, 1_000);
    let provider = Arc::new(RecordingModel::with_policy(PromptImageDetailLimits::new(
        limited, limited, limited, limited,
    )));
    let service = AttachmentModelService::new(provider.clone(), attachments.clone());

    service
        .execute_async(
            ModelSelection::ConfiguredDefault,
            &request,
            &CancellationSource::new().token(),
            None,
        )
        .await
        .unwrap();

    let recorded = provider.request.lock().unwrap();
    let InputItem::Message(message) = &recorded.as_ref().unwrap().input[0] else {
        panic!("recorded request must contain the user message");
    };
    let ContentPart::ImageUrl { url, .. } = &message.content[1] else {
        panic!("provider request must materialize the attachment");
    };
    let image = ash_utils_image::load_data_url_for_prompt(
        url,
        ash_utils_image::PromptImagePolicy::for_mode(ash_utils_image::PromptImageMode::Original),
    )
    .unwrap();
    assert!(image.width <= 1_000);
    assert!(image.height <= 1_000);
    assert_eq!((attachment.width, attachment.height), (2_400, 1_200));
    assert!(attachments.verify(&attachment).is_ok());
    assert!(matches!(
        &request.input[0],
        InputItem::Message(message)
            if matches!(&message.content[1], ContentPart::ImageAttachment { attachment: durable, .. } if durable == &attachment)
    ));
}

#[tokio::test]
async fn legacy_inline_data_urls_use_the_same_ephemeral_provider_policy() {
    let source_url = ash_utils_image::data_url_from_bytes("image/png", &test_png(2_400, 1_200));
    let mut request = ModelRequest::text("describe this legacy image");
    let InputItem::Message(message) = &mut request.input[0] else {
        panic!("text request must contain one message");
    };
    message.content.push(ContentPart::ImageUrl {
        url: source_url.clone(),
        detail: ImageDetail::Auto,
    });
    let limited = PromptImageResizeLimits::new(1_000, 1_000);
    let provider = Arc::new(RecordingModel::with_policy(PromptImageDetailLimits::new(
        limited, limited, limited, limited,
    )));
    let service = AttachmentModelService::new(provider.clone(), Arc::new(Attachments::in_memory()));

    service
        .execute_async(
            ModelSelection::ConfiguredDefault,
            &request,
            &CancellationSource::new().token(),
            None,
        )
        .await
        .unwrap();

    let recorded = provider.request.lock().unwrap();
    let InputItem::Message(message) = &recorded.as_ref().unwrap().input[0] else {
        panic!("recorded request must contain the user message");
    };
    let ContentPart::ImageUrl { url, .. } = &message.content[1] else {
        panic!("provider request must retain an inline image URL");
    };
    let image = ash_utils_image::load_data_url_for_prompt(
        url,
        ash_utils_image::PromptImagePolicy::for_mode(ash_utils_image::PromptImageMode::Original),
    )
    .unwrap();
    assert!(image.width <= 1_000);
    assert!(image.height <= 1_000);
    assert!(matches!(
        &request.input[0],
        InputItem::Message(message)
            if matches!(&message.content[1], ContentPart::ImageUrl { url, .. } if url == &source_url)
    ));
}

#[tokio::test]
async fn text_only_turns_skip_previous_tool_images_before_measurement_and_execution() {
    let attachments = Arc::new(Attachments::in_memory());
    let data = crate::test_image::one_pixel_png_data_url();
    let attachment = attachments.import_data_url(&data).unwrap();
    let provider = Arc::new(RecordingModel {
        image_support: ash_protocol::CapabilitySupport::Unsupported,
        ..RecordingModel::default()
    });
    let service = AttachmentModelService::new(provider.clone(), attachments.clone());
    let mut request = ModelRequest::text("check a previous citation");
    let InputItem::Message(user) = &mut request.input[0] else {
        unreachable!()
    };
    user.content.push(ContentPart::ImageUrl {
        url: data,
        detail: ImageDetail::Auto,
    });
    let result = ash_protocol::ToolResult {
        call_id: ash_protocol::ToolCallId::new("image").unwrap(),
        name: ash_protocol::ToolName::new("web_read").unwrap(),
        content: vec![
            ContentPart::ImageAttachment {
                attachment,
                detail: ImageDetail::High,
            },
            ContentPart::ImageUrl {
                url: "data:image/png;base64,invalid".into(),
                detail: ImageDetail::Auto,
            },
        ],
        is_error: false,
    };
    let mut mixed = result.clone();
    mixed.call_id = ash_protocol::ToolCallId::new("mixed").unwrap();
    mixed
        .content
        .insert(0, ContentPart::Text("citation".into()));
    request.input.push(InputItem::ToolResult(result));
    request.input.push(InputItem::ToolResult(mixed));
    let original = request.input.clone();
    let token = CancellationSource::new().token();
    service
        .measure_input_async(ModelSelection::ConfiguredDefault, &request, &token)
        .await
        .unwrap();
    let measured = provider.request.lock().unwrap().take().unwrap();
    service
        .execute_async(ModelSelection::ConfiguredDefault, &request, &token, None)
        .await
        .unwrap();
    let sent = provider.request.lock().unwrap().take().unwrap();
    assert_eq!(sent.input, measured.input);
    assert_eq!(request.input, original);
    assert!(
        matches!(&sent.input[0], InputItem::Message(m) if matches!(&m.content[1], ContentPart::ImageUrl { .. }))
    );
    assert!(
        matches!(&sent.input[1], InputItem::ToolResult(r) if matches!(r.content.as_slice(), [ContentPart::Text(note)] if note.contains("omitted")))
    );
    assert!(
        matches!(&sent.input[2], InputItem::ToolResult(r) if matches!(r.content.as_slice(), [ContentPart::Text(text), ContentPart::Text(_)] if text == "citation"))
    );
    // The original attachment is still available to subsequent vision turns.
    let vision = Arc::new(RecordingModel::default());
    let service = AttachmentModelService::new(vision.clone(), attachments);
    request.input.truncate(2);
    let InputItem::ToolResult(result) = &mut request.input[1] else {
        unreachable!()
    };
    result.content.truncate(1);
    service
        .execute_async(ModelSelection::ConfiguredDefault, &request, &token, None)
        .await
        .unwrap();
    let sent = vision.request.lock().unwrap().take().unwrap();
    assert!(
        matches!(&sent.input[1], InputItem::ToolResult(r) if matches!(r.content.as_slice(), [ContentPart::ImageUrl { .. }]))
    );
}

struct RecordingModel {
    request: Mutex<Option<ModelRequest>>,
    image_policy: PromptImageDetailLimits,
    image_support: ash_protocol::CapabilitySupport,
}

impl Default for RecordingModel {
    fn default() -> Self {
        Self {
            request: Mutex::new(None),
            image_policy: PromptImageDetailLimits::default(),
            image_support: ash_protocol::CapabilitySupport::Supported,
        }
    }
}

impl RecordingModel {
    fn with_policy(image_policy: PromptImageDetailLimits) -> Self {
        Self {
            request: Mutex::new(None),
            image_policy,
            image_support: ash_protocol::CapabilitySupport::Supported,
        }
    }
}

#[async_trait::async_trait]
impl ModelService for RecordingModel {
    fn tool_image_support(&self) -> ash_protocol::CapabilitySupport {
        self.image_support
    }

    fn measure_input_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a ash_async_utils::CancellationToken,
    ) -> core_api::MeasurementFuture<'a> {
        Box::pin(async move {
            *self.request.lock().unwrap() = Some(request.clone());
            Ok(ContextTokenMeasurementOutcome::Unavailable)
        })
    }

    async fn image_input_policy(
        &self,
        _: ModelSelection<'_>,
    ) -> Result<PromptImageDetailLimits, CoreError> {
        Ok(self.image_policy)
    }

    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a ash_async_utils::CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            *self.request.lock().unwrap() = Some(request.clone());
            Ok(ModelResponse {
                output: vec![ResponseItem::Text("ok".into())],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

fn test_png(width: u32, height: u32) -> Vec<u8> {
    let image = image::DynamicImage::new_rgba8(width, height);
    let mut encoded = std::io::Cursor::new(Vec::new());
    image
        .write_to(&mut encoded, image::ImageFormat::Png)
        .unwrap();
    encoded.into_inner()
}
