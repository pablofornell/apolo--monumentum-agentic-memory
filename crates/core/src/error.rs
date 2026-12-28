//! Errors that tell the reader, often a model, how to proceed.

use rusqlite::ErrorCode;
use serde::Serialize;
use serde_json::{Value, json};

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Code {
    Invalid,
    NotFound,
    Forbidden,
    Unauthorized,
    PersonOwned,
    NeedsSource,
    StaleRevision,
    ChangedSince,
    Conflict,
    Exists,
    WrongState,
    Busy,
    Internal,
}

impl Code {
    /// The HTTP status of the contract, section 5.
    pub fn status(self) -> u16 {
        match self {
            Code::Invalid | Code::NeedsSource => 400,
            Code::Unauthorized => 401,
            Code::Forbidden => 403,
            Code::NotFound => 404,
            Code::Internal => 500,
            Code::Busy => 503,
            Code::PersonOwned
            | Code::StaleRevision
            | Code::ChangedSince
            | Code::Conflict
            | Code::Exists
            | Code::WrongState => 409,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Error {
    pub code: Code,
    pub message: String,
    pub hint: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Box<Value>>,
}

impl Error {
    pub fn new(code: Code, message: impl Into<String>, hint: impl Into<String>) -> Self {
        Self { code, message: message.into(), hint: hint.into(), details: None }
    }

    pub fn invalid(message: impl Into<String>, hint: impl Into<String>) -> Self {
        Self::new(Code::Invalid, message, hint)
    }

    pub fn not_found(what: &str) -> Self {
        Self::new(
            Code::NotFound,
            format!("{what} does not exist, or you cannot read it."),
            "Check the id or the address. A search or the map of the pages gives the correct ones.",
        )
    }

    pub fn unauthorized() -> Self {
        Self::new(
            Code::Unauthorized,
            "This call has no good key.",
            "Send the header `Authorization: Bearer <key>`. A person makes a key with `monumentum key add NAME`.",
        )
    }

    pub fn with(mut self, details: Value) -> Self {
        self.details = Some(Box::new(details));
        self
    }

    /// The body of the contract: `{ "error": { … } }`.
    pub fn body(&self) -> Value {
        json!({ "error": self })
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} {}", self.message, self.hint)
    }
}

impl std::error::Error for Error {}

fn internal(error: impl std::fmt::Display) -> Error {
    Error::new(Code::Internal, format!("The memory has a problem: {error}."), "Try again. If it stays, tell a person.")
}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        match error.sqlite_error_code() {
            Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => Self::new(
                Code::Busy,
                "Other processes write to the memory without a pause.",
                "Nothing was written. Send the same call again.",
            ),
            _ => internal(error),
        }
    }
}

impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        internal(error)
    }
}

impl From<serde_json::Error> for Error {
    fn from(error: serde_json::Error) -> Self {
        internal(error)
    }
}
