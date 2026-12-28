//! The HTTP API for people, `docs/CONTRACT.md`, section 6.

use crate::app::{App, Caller, Problem, blocking};
use crate::events;
use axum::body::Bytes;
use axum::extract::{FromRequest, FromRequestParts, Path, Query, Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::Json;
use axum::routing::{delete, get, patch, post};
use axum::{Extension, Router};
use monumentum_core::model::*;
use monumentum_core::{Engine, Error, redact};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// The largest body of a request.
pub const MAX_BODY: usize = 4 * 1024 * 1024;

pub fn too_large() -> Error {
    Error::invalid("The body of the request is too large.", "Send less than 4 MiB.")
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/status", get(status))
        .route("/api/workspaces", get(workspaces).post(create_workspace))
        .route("/api/workspaces/{name}", patch(patch_workspace).delete(delete_workspace))
        .route("/api/overview", get(overview))
        .route("/api/graph", get(graph))
        .route("/api/entries", get(entries).post(create_entry))
        .route("/api/entries/{id}", get(entry).patch(patch_entry).delete(delete_entry))
        .route("/api/pages", get(pages))
        .route("/api/pages/{id}", get(page).patch(patch_page).delete(delete_page))
        .route("/api/pages/{id}/revisions/{n}", get(page_revision))
        .route("/api/changes", get(changes).post(create_change))
        .route("/api/changes/{id}", get(change))
        .route("/api/changes/{id}/approve", post(approve))
        .route("/api/changes/{id}/reject", post(reject))
        .route("/api/changes/{id}/undo", post(undo))
        .route("/api/search", get(search))
        .route("/api/sessions", get(sessions))
        .route("/api/sessions/{id}", get(session))
        .route("/api/health", get(health))
        .route("/api/activity", get(activity))
        .route("/api/keys", get(keys).post(create_key))
        .route("/api/keys/{id}", delete(remove_key))
        .route("/api/events", get(events::stream))
}

type Answer<T> = Result<Json<T>, Problem>;

async fn call<T: Serialize + Send + 'static>(
    app: App,
    caller: Caller,
    work: impl FnOnce(&Engine, &Actor) -> monumentum_core::Result<T> + Send + 'static,
) -> Answer<T> {
    Ok(Json(blocking(&app.engine, move |engine| work(engine, &caller.actor)).await?))
}

/// The text of a parser can quote the input, so it can contain a secret.
fn refused(what: &str, error: impl std::fmt::Display) -> Error {
    let error: String = redact::text(&error.to_string()).0.chars().take(400).collect();
    Error::invalid(format!("{what} is not correct: {error}."), "Send the fields and the values of the contract.")
}

async fn bytes(request: Request) -> Result<Bytes, Problem> {
    axum::body::to_bytes(request.into_body(), MAX_BODY).await.map_err(|error| {
        let over =
            std::error::Error::source(&error).is_some_and(|source| source.is::<http_body_util::LengthLimitError>());
        if over {
            Problem::with_status(StatusCode::PAYLOAD_TOO_LARGE, too_large())
        } else {
            Error::invalid("The body of the request did not arrive.", "Try again.").into()
        }
    })
}

fn from_json<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, Problem> {
    serde_json::from_slice(bytes).map_err(|error| refused("The body", error).into())
}

/// A JSON body.
struct Body<T>(T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequest<S> for Body<T> {
    type Rejection = Problem;

    async fn from_request(request: Request, _: &S) -> Result<Self, Problem> {
        from_json(&bytes(request).await?).map(Body)
    }
}

/// The comment of a decision. It can be absent or `null`, and so can the whole body.
struct Remark(String);

impl<S: Send + Sync> FromRequest<S> for Remark {
    type Rejection = Problem;

    async fn from_request(request: Request, _: &S) -> Result<Self, Problem> {
        let bytes = bytes(request).await?;
        if bytes.trim_ascii().is_empty() {
            return Ok(Remark(String::new()));
        }
        Ok(Remark(from_json::<Comment>(&bytes)?.comment.unwrap_or_default()))
    }
}

/// The query of the address.
struct Params<T>(T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequestParts<S> for Params<T> {
    type Rejection = Problem;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Problem> {
        match Query::<T>::try_from_uri(&parts.uri) {
            Ok(Query(query)) => Ok(Params(query)),
            Err(rejection) => Err(refused("The query", rejection.body_text()).into()),
        }
    }
}

/// The variable parts of the path.
struct Segments<T>(T);

impl<S: Send + Sync, T: DeserializeOwned + Send> FromRequestParts<S> for Segments<T> {
    type Rejection = Problem;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Problem> {
        match Path::<T>::from_request_parts(parts, state).await {
            Ok(Path(segments)) => Ok(Segments(segments)),
            Err(rejection) => Err(refused("The address", rejection.body_text()).into()),
        }
    }
}

#[derive(Deserialize)]
struct Place {
    workspace: Option<String>,
}

#[derive(Deserialize)]
struct Fingerprint {
    fingerprint: String,
}

#[derive(Deserialize)]
struct Comment {
    comment: Option<String>,
}

/// The part of a list that the caller wants, as for the lists of the engine.
#[derive(Deserialize)]
struct Window {
    limit: Option<i64>,
    offset: Option<i64>,
}

impl Window {
    /// For the lists that the engine gives completely. `total` stays the number of all.
    fn of<T>(&self, list: List<T>) -> List<T> {
        let limit = self.limit.unwrap_or(100).clamp(0, 500);
        let offset = self.offset.unwrap_or(0).max(0);
        let items = list.items.into_iter().skip(offset as usize).take(limit as usize).collect();
        List { items, total: list.total }
    }
}

#[derive(Serialize)]
struct Status {
    name: &'static str,
    version: &'static str,
    actor: Actor,
    data_dir: String,
    mcp_url: String,
    stdio_command: String,
}

/// The public address, if one is given. Else the address that the caller used, so that it is also correct from a
/// different device.
fn mcp_url(app: &App, headers: &HeaderMap) -> String {
    if let Some(public) = &app.options.public_url {
        return format!("{}/mcp", public.trim_end_matches('/'));
    }
    let good = |c: char| c.is_ascii_alphanumeric() || ".-:[]_".contains(c);
    let host = headers.get(header::HOST).and_then(|host| host.to_str().ok());
    match host.filter(|host| !host.is_empty() && host.chars().all(good)) {
        Some(host) => format!("http://{host}/mcp"),
        None => format!("http://{}/mcp", crate::command::reachable(app.addr)),
    }
}

async fn status(State(app): State<App>, Extension(caller): Extension<Caller>, headers: HeaderMap) -> Json<Value> {
    let options = &app.options;
    Json(json!(Status {
        name: "monumentum",
        version: env!("CARGO_PKG_VERSION"),
        actor: caller.actor,
        data_dir: options.data_dir.display().to_string(),
        mcp_url: mcp_url(&app, &headers),
        stdio_command: crate::command::stdio_command(&options.binary, &options.data_dir),
    }))
}

async fn workspaces(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Params(window): Params<Window>,
) -> Answer<List<WorkspaceInfo>> {
    call(app, caller, move |engine, actor| Ok(window.of(engine.workspaces(actor)?))).await
}

async fn create_workspace(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Body(input): Body<NewWorkspace>,
) -> Answer<Workspace> {
    call(app, caller, |engine, actor| engine.create_workspace(actor, input)).await
}

async fn patch_workspace(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Segments(name): Segments<String>,
    Body(input): Body<WorkspacePatch>,
) -> Answer<Workspace> {
    call(app, caller, move |engine, actor| engine.patch_workspace(actor, &name, input)).await
}

async fn delete_workspace(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Segments(name): Segments<String>,
) -> Answer<Value> {
    call(app, caller, move |engine, actor| engine.delete_workspace(actor, &name).map(|()| json!({ "ok": true }))).await
}

async fn overview(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Params(place): Params<Place>,
) -> Answer<Overview> {
    call(app, caller, move |engine, actor| engine.overview(actor, place.workspace.as_deref())).await
}

async fn graph(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Params(place): Params<Place>,
) -> Answer<Graph> {
    call(app, caller, move |engine, actor| engine.graph(actor, place.workspace.as_deref())).await
}

async fn entries(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Params(query): Params<EntryQuery>,
) -> Answer<List<Entry>> {
    call(app, caller, |engine, actor| engine.entries(actor, query)).await
}

async fn create_entry(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Body(input): Body<NewEntry>,
) -> Answer<SaveReceipt> {
    call(app, caller, |engine, actor| engine.create_entry(actor, input)).await
}

async fn entry(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Segments(id): Segments<String>,
) -> Answer<EntryDetail> {
    call(app, caller, move |engine, actor| engine.entry(actor, &id)).await
}

async fn patch_entry(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Segments(id): Segments<String>,
    Body(input): Body<EntryPatch>,
) -> Answer<Entry> {
    call(app, caller, move |engine, actor| engine.patch_entry(actor, &id, input)).await
}

async fn delete_entry(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Segments(id): Segments<String>,
) -> Answer<Value> {
    call(app, caller, move |engine, actor| engine.delete_entry(actor, &id).map(|()| json!({ "ok": true }))).await
}

async fn pages(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Params(query): Params<PageQuery>,
) -> Answer<List<Page>> {
    call(app, caller, |engine, actor| engine.pages(actor, query)).await
}

async fn page(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Segments(id): Segments<String>,
) -> Answer<PageDetail> {
    call(app, caller, move |engine, actor| engine.page(actor, &id)).await
}

async fn page_revision(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Segments((id, revision)): Segments<(String, i64)>,
) -> Answer<PageRevision> {
    call(app, caller, move |engine, actor| engine.page_revision(actor, &id, revision)).await
}

async fn patch_page(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Segments(id): Segments<String>,
    Body(input): Body<PagePatch>,
) -> Answer<Page> {
    call(app, caller, move |engine, actor| engine.patch_page(actor, &id, input)).await
}

async fn delete_page(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Segments(id): Segments<String>,
) -> Answer<Value> {
    call(app, caller, move |engine, actor| engine.delete_page(actor, &id).map(|()| json!({ "ok": true }))).await
}

async fn changes(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Params(query): Params<ChangeQuery>,
) -> Answer<List<Change>> {
    call(app, caller, |engine, actor| engine.changes(actor, query)).await
}

async fn change(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Segments(id): Segments<String>,
) -> Answer<ChangeDetail> {
    call(app, caller, move |engine, actor| engine.change_detail(actor, &id)).await
}

async fn create_change(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Body(input): Body<NewChange>,
) -> Answer<Change> {
    call(app, caller, |engine, actor| engine.create_change(actor, input)).await
}

async fn approve(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Segments(id): Segments<String>,
    Body(input): Body<Fingerprint>,
) -> Answer<Change> {
    call(app, caller, move |engine, actor| engine.approve(actor, &id, &input.fingerprint)).await
}

async fn reject(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Segments(id): Segments<String>,
    Remark(comment): Remark,
) -> Answer<Change> {
    call(app, caller, move |engine, actor| engine.reject(actor, &id, &comment)).await
}

async fn undo(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Segments(id): Segments<String>,
    Remark(comment): Remark,
) -> Answer<Change> {
    call(app, caller, move |engine, actor| engine.undo(actor, &id, &comment)).await
}

async fn search(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Params(query): Params<FindQuery>,
) -> Answer<SearchResult> {
    call(app, caller, |engine, actor| engine.find(actor, query)).await
}

async fn sessions(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Params(query): Params<SessionQuery>,
) -> Answer<List<SessionInfo>> {
    call(app, caller, |engine, actor| engine.sessions(actor, query)).await
}

async fn session(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Segments(id): Segments<String>,
) -> Answer<SessionDetail> {
    call(app, caller, move |engine, actor| engine.session(actor, &id)).await
}

async fn health(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Params(place): Params<Place>,
) -> Answer<Health> {
    call(app, caller, move |engine, actor| engine.health(actor, place.workspace.as_deref())).await
}

async fn activity(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Params(query): Params<ActivityQuery>,
) -> Answer<List<Activity>> {
    call(app, caller, |engine, actor| engine.activity(actor, query)).await
}

async fn keys(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Params(window): Params<Window>,
) -> Answer<List<Key>> {
    call(app, caller, move |engine, actor| Ok(window.of(engine.keys(actor)?))).await
}

async fn create_key(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Body(input): Body<NewKey>,
) -> Answer<CreatedKey> {
    call(app, caller, |engine, actor| engine.create_key(actor, input)).await
}

async fn remove_key(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
    Segments(id): Segments<String>,
) -> Answer<Value> {
    call(app, caller, move |engine, actor| engine.remove_key(actor, &id).map(|()| json!({ "ok": true }))).await
}
