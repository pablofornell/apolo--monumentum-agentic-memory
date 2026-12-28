//! The live events. Other processes write to the same database, so the server looks for new rows of the log.
//! One task looks for all listeners, and only while there is one.

use crate::app::{App, Caller, blocking};
use axum::Extension;
use axum::extract::State;
use axum::response::sse::{Event, KeepAlive, Sse};
use monumentum_core::model::{Actor, ActorKind};
use monumentum_core::{Code, Engine};
use std::convert::Infallible;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;
use tokio::sync::{mpsc, watch};
use tokio_util::sync::CancellationToken;

const POLL: Duration = Duration::from_millis(400);
/// A listener checks with this pause that its key still exists, also while it has nothing to send.
const KEY_CHECK: Duration = Duration::from_secs(2);
const HEARTBEAT: Duration = Duration::from_secs(15);
/// WebKitGTK holds back the end of a chunk until more bytes come. So a comment follows each group of events,
/// in a separate write.
const PUSH_AFTER: Duration = Duration::from_millis(10);
/// The most rows that `activity_since` gives in one call.
const BATCH: usize = 500;
const BUFFER: usize = 64;

/// Knows the id of the newest row of the log.
pub struct Hub {
    engine: Engine,
    latest: watch::Sender<i64>,
    polling: Mutex<bool>,
}

impl Hub {
    pub fn new(engine: Engine) -> Self {
        Self { engine, latest: watch::Sender::new(0), polling: Mutex::new(false) }
    }

    fn subscribe(self: &Arc<Self>) -> watch::Receiver<i64> {
        let mut polling = self.polling.lock().unwrap_or_else(PoisonError::into_inner);
        let receiver = self.latest.subscribe();
        if !std::mem::replace(&mut *polling, true) {
            tokio::spawn(self.clone().poll());
        }
        receiver
    }

    async fn poll(self: Arc<Self>) {
        loop {
            tokio::time::sleep(POLL).await;
            {
                let mut polling = self.polling.lock().unwrap_or_else(PoisonError::into_inner);
                if self.latest.receiver_count() == 0 {
                    *polling = false;
                    return;
                }
            }
            match blocking(&self.engine, Engine::last_activity_id).await {
                Ok(id) => {
                    self.latest.send_if_modified(|latest| std::mem::replace(latest, id) != id);
                }
                Err(error) => tracing::warn!("cannot look for new events: {}", error.message),
            }
        }
    }
}

pub async fn stream(
    State(app): State<App>,
    Extension(caller): Extension<Caller>,
) -> Result<Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>>, crate::app::Problem> {
    // Only what happens from now on.
    let last = blocking(&app.engine, Engine::last_activity_id).await?;
    let mut latest = app.events.subscribe();
    latest.mark_changed();
    let events = feed(app.engine.clone(), caller, latest, last, BUFFER, app.stop.clone());
    Ok(Sse::new(events).keep_alive(KeepAlive::new().interval(HEARTBEAT).text("heartbeat")))
}

/// The events of one listener. `buffer` is the number that can wait for a slow client.
fn feed(
    engine: Engine,
    caller: Caller,
    latest: watch::Receiver<i64>,
    last: i64,
    buffer: usize,
    stop: CancellationToken,
) -> impl futures_util::Stream<Item = Result<Event, Infallible>> {
    let (sender, receiver) = mpsc::channel(buffer);
    // Cancelled when the key is gone. What still waits in the buffer then stays there.
    let gone = CancellationToken::new();
    tokio::spawn(listen(engine, caller, latest, last, sender, stop, gone.clone()));
    futures_util::stream::unfold((receiver, gone), |(mut receiver, gone)| async {
        if gone.is_cancelled() {
            return None;
        }
        let event = receiver.recv().await?;
        // The key can go during this wait.
        (!gone.is_cancelled()).then(|| (Ok(event), (receiver, gone)))
    })
}

/// Sends the rows that this person can see, until the client, the key or the server is gone.
async fn listen(
    engine: Engine,
    caller: Caller,
    mut latest: watch::Receiver<i64>,
    mut last: i64,
    sender: mpsc::Sender<Event>,
    stop: CancellationToken,
    gone: CancellationToken,
) {
    // The headers and a first line go out at once, so the client knows that it is connected.
    if sender.send(Event::default().comment("connected")).await.is_err() {
        return;
    }
    let listening = async {
        while latest.changed().await.is_ok() {
            let upto = *latest.borrow_and_update();
            let mut sent = false;
            loop {
                let key = caller.key.clone();
                let rows = blocking(&engine, move |engine| {
                    let rows = engine.activity_since(&person(engine, &key)?, last)?;
                    // Looked at again after the read: a row that goes out is older than the removal of a key.
                    person(engine, &key)?;
                    Ok(rows)
                });
                let rows = match rows.await {
                    Ok(rows) => rows,
                    Err(error) => {
                        if matches!(error.code, Code::Unauthorized | Code::Forbidden) {
                            gone.cancel();
                        }
                        return;
                    }
                };
                let more = rows.len() == BATCH;
                for row in rows {
                    last = row.id;
                    let Ok(event) = Event::default().event("activity").json_data(&row) else { continue };
                    if sender.send(event).await.is_err() {
                        return;
                    }
                    sent = true;
                }
                if !more {
                    break;
                }
            }
            // The rows up to here that this person cannot see do not need a second look.
            last = last.max(upto);
            if sent {
                tokio::time::sleep(PUSH_AFTER).await;
                if sender.send(Event::default().comment("")).await.is_err() {
                    return;
                }
            }
        }
    };
    // Its own check, because a send to a slow client can wait for a long time.
    let removed = async {
        loop {
            tokio::time::sleep(KEY_CHECK).await;
            let key = caller.key.clone();
            if blocking(&engine, move |engine| person(engine, &key)).await.is_err() {
                break;
            }
        }
    };
    tokio::select! {
        () = listening => {}
        () = removed => gone.cancel(),
        () = stop.cancelled() => {}
        () = sender.closed() => {}
    }
}

/// The person of a key that still exists.
fn person(engine: &Engine, key: &str) -> monumentum_core::Result<Actor> {
    let actor = engine.actor_for(key)?;
    match actor.kind {
        ActorKind::Person => Ok(actor),
        ActorKind::Agent => Err(monumentum_core::Error::unauthorized()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::response::IntoResponse;
    use futures_util::{Stream, StreamExt};
    use monumentum_core::model::{EntryType, NewEntry, NewKey, NewWorkspace, Role};

    /// More than one batch of the engine.
    const MANY: usize = 1100;

    struct Fixture {
        _dir: tempfile::TempDir,
        engine: Engine,
        caller: Caller,
        key_id: String,
        latest: watch::Sender<i64>,
    }

    impl Fixture {
        /// A memory with `MANY` events, and a person who listens from before the first one.
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let engine = crate::open(dir.path()).unwrap();
            let owner = Actor::owner();
            let workspace = NewWorkspace { name: "w".into(), purpose: String::new() };
            engine.create_workspace(&owner, workspace).unwrap();
            let key = NewKey { name: "ana".into(), kind: ActorKind::Person, role: Role::Curator, workspaces: None };
            let created = engine.create_key(&owner, key).unwrap();
            for n in 0..MANY {
                let entry = NewEntry {
                    workspace: "w".into(),
                    r#type: EntryType::Fact,
                    title: format!("event number {n}"),
                    content: format!("content {n}"),
                    topic: None,
                    about: None,
                    pinned: None,
                    request_key: None,
                };
                engine.create_entry(&owner, entry).unwrap();
            }
            let actor = engine.actor_for(&created.secret).unwrap();
            let latest = watch::Sender::new(engine.last_activity_id().unwrap());
            let caller = Caller { actor, key: created.secret };
            Self { _dir: dir, engine, caller, key_id: created.key.id, latest }
        }

        fn feed(&self, buffer: usize) -> impl Stream<Item = Result<Event, Infallible>> + use<> {
            let mut latest = self.latest.subscribe();
            latest.mark_changed();
            let stop = CancellationToken::new();
            feed(self.engine.clone(), self.caller.clone(), latest, 0, buffer, stop)
        }

        fn remove_key(&self) {
            self.engine.remove_key(&Actor::owner(), &self.key_id).unwrap();
        }
    }

    /// The events as the client gets them, read until `done` or the end.
    async fn read(
        events: impl Stream<Item = Result<Event, Infallible>> + Send + 'static,
        mut seen: impl FnMut(&[i64]) -> bool,
    ) -> Vec<i64> {
        let mut body = Sse::new(events).into_response().into_body().into_data_stream();
        let (mut text, mut ids) = (String::new(), Vec::new());
        while let Ok(Some(Ok(bytes))) = tokio::time::timeout(Duration::from_secs(10), body.next()).await {
            text.push_str(std::str::from_utf8(&bytes).unwrap());
            while let Some(end) = text.find("\n\n") {
                let block: String = text.drain(..end + 2).collect();
                if let Some(data) = block.lines().find_map(|line| line.strip_prefix("data: ")) {
                    ids.push(serde_json::from_str::<serde_json::Value>(data).unwrap()["id"].as_i64().unwrap());
                    if seen(&ids) {
                        return ids;
                    }
                }
            }
        }
        ids
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn more_than_one_batch_arrives_completely_and_in_order() {
        let fixture = Fixture::new();
        let ids = read(fixture.feed(BUFFER), |ids| ids.len() == MANY).await;
        assert_eq!(ids.len(), MANY);
        assert!(ids.windows(2).all(|pair| pair[0] < pair[1]));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_removed_key_gets_nothing_more_while_the_client_reads() {
        let fixture = Fixture::new();
        let mut removed = false;
        let ids = read(fixture.feed(1), |ids| {
            if !std::mem::replace(&mut removed, true) {
                fixture.remove_key();
            }
            ids.len() == MANY
        })
        .await;
        // At most the batch that was checked before the key went.
        assert!(ids.len() <= BATCH, "{} events arrived", ids.len());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_removed_key_gets_nothing_more_when_the_client_is_slow() {
        let fixture = Fixture::new();
        let events = fixture.feed(8);
        // Nobody reads, so the listener waits in a send.
        tokio::time::sleep(Duration::from_millis(500)).await;
        fixture.remove_key();
        tokio::time::sleep(KEY_CHECK + Duration::from_secs(1)).await;
        let ids = read(events, |_| false).await;
        assert!(ids.is_empty(), "{} events arrived", ids.len());
    }
}
