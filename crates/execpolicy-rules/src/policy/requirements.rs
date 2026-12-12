//! Verify that an overlay still enforces a managed baseline. An absolute
//! invocation can shadow every basename rule, even one from an earlier layer.

use super::ExecutablePaths;
use super::Policy;
use super::host_executable::HostProgram;
use crate::Comparison;
use crate::NetworkRule;
use crate::PrefixRule;
use std::collections::BTreeSet;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequirementsExecPolicy {
    prefixes: BTreeSet<PrefixRule>,
    network: BTreeSet<NetworkRule>,
    denied: Vec<String>,
    paths: ExecutablePaths,
}

impl RequirementsExecPolicy {
    pub fn new(policy: Policy) -> Self {
        let (_, denied) = policy.compiled_network_domains();
        Self {
            prefixes: policy.prefixes.into_iter().collect(),
            network: policy.network.into_iter().collect(),
            denied,
            paths: policy.paths,
        }
    }
}

// For each argument, an exact condition bounds the intersection to a finite
// set of spellings. Two folded conditions instead intersect in entire Unicode
// equivalence classes. Keep this distinction when proving coverage.
struct Choices<'a> {
    comparison: Comparison,
    values: Vec<&'a str>,
}

fn intersection<'a>(a: &'a PrefixRule, b: &'a PrefixRule) -> Option<Vec<Choices<'a>>> {
    let (narrow, broad) = if a.comparison <= b.comparison {
        (a, b)
    } else {
        (b, a)
    };
    let mut overlap = Vec::new();
    for (index, choices) in narrow.arguments.iter().enumerate() {
        let other = broad.arguments.get(index);
        let values: Vec<_> = choices
            .words()
            .filter(|word| other.is_none_or(|slot| slot.accepts(word, broad.comparison)))
            .collect();
        if values.is_empty() {
            return None;
        }
        overlap.push(Choices {
            comparison: narrow.comparison,
            values,
        });
    }
    overlap.extend(
        broad
            .arguments
            .iter()
            .skip(narrow.arguments.len())
            .map(|slot| Choices {
                comparison: broad.comparison,
                values: slot.words().collect(),
            }),
    );
    Some(overlap)
}

// A folded path can match a different spelling than the one written in the
// rule. For restricted executable names the declared paths are exhaustive.
fn shadows(
    paths: &ExecutablePaths,
    host: &HostProgram,
    absolute: &PrefixRule,
    basename: &PrefixRule,
) -> bool {
    if absolute.comparison == Comparison::Exact {
        return host.permits(paths, basename);
    }
    if !Comparison::Canonical.same(&host.name, &basename.program) {
        return false;
    }
    paths.get(&basename.program).is_none_or(|allowed| {
        allowed.iter().filter_map(|path| path.to_str()).any(|path| {
            absolute.matches_program(path)
                && HostProgram::resolve(path)
                    .is_some_and(|candidate| candidate.permits(paths, basename))
        })
    })
}

fn covers(guard: &PrefixRule, overlap: &[Choices<'_>]) -> bool {
    guard.arguments.len() <= overlap.len()
        && guard.arguments.iter().zip(overlap).all(|(slot, domain)| {
            guard.comparison >= domain.comparison
                && domain
                    .values
                    .iter()
                    .all(|value| slot.accepts(value, guard.comparison))
        })
}

impl Policy {
    pub fn preserves_managed_requirements(&self, baseline: &RequirementsExecPolicy) -> bool {
        if self.paths != baseline.paths
            || !baseline.prefixes.iter().all(|r| self.prefixes.contains(r))
            || !baseline.network.iter().all(|r| self.network.contains(r))
        {
            return false;
        }
        let (_, denied) = self.compiled_network_domains();
        if baseline.denied.iter().any(|host| !denied.contains(host)) {
            return false;
        }
        for path_rule in &self.prefixes {
            if baseline.prefixes.contains(path_rule) {
                continue;
            }
            let Some(host) = HostProgram::resolve(&path_rule.program) else {
                continue;
            };
            for required in &baseline.prefixes {
                if path_rule.decision >= required.decision
                    || !shadows(&self.paths, &host, path_rule, required)
                {
                    continue;
                }
                let Some(overlap) = intersection(path_rule, required) else {
                    continue;
                };
                if !self.prefixes.iter().any(|guard| {
                    guard.decision >= required.decision
                        && guard.comparison >= path_rule.comparison
                        && guard.matches_program(&path_rule.program)
                        && covers(guard, &overlap)
                }) {
                    return false;
                }
            }
        }
        true
    }
}
