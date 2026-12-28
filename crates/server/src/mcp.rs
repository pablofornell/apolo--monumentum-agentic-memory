//! The tools and prompts for agents, `docs/CONTRACT.md`, section 7. The same handler serves HTTP and stdio.

use crate::app::{bearer, blocking};
use axum::http::request::Parts;
use monumentum_core::model::*;
use monumentum_core::{Code, Engine, Error, PROTOCOL, redact};
use rmcp::handler::server::tool::schema_for_input;
use rmcp::model::*;
use rmcp::service::RequestContext;
use rmcp::transport::streamable_http_server::session::never::NeverSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use rmcp::{ErrorData, RoleServer, ServerHandler};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::sync::{Arc, LazyLock};

/// Who calls.
#[derive(Clone)]
pub enum Channel {
    /// HTTP: the key of each request.
    Key,
    /// stdio on the local memory.
    Local { name: Option<String>, role: monumentum_core::model::Role, workspaces: Option<Vec<String>> },
}

#[derive(Clone)]
pub struct Mcp {
    engine: Engine,
    channel: Channel,
}

/// The service for `/mcp`: without sessions of the transport, each request stands alone.
///
/// It does not get the signal of the end: a call that runs can have written already, so it must give its answer
/// in the grace period of the server.
pub fn http_service(engine: Engine) -> StreamableHttpService<Mcp, NeverSessionManager> {
    let config = StreamableHttpServerConfig::default()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        // Devices of the network use their own names for this machine. `app::guard` refuses browsers instead.
        .disable_allowed_hosts()
        .with_max_request_body_bytes(crate::api::MAX_BODY);
    let handler = Mcp::new(engine, Channel::Key);
    StreamableHttpService::new(move || Ok(handler.clone()), Arc::default(), config)
}

struct ToolSpec {
    name: &'static str,
    /// The minimum role that sees the tool.
    role: monumentum_core::model::Role,
    tool: Tool,
}

fn schema<T: schemars::JsonSchema + std::any::Any>() -> Arc<JsonObject> {
    let schema = schema_for_input::<T>().expect("the inputs of the core are objects");
    let mut schema = Value::Object(schema.as_ref().clone());
    drop_formats(&mut schema);
    match schema {
        Value::Object(object) => Arc::new(object),
        _ => unreachable!("an object stays an object"),
    }
}

/// `uint` and the like are not formats of JSON Schema, and clients warn about them.
fn drop_formats(value: &mut Value) {
    match value {
        Value::Object(fields) => {
            if fields.get("format").and_then(Value::as_str).is_some_and(|format| format.contains("int")) {
                fields.remove("format");
            }
            fields.values_mut().for_each(drop_formats);
        }
        Value::Array(items) => items.iter_mut().for_each(drop_formats),
        _ => {}
    }
}

static TOOLS: LazyLock<Vec<ToolSpec>> = LazyLock::new(|| {
    use monumentum_core::model::Role::{Contributor, Curator, Reader};
    // (changes nothing, can take something away, the same again does nothing more)
    let spec = |name, role, title: &str, description, input, (read_only, destructive, idempotent)| {
        let hints = ToolAnnotations::with_title(title)
            .read_only(read_only)
            .destructive(destructive)
            .idempotent(idempotent)
            .open_world(false);
        ToolSpec { name, role, tool: Tool::new(name, description, input).with_title(title).annotate(hints) }
    };
    vec![
        spec(
            "memory_open",
            Reader,
            "Open the memory",
            "Call this first, before you start a task. Give the workspace (the name of the project or repository) and \
             your task. It returns a session id for all other calls, and what the memory knows: corrections by people, \
             the changes that wait for a person, those that a person rejected with the reason, the most useful items and \
             the map of the pages. For compile or sleep, use `purpose: \"maintenance\"`.",
            schema::<OpenInput>(),
            (false, false, false),
        ),
        spec(
            "memory_search",
            Reader,
            "Search the memory",
            "Search before you decide something, choose a tool or a design, or try again something that can have \
             failed before. It returns short results with their ids; `memory_read` gives the full text.",
            schema::<SearchInput>(),
            (true, false, true),
        ),
        spec(
            "memory_read",
            Reader,
            "Read items",
            "Read the full text of entries and pages, with their sources and the corrections about them. Use it when a \
             search result or the context shows an item that matters for the task, and before you change a page. An id \
             with `@1` gives the text of revision 1.",
            schema::<ReadInput>(),
            (true, false, true),
        ),
        spec(
            "memory_save",
            Contributor,
            "Save an entry",
            "Save during the work, as soon as you learn something that a later session needs: a decision with its \
             reason, a failed attempt and why, a lesson, a fact, a preference of a person. One subject for each entry. \
             Give a `topic` for a subject that can change. Never save passwords, keys or tokens. Wait for its answer \
             before you call `memory_close`.",
            schema::<SaveInput>(),
            (false, false, false),
        ),
        spec(
            "memory_upkeep",
            Curator,
            "Get upkeep work",
            "Get the work to tidy the memory, when a person asks for it: `compile` turns waiting entries into pages, \
             `sleep` fixes duplicates, broken links and old pages. When many entries wait, start with `brief: true`: it \
             gives ids and titles by subject. It changes nothing: send your work with \
             `memory_change`. Use a session with the purpose `maintenance`.",
            schema::<UpkeepInput>(),
            (true, false, true),
        ),
        spec(
            "memory_change",
            Curator,
            "Change pages",
            "Create, update, link or retire pages of the knowledge base, or mark entries as replaced or not needed. \
             All operations apply, or none. A change that touches what a person protected, corrected or verified waits \
             for a person: this is normal.",
            schema::<ChangeInput>(),
            (false, true, false),
        ),
        spec(
            "memory_close",
            Reader,
            "Close the session",
            "Call this last, when the task is done or you stop. Give a summary of what was done and what is open, the \
             ids that helped (`used`) and the ids that were wrong (`misleading`). This is how the memory learns what \
             to keep. Wait for the answers of your other calls before you close: a closed session refuses them.",
            schema::<CloseInput>(),
            (false, false, true),
        ),
    ]
});

fn parse<T: DeserializeOwned>(arguments: JsonObject) -> Result<T, Error> {
    serde_json::from_value(Value::Object(arguments)).map_err(|error| {
        // The text of the parser can quote the input, so it can contain a secret.
        let error: String = redact::text(&error.to_string()).0.chars().take(400).collect();
        Error::invalid(
            format!("The arguments are not correct: {error}."),
            "Send the arguments that the schema of the tool describes.",
        )
    })
}

fn to_json(receipt: impl Serialize) -> Result<String, Error> {
    serde_json::to_string(&receipt).map_err(|_| Error::new(Code::Internal, "The server has a problem.", "Try again."))
}

impl Mcp {
    pub fn new(engine: Engine, channel: Channel) -> Self {
        Self { engine, channel }
    }

    /// The actor of this request. MCP is a channel for agents, also with the key of a person.
    async fn actor(&self, context: &RequestContext<RoleServer>) -> Result<Actor, Error> {
        match &self.channel {
            Channel::Key => {
                let headers = context.extensions.get::<Parts>().map(|parts| &parts.headers);
                let key = headers.and_then(bearer).ok_or_else(Error::unauthorized)?.to_string();
                Ok(blocking(&self.engine, move |engine| engine.actor_for(&key)).await?.as_agent())
            }
            Channel::Local { name, role, workspaces } => {
                let client = context.client_info().map(|client| client.name);
                let name = name.clone().or(client).unwrap_or_default();
                let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
                let name: String = name.chars().take(64).collect();
                let name = if name.trim().is_empty() { "agent".to_string() } else { name.trim().to_string() };
                Ok(Actor { name, kind: ActorKind::Agent, role: *role, workspaces: workspaces.clone() })
            }
        }
    }

    /// One call of a tool: the text for the model, or the error.
    async fn run(&self, name: String, arguments: JsonObject, actor: Actor) -> Result<String, Error> {
        match name.as_str() {
            "memory_open" => {
                let input = parse(arguments)?;
                blocking(&self.engine, move |engine| Ok(engine.open_session(&actor, input)?.context)).await
            }
            "memory_search" => {
                let input = parse(arguments)?;
                blocking(&self.engine, move |engine| engine.search(&actor, input)).await
            }
            "memory_read" => {
                let input = parse(arguments)?;
                blocking(&self.engine, move |engine| engine.read(&actor, input)).await
            }
            "memory_save" => {
                let input = parse(arguments)?;
                to_json(blocking(&self.engine, move |engine| engine.save(&actor, input)).await?)
            }
            "memory_upkeep" => {
                let input = parse(arguments)?;
                blocking(&self.engine, move |engine| engine.upkeep(&actor, input)).await
            }
            "memory_change" => {
                let input = parse(arguments)?;
                to_json(blocking(&self.engine, move |engine| engine.change(&actor, input)).await?)
            }
            "memory_close" => {
                let input = parse(arguments)?;
                to_json(blocking(&self.engine, move |engine| engine.close_session(&actor, input)).await?)
            }
            _ => Err(Error::new(Code::NotFound, "There is no tool with this name.", "Use a tool of the list.")),
        }
    }
}

impl ServerHandler for Mcp {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().enable_prompts().build())
            .with_server_info(Implementation::new("monumentum", env!("CARGO_PKG_VERSION")))
            .with_instructions(PROTOCOL)
    }

    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        // Without a good key all tools are listed, so that a call can tell what is wrong.
        let role = self.actor(&context).await.map_or(monumentum_core::model::Role::Curator, |actor| actor.role);
        let tools = TOOLS.iter().filter(|spec| spec.role <= role).map(|spec| spec.tool.clone()).collect();
        Ok(ListToolsResult::with_all_items(tools))
    }

    fn get_tool(&self, name: &str) -> Option<Tool> {
        TOOLS.iter().find(|spec| spec.name == name).map(|spec| spec.tool.clone())
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let result = match self.actor(&context).await {
            Ok(actor) => {
                let arguments = request.arguments.unwrap_or_default();
                self.run(request.name.into_owned(), arguments, actor).await
            }
            Err(error) => Err(error),
        };
        let result = match result {
            Ok(text) => CallToolResult::success(vec![ContentBlock::text(text)]),
            // One text block and no structured content: clients check that against the schema of a result.
            Err(error) => {
                if error.code == Code::Internal {
                    tracing::error!("{}", error.message);
                }
                CallToolResult::error(vec![ContentBlock::text(error.body().to_string())])
            }
        };
        Ok(result.into())
    }

    async fn list_prompts(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListPromptsResult, ErrorData> {
        let prompt = |name: &str, title: &str, description: &str| {
            let workspace =
                PromptArgument::new("workspace").with_description("The name of the workspace.").with_required(true);
            Prompt::new(name, Some(description), Some(vec![workspace])).with_title(title)
        };
        Ok(ListPromptsResult::with_all_items(vec![
            prompt("compile", "Compile the memory", "Turn the waiting entries of a workspace into pages."),
            prompt("sleep", "Tidy the memory", "Fix duplicates, broken links and old pages of a workspace."),
        ]))
    }

    async fn get_prompt(
        &self,
        request: GetPromptRequestParams,
        _: RequestContext<RoleServer>,
    ) -> Result<GetPromptResponse, ErrorData> {
        let Some(mode) = UpkeepMode::parse(&request.name) else {
            return Err(ErrorData::invalid_params("There is no prompt with this name.", None));
        };
        let workspace = request.arguments.as_ref().and_then(|arguments| arguments.get("workspace"));
        let Some(workspace) = workspace.and_then(Value::as_str) else {
            return Err(ErrorData::invalid_params("The argument `workspace` is necessary.", None));
        };
        let text = monumentum_core::prompt(mode, workspace)
            .map_err(|error| ErrorData::invalid_params(error.to_string(), Some(json!(error.body()))))?;
        Ok(GetPromptResult::new(vec![PromptMessage::new_text(rmcp::model::Role::User, text)]).into())
    }
}
