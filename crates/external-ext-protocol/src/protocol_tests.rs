use serde_json::json;

use super::ActivateParams;
use super::ActivateResult;
use super::ExtensionCapability;
use super::ExtensionHostRequest;
use super::ExtensionHostResponse;
use super::ExtensionHostStdoutFrame;
use super::ExternalUriScheme;
use super::HostEventContext;
use super::HostOutputOperation;
use super::HostRequestKind;
use super::HostResponseKind;
use super::HostSuccess;
use super::InvokeParams;
use super::PackageBinding;
use super::RegistrationDescriptor;
use super::RegistrationKind;
use super::RequestContext;
use crate::ProtocolLimits;

fn activation() -> ActivateParams {
    ActivateParams {
        initialization: None,
        extension_id: "acme.review".into(),
        package: PackageBinding {
            package_id: "acme/review@1.0.0".into(),
            package_digest: format!("sha256:{}", "a".repeat(64)),
            entrypoint: "bin/review-host".into(),
        },
        runtime_api_version: 1,
        activation_events: vec!["onCommand:acme.review".into()],
        capabilities: vec![ExtensionCapability::Command],
    }
}

#[test]
fn mod_withdrawals_are_bounded_registration_ids() {
    let mut value = json!({
        "context": HostEventContext::new(1, 9), "revision": 1, "speechProviders": [],
        "retiredModRegistrations": ["ash.mod.counter"],
    });
    let valid = |value| {
        let event: super::ExtensionHostRegistrationEvent = serde_json::from_value(value).unwrap();
        event.validate(&ProtocolLimits::default()).is_ok()
    };
    assert!(valid(value.clone()));
    for invalid in ["review.command", "ash.mod.", "ash.mod.bad id"] {
        value["retiredModRegistrations"] = json!([invalid]);
        assert!(!valid(value.clone()));
    }
    value["retiredModRegistrations"] = json!(vec![
        "ash.mod.id";
        ProtocolLimits::default().maximum_registrations
            + 1
    ]);
    assert!(!valid(value));
}

#[test]
fn command_registrations_round_trip_metadata_and_validate_its_limits() {
    let request = ExtensionHostRequest {
        context: RequestContext::new(1, 1, 1),
        request: HostRequestKind::Activate(activation()),
    };
    let fixture = json!({"registrationId":"run","kind":"command","command":"acme.run","title":"Run","category":"Acme","enablement":"editorTextFocus","icon":"play","menus":[{"menu":"editor/title","when":"editorTextFocus","group":"navigation@1","alt":"acme.alternate"}]});
    let registration: RegistrationDescriptor = serde_json::from_value(fixture.clone()).unwrap();
    assert_eq!(serde_json::to_value(&registration).unwrap(), fixture);
    let response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![registration],
        })),
    };
    response
        .validate_for(&request, &ProtocolLimits::default())
        .unwrap();
    for (field, maximum) in [("menu", 128), ("when", 2048), ("group", 256), ("alt", 256)] {
        let mut invalid = fixture.clone();
        invalid["menus"][0][field] = json!("x".repeat(maximum + 1));
        assert_command_registration_rejected(&request, invalid);
    }
    for (field, maximum) in [("category", 512), ("enablement", 2048)] {
        let mut invalid = fixture.clone();
        invalid[field] = json!("x".repeat(maximum + 1));
        assert_command_registration_rejected(&request, invalid);
    }
    let mut invalid = fixture.clone();
    invalid["icon"] = json!("x".repeat(129));
    assert_command_registration_rejected(&request, invalid);
    let mut invalid = fixture.clone();
    invalid["menus"] = json!(vec![fixture["menus"][0].clone(); 65]);
    assert_command_registration_rejected(&request, invalid);
    let mut invalid = fixture;
    invalid["menus"][0]["ambientAuthority"] = json!(true);
    assert!(serde_json::from_value::<RegistrationDescriptor>(invalid).is_err());
}

fn assert_command_registration_rejected(
    request: &ExtensionHostRequest,
    fixture: serde_json::Value,
) {
    let registration: RegistrationDescriptor = serde_json::from_value(fixture).unwrap();
    let response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![registration],
        })),
    };
    assert!(
        response
            .validate_for(request, &ProtocolLimits::default())
            .is_err()
    );
}

#[test]
fn custom_text_editors_require_capability_and_bounded_valid_selectors() {
    for (capability, selectors, priority, accepted) in [
        (
            ExtensionCapability::CustomTextEditor,
            vec!["*.md".into()],
            "option",
            true,
        ),
        (
            ExtensionCapability::Command,
            vec!["*.md".into()],
            "option",
            false,
        ),
        (
            ExtensionCapability::CustomTextEditor,
            vec![],
            "default",
            false,
        ),
        (
            ExtensionCapability::CustomTextEditor,
            vec![String::new()],
            "default",
            false,
        ),
        (
            ExtensionCapability::CustomTextEditor,
            vec!["x".repeat(2049)],
            "default",
            false,
        ),
        (
            ExtensionCapability::CustomTextEditor,
            vec!["*.md".into(); 65],
            "default",
            false,
        ),
        (
            ExtensionCapability::CustomTextEditor,
            vec!["*.md".into()],
            "unknown",
            false,
        ),
    ] {
        let mut params = activation();
        params.capabilities = vec![capability];
        let request = ExtensionHostRequest {
            context: RequestContext::new(1, 2, 3),
            request: HostRequestKind::Activate(params),
        };
        let response = ExtensionHostResponse {
            context: request.context,
            response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
                registrations: vec![RegistrationDescriptor {
                    registration_id: "editor.markdown".into(),
                    kind: RegistrationKind::CustomTextEditor {
                        view_type: "editor.markdown".into(),
                        display_name: "Markdown".into(),
                        selectors,
                        priority: priority.into(),
                    },
                }],
            })),
        };
        assert_eq!(
            response
                .validate_for(&request, &ProtocolLimits::default())
                .is_ok(),
            accepted
        );
        let decoded: ExtensionHostResponse =
            serde_json::from_value(serde_json::to_value(&response).unwrap()).unwrap();
        assert_eq!(decoded, response);
    }
}

#[test]
fn reserved_ssh_registration_requires_product_authority() {
    let mut params = activation();
    params.capabilities = vec![ExtensionCapability::RemoteAuthorityResolver];
    let mut request = ExtensionHostRequest {
        context: RequestContext::new(1, 2, 3),
        request: HostRequestKind::Activate(params),
    };
    let response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![RegistrationDescriptor {
                registration_id: "remote:ssh".into(),
                kind: RegistrationKind::RemoteConnectionResolver {
                    authority_prefix: "ssh".into(),
                },
            }],
        })),
    };
    assert!(
        response
            .validate_for(&request, &ProtocolLimits::default())
            .is_err()
    );
    if let HostRequestKind::Activate(params) = &mut request.request {
        params
            .capabilities
            .push(ExtensionCapability::ProductRemoteAuthorityResolver);
    }
    response
        .validate_for(&request, &ProtocolLimits::default())
        .unwrap();
    let decoded: ExtensionHostRequest =
        serde_json::from_value(serde_json::to_value(&request).unwrap()).unwrap();
    assert_eq!(decoded, request);
}

#[test]
fn channel_and_link_registrations_require_their_declared_capabilities() {
    let registrations = [
        (
            ExtensionCapability::RemoteAuthorityResolver,
            RegistrationKind::RemoteConnectionResolver {
                authority_prefix: "team".into(),
            },
        ),
        (
            ExtensionCapability::ExternalUriOpener,
            RegistrationKind::ExternalUriOpener {
                schemes: vec![ExternalUriScheme::Http, ExternalUriScheme::Https],
                label: "Acme browser".into(),
            },
        ),
        (
            ExtensionCapability::DataChannel,
            RegistrationKind::DataChannel {
                channel_id: "editTelemetry".into(),
            },
        ),
        (
            ExtensionCapability::LinkPresentationProvider,
            RegistrationKind::LinkPresentationProvider {
                uri_pattern: "^https://example.com/issues/".into(),
                presentation_kind: "issue".into(),
            },
        ),
    ];
    for (capability, kind) in registrations {
        let mut params = activation();
        params.capabilities = vec![capability];
        let mut request = ExtensionHostRequest {
            context: RequestContext::new(1, 2, 3),
            request: HostRequestKind::Activate(params),
        };
        let response = ExtensionHostResponse {
            context: request.context,
            response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
                registrations: vec![RegistrationDescriptor {
                    registration_id: "subscription".into(),
                    kind,
                }],
            })),
        };
        response
            .validate_for(&request, &ProtocolLimits::default())
            .unwrap();
        let decoded: ExtensionHostResponse =
            serde_json::from_value(serde_json::to_value(&response).unwrap()).unwrap();
        assert_eq!(decoded, response);
        let mut unknown = serde_json::to_value(&response).unwrap();
        unknown["body"]["body"]["registrations"][0]["ambientAuthority"] = json!(true);
        assert!(serde_json::from_value::<ExtensionHostResponse>(unknown).is_err());
        if let HostRequestKind::Activate(params) = &mut request.request {
            params.capabilities = vec![ExtensionCapability::Command];
        }
        assert!(
            response
                .validate_for(&request, &ProtocolLimits::default())
                .is_err()
        );
    }
}

#[test]
fn link_registration_rejects_unknown_kinds_and_oversized_patterns() {
    let mut params = activation();
    params.capabilities = vec![ExtensionCapability::LinkPresentationProvider];
    let request = ExtensionHostRequest {
        context: RequestContext::new(1, 2, 3),
        request: HostRequestKind::Activate(params),
    };
    for (uri_pattern, presentation_kind) in [
        ("^https://example.com/".into(), "unknown".into()),
        ("x".repeat(2049), "issue".into()),
    ] {
        let response = ExtensionHostResponse {
            context: request.context,
            response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
                registrations: vec![RegistrationDescriptor {
                    registration_id: "issues".into(),
                    kind: RegistrationKind::LinkPresentationProvider {
                        uri_pattern,
                        presentation_kind,
                    },
                }],
            })),
        };
        assert!(
            response
                .validate_for(&request, &ProtocolLimits::default())
                .is_err()
        );
    }
}

#[test]
fn request_round_trip_preserves_all_stale_response_fences() {
    let request = ExtensionHostRequest {
        context: RequestContext::new(7, 3, 11),
        request: HostRequestKind::Invoke(InvokeParams {
            extension_id: "acme.review".into(),
            registration_id: "review.command".into(),
            registration_generation: None,
            operation: "execute".into(),
            payload: json!({"uri": "opaque-resource-1"}),
            deadline_unix_millis: 1000,
        }),
    };
    request.validate(&ProtocolLimits::default()).unwrap();
    let encoded = serde_json::to_string(&request).unwrap();
    let decoded: ExtensionHostRequest = serde_json::from_str(&encoded).unwrap();
    assert_eq!(decoded, request);
    assert!(!encoded.contains("registrationGeneration"));
    let mut speech = request.clone();
    let HostRequestKind::Invoke(params) = &mut speech.request else {
        unreachable!()
    };
    params.registration_generation = Some(3);
    speech.validate(&ProtocolLimits::default()).unwrap();
    assert_eq!(
        serde_json::from_str::<ExtensionHostRequest>(&serde_json::to_string(&speech).unwrap())
            .unwrap(),
        speech
    );
    let HostRequestKind::Invoke(params) = &mut speech.request else {
        unreachable!()
    };
    params.registration_generation = Some(0);
    assert!(speech.validate(&ProtocolLimits::default()).is_err());
    assert!(encoded.contains("\"protocolVersion\":1"));
    assert!(encoded.contains("\"incarnation\":3"));
    assert!(encoded.contains("\"activationGeneration\":11"));
}

#[test]
fn stdout_frame_distinguishes_unsolicited_output_from_correlated_responses() {
    let frame: ExtensionHostStdoutFrame = serde_json::from_value(json!({
        "protocolVersion": 1,
        "incarnation": 3,
        "activationGeneration": 9,
        "operation": "clear",
        "channelId": "review"
    }))
    .unwrap();

    assert!(matches!(
        frame,
        ExtensionHostStdoutFrame::Output(super::ExtensionHostOutputEvent {
            context: HostEventContext {
                incarnation: 3,
                activation_generation: 9,
                ..
            },
            operation: HostOutputOperation::Clear { channel_id }
        }) if channel_id == "review"
    ));
}

#[test]
fn activation_rejects_raw_or_escaping_entrypoint_paths() {
    for entrypoint in ["../host", "C:/host.exe", "/tmp/host", "bin\\host"] {
        let mut params = activation();
        params.package.entrypoint = entrypoint.into();
        let request = ExtensionHostRequest {
            context: RequestContext::new(1, 1, 1),
            request: HostRequestKind::Activate(params),
        };
        assert!(request.validate(&ProtocolLimits::default()).is_err());
    }
}

#[test]
fn response_must_match_request_incarnation_and_generation() {
    let request = ExtensionHostRequest {
        context: RequestContext::new(4, 8, 12),
        request: HostRequestKind::Activate(activation()),
    };
    let mut response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![RegistrationDescriptor {
                registration_id: "review.command".into(),
                kind: RegistrationKind::Command {
                    command: "acme.review".into(),
                    title: "Review".into(),
                    category: None,
                    enablement: None,
                    icon: None,
                    menus: Vec::new(),
                },
            }],
        })),
    };
    response
        .validate_for(&request, &ProtocolLimits::default())
        .unwrap();
    response.context.incarnation += 1;
    assert!(
        response
            .validate_for(&request, &ProtocolLimits::default())
            .is_err()
    );
}

#[test]
fn activation_registration_ids_are_unique_and_bounded() {
    let request = ExtensionHostRequest {
        context: RequestContext::new(4, 8, 12),
        request: HostRequestKind::Activate(activation()),
    };
    let duplicate = RegistrationDescriptor {
        registration_id: "same".into(),
        kind: RegistrationKind::DebugAdapter {
            debugger_type: "ash".into(),
        },
    };
    let response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![duplicate.clone(), duplicate],
        })),
    };
    assert!(
        response
            .validate_for(&request, &ProtocolLimits::default())
            .is_err()
    );
}

#[test]
fn activation_rejects_registration_outside_manifest_capability_ceiling() {
    let request = ExtensionHostRequest {
        context: RequestContext::new(4, 8, 12),
        request: HostRequestKind::Activate(activation()),
    };
    let response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![RegistrationDescriptor {
                registration_id: "review.debug".into(),
                kind: RegistrationKind::DebugAdapter {
                    debugger_type: "acme-review".into(),
                },
            }],
        })),
    };
    assert!(
        response
            .validate_for(&request, &ProtocolLimits::default())
            .is_err()
    );
}

#[test]
fn status_bar_activation_requires_its_own_declared_capability() {
    let mut request = ExtensionHostRequest {
        context: RequestContext::new(4, 8, 12),
        request: HostRequestKind::Activate(activation()),
    };
    let response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![RegistrationDescriptor {
                registration_id: "status".into(),
                kind: RegistrationKind::StatusBar {
                    revision: 1,
                    entries: vec![],
                },
            }],
        })),
    };
    assert!(
        response
            .validate_for(&request, &ProtocolLimits::default())
            .is_err()
    );
    let HostRequestKind::Activate(params) = &mut request.request else {
        unreachable!()
    };
    params.capabilities.push(ExtensionCapability::StatusBar);
    response
        .validate_for(&request, &ProtocolLimits::default())
        .unwrap();
}

#[test]
fn registration_fields_are_bounded_and_provider_sets_are_unique() {
    let mut params = activation();
    params.capabilities = vec![ExtensionCapability::LanguageProvider];
    let request = ExtensionHostRequest {
        context: RequestContext::new(4, 8, 12),
        request: HostRequestKind::Activate(params),
    };
    let response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![RegistrationDescriptor {
                registration_id: "review.language".into(),
                kind: RegistrationKind::LanguageProvider {
                    completion_trigger_characters: Vec::new(),
                    language_ids: vec!["rust".into(), "rust".into()],
                    operations: vec![
                        super::LanguageProviderOperation::Hover,
                        super::LanguageProviderOperation::Hover,
                    ],
                },
            }],
        })),
    };
    assert!(
        response
            .validate_for(&request, &ProtocolLimits::default())
            .is_err()
    );
}

#[test]
fn document_events_require_language_capability_and_completion_triggers_are_unique_characters() {
    for (capability, accepted) in [
        (ExtensionCapability::Command, false),
        (ExtensionCapability::LanguageProvider, true),
    ] {
        let mut params = activation();
        params.capabilities = vec![capability];
        let request = ExtensionHostRequest {
            context: RequestContext::new(4, 8, 12),
            request: HostRequestKind::Activate(params),
        };
        let response = ExtensionHostResponse {
            context: request.context,
            response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
                registrations: vec![RegistrationDescriptor {
                    registration_id: "documents".into(),
                    kind: RegistrationKind::TextDocumentEvents {},
                }],
            })),
        };
        assert_eq!(
            response
                .validate_for(&request, &ProtocolLimits::default())
                .is_ok(),
            accepted
        );
    }
    for (triggers, accepted) in [
        (vec![".", "😀"], true),
        (vec![".", "."], false),
        (vec!["ab"], false),
        (vec![""], false),
    ] {
        let mut params = activation();
        params.capabilities = vec![ExtensionCapability::LanguageProvider];
        let request = ExtensionHostRequest {
            context: RequestContext::new(4, 8, 12),
            request: HostRequestKind::Activate(params),
        };
        let response = ExtensionHostResponse {
            context: request.context,
            response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
                registrations: vec![RegistrationDescriptor {
                    registration_id: "completions".into(),
                    kind: RegistrationKind::LanguageProvider {
                        language_ids: vec!["rust".into()],
                        operations: vec![super::LanguageProviderOperation::Completion],
                        completion_trigger_characters: triggers
                            .into_iter()
                            .map(str::to_owned)
                            .collect(),
                    },
                }],
            })),
        };
        assert_eq!(
            response
                .validate_for(&request, &ProtocolLimits::default())
                .is_ok(),
            accepted
        );
    }
}

#[test]
fn invoke_response_payload_obeys_the_narrow_payload_quota() {
    let request = ExtensionHostRequest {
        context: RequestContext::new(7, 3, 11),
        request: HostRequestKind::Invoke(InvokeParams {
            extension_id: "acme.review".into(),
            registration_id: "review.command".into(),
            registration_generation: None,
            operation: "execute".into(),
            payload: json!({}),
            deadline_unix_millis: 1000,
        }),
    };
    let response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Invoked(super::InvokeResult {
            payload: json!({"value": "x".repeat(128)}),
        })),
    };
    let limits = ProtocolLimits {
        maximum_payload_bytes: 32,
        ..ProtocolLimits::default()
    };
    assert!(response.validate_for(&request, &limits).is_err());
}

#[test]
fn registration_variant_fields_serialize_in_camel_case() {
    let registration = RegistrationDescriptor {
        registration_id: "review.language".into(),
        kind: RegistrationKind::LanguageProvider {
            completion_trigger_characters: Vec::new(),
            language_ids: vec!["rust".into()],
            operations: vec![
                super::LanguageProviderOperation::ParameterHints,
                super::LanguageProviderOperation::InlayHints,
            ],
        },
    };

    let encoded = serde_json::to_value(registration).unwrap();

    assert_eq!(encoded["kind"], "languageProvider");
    assert_eq!(encoded["languageIds"], json!(["rust"]));
    assert_eq!(encoded["operations"][0], "parameterHints");
    assert!(encoded.get("language_ids").is_none());
}

#[test]
fn test_profile_provider_uses_the_provider_domain_vocabulary() {
    let registration = RegistrationDescriptor {
        registration_id: "review.tests".into(),
        kind: RegistrationKind::TestProfileProvider {
            provider_id: "acme.review".into(),
            label: "Acme Review".into(),
        },
    };

    assert_eq!(
        serde_json::to_value(registration).unwrap(),
        json!({
            "registrationId": "review.tests",
            "kind": "testProfileProvider",
            "providerId": "acme.review",
            "label": "Acme Review"
        })
    );
}

#[test]
fn external_uri_opener_rejects_empty_duplicate_and_privileged_schemes() {
    let mut params = activation();
    params.capabilities = vec![ExtensionCapability::ExternalUriOpener];
    let request = ExtensionHostRequest {
        context: RequestContext::new(1, 2, 3),
        request: HostRequestKind::Activate(params),
    };
    for schemes in [
        vec![],
        vec![ExternalUriScheme::Https, ExternalUriScheme::Https],
    ] {
        let response = ExtensionHostResponse {
            context: request.context,
            response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
                registrations: vec![RegistrationDescriptor {
                    registration_id: "browser".into(),
                    kind: RegistrationKind::ExternalUriOpener {
                        schemes,
                        label: "Acme browser".into(),
                    },
                }],
            })),
        };
        assert!(
            response
                .validate_for(&request, &ProtocolLimits::default())
                .is_err()
        );
    }
    for scheme in ["file", "javascript", "ash"] {
        assert!(serde_json::from_value::<RegistrationDescriptor>(json!({"registrationId":"browser","kind":"externalUriOpener","schemes":[scheme],"label":"Acme browser"})).is_err());
    }
}

#[test]
fn markdown_language_operations_round_trip() {
    for (operation, spelling) in [
        (super::LanguageProviderOperation::Diagnostics, "diagnostics"),
        (
            super::LanguageProviderOperation::SelectionRanges,
            "selectionRanges",
        ),
        (
            super::LanguageProviderOperation::DocumentHighlights,
            "documentHighlights",
        ),
        (
            super::LanguageProviderOperation::WorkspaceSymbols,
            "workspaceSymbols",
        ),
    ] {
        let encoded = serde_json::to_value(operation).unwrap();
        assert_eq!(encoded, serde_json::json!(spelling));
        assert_eq!(
            serde_json::from_value::<super::LanguageProviderOperation>(encoded).unwrap(),
            operation
        );
    }
}

#[test]
fn completion_triggers_round_trip_and_require_unique_single_characters() {
    let mut params = activation();
    params.capabilities = vec![ExtensionCapability::LanguageProvider];
    let request = ExtensionHostRequest {
        context: RequestContext::new(1, 2, 3),
        request: HostRequestKind::Activate(params),
    };
    for (operations, triggers, valid) in [
        (
            vec![super::LanguageProviderOperation::Completion],
            vec!["#", "/", "中"],
            true,
        ),
        (
            vec![super::LanguageProviderOperation::Completion],
            vec!["#", "#"],
            false,
        ),
        (
            vec![super::LanguageProviderOperation::Completion],
            vec![""],
            false,
        ),
        (
            vec![super::LanguageProviderOperation::Completion],
            vec!["##"],
            false,
        ),
        (
            vec![super::LanguageProviderOperation::Completion],
            vec!["\0"],
            false,
        ),
        (
            vec![super::LanguageProviderOperation::Hover],
            vec!["#"],
            false,
        ),
    ] {
        let response = ExtensionHostResponse {
            context: request.context,
            response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
                registrations: vec![RegistrationDescriptor {
                    registration_id: "markdown.language".into(),
                    kind: RegistrationKind::LanguageProvider {
                        language_ids: vec!["markdown".into()],
                        operations,
                        completion_trigger_characters: triggers
                            .iter()
                            .map(|value| (*value).into())
                            .collect(),
                    },
                }],
            })),
        };
        assert_eq!(
            response
                .validate_for(&request, &ProtocolLimits::default())
                .is_ok(),
            valid
        );
        if valid {
            let encoded = serde_json::to_value(&response).unwrap();
            assert_eq!(
                encoded["body"]["body"]["registrations"][0]["completionTriggerCharacters"],
                json!(triggers)
            );
            assert_eq!(
                serde_json::from_value::<ExtensionHostResponse>(encoded).unwrap(),
                response
            );
        }
    }
}

#[test]
fn debug_adapter_tracker_registrations_allow_multiple_factories_and_require_debug_capability() {
    let mut params = activation();
    params.capabilities = vec![ExtensionCapability::DebugAdapter];
    let result = ActivateResult {
        registrations: vec![
            RegistrationDescriptor {
                registration_id: "tracker.one".into(),
                kind: RegistrationKind::DebugAdapterTracker {
                    debugger_type: "*".into(),
                },
            },
            RegistrationDescriptor {
                registration_id: "tracker.two".into(),
                kind: RegistrationKind::DebugAdapterTracker {
                    debugger_type: "*".into(),
                },
            },
        ],
    };
    let request = ExtensionHostRequest {
        context: RequestContext::new(1, 2, 3),
        request: HostRequestKind::Activate(params.clone()),
    };
    let response = ExtensionHostResponse {
        context: request.context.clone(),
        response: HostResponseKind::Success(HostSuccess::Activated(result)),
    };
    response
        .validate_for(&request, &ProtocolLimits::default())
        .unwrap();
    let encoded = serde_json::to_value(&response).unwrap();
    let decoded: ExtensionHostResponse = serde_json::from_value(encoded).unwrap();
    assert_eq!(decoded, response);
    params.capabilities = vec![ExtensionCapability::Command];
    let request = ExtensionHostRequest {
        context: request.context,
        request: HostRequestKind::Activate(params),
    };
    assert!(
        response
            .validate_for(&request, &ProtocolLimits::default())
            .is_err()
    );
    assert!(serde_json::from_value::<RegistrationDescriptor>(json!({"registrationId":"tracker","kind":"debugAdapterTracker","debuggerType":"*","program":"forged"})).is_err());
}

#[test]
fn debug_configuration_providers_require_debug_capability_and_valid_trigger_kind() {
    let mut params = activation();
    let mut request = ExtensionHostRequest {
        context: RequestContext::new(1, 2, 3),
        request: HostRequestKind::Activate(params.clone()),
    };
    let mut response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![1, 2]
                .into_iter()
                .map(|trigger_kind| RegistrationDescriptor {
                    registration_id: format!("debug-config-{trigger_kind}"),
                    kind: RegistrationKind::DebugConfigurationProvider {
                        debugger_type: "example".into(),
                        trigger_kind,
                    },
                })
                .collect(),
        })),
    };
    let limits = ProtocolLimits::default();
    assert!(response.validate_for(&request, &limits).is_err());
    params.capabilities = vec![ExtensionCapability::DebugAdapter];
    request.request = HostRequestKind::Activate(params);
    response.validate_for(&request, &limits).unwrap();
    let encoded = serde_json::to_value(&response).unwrap();
    assert_eq!(
        serde_json::from_value::<ExtensionHostResponse>(encoded.clone()).unwrap(),
        response
    );
    let mut unknown = encoded;
    unknown["body"]["body"]["registrations"][0]["ambientAuthority"] = json!(true);
    assert!(serde_json::from_value::<ExtensionHostResponse>(unknown).is_err());
    if let HostResponseKind::Success(HostSuccess::Activated(result)) = &mut response.response {
        result.registrations[0].kind = RegistrationKind::DebugConfigurationProvider {
            debugger_type: "example".into(),
            trigger_kind: 3,
        };
    }
    assert!(response.validate_for(&request, &limits).is_err());
}

#[test]
fn activation_initialization_requires_bounded_window_facts_and_preserves_absence() {
    let mut params = activation();
    assert!(
        serde_json::to_value(&params)
            .unwrap()
            .get("initialization")
            .is_none()
    );
    let snapshot = super::ExtensionHostInitialization {
        language: Some("zh-cn".into()),
        localization: None,
        workspace_folders: vec![super::ExtensionWorkspaceFolder {
            uri: "file:///workspace".into(),
            name: "Workspace".into(),
            index: 0,
        }],
        workspace_name: Some("Workspace".into()),
        workspace_file: None,
        configuration_values: json!({"enabled": false}),
        configuration_data: json!({"defaults": {}}),
    };
    params.initialization = Some(snapshot.clone());
    let encoded = serde_json::to_value(&params).unwrap();
    assert_eq!(
        serde_json::from_value::<ActivateParams>(encoded).unwrap(),
        params
    );
    assert!(
        serde_json::to_value(&snapshot)
            .unwrap()
            .get("localization")
            .is_none()
    );
    let mut translated = snapshot.clone();
    translated.localization = Some(serde_json::from_value(json!({
        "uri":"data:application/json,%7B%7D", "bundle":{"Hello":"你好"}, "package":{"title":"标题"}
    })).unwrap());
    assert!(translated.validate().is_ok());
    let mut inline_catalog = translated.clone();
    inline_catalog.localization.as_mut().unwrap().uri =
        format!("data:application/json,%22{}%22", "%E4%BD%A0".repeat(6000));
    assert!(inline_catalog.validate().is_ok());
    let mut oversized = inline_catalog.clone();
    oversized.localization.as_mut().unwrap().uri =
        format!("data:application/json,{}", "x".repeat(512 * 1024));
    assert!(oversized.validate().is_err());
    for uri in [
        format!("file:///{}", "x".repeat(32768)),
        "data:application/json,invalid\nuri".to_owned(),
    ] {
        let mut invalid = inline_catalog.clone();
        invalid.localization.as_mut().unwrap().uri = uri;
        assert!(invalid.validate().is_err());
    }
    assert_eq!(
        serde_json::from_value::<super::ExtensionHostInitialization>(
            serde_json::to_value(&translated).unwrap()
        )
        .unwrap(),
        translated
    );
    for (key, value) in [("", "value".to_owned()), ("key", "x".repeat(65537))] {
        let mut invalid = translated.clone();
        invalid
            .localization
            .as_mut()
            .unwrap()
            .bundle
            .insert(key.into(), value);
        assert!(invalid.validate().is_err());
    }
    let mut invalid = serde_json::to_value(&translated).unwrap();
    invalid["localization"]["bundle"]["Hello"] = json!(42);
    assert!(serde_json::from_value::<super::ExtensionHostInitialization>(invalid).is_err());
    assert!(snapshot.validate().is_ok());
    for mutate in [0, 1, 2, 3, 4, 5, 6] {
        let mut invalid = snapshot.clone();
        match mutate {
            0 => invalid.workspace_folders[0].index = 1,
            1 => invalid.configuration_values = json!([]),
            2 => invalid.workspace_folders[0].uri = "invalid\nuri".into(),
            3 => invalid.configuration_values = json!({"large": "x".repeat(512 * 1024)}),
            4 => invalid.language = Some(String::new()),
            5 => invalid.language = Some("../other".into()),
            6 => invalid.language = Some("x".repeat(65)),
            _ => unreachable!(),
        }
        assert!(invalid.validate().is_err());
    }
    let mut legacy = serde_json::to_value(&snapshot).unwrap();
    legacy.as_object_mut().unwrap().remove("language");
    let legacy: super::ExtensionHostInitialization = serde_json::from_value(legacy).unwrap();
    assert_eq!(legacy.language, None);
    assert!(legacy.validate().is_ok());
}

#[test]
fn window_fact_observers_do_not_borrow_an_execution_capability() {
    let mut params = activation();
    params.capabilities.clear();
    let request = ExtensionHostRequest {
        context: RequestContext::new(1, 2, 3),
        request: HostRequestKind::Activate(params),
    };
    let response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![
                RegistrationDescriptor {
                    registration_id: "window.facts".into(),
                    kind: RegistrationKind::WorkspaceEvents {},
                },
                RegistrationDescriptor {
                    registration_id: "output.levels".into(),
                    kind: RegistrationKind::OutputEvents {},
                },
            ],
        })),
    };
    response
        .validate_for(&request, &ProtocolLimits::default())
        .unwrap();
    let mut wire = serde_json::to_value(&response).unwrap();
    wire["body"]["body"]["registrations"][0]["connectionId"] = json!(42);
    assert!(serde_json::from_value::<ExtensionHostResponse>(wire).is_err());
}

#[test]
fn remote_authorities_are_bounded_and_credentials_are_not_part_of_the_request() {
    for authority in ["ssh+build", "team+linux"] {
        let request = crate::ExtensionClientRequest {
            context: RequestContext::new(1, 2, 3),
            call_id: 1,
            operation: crate::ExtensionClientOperation::OpenRemoteConnection {
                authority: authority.into(),
            },
        };
        request.validate(&ProtocolLimits::default()).unwrap();
    }
    for authority in ["ssh+", "SSH+build", "team", "team+build\n"] {
        let request = crate::ExtensionClientRequest {
            context: RequestContext::new(1, 2, 3),
            call_id: 1,
            operation: crate::ExtensionClientOperation::OpenRemoteConnection {
                authority: authority.into(),
            },
        };
        assert!(request.validate(&ProtocolLimits::default()).is_err());
    }
    assert!(
        serde_json::from_value::<crate::ExtensionClientOperation>(json!({
            "operation":"openRemoteConnection", "authority":"ssh+build", "credentials":"token"
        }))
        .is_err()
    );
}

#[test]
fn terminal_profile_registration_requires_capability_and_unique_bounded_identity() {
    let mut activation = activation();
    let registration = json!({"registrationId":"profile", "kind":"terminalProfileProvider", "profileId":"acme.shell", "title":"Acme shell"});
    let request = ExtensionHostRequest {
        context: RequestContext::new(1, 1, 1),
        request: HostRequestKind::Activate(activation.clone()),
    };
    assert_command_registration_rejected(&request, registration.clone());
    activation.capabilities = vec![ExtensionCapability::TerminalProfileProvider];
    let request = ExtensionHostRequest {
        context: request.context,
        request: HostRequestKind::Activate(activation),
    };
    let descriptor: RegistrationDescriptor = serde_json::from_value(registration.clone()).unwrap();
    assert_eq!(serde_json::to_value(&descriptor).unwrap(), registration);
    let response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![descriptor.clone()],
        })),
    };
    response
        .validate_for(&request, &ProtocolLimits::default())
        .unwrap();
    let mut duplicate = descriptor.clone();
    duplicate.registration_id = "second-registration".into();
    let duplicate_response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![descriptor, duplicate],
        })),
    };
    assert!(
        duplicate_response
            .validate_for(&request, &ProtocolLimits::default())
            .is_err()
    );
    let mut invalid = registration.clone();
    invalid["profileId"] = json!("invalid/profile");
    assert_command_registration_rejected(&request, invalid);
    let mut invalid = registration.clone();
    invalid["title"] = json!("x".repeat(513));
    assert_command_registration_rejected(&request, invalid);
    let mut invalid = registration;
    invalid["shellPath"] = json!("/untrusted/shell");
    assert!(serde_json::from_value::<RegistrationDescriptor>(invalid).is_err());
}

#[test]
fn terminal_link_registration_requires_its_own_admitted_capability() {
    let registration = json!({"registrationId":"links", "kind":"terminalLinkProvider"});
    let mut params = activation();
    params.capabilities = vec![ExtensionCapability::TerminalProfileProvider];
    let mut request = ExtensionHostRequest {
        context: RequestContext::new(1, 1, 1),
        request: HostRequestKind::Activate(params.clone()),
    };
    assert_command_registration_rejected(&request, registration.clone());
    params.capabilities = vec![ExtensionCapability::TerminalLinkProvider];
    request.request = HostRequestKind::Activate(params);
    let descriptor: RegistrationDescriptor = serde_json::from_value(registration.clone()).unwrap();
    let response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![descriptor],
        })),
    };
    response
        .validate_for(&request, &ProtocolLimits::default())
        .unwrap();
    let mut invalid = registration;
    invalid["operation"] = json!("execute");
    assert!(serde_json::from_value::<RegistrationDescriptor>(invalid).is_err());
}

#[test]
fn terminal_environment_registration_requires_the_admitted_terminal_ceiling() {
    let mut params = activation();
    let registration = json!({"registrationId":"environment", "kind":"terminalEnvironment"});
    let mut request = ExtensionHostRequest {
        context: RequestContext::new(1, 1, 1),
        request: HostRequestKind::Activate(params.clone()),
    };
    assert_command_registration_rejected(&request, registration.clone());
    params.capabilities = vec![ExtensionCapability::TerminalProfileProvider];
    request.request = HostRequestKind::Activate(params);
    let descriptor: RegistrationDescriptor = serde_json::from_value(registration.clone()).unwrap();
    assert_eq!(serde_json::to_value(&descriptor).unwrap(), registration);
    let response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![descriptor.clone()],
        })),
    };
    response
        .validate_for(&request, &ProtocolLimits::default())
        .unwrap();
    let mut duplicate = descriptor.clone();
    duplicate.registration_id = "second".into();
    let duplicated = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![descriptor, duplicate],
        })),
    };
    assert!(
        duplicated
            .validate_for(&request, &ProtocolLimits::default())
            .is_err()
    );
}

#[test]
fn speech_registration_requires_capability_and_unique_bounded_identifier() {
    let mut params = activation();
    let registration = json!({"registrationId":"speech", "kind":"speechProvider", "registrationGeneration":1, "identifier":"example.speech"});
    let mut request = ExtensionHostRequest {
        context: RequestContext::new(1, 1, 1),
        request: HostRequestKind::Activate(params.clone()),
    };
    assert_command_registration_rejected(&request, registration.clone());
    params.capabilities = vec![ExtensionCapability::SpeechProvider];
    request.request = HostRequestKind::Activate(params);
    let descriptor: RegistrationDescriptor = serde_json::from_value(registration.clone()).unwrap();
    let response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![descriptor.clone()],
        })),
    };
    response
        .validate_for(&request, &ProtocolLimits::default())
        .unwrap();
    assert_eq!(serde_json::to_value(&descriptor).unwrap(), registration);
    let mut duplicate = descriptor.clone();
    duplicate.registration_id = "other".into();
    let response = ExtensionHostResponse {
        context: request.context,
        response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
            registrations: vec![descriptor, duplicate],
        })),
    };
    assert!(
        response
            .validate_for(&request, &ProtocolLimits::default())
            .is_err()
    );
    for identifier in ["".to_string(), "a b".to_string(), "x".repeat(257)] {
        let mut invalid = registration.clone();
        invalid["identifier"] = json!(identifier);
        assert_command_registration_rejected(&request, invalid);
    }
}

#[test]
fn dynamic_speech_frames_reject_other_registrations_and_invalid_fences() {
    let value = json!({ "context": { "protocolVersion": 1, "incarnation": 2, "activationGeneration": 3 }, "revision": 1,
        "speechProviders": [{ "registrationId": "speech.1", "kind": "speechProvider", "registrationGeneration":1, "identifier": "example.recognition" }] });
    let event: super::ExtensionHostRegistrationEvent =
        serde_json::from_value(value.clone()).unwrap();
    event.validate(&ProtocolLimits::default()).unwrap();
    assert!(matches!(
        serde_json::from_value::<ExtensionHostStdoutFrame>(value.clone()).unwrap(),
        ExtensionHostStdoutFrame::Registrations(_)
    ));
    for (key, invalid) in [
        ("revision", json!(0)),
        (
            "speechProviders",
            json!([{"registrationId":"other", "kind":"workspaceEvents"}]),
        ),
    ] {
        let mut invalid_value = value.clone();
        invalid_value[key] = invalid;
        let invalid: super::ExtensionHostRegistrationEvent =
            serde_json::from_value(invalid_value).unwrap();
        assert!(invalid.validate(&ProtocolLimits::default()).is_err());
    }
    let mut invalid = event.clone();
    invalid.context.activation_generation = 0;
    assert!(invalid.validate(&ProtocolLimits::default()).is_err());
    invalid = event;
    invalid
        .speech_providers
        .push(invalid.speech_providers[0].clone());
    assert!(invalid.validate(&ProtocolLimits::default()).is_err());
}

#[test]
fn dynamic_canvas_frames_only_admit_the_versioned_canvas_channel() {
    let mut value = json!({"context":{"protocolVersion":1,"incarnation":2,"activationGeneration":3},"revision":1,"speechProviders":[],"canvasProviders":[{"registrationId":"canvas.1","kind":"dataChannel","channelId":"canvas.provider.v1"}]});
    let event: super::ExtensionHostRegistrationEvent =
        serde_json::from_value(value.clone()).unwrap();
    event.validate(&ProtocolLimits::default()).unwrap();
    value["canvasProviders"][0]["channelId"] = json!("unrelated.channel");
    let invalid: super::ExtensionHostRegistrationEvent = serde_json::from_value(value).unwrap();
    assert!(invalid.validate(&ProtocolLimits::default()).is_err());
}

#[test]
fn dynamic_chat_context_frames_only_admit_the_versioned_context_channel() {
    let mut value = json!({"context":{"protocolVersion":1,"incarnation":2,"activationGeneration":3},"revision":1,"speechProviders":[],"chatContextProviders":[{"registrationId":"chat.context.1","kind":"dataChannel","channelId":"chat.context.v1"}]});
    let event: super::ExtensionHostRegistrationEvent =
        serde_json::from_value(value.clone()).unwrap();
    event.validate(&ProtocolLimits::default()).unwrap();
    value["chatContextProviders"][0]["channelId"] = json!("canvas.provider.v1");
    let invalid: super::ExtensionHostRegistrationEvent = serde_json::from_value(value).unwrap();
    assert!(invalid.validate(&ProtocolLimits::default()).is_err());
}

#[test]
fn terminal_completion_and_quick_fix_registrations_require_distinct_capabilities() {
    for (value, capability) in [
        (
            json!({"registrationId":"completion", "kind":"terminalCompletionProvider", "triggerCharacters":["-"]}),
            ExtensionCapability::TerminalCompletionProvider,
        ),
        (
            json!({"registrationId":"fix", "kind":"terminalQuickFixProvider", "providerId":"acme.fix"}),
            ExtensionCapability::TerminalQuickFixProvider,
        ),
    ] {
        let mut params = activation();
        params.capabilities = vec![ExtensionCapability::TerminalLinkProvider];
        let mut request = ExtensionHostRequest {
            context: RequestContext::new(1, 1, 1),
            request: HostRequestKind::Activate(params.clone()),
        };
        assert_command_registration_rejected(&request, value.clone());
        params.capabilities = vec![capability];
        request.request = HostRequestKind::Activate(params);
        let descriptor: RegistrationDescriptor = serde_json::from_value(value.clone()).unwrap();
        let response = ExtensionHostResponse {
            context: request.context,
            response: HostResponseKind::Success(HostSuccess::Activated(ActivateResult {
                registrations: vec![descriptor],
            })),
        };
        response
            .validate_for(&request, &ProtocolLimits::default())
            .unwrap();
        let mut invalid = value;
        if capability == ExtensionCapability::TerminalCompletionProvider {
            invalid["triggerCharacters"] = json!(["too long"]);
        } else {
            invalid["providerId"] = json!("");
        }
        assert_command_registration_rejected(&request, invalid);
    }
}

#[test]
fn dynamic_terminal_registrations_are_a_bounded_provider_subset() {
    let value = json!({"context":{"protocolVersion":1,"incarnation":2,"activationGeneration":3},"revision":1,"speechProviders":[],"terminalProviders":[{"registrationId":"profile.1","kind":"terminalProfileProvider","profileId":"shell","title":"Shell"},{"registrationId":"pty.1","kind":"terminalPty"},{"registrationId":"links.1","kind":"terminalLinkProvider"},{"registrationId":"completion.1","kind":"terminalCompletionProvider","triggerCharacters":[]},{"registrationId":"fix.1","kind":"terminalQuickFixProvider","providerId":"acme.fix"}]});
    let event: super::ExtensionHostRegistrationEvent =
        serde_json::from_value(value.clone()).unwrap();
    event.validate(&ProtocolLimits::default()).unwrap();
    let mut invalid = value;
    invalid["terminalProviders"] =
        json!([{"registrationId":"command","kind":"command","command":"unsafe","title":"Unsafe"}]);
    let event: super::ExtensionHostRegistrationEvent = serde_json::from_value(invalid).unwrap();
    assert!(event.validate(&ProtocolLimits::default()).is_err());
}

#[test]
fn terminal_pty_resource_requires_profile_authority_and_strict_descriptor() {
    let value =
        json!({"registrations":[{"registrationId":"profile.1.pty.1","kind":"terminalPty"}]});
    let result: super::ActivateResult = serde_json::from_value(value.clone()).unwrap();
    result
        .validate(
            &[ExtensionCapability::TerminalProfileProvider],
            &ProtocolLimits::default(),
        )
        .unwrap();
    for capabilities in [
        vec![],
        vec![ExtensionCapability::TaskProvider],
        vec![ExtensionCapability::TerminalLinkProvider],
    ] {
        assert!(
            result
                .validate(&capabilities, &ProtocolLimits::default())
                .is_err()
        );
    }
    let mut forged = value;
    forged["registrations"][0]["profileId"] = json!("untrusted");
    assert!(serde_json::from_value::<super::ActivateResult>(forged).is_err());
}
