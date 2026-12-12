//! In-memory matching for typed command and network rules.
//! No filesystem lookups or environment-dependent executable search.

mod decision;
mod error;
mod network;
mod policy;
mod rule;

pub use decision::Decision;
pub use error::Error;
pub use error::ErrorLocation;
pub use error::Result;
pub use error::TextPosition;
pub use error::TextRange;
pub use network::NetworkRule;
pub use network::NetworkRuleProtocol;
pub use network::parse_network_rule_host;
pub use policy::Evaluation;
pub use policy::ExecutableMatch;
pub use policy::Policy;
pub use policy::RequirementsExecPolicy;
pub use policy::RuleMatch;
pub use rule::Comparison;
pub use rule::PatternToken;
pub use rule::PrefixRule;
pub use rule::matches_command_prefix;

#[cfg(test)]
mod tests;
