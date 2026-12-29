//! One authenticated Iroh connection per machine. Each QUIC stream carries
//! exactly one pi-env session; a replacement link never replays input.
mod admission;
mod blocking;
mod diagnostics;
mod metrics;
mod route;
mod state;
use route::Route;

use admission::{Attempt, CLAIM_WAIT, NEW_HELLO, Pending, RETRY};
use anyhow::{Context, Result, bail, ensure};
use blocking::Lane;
use diagnostics::{Event, GuestDiagnostics, GuestStage, ParentDiagnostics, RelayHealth};
use iroh::{
    Endpoint, EndpointAddr, EndpointId, SecretKey,
    endpoint::{Builder, Connection, Incoming, QuicTransportConfig, RecvStream, SendStream},
};
use state::{Pin, State, TICKET_LEN, slot};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    io::ErrorKind,
    os::unix::fs::FileTypeExt,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{self, AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    sync::{OwnedSemaphorePermit, Semaphore},
    task::{JoinSet, spawn_blocking},
    time::{Instant, MissedTickBehavior, sleep, timeout, timeout_at},
};

const ALPN: &[u8] = b"rcarmo.hydra/1";
const WAIT: Duration = Duration::from_secs(10);
const CHECK: Duration = Duration::from_millis(250);
const MAX_LINKS: usize = 128;
const MAX_HANDSHAKES: usize = 32;
const MAX_LOCAL: usize = 256;
const MAX_PROBES: usize = 16;
const MAX_STREAMS: usize = 32;

struct Link {
    conn: Connection,
    pin: Pin,
    streams: Arc<Semaphore>,
    history: Mutex<metrics::History>,
}

// Iroh may clear the selection while a direct-only reconnect still has
// a single usable path. Never guess between multiple open paths.
fn current_path<'a>(paths: &'a iroh::endpoint::PathList<'_>) -> Option<iroh::endpoint::Path<'a>> {
    paths.iter().find(|p| p.is_selected() || paths.len() == 1)
}

struct PeerHints {
    peers: HashSet<EndpointId>,
    revision: u64,
}

struct Parent {
    state: State,
    diagnostics: ParentDiagnostics,
    links: Mutex<HashMap<String, Arc<Link>>>,
    hints: Mutex<PeerHints>,
    watch_io: Lane,
    sample_io: Lane,
    diagnostic_io: Lane,
    command_io: Lane,
    pair_io: Lane,
    reconnect_io: Lane,
}

impl Parent {
    fn new(state: State) -> Result<Self> {
        let peers = state.pinned_peers().unwrap_or_default();
        Ok(Self {
            state,
            diagnostics: ParentDiagnostics::default(),
            links: Mutex::default(),
            hints: Mutex::new(PeerHints { peers, revision: 0 }),
            watch_io: Lane::start("watch")?,
            sample_io: Lane::start("sample")?,
            diagnostic_io: Lane::start("diagnostic")?,
            command_io: Lane::start("command")?,
            pair_io: Lane::start("pair")?,
            reconnect_io: Lane::start("resume")?,
        })
    }

    fn refresh_hints(&self) {
        let revision = self.hints.lock().unwrap().revision;
        if let Ok(peers) = self.state.pinned_peers() {
            let mut hints = self.hints.lock().unwrap();
            if hints.revision == revision {
                hints.peers = peers;
            }
        }
    }

    fn insert(
        &self,
        id: String,
        conn: Connection,
        ticket: &[u8],
        attempt: &Attempt,
    ) -> Result<bool> {
        let live = || -> Result<()> {
            attempt.check()?;
            ensure!(conn.close_reason().is_none(), "link closed");
            Ok(())
        };
        live()?;
        let peer = conn.remote_id();
        let key = peer.to_string();
        // Invalid tickets and mismatched pins do not take the management lock.
        let proof = self.state.prepare(&id, &key, ticket)?;
        live()?;
        proof.sync_resume(&self.state)?;
        live()?;
        // Revalidate the proof and serialize the final commit through link
        // publication, without waiting behind a management transaction.
        let Some(txn) = self.state.try_transaction()? else {
            return Ok(false);
        };
        {
            let links = self.links.lock().unwrap();
            ensure!(
                links.contains_key(&id) || links.len() < MAX_LINKS,
                "too many links"
            );
        }
        let first = proof.is_first();
        let pin = txn.commit(&id, &key, proof, live)?;
        {
            let mut hints = self.hints.lock().unwrap();
            // Do not let an in-flight scan erase a newly committed hint. An
            // already-paired peer can still be new to the current snapshot.
            if hints.peers.insert(peer) || first {
                hints.revision = hints.revision.wrapping_add(1);
            }
        }
        live()?;
        let link = Arc::new(Link {
            conn,
            pin,
            streams: Arc::new(Semaphore::new(MAX_STREAMS)),
            history: Mutex::new(metrics::History::default()),
        });
        // Close before publishing the replacement, so a new stream cannot
        // start while the old link is still authorized for this slot.
        let mut links = self.links.lock().unwrap();
        attempt.check()?;
        ensure!(link.conn.close_reason().is_none(), "link closed");
        if let Some(old) = links.insert(id, link) {
            old.conn.close(0u32.into(), b"replaced");
        }
        Ok(true)
    }

    fn check(&self, id: &str, link: &Arc<Link>) -> bool {
        if link.conn.close_reason().is_none() {
            if link.pin.check(&self.state, id).is_ok() {
                return true;
            }
            link.conn.close(0u32.into(), b"revoked");
        }
        let mut links = self.links.lock().unwrap();
        if links
            .get(id)
            .is_some_and(|current| Arc::ptr_eq(current, link))
        {
            links.remove(id);
        }
        false
    }

    fn current(&self, id: &str) -> Result<Arc<Link>> {
        let link = self
            .links
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .context("offline")?;
        ensure!(self.check(id, &link), "link unavailable");
        Ok(link)
    }

    // Local diagnostics only. Never return relay URLs, IPs, peer IDs or grants.
    fn path(&self, id: &str) -> &'static [u8] {
        let Ok(link) = self.current(id) else {
            return b"offline\n";
        };
        if let Some(path) = current_path(&link.conn.paths()) {
            if path.is_ip() {
                return b"direct\n";
            }
            if path.is_relay() {
                return b"relay\n";
            }
        }
        b"connecting\n"
    }

    fn open(&self, id: &str) -> Result<(Arc<Link>, OwnedSemaphorePermit)> {
        let link = self.current(id)?;
        let permit = link.streams.clone().try_acquire_owned()?;
        Ok((link, permit))
    }

    fn sweep(&self) {
        let snapshot = self.links.lock().unwrap().clone();
        for (id, link) in snapshot {
            self.check(&id, &link);
        }
    }
}

async fn register(
    conn: &Connection,
    parent: Arc<Parent>,
    paired: bool,
    deadline: Instant,
    failure: &mut Event,
) -> Result<()> {
    let hello_deadline = if paired {
        deadline
    } else {
        deadline.min(Instant::now() + NEW_HELLO)
    };
    let (mut send, hello) = timeout_at(hello_deadline, async {
        let (send, mut recv) = conn.accept_bi().await?;
        ensure!(!recv.is_0rtt(), "early hello");
        let hello = recv.read_to_end(32 + TICKET_LEN).await?;
        Ok::<_, anyhow::Error>((send, hello))
    })
    .await??;
    ensure!(hello.len() == 32 + TICKET_LEN, "bad hello");
    let id = slot(&hello[..32])?.to_owned();
    *failure = Event::ClaimFailed;
    conn.set_max_concurrent_bi_streams(0u32.into()); // No agent-initiated sessions.
    let deadline = deadline.min(Instant::now() + CLAIM_WAIT);
    let (attempt, _cancel) = Attempt::new(deadline);
    let io = if paired {
        &parent.reconnect_io
    } else {
        &parent.pair_io
    };
    tokio::select! {
        biased;
        _ = conn.closed() => bail!("link closed"),
        result = timeout_at(deadline, async {
            loop {
                attempt.check()?;
                let (p, key, link, record, attempt) = (parent.clone(), id.clone(), conn.clone(), hello.clone(), attempt.clone());
                if io.run(move || p.insert(key, link, &record[32..], &attempt)).await?? {
                    break;
                }
                sleep(RETRY).await;
            }
            *failure = Event::AckFailed;
            attempt.check()?;
            send.write_all(b"ok").await?;
            send.finish()?;
            Ok::<_, anyhow::Error>(())
        }) => result??,
    }
    Ok(())
}

// Own the refusal even if the task is aborted with a worker still in a syscall.
struct Unadmitted(Option<Connection>);

impl Drop for Unadmitted {
    fn drop(&mut self) {
        if let Some(conn) = &self.0 {
            conn.close(1u32.into(), b"not admitted");
        }
    }
}

async fn accept(
    incoming: Incoming,
    parent: Arc<Parent>,
    handshake: OwnedSemaphorePermit,
    pending: Arc<Pending>,
    deadline: Instant,
) {
    // Full authenticated handshake only; no admission in replayable 0-RTT.
    let Ok(Ok(conn)) = timeout_at(deadline, incoming).await else {
        parent.diagnostics.note(Event::HandshakeFailed);
        return;
    };
    drop(handshake);
    parent.diagnostics.note(Event::HandshakeComplete);
    let mut rejection = Unadmitted(Some(conn));
    let conn = rejection.0.as_ref().unwrap();
    let peer = conn.remote_id();
    let paired = parent.hints.lock().unwrap().peers.contains(&peer);
    let Some(_hello) = pending.acquire(peer, paired) else {
        parent.diagnostics.note(Event::HelloFull);
        return;
    };
    let mut failure = Event::HelloFailed;
    if register(conn, parent.clone(), paired, deadline, &mut failure)
        .await
        .is_ok()
    {
        rejection.0.take();
        parent.diagnostics.note(Event::AckSent);
    } else {
        parent.diagnostics.note(failure);
    }
}

async fn tunnel(
    mut local: UnixStream,
    conn: &Connection,
    mut send: SendStream,
    mut recv: RecvStream,
) -> Result<()> {
    let (mut input, mut output) = local.split();
    let result = tokio::select! {
        biased;
        _ = conn.closed() => Err(anyhow::anyhow!("link closed")),
        r = async {
            // Propagate half-close without dropping the remaining output. Both
            // directions stop immediately when this specific link closes.
            tokio::try_join!(
                async {
                    io::copy(&mut input, &mut send).await?;
                    send.finish()?;
                    Ok::<_, anyhow::Error>(())
                },
                async {
                    io::copy(&mut recv, &mut output).await?;
                    output.shutdown().await?;
                    Ok::<_, anyhow::Error>(())
                },
            )?;
            Ok(())
        } => r,
    };
    if result.is_err() {
        let _ = recv.stop(1u32.into());
        let _ = send.reset(1u32.into());
    }
    result
}

async fn open(
    mut local: UnixStream,
    parent: Arc<Parent>,
    header: OwnedSemaphorePermit,
    channels: Arc<Semaphore>,
    probes: Arc<Semaphore>,
    relay: impl FnOnce() -> RelayHealth,
) -> Result<()> {
    let mut buf = [0; 32];
    // Normal frames start with a hex slot. A ? prefix requests a read-only
    // path snapshot without opening a stream or starting remote pi-env.
    let probe = timeout(WAIT, async {
        let first = local.read_u8().await?;
        if matches!(first, b'?' | b'H' | b'T' | b'W') {
            local.read_exact(&mut buf).await?;
        } else if first != b'!' {
            buf[0] = first;
            local.read_exact(&mut buf[1..]).await?;
        }
        Ok::<_, io::Error>(first)
    })
    .await??;
    if probe == b'!' {
        let _probe = probes.try_acquire_owned()?;
        drop(header);
        let report = parent.diagnostics.report(relay());
        timeout(WAIT, local.write_all(report.as_bytes())).await??;
        return Ok(());
    }
    let id = slot(&buf)?.to_owned();
    if matches!(probe, b'?' | b'H' | b'T' | b'W') {
        let _probe = probes.try_acquire_owned()?;
        drop(header);
        let p = parent.clone();
        if probe == b'?' {
            let status = timeout(WAIT, parent.diagnostic_io.run(move || p.path(&id))).await??;
            timeout(WAIT, local.write_all(status)).await??;
            return Ok(());
        }
        let report =
            timeout(WAIT, parent.diagnostic_io.run(move || p.report(&id, probe))).await???;
        timeout(WAIT, local.write_all(report.as_bytes())).await??;
        return Ok(());
    }
    let _channel = channels.try_acquire_owned()?;
    drop(header);
    let p = parent.clone();
    let (link, _permit) = timeout(WAIT, parent.command_io.run(move || p.open(&id))).await???;
    let (send, recv) = timeout(WAIT, link.conn.open_bi()).await??;
    tunnel(local, &link.conn, send, recv).await
}

async fn watch(parent: Arc<Parent>) -> Result<()> {
    let mut check = tokio::time::interval(CHECK);
    check.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        check.tick().await;
        let p = parent.clone();
        parent.watch_io.run(move || p.sweep()).await?;
    }
}

async fn run_parent(
    endpoint: Endpoint,
    socket: UnixListener,
    parent: Arc<Parent>,
    relay_enabled: bool,
) -> Result<()> {
    let handshakes = Arc::new(Semaphore::new(MAX_HANDSHAKES));
    let pending = Arc::new(Pending::default());
    let channels = Arc::new(Semaphore::new(MAX_LOCAL));
    let probes = Arc::new(Semaphore::new(MAX_PROBES));
    // Long-lived command streams must not occupy the diagnostic budget.
    let headers = Arc::new(Semaphore::new(64));
    let recorder = async {
        let mut timer = tokio::time::interval(Duration::from_secs(15));
        timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            let p = parent.clone();
            parent
                .sample_io
                .run(move || {
                    p.refresh_hints();
                    p.sample_links();
                })
                .await?;
        }
    };
    tokio::pin!(recorder);
    let check = watch(parent.clone());
    tokio::pin!(check);
    loop {
        tokio::select! {
            incoming = endpoint.accept() => {
                let incoming = incoming.context("endpoint closed")?;
                if !incoming.remote_addr_validated() {
                    let event = if incoming.retry().is_ok() { Event::Retry } else { Event::RetryFailed };
                    parent.diagnostics.note(event);
                    continue;
                }
                let Ok(permit) = handshakes.clone().try_acquire_owned() else {
                    incoming.refuse();
                    parent.diagnostics.note(Event::HandshakeFull);
                    continue;
                };
                tokio::spawn(accept(incoming, parent.clone(), permit, pending.clone(), Instant::now() + WAIT));
            }
            result = socket.accept() => {
                let (local, _) = result?;
                let Ok(permit) = headers.clone().try_acquire_owned() else { continue };
                let parent = parent.clone();
                let channels = channels.clone();
                let probes = probes.clone();
                let endpoint = endpoint.clone();
                tokio::spawn(async move {
                    let _ = open(local, parent, permit, channels, probes, || RelayHealth::read(&endpoint, relay_enabled)).await;
                });
            }
            result = &mut check => return result,
            result = &mut recorder => return result,
        }
    }
}

async fn parent(endpoint: Endpoint, state: State, relay_enabled: bool) -> Result<()> {
    // The identity flock covers duplicate starts; also check for a listener
    // from a legacy daemon that doesn't hold that lock.
    match fs::symlink_metadata("connect") {
        Ok(meta) => {
            ensure!(meta.file_type().is_socket(), "connect is not a socket");
            match timeout(WAIT, UnixStream::connect("connect")).await? {
                Err(e) if e.kind() == ErrorKind::ConnectionRefused => fs::remove_file("connect")?,
                _ => bail!("parent socket in use"),
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    let socket = UnixListener::bind("connect")?;
    state
        .transaction()?
        .publish_id(&endpoint.id().to_string())?;
    run_parent(
        endpoint,
        socket,
        Arc::new(Parent::new(state)?),
        relay_enabled,
    )
    .await
}

async fn dial(
    endpoint: &Endpoint,
    addr: EndpointAddr,
    id: &str,
    offer: &[u8],
    stage: &mut GuestStage,
) -> Result<Connection> {
    let conn = endpoint.connect(addr, ALPN).await?;
    *stage = GuestStage::Hello;
    let (mut send, mut recv) = conn.open_bi().await?;
    send.write_all(id.as_bytes()).await?;
    send.write_all(offer).await?;
    send.finish()?;
    *stage = GuestStage::Acknowledgement;
    ensure!(recv.read_to_end(2).await? == b"ok", "not admitted");
    Ok(conn)
}

async fn run_agent(conn: Connection, socket: Arc<str>) -> Result<()> {
    let mut sessions = JoinSet::new();
    loop {
        tokio::select! {
            biased;
            _ = conn.closed() => return Ok(()),
            Some(_) = sessions.join_next() => {},
            streams = conn.accept_bi(), if sessions.len() < MAX_STREAMS => {
                let (mut send, mut recv) = match streams {
                    Err(_) if conn.close_reason().is_some() => return Ok(()),
                    result => result?,
                };
                let socket = socket.clone();
                let conn = conn.clone();
                sessions.spawn(async move {
                    // A broken or overloaded local service fails this stream
                    // alone. Do not retry the stream (it may have run work).
                    tokio::select! {
                        _ = conn.closed() => {},
                        result = timeout(WAIT, UnixStream::connect(&*socket)) => {
                            match result {
                                Ok(Ok(service)) => { let _ = tunnel(service, &conn, send, recv).await; },
                                _ => {
                                    let _ = recv.stop(1u32.into());
                                    let _ = send.reset(1u32.into());
                                }
                            }
                        }
                    }
                });
            }
        }
    }
}

async fn agent(key: SecretKey, local: &str, state: Arc<State>, socket: Arc<str>) -> Result<()> {
    let config = state.config()?;
    let mut fields = config.split_whitespace();
    let peer = fields
        .next()
        .context("missing parent ID")?
        .parse::<EndpointId>()?;
    let route = Route::parse(fields.next().context("missing parent route")?)?;
    let id = slot(fields.next().context("missing slot")?.as_bytes())?;
    ensure!(fields.next().is_none(), "invalid parent file");
    let addr = route.destination(peer);
    let endpoint = bind(key, route.builder(local, false)?, false).await?;
    let relay = || RelayHealth::read(&endpoint, matches!(route, Route::Relayed { .. }));
    let diagnostics = GuestDiagnostics::start();
    let mut step = 0;
    loop {
        let mut stage = GuestStage::Offer;
        let mut timed_out = false;
        let healthy = async {
            let state_io = state.clone();
            let offer = spawn_blocking(move || state_io.offer()).await??;
            stage = GuestStage::Connect;
            let result = timeout(
                WAIT,
                dial(&endpoint, addr.clone(), id, offer.bytes(), &mut stage),
            )
            .await;
            timed_out = result.is_err();
            let conn = result??;
            stage = GuestStage::Persist;
            let has_invite = offer.has_invite();
            let state_io = state.clone();
            spawn_blocking(move || state_io.acknowledge(offer)).await??;
            if has_invite {
                diagnostics.note(GuestStage::Paired, relay(), false);
            }
            stage = GuestStage::LinkClosed;
            let uptime = Instant::now();
            let _ = run_agent(conn, socket.clone()).await;
            Ok::<_, anyhow::Error>(uptime.elapsed() >= Duration::from_secs(60))
        }
        .await;
        if matches!(healthy, Ok(true)) {
            step = 0;
        }
        let (min, max) = retry_bounds(step);
        let delay = rand::random_range(min..=max);
        step = (step + 1).min(MAX_BACKOFF_STEP);
        diagnostics.note(stage, relay(), timed_out);
        sleep(Duration::from_millis(delay)).await;
    }
}

const MAX_BACKOFF_STEP: u32 = 5;

fn retry_bounds(step: u32) -> (u64, u64) {
    let max = 1_000 << step.min(MAX_BACKOFF_STEP);
    (max / 2, max)
}

async fn bind(key: SecretKey, builder: Builder, is_parent: bool) -> Result<Endpoint> {
    let config = QuicTransportConfig::builder()
        .max_concurrent_bidi_streams((if is_parent { 1 } else { MAX_STREAMS as u32 }).into())
        .max_concurrent_uni_streams(0u32.into())
        .stream_receive_window((256 * 1024u32).into())
        .receive_window((2 * 1024 * 1024u32).into())
        .send_window(2 * 1024 * 1024)
        .keep_alive_interval(Duration::from_secs(5))
        .build();
    Ok(builder
        .secret_key(key)
        .transport_config(config)
        .alpns(if is_parent {
            vec![ALPN.to_vec()]
        } else {
            vec![]
        })
        .bind()
        .await?)
}

// If Pi crashes, the parent that it started must exit too.
fn exit_with_supervisor(pid: i32) -> Result<()> {
    use rustix::process::getppid;
    let supervised = move || getppid().map(|id| id.as_raw_pid()) == Some(pid);
    // Request the signal before the check below. Pi could otherwise die between the two.
    #[cfg(target_os = "linux")]
    rustix::process::set_parent_process_death_signal(Some(rustix::process::Signal::TERM))?;
    ensure!(supervised(), "supervisor not running");
    // macOS has no such signal. When Pi dies, this process gets a new parent PID, so check it.
    #[cfg(not(target_os = "linux"))]
    std::thread::Builder::new()
        .name("supervisor".into())
        .spawn(move || {
            while supervised() {
                std::thread::sleep(Duration::from_secs(1));
            }
            std::process::exit(1);
        })?;
    Ok(())
}

async fn run() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    if args == ["--version"] {
        println!("pi-roam-hydra {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    let (dir, addr, socket) = match args.as_slice() {
        [role, dir, addr] if role == "parent" => (dir, addr, None),
        [role, dir, addr, socket] if role == "agent" => (dir, addr, Some(socket)),
        _ => bail!("pi-roam-hydra parent DIR BIND | agent DIR BIND SOCKET"),
    };
    if socket.is_none()
        && let Ok(pid) = env::var("PI_HYDRA_SUPERVISOR_PID")
    {
        exit_with_supervisor(pid.parse()?)?;
    }
    rustix::process::umask(rustix::fs::Mode::from_raw_mode(0o077));
    env::set_current_dir(dir)?;
    let state = State::open(".")?;
    let (key, _identity_guard) = state.transaction()?.identity()?;
    match socket {
        None => {
            let route = Route::parent(state.distribution()?.as_deref())?;
            let endpoint = bind(key, route.builder(addr, true)?, true).await?;
            parent(endpoint, state, matches!(route, Route::Relayed { .. })).await
        }
        Some(socket) => agent(key, addr, Arc::new(state), Arc::from(socket.as_str())).await,
    }
}

fn main() -> Result<()> {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(8)
        .enable_all()
        .build()?
        .block_on(run())
}

#[cfg(test)]
mod tests;
