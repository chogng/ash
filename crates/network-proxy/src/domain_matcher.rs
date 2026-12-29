//! Host selectors are byte globs, independent of filesystem separators and path syntax.

use crate::NetworkDomainPermission;
use crate::NetworkDomainPermissions;
use crate::address::restriction_ip;
use crate::is_non_public_ip;
use regex::bytes::RegexSet;
use regex::bytes::RegexSetBuilder;
use std::collections::BTreeSet;
use std::io;
use std::net::IpAddr;
use std::net::Ipv6Addr;

#[derive(Clone, Copy)]
enum Selector {
    Allow,
    Deny,
    Review,
}

fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidInput,
        "invalid network domain pattern",
    )
}

fn canonical(pattern: &str, selector: Selector) -> io::Result<String> {
    let raw = pattern.trim();
    let (prefix, domain) = if let Some(domain) = raw.strip_prefix("**.") {
        ("**.", domain)
    } else if let Some(domain) = raw.strip_prefix("*.").or_else(|| raw.strip_prefix("?*.")) {
        ("*.", domain)
    } else {
        ("", raw)
    };
    if domain.contains("**") || domain.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(invalid());
    }

    // Domain permissions are host-scoped. Recognize an optional port only when unambiguous.
    let (name, port) = if let Some(bracketed) = domain.strip_prefix('[') {
        let (ip, suffix) = bracketed.split_once(']').ok_or_else(invalid)?;
        if ip != "*" && ip.parse::<Ipv6Addr>().is_err() {
            return Err(invalid());
        }
        let suffix = suffix.trim_end_matches('.');
        (
            ip,
            if suffix.is_empty() {
                None
            } else {
                Some(suffix.strip_prefix(':').ok_or_else(invalid)?)
            },
        )
    } else if domain.matches(':').count() == 1 {
        let (name, port) = domain.split_once(':').ok_or_else(invalid)?;
        (name, Some(port))
    } else {
        (domain, None)
    };
    if let Some(port) = port
        && (port.is_empty()
            || !port
                .bytes()
                .all(|c| c.is_ascii_digit() || matches!(c, b'*' | b'?')))
    {
        return Err(invalid());
    }
    let name = name.trim_end_matches('.').to_ascii_lowercase();
    if name.is_empty()
        || name.starts_with('.')
        || name.contains("..")
        || (matches!(selector, Selector::Deny) && name == "*" && prefix != "*.")
    {
        return Err(invalid());
    }
    let name = if let Ok(ip) = name.parse::<Ipv6Addr>() {
        if !prefix.is_empty() {
            return Err(invalid());
        }
        ip.to_string()
    } else if name
        .chars()
        .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | '*' | '?'))
        || (name.contains(['*', '?'])
            && name.matches(':').count() > 1
            && name
                .bytes()
                .all(|c| c.is_ascii_hexdigit() || matches!(c, b':' | b'.' | b'*' | b'?')))
    {
        name
    } else {
        return Err(invalid());
    };
    // Keep the wildcard marker so a port glob cannot grant the local-address exception.
    if matches!(selector, Selector::Allow)
        && prefix.is_empty()
        && local_literal(&name)
        && port.is_some_and(|port| port.contains(['*', '?']))
    {
        return Ok(if name.contains(':') {
            format!("[{name}]:*")
        } else {
            format!("{name}:*")
        });
    }
    Ok(format!("{prefix}{name}"))
}

pub fn canonical_allow_pattern(pattern: &str) -> io::Result<String> {
    canonical(pattern, Selector::Allow)
}

pub fn canonical_deny_pattern(pattern: &str) -> io::Result<String> {
    canonical(pattern, Selector::Deny)
}

pub fn canonical_review_pattern(pattern: &str) -> io::Result<String> {
    canonical(pattern, Selector::Review)
}

pub(crate) fn local_literal(host: &str) -> bool {
    host == "localhost" || host.parse().is_ok_and(is_non_public_ip)
}

fn expression(pattern: &str) -> String {
    let (prefix, host) = if let Some(domain) = pattern.strip_prefix("**.") {
        (r"(?:.+\.)?", domain)
    } else if let Some(domain) = pattern.strip_prefix("*.") {
        (r".+\.", domain)
    } else {
        ("", pattern)
    };
    let glob = regex::escape(host).replace(r"\*", ".*").replace(r"\?", ".");
    format!(r"\A{prefix}{glob}\z")
}

fn compile(patterns: &[String]) -> io::Result<RegexSet> {
    if patterns.is_empty() {
        return Ok(RegexSet::empty());
    }
    RegexSetBuilder::new(patterns.iter().map(|pattern| expression(pattern)))
        .unicode(false)
        .case_insensitive(true)
        .build()
        .map_err(|_| invalid())
}

// Include alternate numeric spellings in restrictions only. Never widen a grant this way.
fn compile_restrictions(mut patterns: Vec<String>) -> io::Result<RegexSet> {
    for index in 0..patterns.len() {
        let literal = patterns[index]
            .strip_prefix("**.")
            .unwrap_or(&patterns[index]);
        let ip = literal
            .parse::<IpAddr>()
            .ok()
            .or_else(|| match url::Host::parse(literal) {
                Ok(url::Host::Ipv4(ip)) => Some(IpAddr::V4(ip)),
                _ => None,
            });
        if let Some(ip) = ip {
            let alias = restriction_ip(ip).to_string();
            if alias != literal {
                patterns.push(alias);
            }
        }
    }
    compile(&patterns)
}

pub(crate) struct DomainRules {
    allow: RegexSet,
    deny: RegexSet,
    review: RegexSet,
    local: BTreeSet<String>,
}

impl DomainRules {
    pub(crate) fn new(
        domains: Option<&NetworkDomainPermissions>,
        review: &[String],
    ) -> io::Result<Self> {
        let mut allow = Vec::new();
        let mut deny = Vec::new();
        let mut local = BTreeSet::new();
        if let Some(domains) = domains {
            for entry in domains.effective_entries() {
                match entry.permission {
                    NetworkDomainPermission::None => {}
                    NetworkDomainPermission::Allow => {
                        let pattern = canonical_allow_pattern(&entry.pattern)?;
                        if local_literal(&pattern) {
                            local.insert(pattern.clone());
                        }
                        allow.push(pattern);
                    }
                    NetworkDomainPermission::Deny => {
                        deny.push(canonical_deny_pattern(&entry.pattern)?)
                    }
                }
            }
        }
        let review = review
            .iter()
            .map(|s| canonical_review_pattern(s))
            .collect::<io::Result<Vec<_>>>()?;
        Ok(Self {
            allow: compile(&allow)?,
            deny: compile_restrictions(deny)?,
            review: compile_restrictions(review)?,
            local,
        })
    }

    pub(crate) fn allows(&self, host: &str) -> bool {
        if local_literal(host) {
            self.local.contains(host)
        } else {
            self.allow.is_match(host.as_bytes())
        }
    }

    pub(crate) fn denies(&self, host: &str) -> bool {
        matches_restriction(&self.deny, host)
    }

    pub(crate) fn reviews(&self, host: &str) -> bool {
        matches_restriction(&self.review, host)
    }
}

fn matches_restriction(set: &RegexSet, host: &str) -> bool {
    !set.is_empty()
        && (set.is_match(host.as_bytes())
            || host.parse::<IpAddr>().is_ok_and(|ip| {
                let alias = restriction_ip(ip);
                (ip != alias && set.is_match(alias.to_string().as_bytes()))
                    || matches!(ip, IpAddr::V4(v4) if set.is_match(v4.to_ipv6_mapped().to_string().as_bytes()))
            }))
}
