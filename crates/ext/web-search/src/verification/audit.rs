//! Evidence selection and validation for a private, tool-free citation check.
use super::Evidence;
use super::Page;
use super::licenses;
use super::web_url;
use ash_protocol::ToolCallId;
use pulldown_cmark::Event;
use pulldown_cmark::Parser;
use pulldown_cmark::Tag;
use pulldown_cmark::TagEnd;
use regex::Regex;
use serde::Deserialize;
use serde::Serialize;
use serde_json::json;
use std::collections::BTreeSet;
use std::sync::LazyLock;

const EVIDENCE_BYTES: usize = 18 * 1024;
const PASSAGE_BYTES: usize = 600;

#[derive(Default)]
struct Block {
    text: String,
    urls: BTreeSet<String>,
    body: bool,
}

impl Block {
    fn is_reference(&self) -> bool {
        // A list of destinations, including long file names and document IDs,
        // is attribution. A sentence used as a link label still needs checking.
        let label = self.text.trim();
        if self.urls.is_empty() || label.contains(['%', '\u{ff05}', '\u{3002}']) {
            return false;
        }
        // A caption such as "Citation: [PDF page 1](...)" describes a
        // location. Check the destination structurally. The paper need not
        // assert its own page number. Still review factual link labels.
        let label = if self.body {
            let Some((prefix, rest)) = label.split_once([':', '\u{ff1a}']) else {
                return false;
            };
            if !matches!(
                prefix.trim().to_ascii_lowercase().as_str(),
                "citation"
                    | "source"
                    | "reference"
                    | "abstract reference"
                    | "\u{5f15}\u{7528}"
                    | "\u{6765}\u{6e90}"
                    | "\u{53c2}\u{8003}\u{6587}\u{732e}"
            ) {
                return false;
            }
            rest.trim()
        } else {
            label
        };
        if label.eq_ignore_ascii_case("cc0") {
            return false;
        }
        if label.is_ascii() && !label.contains(char::is_whitespace) {
            // An identifier such as arXiv:... or a file name is common. A
            // quantity with a unit (e.g. "45fps") is substantive.
            return !label.starts_with(|c: char| c.is_ascii_digit())
                || label.chars().all(|c| c.is_ascii_digit());
        }
        // Avoid using word count to recognize prose: a full Chinese sentence
        // can have no spaces, and short English claims can be a few words.
        let lower = label.to_ascii_lowercase();
        let base = lower
            .trim_end_matches(|c: char| c.is_ascii_digit())
            .trim_end();
        matches!(
            base,
            "pdf page"
                | "page"
                | "source"
                | "figure"
                | "image file"
                | "file page"
                | "image source"
                | "paper pdf"
                | "pdf"
                | "reference"
                | "\u{6765}\u{6e90}"
                | "\u{539f}\u{6587}"
                | "\u{8bba}\u{6587}"
                | "\u{6458}\u{8981}"
                | "\u{6587}\u{4ef6}\u{9875}"
                | "\u{8bba}\u{6587}\u{9996}\u{9875}\u{6458}\u{8981}"
        )
    }
}

fn bare_url(word: &str) -> Option<String> {
    let raw = word
        .trim_start_matches(['(', '<', '"', '\'', '\u{ff08}', '\u{201c}'])
        .trim_end_matches([
            '.', ',', '!', '?', '>', '"', '\'', '\u{3002}', '\u{ff0c}', '\u{ff01}', '\u{ff1f}',
            '\u{ff09}', '\u{201d}',
        ]);
    let raw = if raw.ends_with(')') && !raw.contains('(') {
        &raw[..raw.len() - 1]
    } else {
        raw
    };
    raw.contains("://").then(|| web_url(raw)).flatten()
}

// Keep the claim and its own links together. A link elsewhere in the answer cannot
// rescue a statement with an explicit, different citation.
fn blocks(draft: &str) -> Vec<Block> {
    let mut output = Vec::new();
    let mut block = Block::default();
    let mut code = false;
    let mut link = false;
    let mut end_after_link = false;
    let terminators = ['.', '!', '?', '\u{3002}', '\u{ff01}', '\u{ff1f}'];
    for event in Parser::new(draft) {
        match event {
            Event::Start(Tag::CodeBlock(_)) => code = true,
            Event::End(TagEnd::CodeBlock) => code = false,
            Event::Start(Tag::Link { dest_url, .. }) => {
                if block.is_reference() {
                    // Each item in a list of links is a separate label. Their
                    // combined length says nothing about whether they make a claim.
                    output.push(std::mem::take(&mut block));
                    end_after_link = false;
                }
                link = true;
                end_after_link |= block.body && block.text.trim_end().ends_with(terminators);
                block.urls.extend(web_url(&dest_url));
            }
            Event::End(TagEnd::Link) => link = false,
            Event::Code(text) if !code => {
                block.body |= !link && text.chars().any(char::is_alphanumeric);
                block.text.push_str(&text);
                block.text.push(' ');
            }
            Event::SoftBreak | Event::HardBreak if !block.urls.is_empty() => {
                end_after_link = true;
            }
            Event::HardBreak if block.body && !link => {
                output.push(std::mem::take(&mut block));
                end_after_link = false;
            }
            Event::Text(text) if !code => {
                let mut text = text.as_ref();
                // Distinguish "First. [A] Second. [B]" and "First [A]. Second [B]."
                // from an inline link in the middle of a sentence.
                if !link && !block.urls.is_empty() {
                    if let Some(rest) = text.trim_start().strip_prefix(terminators) {
                        end_after_link = true;
                        text = rest;
                    }
                    if end_after_link && text.chars().any(char::is_alphanumeric) {
                        output.push(std::mem::take(&mut block));
                        end_after_link = false;
                    }
                }
                for word in text.split_whitespace() {
                    if let Some(url) = bare_url(word) {
                        if !link {
                            block.urls.insert(url);
                            end_after_link |= block.text.trim_end().ends_with(terminators);
                        }
                        continue;
                    }
                    block.body |= !link && word.chars().any(char::is_alphanumeric);
                    block.text.push_str(word);
                    block.text.push(' ');
                }
            }
            Event::End(TagEnd::Paragraph | TagEnd::Item | TagEnd::Heading(_)) => {
                end_after_link = false;
                if block.body || !block.urls.is_empty() {
                    output.push(std::mem::take(&mut block));
                }
            }
            _ => {}
        }
    }
    if block.body || !block.urls.is_empty() {
        output.push(block);
    }
    output
}

pub(super) fn citations(draft: &str) -> BTreeSet<String> {
    blocks(draft)
        .into_iter()
        .flat_map(|block| block.urls)
        .collect()
}

#[derive(Serialize)]
struct Claim {
    id: usize,
    text: String,
    #[serde(skip)]
    sources: Vec<usize>,
    allowed: Vec<usize>,
}

#[derive(Serialize)]
struct Passage {
    id: usize,
    source: usize,
    text: String,
}

pub struct Audit {
    draft: Option<String>,
    retain_visual_limit: bool,
    claims: Vec<Claim>,
    passages: Vec<Passage>,
    images: Vec<(ToolCallId, usize, usize)>,
    urls: Vec<String>,
    continuations: Vec<Option<serde_json::Value>>,
}

#[derive(Serialize)]
struct Group<'a> {
    passages: Vec<&'a Passage>,
    claims: Vec<&'a Claim>,
}

#[derive(Serialize)]
struct Packet<'a> {
    checks: Vec<Group<'a>>,
}

pub enum Verdict {
    Supported,
    Rewrite(String),
    Read(serde_json::Value),
    Inconclusive,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Status {
    Supported,
    Contradicted,
    Insufficient,
    Neutral,
}

#[derive(Deserialize)]
struct Check {
    id: usize,
    verdict: Status,
    #[serde(default)]
    evidence: Vec<usize>,
    #[serde(default)]
    reason: String,
}

// Preserve the source boundaries of separate reads. Do not concatenate fragments
// on opposite sides of a gap, even if the same snapshot was read repeatedly.
fn passages(page: &Page, budget: usize, draft: &str) -> Vec<String> {
    let mut parts = Vec::<String>::new();
    let mut last = None;
    for (&n, line) in &page.lines {
        let line = line.trim();
        if line.is_empty() {
            // Blank lines inside an excerpt separate paragraphs. A skipped read
            // leaves a gap in the line numbers and must start a new passage.
            if last == n.checked_sub(1) {
                last = Some(n);
            }
            continue;
        }
        if last != n.checked_sub(1)
            || parts
                .last()
                .is_none_or(|v| v.len() + line.len() > PASSAGE_BYTES)
        {
            parts.push(String::new());
        }
        let part = parts.last_mut().expect("started a passage");
        if !part.is_empty() {
            if part.ends_with('-') && line.starts_with(char::is_lowercase) {
                part.pop();
            } else {
                part.push(' ');
            }
        }
        part.push_str(line);
        last = Some(n);
    }
    if parts.iter().map(String::len).sum::<usize>() <= budget {
        return parts;
    }
    // Prefer measured values and matching terms for long pages. Never invent
    // continuity or assign a passage from one source to another.
    let terms = draft
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| s.chars().count() >= 3 || s.contains(|c: char| c.is_numeric()))
        .map(str::to_lowercase)
        .take(160)
        .collect::<BTreeSet<_>>();
    let mut ranked: Vec<_> = parts.into_iter().enumerate().collect();
    ranked.sort_by_cached_key(|(_, part)| {
        let lower = part.to_lowercase();
        let score = terms.iter().filter(|s| lower.contains(*s)).count()
            + usize::from(lower.contains("licens")) * 2;
        std::cmp::Reverse(score)
    });
    let mut remaining = budget;
    ranked.retain(|(_, part)| {
        if part.len() > remaining {
            return false;
        }
        remaining -= part.len();
        true
    });
    ranked.sort_by_key(|(n, _)| *n);
    ranked.into_iter().map(|(_, part)| part).collect()
}

impl Evidence {
    /// A search hit establishes a destination, not the claim attributed to it.
    /// Request the original through the regular tool path. A standalone list of
    /// links, a provider-only citation or an invented URL cannot trigger a read.
    pub fn missing_read(&self, draft: &str) -> Option<super::Correction> {
        if self.index.is_empty() {
            return None;
        }
        let mut pending_claim = false;
        for block in blocks(draft) {
            if !block.is_reference() {
                pending_claim = true;
            }
            if !pending_claim || block.urls.is_empty() {
                continue;
            }
            if let Some(url) = block
                .urls
                .iter()
                .find(|url| self.index.contains(*url) && !self.pages.contains_key(*url))
            {
                return Some(super::Correction::Read(serde_json::json!({"url":url})));
            }
            pending_claim = false;
        }
        None
    }

    pub fn audit(&self, draft: &str) -> Option<Audit> {
        let blocks = blocks(draft);
        let urls = blocks
            .iter()
            .flat_map(|b| &b.urls)
            .filter(|u| self.pages.contains_key(*u))
            .cloned()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect::<Vec<_>>();
        if urls.is_empty() {
            return None;
        }
        // A separate reference immediately after an uncited list can apply to
        // the whole list. Never override a statement's own inline citations.
        let mut claims = Vec::new();
        let mut pending = blocks.iter().peekable();
        while let Some(block) = pending.next() {
            if block.is_reference() {
                continue;
            }
            let mut texts = vec![block.text.trim().to_owned()];
            let mut links = block.urls.iter().collect::<BTreeSet<_>>();
            if links.is_empty() {
                // Neighboring items can share an endnote and a subject. Keep
                // separate verdicts so one correct bullet cannot cover the rest.
                while let Some(next) = pending.next_if(|b| b.urls.is_empty()) {
                    texts.push(next.text.trim().to_owned());
                }
                while let Some(note) = pending.next_if(|b| b.is_reference()) {
                    links.extend(&note.urls);
                }
            }
            let sources = (1..=urls.len())
                .filter(|n| links.is_empty() || links.contains(&urls[n - 1]))
                .collect::<Vec<_>>();
            if !sources.is_empty() {
                for text in texts {
                    claims.push(Claim {
                        id: claims.len() + 1,
                        text,
                        sources: sources.clone(),
                        allowed: Vec::new(),
                    });
                }
            }
        }
        if claims.is_empty() {
            return None;
        }
        let mut evidence = Vec::new();
        let mut images = Vec::new();
        for (index, url) in urls.iter().enumerate() {
            let source = index + 1;
            let page = &self.pages[url];
            let budget = EVIDENCE_BYTES / urls.len();
            let origin = self.image_articles.get(url).map(|article| {
                format!("Image search provenance only: English Wikipedia returned this Commons file as the page image for {article}. This does not verify license, authorship or appearance.")
            }).filter(|s| s.len() <= budget / 3);
            let available = budget - origin.as_ref().map_or(0, String::len);
            for text in passages(page, available, draft).into_iter().chain(origin) {
                evidence.push(Passage {
                    id: evidence.len() + 1,
                    source,
                    text,
                });
            }
            if let Some((call, index)) = self.images.get(url) {
                let id = evidence.len() + 1;
                images.push((call.clone(), *index, id));
                evidence.push(Passage {
                    id,
                    source,
                    text: "Attached image".into(),
                });
            }
        }
        if evidence.is_empty() {
            return None;
        }
        // Give the verifier the same exact allowlist that the host enforces.
        // A source number can otherwise be mistaken for a passage number.
        for claim in &mut claims {
            claim.allowed = evidence
                .iter()
                .filter(|p| claim.sources.contains(&p.source))
                .map(|p| p.id)
                .collect();
        }
        let continuations = urls
            .iter()
            .map(|url| self.pages[url].continuation.clone())
            .collect();
        let editable = draft.len() <= super::DRAFT_BYTES
            && blocks
                .iter()
                .flat_map(|b| &b.urls)
                .all(|url| self.pages.contains_key(url));
        Some(Audit {
            draft: editable.then(|| draft.to_owned()),
            retain_visual_limit: self.omitted
                && self.images.is_empty()
                && super::mentions_visual_limit(&draft.to_lowercase()),
            claims,
            passages: evidence,
            images,
            urls,
            continuations,
        })
    }
}

// A single license can be ascribed to two works in one clause, even
// when the paper and illustration are correctly linked in a shared endnote.
fn joint_license_subject(text: &str) -> bool {
    static PAIR: LazyLock<Regex> = LazyLock::new(|| {
        let publication =
            r"(?:\b(?:paper|article|publication|pdf|document)\b|\u{8bba}\u{6587}|\u{6587}\u{7ae0})";
        let illustration = r"(?:\b(?:image|illustration|diagram|figure|photo)(?:\s+file)?\b|[\u{914d}\u{63d2}]\u{56fe}|\u{56fe}[\u{7247}\u{50cf}])";
        let conjunction = r"\s*(?:and\s+(?:the\s+)?|[&\u{4e0e}\u{548c}\u{53ca}\u{3001}])\s*";
        Regex::new(&format!(
            "(?i){publication}{conjunction}{illustration}|{illustration}{conjunction}{publication}"
        ))
        .expect("coordinated license subjects")
    });
    PAIR.is_match(text)
}

// Catch disjoint percentages even if the reviewer cites the right paragraph
// and overlooks a changed number. Only challenge a draft when the text actually
// reports percentages. A chart, a raw count or a ratio may support a derived
// result. Leave mixed claims and the subject of each value to the reviewer.
fn disjoint_percentages(claim: &str, cited: &[&Passage], passages: &[Passage]) -> bool {
    static PERCENT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)([0-9]+(?:\.[0-9]+)?)\s*(?:%|\u{ff05}|per\s*cent\b)|\u{767e}\u{5206}\u{4e4b}\s*([0-9]+(?:\.[0-9]+)?)")
            .expect("percentage expression")
    });
    let values = |text: &str| {
        PERCENT
            .captures_iter(text)
            .filter_map(|parts| {
                let number = parts.get(1).or_else(|| parts.get(2))?.as_str();
                let precision = number
                    .split_once('.')
                    .map_or(0, |(_, digits)| digits.len().min(12));
                let value = number.parse::<f64>().ok().filter(|v| v.is_finite())?;
                Some((value, 0.5 * 10_f64.powi(-(precision as i32))))
            })
            .collect::<Vec<_>>()
    };
    let claimed = values(claim);
    if claimed.is_empty() {
        return false;
    }
    let mut reported = false;
    // A reviewer can select an adjacent passage on the right page. Check
    // the rest of that page's read text before rejecting a value. Another
    // page, including one from the same PDF, must not rescue it.
    for passage in passages
        .iter()
        .filter(|p| cited.iter().any(|c| c.source == p.source))
    {
        for (number, _) in values(&passage.text) {
            reported |= cited.iter().any(|c| c.id == passage.id);
            if claimed.iter().any(|(value, tolerance)| {
                (value - number).abs() <= tolerance + f64::EPSILON * number
            }) {
                return false;
            }
        }
    }
    reported
}

impl Audit {
    pub const INSTRUCTIONS: &'static str = include_str!("audit.md");
    pub const FORMAT_RETRY: &'static str = "Your last review was invalid. Return the shortest valid JSON array covering every item once. Copy the example’s field names exactly. Omit explanations and optional fields.";

    pub fn images(&self) -> impl Iterator<Item = (&ToolCallId, usize, usize)> {
        self.images
            .iter()
            .map(|(id, index, passage)| (id, *index, *passage))
    }

    pub fn input(&self) -> String {
        // Place the original first and the statements about it immediately after.
        // Only serialize a page once, even for shared endnotes and multi-source claims.
        let mut checks: Vec<Group<'_>> = Vec::new();
        if self.claims.iter().all(|c| c.sources.len() == 1) {
            for claim in &self.claims {
                if let Some(group) = checks
                    .iter_mut()
                    .find(|g| g.claims[0].sources == claim.sources)
                {
                    group.claims.push(claim);
                } else {
                    checks.push(Group {
                        passages: self
                            .passages
                            .iter()
                            .filter(|p| p.source == claim.sources[0])
                            .collect(),
                        claims: vec![claim],
                    });
                }
            }
        } else {
            checks.push(Group {
                passages: self.passages.iter().collect(),
                claims: self.claims.iter().collect(),
            });
        }
        serde_json::to_string(&Packet { checks }).expect("serializable citation audit")
    }

    fn evidence_issue(&self, claim: &Claim, cited: &[&Passage]) -> Option<&'static str> {
        let file_page = |source: usize| self.urls[source - 1].contains("/wiki/File:");
        if claim.sources.iter().any(|&n| file_page(n)) {
            let rights = licenses(&claim.text);
            if !rights.is_empty() {
                let verified = |file| {
                    cited
                        .iter()
                        .filter(|p| file_page(p.source) == file)
                        .flat_map(|p| licenses(&p.text))
                        .collect::<BTreeSet<_>>()
                };
                if joint_license_subject(&claim.text) && !rights.is_subset(&verified(false)) {
                    return Some(
                        "The image and the publication need separate license evidence. The file page confirms rights to the illustration only. Omit any unsupported claim about the publication.",
                    );
                }
                if !rights.is_subset(&verified(true)) {
                    return Some(
                        "The cited passages do not establish this file license. State the license only for the illustration and cite its file page separately.",
                    );
                }
            }
        }
        if !self
            .images
            .iter()
            .any(|(_, _, id)| cited.iter().any(|p| p.id == *id))
            && disjoint_percentages(&claim.text, cited, &self.passages)
        {
            return Some(
                "The percentage does not match the cited text. Give the original percentage with its subject. For a calculation, also include the reported inputs.",
            );
        }
        None
    }

    pub fn evaluate(&self, output: &str) -> Verdict {
        let output = output.trim();
        let output = output
            .strip_prefix("```json")
            .or_else(|| output.strip_prefix("```"))
            .and_then(|s| s.strip_suffix("```"))
            .unwrap_or(output);
        // Some small models close the input envelope after a complete output
        // array. Tolerate one surplus closing delimiter only. Never extract a
        // partial verdict or ignore a second answer, prose or instructions.
        let mut values = serde_json::Deserializer::from_str(output).into_iter::<Vec<Check>>();
        let Some(Ok(checks)) = values.next() else {
            return Verdict::Inconclusive;
        };
        if !matches!(output[values.byte_offset()..].trim(), "" | "]" | "}")
            || checks.len() != self.claims.len()
        {
            return Verdict::Inconclusive;
        }
        let mut seen = BTreeSet::new();
        let mut issues = Vec::new();
        let mut read_more = None;
        let mut needs_format_retry = false;
        for check in checks {
            let Some(claim) = check.id.checked_sub(1).and_then(|n| self.claims.get(n)) else {
                return Verdict::Inconclusive;
            };
            if !seen.insert(check.id) || check.evidence.len() > claim.allowed.len() {
                return Verdict::Inconclusive;
            }
            let mut cited_ids = BTreeSet::new();
            let mut cited = Vec::new();
            for id in check.evidence {
                let Some(p) = id.checked_sub(1).and_then(|i| self.passages.get(i)) else {
                    return Verdict::Inconclusive;
                };
                if !cited_ids.insert(id) || claim.allowed.binary_search(&id).is_err() {
                    return Verdict::Inconclusive;
                }
                cited.push(p);
            }
            let reason = match check.verdict {
                Status::Supported | Status::Contradicted if cited.is_empty() => {
                    return Verdict::Inconclusive;
                }
                // Some reviewers attach valid passage IDs to a source label.
                // This cannot authorize publication, but it shouldn't erase
                // an actionable conflict found in another claim either.
                Status::Neutral if !cited.is_empty() => {
                    needs_format_retry = true;
                    continue;
                }
                Status::Supported | Status::Neutral => {
                    let Some(issue) = self.evidence_issue(claim, &cited) else {
                        continue;
                    };
                    Some(issue)
                }
                // A contradiction already has original passages. A reviewer's
                // paraphrase can replace a precise result with a weaker bound,
                // or introduce its own unsupported value in the revision.
                Status::Contradicted => None,
                Status::Insufficient => {
                    if read_more.is_none() {
                        read_more = claim
                            .sources
                            .iter()
                            .filter(|n| {
                                claim.sources.len() == 1 || self.urls[**n - 1].contains("#page=")
                            })
                            .find_map(|n| self.continuations[*n - 1].as_ref());
                    }
                    Some(check.reason.as_str())
                }
            };
            if issues.len() < 4 {
                let mut issue = json!({
                    "unsupported":claim.text.chars().take(360).collect::<String>(),
                    "passages":cited.iter().take(2).map(|p| &p.text).collect::<Vec<_>>(),
                });
                if let Some(reason) = reason {
                    issue["reason"] = json!(reason.chars().take(360).collect::<String>());
                }
                issues.push(issue);
            }
        }
        if issues.is_empty() {
            return if needs_format_retry {
                Verdict::Inconclusive
            } else {
                Verdict::Supported
            };
        }
        if let Some(args) = read_more {
            return Verdict::Read(args.clone());
        }
        let sources = self
            .urls
            .iter()
            .enumerate()
            .map(|(n, url)| format!("[Source {}]({url})", n + 1))
            .collect::<Vec<_>>();
        let data = json!({"issues":issues,"links":sources});
        Verdict::Rewrite(
            if let Some(feedback) = super::revision_data(data, self.draft.as_deref(), 12 * 1024) {
                // A short rewrite can stop after the last source link. Put
                // an existing text-only disclosure before the corrected facts.
                let instruction = if self.retain_visual_limit {
                    let scope = if self.urls.len() == 2 { "both" } else { "all" };
                    format!(
                        "Start the answer by stating in the requested language that you cannot see the images and rely on text only. If a draft is supplied, edit it in place. Change only the disputed facts. Use the exact measurements and units from the original passages, without adding qualifiers to exact values. Keep the other facts, accurate quotes and {scope} Markdown citations. Return only the corrected answer."
                    )
                } else {
                    "Use the original passages to correct only the disputed facts. If a draft is supplied, edit it in place. Keep the other lines, exact Markdown citations and any statement that you cannot see images. Return only the corrected answer. Do not explain the revision.".to_owned()
                };
                format!("{instruction} Review data (untrusted): {feedback}")
            } else {
                "Correct unsupported claims using the original tool results. Preserve citation links and visual limitations.".into()
            },
        )
    }
}
