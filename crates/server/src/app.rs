//! The router: what all requests pass before the routes of the API, of MCP and of the web interface.

use crate::events::Hub;
use crate::unread::Unread;
use crate::{ServeOptions, api, mcp, ui};
use axum::Router;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Json, Response};
use axum::routing::any;
use monumentum_core::model::{Actor, ActorKind};
use monumentum_core::{Code, Engine, Error, redact};
use std::net::SocketAddr;
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
pub struct App {
    pub engine: Engine,
    pub options: Arc<ServeOptions>,
    pub addr: SocketAddr,
    pub events: Arc<Hub>,
    pub stop: CancellationToken,
}

impl App {
    pub fn new(engine: Engine, options: ServeOptions, addr: SocketAddr, stop: CancellationToken) -> Self {
        let events = Arc::new(Hub::new(engine.clone()));
        Self { engine, options: Arc::new(options), addr, events, stop }
    }
}

/// The person who calls the API.
#[derive(Clone)]
pub struct Caller {
    pub actor: Actor,
    /// The key, so that a long answer can check that it still exists.
    pub key: String,
}

/// An error as an HTTP answer: `{ "error": { … } }`.
pub struct Problem {
    pub status: StatusCode,
    pub error: Error,
}

impl Problem {
    /// For what has a status of HTTP that no code of the contract has.
    pub fn with_status(status: StatusCode, error: Error) -> Self {
        Self { status, error }
    }
}

impl From<Error> for Problem {
    fn from(error: Error) -> Self {
        let status = StatusCode::from_u16(error.code.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        Self { status, error }
    }
}

impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        if self.error.code == Code::Internal {
            tracing::error!("{}", self.error.message);
        }
        (self.status, Json(self.error.body())).into_response()
    }
}

/// Runs a call of the engine on a thread that can wait for the disk and for the lock of the database.
pub async fn blocking<T: Send + 'static>(
    engine: &Engine,
    work: impl FnOnce(&Engine) -> monumentum_core::Result<T> + Send + 'static,
) -> monumentum_core::Result<T> {
    let engine = engine.clone();
    tokio::task::spawn_blocking(move || work(&engine)).await.unwrap_or_else(|_| {
        Err(Error::new(Code::Internal, "The server has a problem.", "Try again. If it stays, tell a person."))
    })
}

/// The key of `Authorization: Bearer <key>`.
pub fn bearer(headers: &HeaderMap) -> Option<&str> {
    let (scheme, key) = headers.get(header::AUTHORIZATION)?.to_str().ok()?.split_once(' ')?;
    (scheme.eq_ignore_ascii_case("bearer") && !key.trim().is_empty()).then(|| key.trim())
}

pub fn router(app: App) -> Router {
    api::routes()
        .route_service("/mcp", mcp::http_service(app.engine.clone()))
        // A client that looks for OAuth must get a clear "no", not the web interface.
        .route("/.well-known", any(unknown))
        .route("/.well-known/{*path}", any(unknown))
        .fallback(fallback)
        .method_not_allowed_fallback(wrong_method)
        .layer(middleware::from_fn_with_state(app.clone(), guard))
        .with_state(app)
}

fn is_under(path: &str, root: &str) -> bool {
    path.strip_prefix(root).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

async fn guard(State(app): State<App>, request: Request, next: Next) -> Response {
    let method = request.method().clone();
    let path = request.uri().path().to_string();
    let api = is_under(&path, "/api");
    let (request, unread) = Unread::watch(request);
    let mut response = if api && method == Method::OPTIONS {
        preflight()
    } else if api {
        match person(&app, request).await {
            Ok(request) => next.run(request).await,
            Err(problem) => problem.into_response(),
        }
    } else if is_under(&path, "/mcp") && request.headers().contains_key(header::ORIGIN) {
        drop(request);
        // Agents are not browsers. A page in a browser must not reach the memory, also not after DNS rebinding.
        Problem::from(Error::new(
            Code::Forbidden,
            "A request with an `Origin` header is not accepted here.",
            "Call `/mcp` from an MCP client, not from a web page.",
        ))
        .into_response()
    } else if is_under(&path, "/mcp") {
        as_json(next.run(request).await)
    } else {
        next.run(request).await
    };
    // These answers can be ready before the body of the request is read. The connection then closes: a client that does
    // not know this uses it again, and its next request fails.
    let early = [StatusCode::PAYLOAD_TOO_LARGE, StatusCode::UNAUTHORIZED, StatusCode::FORBIDDEN];
    let close = early.contains(&response.status());
    if close {
        unread.discard().await;
    }
    let headers = response.headers_mut();
    if close {
        headers.insert(header::CONNECTION, HeaderValue::from_static("close"));
    }
    if api {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
        headers.entry(header::CACHE_CONTROL).or_insert(HeaderValue::from_static("no-store"));
    }
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    // Without the query: a search can contain a secret.
    tracing::debug!("{method} {} {}", redact::text(&path).0, response.status().as_u16());
    response
}

/// The transport of MCP answers with plain text to what it does not accept. All errors here have one form.
fn as_json(response: Response) -> Response {
    let status = response.status();
    let error = match status {
        StatusCode::METHOD_NOT_ALLOWED => Error::invalid("`/mcp` accepts only POST.", "Send each message with POST."),
        StatusCode::PAYLOAD_TOO_LARGE => api::too_large(),
        _ => return response,
    };
    let allow = response.headers().get(header::ALLOW).cloned();
    let mut response = Problem::with_status(status, error).into_response();
    if let Some(allow) = allow {
        response.headers_mut().insert(header::ALLOW, allow);
    }
    response
}

/// The API is for people: an agent key gets 403.
async fn person(app: &App, mut request: Request) -> Result<Request, Problem> {
    let key = bearer(request.headers()).ok_or_else(Error::unauthorized)?.to_string();
    let secret = key.clone();
    let actor = blocking(&app.engine, move |engine| engine.actor_for(&secret)).await?;
    if actor.kind != ActorKind::Person {
        return Err(Error::new(
            Code::Forbidden,
            "The HTTP API is for people, and this is the key of an agent.",
            "An agent uses the tools at `/mcp`. A person uses a key that was made with `--person`, or the owner key.",
        )
        .into());
    }
    request.extensions_mut().insert(Caller { actor, key });
    Ok(request)
}

fn preflight() -> Response {
    let headers = [
        (header::ACCESS_CONTROL_ALLOW_METHODS, "GET, POST, PATCH, DELETE, OPTIONS"),
        (header::ACCESS_CONTROL_ALLOW_HEADERS, "Authorization, Content-Type"),
        (header::ACCESS_CONTROL_MAX_AGE, "86400"),
    ];
    (StatusCode::NO_CONTENT, headers).into_response()
}

async fn unknown() -> Problem {
    Error::new(Code::NotFound, "Nothing is at this address.", "Check the path. The API is at `/api`, MCP at `/mcp`.")
        .into()
}

async fn fallback(request: Request) -> Response {
    let path = request.uri().path();
    let page = matches!(*request.method(), Method::GET | Method::HEAD);
    if !page || is_under(path, "/api") || is_under(path, "/mcp") {
        return unknown().await.into_response();
    }
    ui::page(path, request.headers())
}

async fn wrong_method() -> Problem {
    let error = Error::invalid("This address does not accept this method.", "Check the method of the request.");
    Problem::with_status(StatusCode::METHOD_NOT_ALLOWED, error)
}
