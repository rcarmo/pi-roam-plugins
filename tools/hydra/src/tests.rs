use super::*;
use std::{
    fs::{DirBuilder, OpenOptions},
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    time::SystemTime,
};

pub(crate) const SLOT: &str = "0123456789abcdef0123456789abcdef";
pub(crate) const TICKET: &[u8; TICKET_LEN] = &[b'a'; TICKET_LEN];
pub(crate) const NEXT: &[u8; TICKET_LEN] = &[b'b'; TICKET_LEN];

pub(crate) fn mkdir_private(dir: &Path) {
    DirBuilder::new().mode(0o700).create(dir).unwrap();
}

pub(crate) struct TestDir(pub PathBuf);

impl TestDir {
    pub(crate) fn new() -> Self {
        let dir = env::temp_dir().join(format!("hydra-test-{:032x}", rand::random::<u128>()));
        mkdir_private(&dir);
        Self(dir)
    }

    pub(crate) fn slot(&self, ticket: &[u8]) -> PathBuf {
        let folder = self.0.join(SLOT);
        mkdir_private(&folder);
        fs::write(folder.join("invite"), ticket).unwrap();
        folder
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn expired_future_and_wrong_claims_do_not_change_state() {
    let tmp = TestDir::new();
    let folder = tmp.slot(TICKET);
    let root = State::open(&tmp.0).unwrap();
    let txn = root.transaction().unwrap();
    let invite = OpenOptions::new()
        .write(true)
        .open(folder.join("invite"))
        .unwrap();
    let peer = SecretKey::generate().public().to_string();
    assert!(txn.admit(SLOT, &peer, NEXT).is_err());
    assert!(txn.admit(SLOT, &peer, &state::RESUME).is_err());
    for modified in [
        SystemTime::UNIX_EPOCH,
        SystemTime::now() + Duration::from_secs(60),
    ] {
        invite.set_modified(modified).unwrap();
        assert!(txn.admit(SLOT, &peer, TICKET).is_err());
    }
    assert_eq!(fs::read(folder.join("invite")).unwrap(), TICKET);
    assert!(!folder.join("peer").exists());
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
}

#[test]
fn persistent_identity_does_not_replace_invalid_key_and_keeps_a_single_daemon() {
    let tmp = TestDir::new();
    let root = State::open(&tmp.0).unwrap();
    let (key, guard) = root.transaction().unwrap().identity().unwrap();
    assert!(root.transaction().unwrap().identity().is_err());
    drop(guard);
    let (again, guard) = root.transaction().unwrap().identity().unwrap();
    assert_eq!(key.public(), again.public());
    assert_eq!(fs::read(tmp.0.join("key")).unwrap(), key.to_bytes());
    drop(guard);
    fs::write(tmp.0.join("key"), b"broken").unwrap();
    assert!(root.transaction().unwrap().identity().is_err());
    assert_eq!(fs::read(tmp.0.join("key")).unwrap(), b"broken");
}

#[test]
fn retry_delay_is_bounded_and_grows_to_cap() {
    assert_eq!(retry_bounds(0), (500, 1_000));
    assert_eq!(retry_bounds(1), (1_000, 2_000));
    assert_eq!(retry_bounds(5), (16_000, 32_000));
    assert_eq!(retry_bounds(u32::MAX), retry_bounds(5));
}

async fn login(endpoint: &Endpoint, addr: &EndpointAddr, ticket: &[u8]) -> Result<Connection> {
    timeout(
        WAIT,
        dial(
            endpoint,
            addr.clone(),
            SLOT,
            ticket,
            &mut GuestStage::Connect,
        ),
    )
    .await?
}

async fn local(path: &Path, payload: &[u8]) -> UnixStream {
    let mut socket = UnixStream::connect(path).await.unwrap();
    socket.write_all(SLOT.as_bytes()).await.unwrap();
    // QUIC creates the stream remotely only once it carries data.
    socket.write_all(payload).await.unwrap();
    socket
}

async fn closed(socket: &mut UnixStream) {
    let mut buf = [0; 1];
    match timeout(Duration::from_secs(3), socket.read(&mut buf))
        .await
        .unwrap()
    {
        Ok(0) => {}
        Err(e) if e.kind() == ErrorKind::ConnectionReset => {}
        other => panic!("expected a closed channel, got {other:?}"),
    }
}

#[test]
fn acknowledged_offer_does_not_remove_a_newer_offer() -> Result<()> {
    let tmp = TestDir::new();
    let state = State::open(&tmp.0)?;
    fs::write(tmp.0.join("invite"), TICKET)?;
    let offer = state.offer()?;
    fs::write(tmp.0.join("next"), NEXT)?;
    fs::rename(tmp.0.join("next"), tmp.0.join("invite"))?;
    state.acknowledge(offer)?;
    assert_eq!(fs::read(tmp.0.join("invite"))?, NEXT);
    Ok(())
}

#[tokio::test]
async fn loopback_reconnect_does_not_replay_and_revoke_closes_active_channels() -> Result<()> {
    timeout(Duration::from_secs(15), loopback()).await?
}

async fn loopback() -> Result<()> {
    let tmp = TestDir::new();
    let folder = tmp.slot(TICKET);
    let route = Route::Direct {
        addr: None,
        bonjour: false,
    };
    let server = bind(
        SecretKey::generate(),
        route.builder("127.0.0.1:0", true, false).await?,
        true,
    )
    .await?;
    let addr = EndpointAddr::new(server.id()).with_ip_addr(server.bound_sockets()[0]);
    let loc = tmp.0.join("connect");
    let socket = UnixListener::bind(&loc)?;
    let parent = Arc::new(Parent::new(State::open(&tmp.0)?)?);
    let parent_task = tokio::spawn(run_parent(server.clone(), socket, parent.clone(), false));

    let service_path = tmp.0.join("service");
    let service = UnixListener::bind(&service_path)?;
    let service_path: Arc<str> = Arc::from(service_path.to_str().unwrap());
    let agent = bind(
        SecretKey::generate(),
        route.builder("127.0.0.1:0", false, false).await?,
        false,
    )
    .await?;
    // A short management transaction must not cost a new handshake.
    let lock = parent.state.transaction()?;
    let (conn, ()) = tokio::join!(login(&agent, &addr, TICKET), async {
        sleep(Duration::from_millis(175)).await;
        drop(lock);
    });
    let conn = conn?;
    assert!(!folder.join("invite").exists());
    let first = tokio::spawn(run_agent(conn, service_path.clone()));

    let mut old = local(&loc, b"old").await;
    let (mut old_service, _) = timeout(WAIT, service.accept()).await??;
    let mut bytes = [0; 3];
    old_service.read_exact(&mut bytes).await?;
    assert_eq!(&bytes, b"old");
    // EOF on client input must not discard output produced afterwards.
    old.shutdown().await?;
    assert_eq!(old_service.read(&mut bytes).await?, 0);
    old_service.write_all(b"eof").await?;
    old.read_exact(&mut bytes).await?;
    assert_eq!(&bytes, b"eof");

    let other = bind(
        SecretKey::generate(),
        route.builder("127.0.0.1:0", false, false).await?,
        false,
    )
    .await?;
    assert!(
        login(&other, &addr, TICKET).await.is_err(),
        "different identity replayed a spent ticket"
    );
    // Same key can recover from a lost acknowledgement with the spent ticket.
    // The superseded link and its local channel both die, without moving input.
    let conn = login(&agent, &addr, TICKET).await?;
    let second = tokio::spawn(run_agent(conn.clone(), service_path));
    closed(&mut old).await;
    closed(&mut old_service).await;
    timeout(WAIT, first).await???;

    let mut fresh = local(&loc, b"new").await;
    let (mut fresh_service, _) = timeout(WAIT, service.accept()).await??;
    fresh_service.read_exact(&mut bytes).await?;
    assert_eq!(&bytes, b"new");
    fresh_service.write_all(b"ack").await?;
    fresh.read_exact(&mut bytes).await?;
    assert_eq!(&bytes, b"ack");

    {
        let _guard = parent.state.transaction()?;
        fs::remove_dir_all(folder)?;
    }
    // No new local open triggers this check. Both ends of the active tunnel
    // must close via the parent watchdog, even while the channel is idle.
    closed(&mut fresh).await;
    closed(&mut fresh_service).await;
    timeout(WAIT, second).await???;
    assert!(conn.close_reason().is_some());
    assert!(login(&agent, &addr, &state::RESUME).await.is_err());
    tmp.slot(NEXT);
    assert!(
        login(&agent, &addr, TICKET).await.is_err(),
        "spent ticket used after revocation"
    );
    login(&agent, &addr, NEXT)
        .await?
        .close(0u32.into(), b"done");

    agent.close().await;
    other.close().await;
    server.close().await;
    parent_task.abort();
    Ok(())
}

#[tokio::test]
async fn probes_do_not_compete_with_command_streams() -> Result<()> {
    let tmp = TestDir::new();
    tmp.slot(TICKET);
    let state = State::open(&tmp.0)?;
    state
        .transaction()?
        .admit(SLOT, &SecretKey::generate().public().to_string(), TICKET)?;
    let parent = Arc::new(Parent::new(state)?);
    let channels = Arc::new(Semaphore::new(1));
    let _occupied = channels.clone().try_acquire_owned()?;
    let headers = Arc::new(Semaphore::new(1));
    let probes = Arc::new(Semaphore::new(1));
    for prefix in ["?", "H"] {
        let (mut client, server) = UnixStream::pair()?;
        client
            .write_all(format!("{prefix}{SLOT}").as_bytes())
            .await?;
        open(
            server,
            parent.clone(),
            headers.clone().try_acquire_owned()?,
            channels.clone(),
            probes.clone(),
            || RelayHealth::Disabled,
        )
        .await?;
        let mut reply = String::new();
        client.read_to_string(&mut reply).await?;
        assert_eq!(reply, "offline\n");
    }
    Ok(())
}

#[tokio::test]
async fn pinned_peer_hints_survive_restart_and_follow_revocation() -> Result<()> {
    let tmp = TestDir::new();
    let folder = tmp.slot(TICKET);
    let peer = SecretKey::generate().public();
    let state = State::open(&tmp.0)?;
    state
        .transaction()?
        .admit(SLOT, &peer.to_string(), TICKET)?;
    drop(state);
    let parent = Parent::new(State::open(&tmp.0)?)?;
    assert!(parent.hints.lock().unwrap().peers.contains(&peer));
    {
        let _management = parent.state.transaction()?;
        fs::remove_file(folder.join("peer"))?;
    }
    parent.refresh_hints();
    assert!(!parent.hints.lock().unwrap().peers.contains(&peer));
    Ok(())
}

#[tokio::test]
async fn watchdog_and_reconnect_io_do_not_wait_for_unknown_work() -> Result<()> {
    use std::sync::mpsc;
    use tokio::sync::oneshot;

    let tmp = TestDir::new();
    let folder = tmp.slot(TICKET);
    let state = State::open(&tmp.0)?;
    let peer = SecretKey::generate().public().to_string();
    let pin = state.transaction()?.admit(SLOT, &peer, TICKET)?;
    let parent = Arc::new(Parent::new(state)?);
    let occupy = |probe: bool| {
        let (started, observed) = oneshot::channel();
        let (release, stalled) = mpsc::channel();
        let p = parent.clone();
        let task = tokio::spawn(async move {
            let lane = if probe { &p.diagnostic_io } else { &p.pair_io };
            lane.run(move || {
                let _ = started.send(());
                let _ = stalled.recv();
            })
            .await
        });
        (observed, release, task)
    };
    let (a, release_admission, admit) = occupy(false);
    let (b, release_diagnostics, diag) = occupy(true);
    a.await?;
    b.await?;

    let p = parent.clone();
    let slot_pin = parent
        .reconnect_io
        .run(move || p.state.prepare(SLOT, &peer, &state::RESUME).is_ok())
        .await?;
    assert!(slot_pin);

    // The watch read must proceed even while management still has the flock.
    let _management = parent.state.transaction()?;
    fs::remove_file(folder.join("peer"))?;
    let p = parent.clone();
    let invalid = parent
        .watch_io
        .run(move || pin.check(&p.state, SLOT).is_err())
        .await?;
    assert!(invalid);
    release_admission.send(())?;
    release_diagnostics.send(())?;
    admit.await??;
    diag.await??;
    Ok(())
}

#[tokio::test]
async fn two_agents_with_separate_state_and_sockets_run_concurrently() -> Result<()> {
    timeout(Duration::from_secs(20), concurrent_agents()).await?
}

// Multi-master on one machine is one agent process per namespace, each
// with its own state directory, identity and env socket. Prove two of
// them hold links to the same parent at once and that a stream opened
// for one slot reaches that namespace's service socket, not the other's.
async fn concurrent_agents() -> Result<()> {
    const SLOT2: &str = "fedcba9876543210fedcba9876543210";
    let tmp = TestDir::new();
    tmp.slot(TICKET);
    let folder2 = tmp.0.join(SLOT2);
    mkdir_private(&folder2);
    fs::write(folder2.join("invite"), NEXT)?;
    let route = Route::Direct {
        addr: None,
        bonjour: false,
    };
    let server = bind(
        SecretKey::generate(),
        route.builder("127.0.0.1:0", true, false).await?,
        true,
    )
    .await?;
    let parent_addr = server.bound_sockets()[0];
    let loc = tmp.0.join("connect");
    let socket = UnixListener::bind(&loc)?;
    let parent = Arc::new(Parent::new(State::open(&tmp.0)?)?);
    let parent_task = tokio::spawn(run_parent(server.clone(), socket, parent, false));

    let mut agents = Vec::new();
    let mut services = Vec::new();
    let mut dirs = Vec::new();
    for (slot, ticket, reply) in [(SLOT, TICKET, &b"one"[..]), (SLOT2, NEXT, &b"two"[..])] {
        let dir = TestDir::new();
        fs::write(
            dir.0.join("parent"),
            format!("{} {parent_addr} {slot}\n", server.id()),
        )?;
        fs::write(dir.0.join("invite"), ticket)?;
        // No multicast in the test environment; the flag file is also
        // what the installer writes for `bonjour --name LABEL off`.
        fs::write(dir.0.join("bonjour"), "off\n")?;
        let service_path = dir.0.join("service");
        let service = UnixListener::bind(&service_path)?;
        services.push(tokio::spawn(async move {
            let (mut stream, _) = service.accept().await.unwrap();
            let mut buf = [0; 4];
            stream.read_exact(&mut buf).await.unwrap();
            assert_eq!(&buf, b"ping");
            stream.write_all(reply).await.unwrap();
        }));
        agents.push(tokio::spawn(agent(
            SecretKey::generate(),
            "127.0.0.1:0",
            Arc::new(State::open(&dir.0)?),
            Arc::from(service_path.to_str().unwrap()),
        )));
        dirs.push(dir);
    }

    // Both links come up while the other is already running.
    for slot in [SLOT, SLOT2] {
        timeout(WAIT, async {
            loop {
                let mut probe = UnixStream::connect(&loc).await?;
                probe.write_all(format!("?{slot}").as_bytes()).await?;
                let mut answer = String::new();
                probe.read_to_string(&mut answer).await?;
                if answer == "direct\n" {
                    break;
                }
                sleep(Duration::from_millis(50)).await;
            }
            Ok::<_, anyhow::Error>(())
        })
        .await??;
    }
    for (slot, expected) in [(SLOT, &b"one"[..]), (SLOT2, &b"two"[..])] {
        let mut channel = UnixStream::connect(&loc).await?;
        channel.write_all(slot.as_bytes()).await?;
        channel.write_all(b"ping").await?;
        let mut reply = [0; 3];
        timeout(WAIT, channel.read_exact(&mut reply)).await??;
        assert_eq!(&reply, expected);
    }
    for service in services {
        timeout(WAIT, service).await??;
    }
    for agent in agents {
        agent.abort();
    }
    parent_task.abort();
    server.close().await;
    Ok(())
}
