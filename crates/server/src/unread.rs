//! What a client still sends when its answer is ready. If the server closes the connection at that moment, the client
//! gets "broken pipe" and does not see the answer. So the rest of the body is read and thrown away first.

use axum::body::{Body, Bytes, HttpBody};
use axum::extract::Request;
use axum::http::header;
use http_body::{Frame, SizeHint};
use http_body_util::BodyExt;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::sync::oneshot;

/// The most that is thrown away for one request. After that, the connection closes.
const BYTES: usize = 16 * 1024 * 1024;
const TIME: Duration = Duration::from_secs(5);

/// The body of a request. When its reader drops it before the end, the rest goes to [`Unread`].
struct Watched {
    body: Body,
    /// A client with `Expect: 100-continue` sends nothing before the first read, so then there is nothing to discard.
    sent: bool,
    rest: Option<oneshot::Sender<Body>>,
}

impl HttpBody for Watched {
    type Data = Bytes;
    type Error = axum::Error;

    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, axum::Error>>> {
        self.sent = true;
        Pin::new(&mut self.body).poll_frame(cx)
    }

    fn is_end_stream(&self) -> bool {
        self.body.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.body.size_hint()
    }
}

impl Drop for Watched {
    fn drop(&mut self) {
        if let Some(rest) = self.rest.take()
            && self.sent
            && !self.body.is_end_stream()
        {
            let _ = rest.send(std::mem::take(&mut self.body));
        }
    }
}

pub struct Unread(oneshot::Receiver<Body>);

impl Unread {
    pub fn watch(request: Request) -> (Request, Self) {
        let (rest, unread) = oneshot::channel();
        let sent = !request.headers().contains_key(header::EXPECT);
        (request.map(|body| Body::new(Watched { body, sent, rest: Some(rest) })), Self(unread))
    }

    /// Call this when the request was dropped.
    pub async fn discard(mut self) {
        let Ok(mut body) = self.0.try_recv() else { return };
        let read = async {
            let mut left = BYTES;
            while let Some(Ok(frame)) = body.frame().await {
                match left.checked_sub(frame.data_ref().map_or(0, Bytes::len)) {
                    Some(rest) => left = rest,
                    None => break,
                }
            }
        };
        let _ = tokio::time::timeout(TIME, read).await;
    }
}
