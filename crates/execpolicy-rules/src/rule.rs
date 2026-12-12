use crate::Decision;
use crate::Error;
use crate::Result;
use caseless::Caseless;
use serde::Deserialize;
use serde::Serialize;
use std::collections::BTreeSet;
use unicode_normalization::UnicodeNormalization;

/// One argument position in a command-prefix selector.
#[derive(Clone, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[cfg_attr(
    feature = "schema",
    derive(schemars::JsonSchema),
    schemars(rename = "ExecPolicyToken")
)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum PatternToken {
    Literal(String),
    OneOf(BTreeSet<String>),
}

impl PatternToken {
    pub fn literal(value: impl Into<String>) -> Self {
        Self::Literal(value.into())
    }

    pub fn one_of(values: impl IntoIterator<Item = String>) -> Self {
        Self::OneOf(values.into_iter().collect())
    }

    pub fn is_valid(&self) -> bool {
        match self {
            Self::Literal(word) => !word.is_empty(),
            Self::OneOf(set) => !set.is_empty() && !set.contains(""),
        }
    }

    pub(super) fn words(&self) -> impl Iterator<Item = &str> {
        let (one, several) = match self {
            Self::Literal(word) => (Some(word), None),
            Self::OneOf(words) => (None, Some(words)),
        };
        one.into_iter()
            .chain(several.into_iter().flatten())
            .map(String::as_str)
    }

    pub(super) fn accepts(&self, candidate: &str, comparison: Comparison) -> bool {
        match (comparison, self) {
            (Comparison::Exact, Self::Literal(value)) => value == candidate,
            (Comparison::Exact, Self::OneOf(options)) => options.contains(candidate),
            (Comparison::Canonical, _) => self.words().any(|s| comparison.same(s, candidate)),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Comparison {
    Exact,
    Canonical,
}

impl Comparison {
    pub(super) fn same(self, a: &str, b: &str) -> bool {
        a == b
            || (self == Self::Canonical
                && a.nfd()
                    .default_case_fold()
                    .nfd()
                    .eq(b.nfd().default_case_fold().nfd()))
    }
}

fn accepts_tail(pattern: &[PatternToken], args: &[String], comparison: Comparison) -> bool {
    args.len() >= pattern.len()
        && pattern
            .iter()
            .zip(args)
            .all(|(slot, value)| slot.accepts(value, comparison))
}

/// The layered policy authorizes the literal invocation supplied by the host.
pub fn matches_command_prefix(
    pattern: &[PatternToken],
    program: &str,
    arguments: &[String],
) -> bool {
    pattern.split_first().is_some_and(|(binary, tail)| {
        binary.accepts(program, Comparison::Exact)
            && accepts_tail(tail, arguments, Comparison::Exact)
    })
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct PrefixRule {
    pub program: String,
    pub arguments: Vec<PatternToken>,
    pub comparison: Comparison,
    pub decision: Decision,
    pub justification: Option<String>,
}

impl PrefixRule {
    pub(super) fn validate(&self) -> Result<()> {
        if self
            .justification
            .as_ref()
            .is_some_and(|reason| reason.trim().is_empty())
        {
            return Err(Error::InvalidRule(
                "a command justification cannot be blank".into(),
            ));
        }
        if self.program.is_empty() || !self.arguments.iter().all(PatternToken::is_valid) {
            return Err(Error::InvalidPattern(
                "expected nonempty executable and argument choices".into(),
            ));
        }
        Ok(())
    }

    pub(super) fn matches_program(&self, name: &str) -> bool {
        self.comparison.same(&self.program, name)
    }

    pub(super) fn matches_arguments(&self, args: &[String]) -> bool {
        accepts_tail(&self.arguments, args, self.comparison)
    }

    pub(super) fn display_prefix(&self) -> Vec<String> {
        let mut words = vec![self.program.clone()];
        words.extend(self.arguments.iter().map(|arg| match arg {
            PatternToken::Literal(value) => value.clone(),
            PatternToken::OneOf(_) => {
                format!("[{}]", arg.words().collect::<Vec<_>>().join("|"))
            }
        }));
        words
    }
}
