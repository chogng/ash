mod host_executable;
mod requirements;

use crate::Comparison;
use crate::Decision;
use crate::Error;
use crate::NetworkRule;
use crate::NetworkRuleProtocol;
use crate::PatternToken;
use crate::PrefixRule;
use crate::Result;
use crate::network::compile_domains;
use ash_utils_absolute_path::AbsolutePathBuf;
use host_executable::HostProgram;
pub use requirements::RequirementsExecPolicy;
use serde::Serialize;
use std::collections::BTreeMap;
use std::collections::BTreeSet;

type ExecutablePaths = BTreeMap<String, BTreeSet<AbsolutePathBuf>>;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum ExecutableMatch {
    #[default]
    AsWritten,
    HostPath,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all_fields = "camelCase")]
pub enum RuleMatch {
    #[serde(rename = "prefixRuleMatch")]
    Prefix {
        matched_prefix: Vec<String>,
        decision: Decision,
        #[serde(skip_serializing_if = "Option::is_none")]
        resolved_program: Option<AbsolutePathBuf>,
        #[serde(skip_serializing_if = "Option::is_none")]
        justification: Option<String>,
    },
    #[serde(rename = "heuristicsRuleMatch")]
    Fallback {
        command: Vec<String>,
        decision: Decision,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Evaluation {
    pub decision: Decision,
    pub matched_rules: Vec<RuleMatch>,
}

impl Evaluation {
    pub fn is_match(&self) -> bool {
        self.matched_rules
            .iter()
            .any(|m| matches!(m, RuleMatch::Prefix { .. }))
    }
}

#[derive(Debug, Clone, Default)]
pub struct Policy {
    prefixes: Vec<PrefixRule>,
    paths: ExecutablePaths,
    network: Vec<NetworkRule>,
}

impl Policy {
    pub fn merge_overlay(&self, overlay: &Self) -> Self {
        let mut combined = self.clone();
        combined.prefixes.extend_from_slice(&overlay.prefixes);
        combined.paths.extend(overlay.paths.clone());
        combined.network.extend_from_slice(&overlay.network);
        combined
    }

    pub fn add_rule(&mut self, rule: PrefixRule) -> Result<()> {
        rule.validate()?;
        self.prefixes.push(rule);
        Ok(())
    }

    pub fn add_prefix_rule(&mut self, argv: &[String], decision: Decision) -> Result<()> {
        let (program, rest) = argv
            .split_first()
            .ok_or_else(|| Error::InvalidPattern("missing executable".into()))?;
        self.add_rule(PrefixRule {
            program: program.clone(),
            arguments: rest.iter().map(PatternToken::literal).collect(),
            decision,
            comparison: Comparison::Exact,
            justification: None,
        })
    }

    pub fn set_host_executable_paths(&mut self, name: String, paths: Vec<AbsolutePathBuf>) {
        self.paths.insert(name, paths.into_iter().collect());
    }

    fn matching<'a>(
        &'a self,
        argv: &[String],
        mode: ExecutableMatch,
    ) -> Vec<(&'a PrefixRule, Option<AbsolutePathBuf>)> {
        let Some((first, args)) = argv.split_first() else {
            return Vec::new();
        };
        // An explicit invocation takes precedence over every basename rule.
        let direct = self
            .prefixes
            .iter()
            .filter(|rule| rule.matches_program(first) && rule.matches_arguments(args))
            .map(|r| (r, None))
            .collect::<Vec<_>>();
        if !direct.is_empty() || mode == ExecutableMatch::AsWritten {
            return direct;
        }
        let Some(host) = HostProgram::resolve(first) else {
            return direct;
        };
        self.prefixes
            .iter()
            .filter(|rule| host.permits(&self.paths, rule) && rule.matches_arguments(args))
            .map(|r| (r, Some(host.path.clone())))
            .collect()
    }

    pub fn matches_for_command(&self, argv: &[String], mode: ExecutableMatch) -> Vec<RuleMatch> {
        self.matching(argv, mode)
            .into_iter()
            .map(|(rule, resolved_program)| {
                let mut matched_prefix = argv[..=rule.arguments.len()].to_vec();
                if resolved_program.is_some() {
                    matched_prefix[0].clone_from(&rule.program);
                }
                RuleMatch::Prefix {
                    matched_prefix,
                    decision: rule.decision,
                    resolved_program,
                    justification: rule.justification.clone(),
                }
            })
            .collect()
    }

    pub fn check(&self, argv: &[String], fallback: &impl Fn(&[String]) -> Decision) -> Evaluation {
        self.evaluate([argv], fallback, ExecutableMatch::AsWritten)
    }

    pub fn evaluate(
        &self,
        commands: impl IntoIterator<Item = impl AsRef<[String]>>,
        fallback: &impl Fn(&[String]) -> Decision,
        mode: ExecutableMatch,
    ) -> Evaluation {
        let mut matched_rules = Vec::new();
        for input in commands {
            let argv = input.as_ref();
            let hits = self.matches_for_command(argv, mode);
            if hits.is_empty() {
                matched_rules.push(RuleMatch::Fallback {
                    command: argv.to_vec(),
                    decision: fallback(argv),
                });
            } else {
                matched_rules.extend(hits);
            }
        }
        let decision = matched_rules
            .iter()
            .map(|hit| match hit {
                RuleMatch::Prefix { decision, .. } | RuleMatch::Fallback { decision, .. } => {
                    *decision
                }
            })
            .max()
            .unwrap_or(Decision::Forbidden);
        Evaluation {
            decision,
            matched_rules,
        }
    }

    pub fn get_allowed_prefixes(&self) -> Vec<Vec<String>> {
        self.prefixes
            .iter()
            .filter(|r| r.decision == Decision::Allow)
            .map(PrefixRule::display_prefix)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect()
    }

    pub fn validate_examples(
        &self,
        rule: &PrefixRule,
        positive: &[Vec<String>],
        negative: &[Vec<String>],
    ) -> Result<()> {
        let failures = |examples: &[Vec<String>], expected| {
            examples
                .iter()
                .filter(|argv| {
                    self.matching(argv, ExecutableMatch::HostPath)
                        .iter()
                        .any(|(hit, _)| *hit == rule)
                        != expected
                })
                .map(|argv| {
                    shlex::try_join(argv.iter().map(String::as_str))
                        .unwrap_or_else(|_| format!("{argv:?}"))
                })
                .collect::<Vec<_>>()
        };
        let examples = failures(positive, true);
        if !examples.is_empty() {
            return Err(Error::ExampleDidNotMatch { examples });
        }
        let examples = failures(negative, false);
        if !examples.is_empty() {
            return Err(Error::ExampleDidMatch { examples });
        }
        Ok(())
    }

    pub fn add_network_rule(
        &mut self,
        authority: &str,
        protocol: NetworkRuleProtocol,
        decision: Decision,
        justification: Option<String>,
    ) -> Result<()> {
        self.network.push(NetworkRule::new(
            authority,
            protocol,
            decision,
            justification,
        )?);
        Ok(())
    }

    pub fn network_rules(&self) -> &[NetworkRule] {
        &self.network
    }

    pub fn compiled_network_domains(&self) -> (Vec<String>, Vec<String>) {
        compile_domains(&self.network)
    }
}
