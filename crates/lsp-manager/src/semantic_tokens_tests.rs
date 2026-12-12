use std::path::PathBuf;

use ash_lsp::lsp_types::PositionEncodingKind;
use ash_lsp::lsp_types::SemanticToken;
use ash_lsp::lsp_types::SemanticTokenModifier;
use ash_lsp::lsp_types::SemanticTokenType;
use ash_lsp::lsp_types::SemanticTokens;
use ash_lsp::lsp_types::SemanticTokensFullOptions;
use ash_lsp::lsp_types::SemanticTokensLegend;
use ash_lsp::lsp_types::SemanticTokensOptions;
use ash_lsp::lsp_types::SemanticTokensResult;
use ash_lsp::lsp_types::WorkDoneProgressOptions;

use super::*;

#[test]
fn batch_coordinates_match_independent_lookups_in_both_directions() {
    let text = "中🙂abc\r\n\nπé🦀\n";
    for encoding in [PositionEncodingKind::UTF8, PositionEncodingKind::UTF16] {
        let mut coordinates = DocumentCoordinates::new(text);
        for line in [0, 2, 1, 4, 3, 2, 0] {
            for character in (0..14).chain((0..14).rev()) {
                let p = Position::new(line, character);
                let expected = crate::projection::byte_range_for_lsp_range(text, p, p, &encoding);
                assert_eq!(coordinates.byte_range(p, p, &encoding), expected);
            }
        }
        for offset in (0..=text.len() + 1).chain((0..=text.len()).rev()) {
            let expected = text
                .get(..offset)
                .map(|prefix| crate::LanguageLocationPosition {
                    row: prefix.bytes().filter(|b| *b == b'\n').count() as u32,
                    character: prefix.rsplit('\n').next().unwrap().encode_utf16().count() as u32,
                });
            assert_eq!(coordinates.utf16_position(offset), expected);
        }
    }
}

#[test]
fn ordered_tokens_on_one_long_line_keep_byte_and_utf16_boundaries() {
    let text = "x\r\n".to_owned() + &"🙂a".repeat(10_000);
    for (encoding, stride) in [
        (PositionEncodingKind::UTF8, 5),
        (PositionEncodingKind::UTF16, 3),
    ] {
        let data = (0..10_000)
            .map(|i| SemanticToken {
                delta_line: u32::from(i == 0),
                delta_start: if i == 0 { 0 } else { stride },
                length: stride - 1,
                token_type: 1,
                token_modifiers_bitset: 0,
            })
            .collect();
        let result = project_semantic_tokens(
            LanguageRequestId::new(1),
            PathBuf::from("a.rs"),
            LanguageDocumentRevision::INITIAL,
            &text,
            &encoding,
            &options(),
            Some(SemanticTokensResult::Tokens(SemanticTokens {
                result_id: None,
                data,
            })),
        )
        .unwrap();
        let mut coordinates = DocumentCoordinates::new(&text);
        for (i, token) in result.tokens.iter().enumerate() {
            let range = token.range.byte_range();
            assert_eq!(range, 3 + i * 5..7 + i * 5);
            assert_eq!(
                coordinates.utf16_position(range.end).unwrap().character,
                i as u32 * 3 + 2
            );
        }
    }
}

#[test]
fn projects_relative_utf16_tokens_through_the_negotiated_legend() {
    let result = project_semantic_tokens(
        LanguageRequestId::new(7),
        PathBuf::from("src/main.rs"),
        LanguageDocumentRevision::new(3),
        "let 变量 = 1;",
        &PositionEncodingKind::UTF16,
        &options(),
        Some(SemanticTokensResult::Tokens(SemanticTokens {
            result_id: Some("result-1".into()),
            data: vec![
                SemanticToken {
                    delta_line: 0,
                    delta_start: 0,
                    length: 3,
                    token_type: 0,
                    token_modifiers_bitset: 0,
                },
                SemanticToken {
                    delta_line: 0,
                    delta_start: 4,
                    length: 2,
                    token_type: 1,
                    token_modifiers_bitset: 1,
                },
                SemanticToken {
                    delta_line: 0,
                    delta_start: 5,
                    length: 1,
                    token_type: 2,
                    token_modifiers_bitset: 0,
                },
            ],
        })),
    )
    .expect("semantic tokens");

    assert_eq!(result.result_id.as_deref(), Some("result-1"));
    assert_eq!(result.tokens[0].range.byte_range(), 0..3);
    assert_eq!(result.tokens[0].token_type, "keyword");
    assert_eq!(result.tokens[1].range.byte_range(), 4..10);
    assert_eq!(result.tokens[1].token_type, "variable");
    assert_eq!(result.tokens[1].modifiers, ["declaration"]);
    assert_eq!(result.tokens[2].range.byte_range(), 13..14);
    assert_eq!(result.tokens[2].token_type, "number");
}

#[test]
fn rejects_tokens_outside_the_legend_or_snapshot() {
    let error = project_semantic_tokens(
        LanguageRequestId::new(1),
        PathBuf::from("src/main.rs"),
        LanguageDocumentRevision::new(1),
        "x",
        &PositionEncodingKind::UTF8,
        &options(),
        Some(SemanticTokensResult::Tokens(SemanticTokens {
            result_id: None,
            data: vec![SemanticToken {
                delta_line: 0,
                delta_start: 0,
                length: 1,
                token_type: 99,
                token_modifiers_bitset: 0,
            }],
        })),
    )
    .expect_err("unknown legend entry");
    assert!(error.contains("legend"));
}

fn options() -> SemanticTokensOptions {
    SemanticTokensOptions {
        work_done_progress_options: WorkDoneProgressOptions::default(),
        legend: SemanticTokensLegend {
            token_types: vec![
                SemanticTokenType::KEYWORD,
                SemanticTokenType::VARIABLE,
                SemanticTokenType::NUMBER,
            ],
            token_modifiers: vec![SemanticTokenModifier::DECLARATION],
        },
        range: Some(false),
        full: Some(SemanticTokensFullOptions::Bool(true)),
    }
}
