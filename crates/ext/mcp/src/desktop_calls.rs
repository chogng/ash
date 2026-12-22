//! The sandbox can forge any stderr frame. Only outbound host MCP calls
//! establish authority. An ID is a correlation key, never a credential.
use super::Connection;
use super::denied;
use serde_json::Value;
use serde_json::json;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::io;
use std::time::Duration;
use std::time::Instant;

#[derive(Clone, PartialEq, Eq)]
pub(super) enum Scope {
    Probe,
    Session(String),
}

enum Call {
    Describe,
    Bind(String),
    Tool {
        session: String,
        name: String,
        arguments: Value,
    },
}

#[derive(Default)]
pub(super) struct Calls {
    bound: BTreeSet<String>,
    active: BTreeMap<String, (Instant, Call)>,
    pub(super) children: BTreeMap<u32, Connection>,
    pub(super) closed: bool,
}

fn token(value: &Value) -> Option<&str> {
    value
        .as_str()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}

impl Calls {
    pub(super) fn request(&mut self, line: &str) -> io::Result<Option<String>> {
        let message: Value = serde_json::from_str(line)?;
        let params = &message["params"];
        if message["method"] == "notifications/cancelled" {
            self.active.remove(&params["requestId"].to_string());
            return Ok(None);
        }
        if message["method"] != "tools/call" || message["id"].is_null() {
            return Ok(None);
        }
        let args = &params["arguments"];
        let call = if params["name"] == "document_provider" {
            match args["action"].as_str() {
                Some("describe") => Call::Describe,
                Some("bind") => Call::Bind(token(&args["id"]).ok_or_else(denied)?.to_owned()),
                Some("disconnect") => {
                    if let Some(id) = token(&args["id"]) {
                        self.revoke(id);
                        return Ok(Some(id.to_owned()));
                    }
                    return Ok(None);
                }
                _ => return Ok(None),
            }
        } else {
            let Some(id) = token(&params["_meta"]["ash/document"]) else {
                return Ok(None);
            };
            if !self.bound.contains(id) {
                return Ok(None);
            }
            Call::Tool {
                session: id.to_owned(),
                name: params["name"].as_str().ok_or_else(denied)?.to_owned(),
                arguments: args.clone(),
            }
        };
        if self.active.len() >= 128
            || self
                .active
                .insert(message["id"].to_string(), (Instant::now(), call))
                .is_some()
        {
            return Err(denied());
        }
        Ok(None)
    }

    fn revoke(&mut self, id: &str) {
        self.bound.remove(id);
        self.active.retain(|_, (_, call)| {
            !matches!(call,
            Call::Tool { session, .. } | Call::Bind(session) if session == id)
        });
    }

    pub(super) fn close_session(&mut self, id: &str) {
        self.children
            .retain(|_, child| !matches!(&child.owner,Scope::Session(session) if session==id));
    }

    pub(super) fn shutdown(&mut self) {
        self.closed = true;
        self.active.clear();
        self.children.clear();
        self.bound.clear();
    }

    pub(super) fn response(&mut self, line: &str) -> io::Result<()> {
        let message: Value = serde_json::from_str(line)?;
        if !message["method"].is_null() || message["id"].is_null() {
            return Ok(());
        }
        let key = message["id"].to_string();
        let Some((_, call)) = self.active.remove(&key) else {
            return Ok(());
        };
        let Call::Bind(id) = call else { return Ok(()) };
        let result = &message["result"];
        let body: Value = result["content"][0]["text"]
            .as_str()
            .filter(|_| result["isError"] != true && message["error"].is_null())
            .and_then(|text| serde_json::from_str(text).ok())
            .unwrap_or_default();
        if body["kind"] == "bound" {
            self.bound.insert(id);
        }
        Ok(())
    }

    pub(super) fn authorize(&self, id: &Value) -> io::Result<(Scope, Value)> {
        let key = id.to_string();
        let (start, call) = self.active.get(&key).ok_or_else(denied)?;
        if start.elapsed() > Duration::from_secs(60) {
            return Err(denied());
        }
        match call {
            Call::Describe => Ok((Scope::Probe, Value::Null)),
            Call::Bind(_) => Err(denied()),
            Call::Tool {
                session,
                name,
                arguments,
            } => Ok((
                Scope::Session(session.clone()),
                json!({"name":name,"arguments":arguments}),
            )),
        }
    }
}
