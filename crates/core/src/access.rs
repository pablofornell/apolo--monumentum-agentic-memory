//! All permission decisions. The rest of the engine only asks.

use crate::error::{Code, Error, Result};
use crate::model::{Actor, ActorKind, Role};

pub const SHARED: &str = "shared";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    /// Open, search, read, close.
    Read,
    /// Write an entry.
    Save,
    /// Upkeep and changes of pages.
    Curate,
    /// What only a person who is a curator can do: correct, mark, approve, undo, settings, keys.
    Decide,
}

/// Can this actor do this action in this workspace? Without a workspace, the action is about the full memory.
pub fn check(actor: &Actor, action: Action, workspace: Option<&str>) -> Result<()> {
    let forbidden = |message: String, hint: &str| Err(Error::new(Code::Forbidden, message, hint));
    let inside = match (&actor.workspaces, workspace) {
        (None, _) => true,
        (Some(_), Some(SHARED)) if action == Action::Read => true,
        (Some(own), Some(workspace)) => own.iter().any(|name| name == workspace),
        (Some(_), None) => false,
    };
    if !inside {
        return forbidden(
            format!("Your key does not include {}.", workspace.map_or("all workspaces".into(), |w| format!("`{w}`"))),
            "Use a workspace of your key, or ask a person for a key that includes this one.",
        );
    }
    let role = match action {
        Action::Read => Role::Reader,
        Action::Save => Role::Contributor,
        Action::Curate | Action::Decide => Role::Curator,
    };
    if actor.role < role {
        return forbidden(
            format!("This needs the role `{role}`. You have `{}`.", actor.role),
            "Continue without this step, or ask a person for a key with that role.",
        );
    }
    if action == Action::Decide && actor.kind != ActorKind::Person {
        return forbidden(
            "Only a person can do this.".into(),
            "Tell the person what you recommend. You can save what you know as a `note` or a `lesson`.",
        );
    }
    Ok(())
}

/// The workspaces that a query can read, as a JSON array for `IN (SELECT value FROM json_each(?))`.
/// `None` is all. With a workspace, only that one, if the actor can read it.
pub fn scope(actor: &Actor, workspace: Option<&str>) -> Result<Option<String>> {
    let names = match (workspace, &actor.workspaces) {
        (Some(workspace), _) => {
            check(actor, Action::Read, Some(workspace))?;
            vec![workspace]
        }
        (None, None) => return Ok(None),
        (None, Some(own)) => own.iter().map(String::as_str).chain([SHARED]).collect(),
    };
    Ok(Some(serde_json::to_string(&names)?))
}
