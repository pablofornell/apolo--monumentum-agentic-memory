//! The web interface, as part of the program.

use axum::body::Body;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{Html, IntoResponse, Response};
use rust_embed::Embed;
use std::borrow::Cow;

/// Empty if `ui/dist` did not exist at build time.
#[derive(Embed)]
#[folder = "../../ui/dist"]
#[allow_missing = true]
struct Dist;

const POLICY: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
    img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self'; object-src 'none'; \
    base-uri 'none'; frame-ancestors 'none'";

const NO_UI: &str = "<!doctype html><html lang=en><meta charset=utf-8><title>Monumentum</title>\
    <p>The Monumentum server runs, but this build has no web interface. Run \
    <code>npm ci &amp;&amp; npm run build</code> in <code>ui</code>, then build the server again.";

struct Asset {
    data: Cow<'static, [u8]>,
    hash: [u8; 32],
}

fn embedded(path: &str) -> Option<Asset> {
    Dist::get(path).map(|file| Asset { hash: file.metadata.sha256_hash(), data: file.data })
}

pub fn page(path: &str, asked: &HeaderMap) -> Response {
    answer(path, asked, embedded)
}

fn answer(path: &str, asked: &HeaderMap, find: impl Fn(&str) -> Option<Asset>) -> Response {
    let path = path.trim_start_matches('/');
    if let Some(file) = find(path) {
        return send(path, file, asked);
    }
    // A missing file is missing. All other addresses belong to the interface.
    if path != "index.html" && path.rsplit('/').next().is_some_and(|name| name.contains('.')) {
        return StatusCode::NOT_FOUND.into_response();
    }
    match find("index.html") {
        Some(file) => send("index.html", file, asked),
        None => ([(header::CONTENT_SECURITY_POLICY, POLICY)], Html(NO_UI)).into_response(),
    }
}

fn send(path: &str, file: Asset, asked: &HeaderMap) -> Response {
    let tag: String = file.hash[..8].iter().map(|byte| format!("{byte:02x}")).collect();
    let tag = format!("\"{tag}\"");
    // The names in `assets` have a hash of the content.
    let cache = if path.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    let known = asked.get(header::IF_NONE_MATCH).and_then(|value| value.to_str().ok()).unwrap_or_default();
    let known = known.split(',').any(|candidate| candidate.trim().trim_start_matches("W/") == tag);
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let text = mime.type_() == mime_guess::mime::TEXT || mime.subtype() == mime_guess::mime::JAVASCRIPT;
    let mime = if text { format!("{mime}; charset=utf-8") } else { mime.to_string() };
    let headers = [
        (header::CONTENT_SECURITY_POLICY, POLICY.to_string()),
        (header::CACHE_CONTROL, cache.to_string()),
        (header::ETAG, tag),
    ];
    if known {
        return (StatusCode::NOT_MODIFIED, headers).into_response();
    }
    (headers, [(header::CONTENT_TYPE, mime)], Body::from(file.data)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dist(path: &str) -> Option<Asset> {
        ["index.html", "assets/app-1a2b.js", "assets/app.css", "favicon.svg"]
            .contains(&path)
            .then_some(Asset { data: Cow::Borrowed(b"x"), hash: [7; 32] })
    }

    fn get(path: &str, tag: Option<&str>) -> (u16, String, String) {
        let mut asked = HeaderMap::new();
        if let Some(tag) = tag {
            asked.insert(header::IF_NONE_MATCH, tag.parse().unwrap());
        }
        let response = answer(path, &asked, dist);
        let header = |name| response.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
        (response.status().as_u16(), header(header::CONTENT_TYPE), header(header::CACHE_CONTROL))
    }

    #[test]
    fn files_have_their_type_and_cache_rule() {
        let forever = "public, max-age=31536000, immutable";
        assert_eq!(get("/", None), (200, "text/html; charset=utf-8".into(), "no-cache".into()));
        assert_eq!(get("/assets/app-1a2b.js", None), (200, "text/javascript; charset=utf-8".into(), forever.into()));
        assert_eq!(get("/assets/app.css", None), (200, "text/css; charset=utf-8".into(), forever.into()));
        assert_eq!(get("/favicon.svg", None), (200, "image/svg+xml".into(), "no-cache".into()));
    }

    #[test]
    fn other_addresses_are_the_interface_but_missing_files_are_not() {
        assert_eq!(get("/pages/build", None).1, "text/html; charset=utf-8");
        assert_eq!(get("/assets/old-9f.js", None).0, 404);
    }

    #[test]
    fn a_known_file_is_not_sent_again() {
        assert_eq!(get("/favicon.svg", Some("W/\"0707070707070707\"")).0, 304);
        assert_eq!(get("/favicon.svg", Some("\"00\"")).0, 200);
    }
}
