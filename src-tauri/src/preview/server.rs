//! The loopback listener for one Preview site: HTTP/1.1 over hyper on the
//! Tauri runtime, the reload event stream, and the root's file watcher.

use std::convert::Infallible;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Component, Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard};
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::Bytes;
use http_body_util::combinators::BoxBody;
use http_body_util::{BodyExt, Empty, Full};
use hyper::body::{Frame, Incoming};
use hyper::header::{CACHE_CONTROL, CONTENT_LENGTH, CONTENT_TYPE, HOST, LOCATION};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Request, Response};
use hyper_util::rt::TokioIo;
use notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{DebounceEventResult, DebouncedEventKind, Debouncer, new_debouncer};
use tauri::async_runtime::{self, JoinHandle};
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::{broadcast, mpsc};
use tokio::time::Instant;

use super::OverlayMap;
use super::serve::{Body, Req, Site, respond};
use crate::files::FileError;
use crate::files::grants::key;

/// How long the watcher waits for a burst of changes to settle.
pub const DEBOUNCE: Duration = Duration::from_millis(200);
/// How often an idle event stream sends a comment, so it stays open.
const PING_EVERY: Duration = Duration::from_secs(15);
/// How long a site keeps watching after its last page leaves.
pub const WATCH_GRACE: Duration = Duration::from_secs(2);
/// How long a site stays open with no page listening and no request.
pub const IDLE_CLOSE: Duration = Duration::from_secs(30);

const HELLO: &[u8] = b": hi\n\n";
const RELOAD: &[u8] = b"data: reload\n\n";
const PING: &[u8] = b": ping\n\n";

type Out = BoxBody<Bytes, Infallible>;

/// Closing a site once it's idle: `after` with no page listening and no
/// request, `close(port, seen)` is asked to drop it. It answers false if
/// the site was used since `seen` (its activity count) and must stay, true
/// once it's closed or isn't the owner's any more.
pub struct Idle {
    pub after: Duration,
    pub close: Arc<dyn Fn(u16, u64) -> bool + Send + Sync>,
}

/// A running site. It serves until dropped: by its owner once idle (see
/// `Idle`), or at quit. Its watcher runs only while a page listens.
pub struct SiteHandle {
    addr: SocketAddr,
    reload: broadcast::Sender<()>,
    listener: JoinHandle<()>,
    watch: Arc<Watch>,
}

impl SiteHandle {
    pub fn local_addr(&self) -> SocketAddr {
        self.addr
    }

    /// `http://127.0.0.1:<port>`.
    pub fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.local_addr().port())
    }

    /// Tells every open page of this site to reload.
    pub fn reload(&self) {
        // No page listening is fine.
        let _ = self.reload.send(());
    }

    /// Stops watching, closing the watcher's handles: Windows won't rename
    /// or move a folder with a handle open inside it. Changes meanwhile are
    /// not replayed. A page arriving while paused doesn't restart it.
    pub fn pause(&self) {
        self.watch.pause();
    }

    /// Watches again after `pause`, if a page is listening. A root that is
    /// gone (renamed away) stays unwatched.
    pub fn resume(&self) {
        self.watch.resume();
    }

    /// Counts as use, so an idle close that hasn't happened yet waits.
    pub fn touch(&self) {
        self.watch.touch();
    }

    /// True if no page listens and nothing used the site since `seen`.
    pub fn idle_since(&self, seen: u64) -> bool {
        self.watch.idle_since(seen)
    }

    #[cfg(test)]
    pub fn watching(&self) -> bool {
        self.watch.state().watcher.is_some()
    }

    #[cfg(test)]
    pub fn subscribe(&self) -> broadcast::Receiver<()> {
        self.reload.subscribe()
    }
}

impl Drop for SiteHandle {
    fn drop(&mut self) {
        self.listener.abort();
    }
}

/// What a site watches for changes.
enum Watched {
    /// A root, recursively.
    Root(PathBuf),
    /// A lone page that is a File: its folder, for changes to it alone.
    File(PathBuf),
}

/// Who uses a site, and what that drives: its watcher and its idle close.
/// The watcher runs only while a page listens to the event stream, so a
/// folder holding a once-previewed root can be renamed from Explorer or a
/// Terminal (Windows) soon after its pages close: it starts with the first
/// subscriber and stops `WATCH_GRACE` after the last leaves. The site
/// closes `Idle::after` once no page listens and no request arrives.
struct Watch {
    /// `None` for a Scratchpad's page: nothing on disk to watch.
    what: Option<Watched>,
    reload: broadcast::Sender<()>,
    port: u16,
    idle: Option<Idle>,
    state: Mutex<WatchState>,
}

struct WatchState {
    /// Open event streams.
    subscribers: usize,
    paused: bool,
    /// Bumped by each subscription, so a stop it overtook does nothing.
    generation: u64,
    /// `None` while unwatched, or if the target can't be watched.
    watcher: Option<Debouncer<RecommendedWatcher>>,
    /// Bumped by every request, subscription and `touch`.
    activity: u64,
    /// When the site was last used.
    last_active: Instant,
    /// An idle check is waiting.
    idle_armed: bool,
}

impl Default for WatchState {
    fn default() -> Self {
        WatchState {
            subscribers: 0,
            paused: false,
            generation: 0,
            watcher: None,
            activity: 0,
            last_active: Instant::now(),
            idle_armed: false,
        }
    }
}

impl WatchState {
    fn used(&mut self) {
        self.activity += 1;
        self.last_active = Instant::now();
    }
}

impl Watch {
    fn state(&self) -> MutexGuard<'_, WatchState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Starts the watcher if a page listens and it isn't paused. Made under
    /// the lock, so `pause` never returns with one being made: a recursive
    /// watch on a large root takes a while, so call this off async threads.
    fn start_if_wanted(&self) {
        let Some(what) = &self.what else {
            return;
        };
        let mut s = self.state();
        if s.subscribers > 0 && !s.paused && s.watcher.is_none() {
            s.watcher = what.watch(self.reload.clone());
        }
    }

    /// A request, or the owner handing the site out again.
    fn touch(&self) {
        self.state().used();
    }

    fn idle_since(&self, seen: u64) -> bool {
        let s = self.state();
        s.subscribers == 0 && s.activity == seen
    }

    /// Starts the idle check unless one waits already. It ends when a page
    /// listens (the last one leaving starts it again) or the site closes.
    fn arm_idle(self: &Arc<Self>) {
        if self.idle.is_none() {
            return;
        }
        {
            let mut s = self.state();
            if s.idle_armed || s.subscribers > 0 {
                return;
            }
            s.idle_armed = true;
        }
        let w = self.clone();
        async_runtime::spawn(async move { w.close_when_idle().await });
    }

    async fn close_when_idle(&self) {
        let Some(idle) = &self.idle else {
            return;
        };
        loop {
            let (due, seen) = {
                let mut s = self.state();
                if s.subscribers > 0 {
                    s.idle_armed = false;
                    return;
                }
                (s.last_active + idle.after, s.activity)
            };
            if Instant::now() < due {
                tokio::time::sleep_until(due).await;
                continue;
            }
            // The owner checks `idle_since(seen)` again under its own lock,
            // so a site handed out meanwhile stays; then this waits again.
            if (idle.close)(self.port, seen) {
                return;
            }
        }
    }

    /// A page started listening.
    fn subscribe(self: &Arc<Self>) {
        {
            let mut s = self.state();
            s.subscribers += 1;
            s.generation += 1;
            s.used();
        }
        if self.what.is_some() {
            let w = self.clone();
            async_runtime::spawn_blocking(move || w.start_if_wanted());
        }
    }

    /// A page stopped listening: the last one stops the watcher after the
    /// grace period, unless another page arrives (a reload reconnects).
    fn unsubscribe(self: &Arc<Self>) {
        let generation = {
            let mut s = self.state();
            s.subscribers = s.subscribers.saturating_sub(1);
            if s.subscribers > 0 {
                return;
            }
            s.used();
            s.generation
        };
        self.arm_idle();
        let w = self.clone();
        async_runtime::spawn(async move {
            tokio::time::sleep(WATCH_GRACE).await;
            let _ = async_runtime::spawn_blocking(move || {
                let old = {
                    let mut s = w.state();
                    if s.subscribers > 0 || s.generation != generation {
                        return;
                    }
                    s.watcher.take()
                };
                drop(old);
            })
            .await;
        });
    }

    fn pause(&self) {
        let old = {
            let mut s = self.state();
            s.paused = true;
            s.watcher.take()
        };
        drop(old);
    }

    fn resume(&self) {
        self.state().paused = false;
        self.start_if_wanted();
    }
}

impl Watched {
    fn watch(&self, reload: broadcast::Sender<()>) -> Option<Debouncer<RecommendedWatcher>> {
        match self {
            Watched::Root(root) => watch_root(root, reload),
            Watched::File(file) => watch_file(file, reload),
        }
    }
}

/// Counts one event stream for its site's `Watch` while it's open.
struct Subscription(Arc<Watch>);

impl Subscription {
    fn new(watch: &Arc<Watch>) -> Subscription {
        watch.subscribe();
        Subscription(watch.clone())
    }
}

impl Drop for Subscription {
    fn drop(&mut self) {
        self.0.unsubscribe();
    }
}

/// What each connection needs.
struct Shared {
    site: Site,
    alone_page: Option<String>,
    overlays: Arc<OverlayMap>,
    reload: broadcast::Sender<()>,
    watch: Arc<Watch>,
}

/// Starts serving `site` on `127.0.0.1` at a port the OS picks (`site.port`
/// is set to it). `alone_page` is the overlay key of a lone page. A site
/// with a root watches it recursively, and a lone File page its file, while
/// a page listens; a change reloads its pages. With `idle`, the site asks to
/// be closed once unused (see `Idle`); without, it serves until dropped.
pub fn start_site(
    mut site: Site,
    alone_page: Option<String>,
    overlays: Arc<OverlayMap>,
    idle: Option<Idle>,
) -> Result<SiteHandle, FileError> {
    let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    listener.set_nonblocking(true)?;
    let addr = listener.local_addr()?;
    site.port = addr.port();
    let (reload, _) = broadcast::channel(8);
    let what = match (&site.root, &site.alone_file) {
        (Some(root), _) => Some(Watched::Root(root.clone())),
        (None, Some(file)) => Some(Watched::File(file.clone())),
        (None, None) => None,
    };
    let watch = Arc::new(Watch {
        what,
        reload: reload.clone(),
        port: addr.port(),
        idle,
        state: Mutex::default(),
    });
    // Unused until a page loads it.
    watch.arm_idle();
    let shared = Arc::new(Shared {
        site,
        alone_page,
        overlays,
        reload: reload.clone(),
        watch: watch.clone(),
    });
    Ok(SiteHandle {
        addr,
        reload,
        listener: async_runtime::spawn(accept(listener, shared)),
        watch,
    })
}

async fn accept(listener: std::net::TcpListener, shared: Arc<Shared>) {
    let Ok(listener) = tokio::net::TcpListener::from_std(listener) else {
        return;
    };
    loop {
        let stream = match listener.accept().await {
            Ok((stream, _)) => stream,
            // Out of sockets or the like: wait instead of spinning.
            Err(_) => {
                tokio::time::sleep(Duration::from_millis(50)).await;
                continue;
            }
        };
        let shared = shared.clone();
        async_runtime::spawn(async move {
            let service = service_fn(move |req| answer(shared.clone(), req));
            let _ = http1::Builder::new()
                .serve_connection(TokioIo::new(stream), service)
                .await;
        });
    }
}

async fn answer(shared: Arc<Shared>, req: Request<Incoming>) -> Result<Response<Out>, Infallible> {
    let header = |name: &str| {
        req.headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned)
    };
    let (host, fetch_site, fetch_mode, fetch_dest, service_worker) = (
        header(HOST.as_str()),
        header("sec-fetch-site"),
        header("sec-fetch-mode"),
        header("sec-fetch-dest"),
        header("service-worker"),
    );
    let method = req.method().as_str().to_owned();
    let path = req
        .uri()
        .path_and_query()
        .map_or("/", |p| p.as_str())
        .to_owned();
    let head = method == "HEAD";
    shared.watch.touch();
    // `respond` reads the disk: off the async threads.
    let s = shared.clone();
    let resp = async_runtime::spawn_blocking(move || {
        let req = Req {
            method: &method,
            path: &path,
            host: host.as_deref(),
            fetch_site: fetch_site.as_deref(),
            fetch_mode: fetch_mode.as_deref(),
            fetch_dest: fetch_dest.as_deref(),
            service_worker: service_worker.as_deref(),
        };
        respond(&req, &s.site, s.alone_page.as_deref(), s.overlays.as_ref())
    })
    .await;
    let Ok(resp) = resp else {
        return Ok(build(500, None, None, None, Empty::new().boxed()));
    };
    // HEAD: the same status and headers, never a body.
    let (length, body) = match resp.body {
        Body::Bytes(b) if head => (Some(b.len()), Empty::new().boxed()),
        Body::Bytes(b) => (Some(b.len()), Full::new(Bytes::from(b)).boxed()),
        Body::Events if head => (None, Empty::new().boxed()),
        Body::Events => (None, events(&shared.reload, &shared.watch).boxed()),
    };
    Ok(build(
        resp.status,
        resp.content_type,
        resp.location.as_deref(),
        length,
        body,
    ))
}

/// Every response: `no-store`, and never an `Access-Control-*` header.
fn build(
    status: u16,
    content_type: Option<&str>,
    location: Option<&str>,
    length: Option<usize>,
    body: Out,
) -> Response<Out> {
    let mut r = Response::builder()
        .status(status)
        .header(CACHE_CONTROL, "no-store");
    if let Some(ct) = content_type {
        r = r.header(CONTENT_TYPE, ct);
    }
    if let Some(to) = location {
        r = r.header(LOCATION, to);
    }
    if let Some(n) = length {
        r = r.header(CONTENT_LENGTH, n);
    }
    r.body(body).expect("status and headers are valid")
}

/// The reload stream: a greeting, `data: reload` per broadcast and a ping
/// when idle. Subscribes before returning, so the greeting proves it; the
/// stream counts as a page listening until hyper drops it (the page closed
/// the connection).
fn events(reload: &broadcast::Sender<()>, watch: &Arc<Watch>) -> EventBody {
    let mut rx = reload.subscribe();
    let listening = Subscription::new(watch);
    let (tx, out) = mpsc::channel(4);
    async_runtime::spawn(async move {
        if tx.send(Bytes::from_static(HELLO)).await.is_err() {
            return;
        }
        let mut ping_at = Instant::now() + PING_EVERY;
        loop {
            let msg = match tokio::time::timeout_at(ping_at, rx.recv()).await {
                Ok(Ok(())) | Ok(Err(RecvError::Lagged(_))) => RELOAD,
                Ok(Err(RecvError::Closed)) => return,
                Err(_) => {
                    ping_at = Instant::now() + PING_EVERY;
                    PING
                }
            };
            // The page went away: the body was dropped.
            if tx.send(Bytes::from_static(msg)).await.is_err() {
                return;
            }
        }
    });
    EventBody(out, listening)
}

struct EventBody(mpsc::Receiver<Bytes>, #[allow(dead_code)] Subscription);

impl hyper::body::Body for EventBody {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        self.0.poll_recv(cx).map(|b| b.map(|b| Ok(Frame::data(b))))
    }
}

/// A debouncer that reloads `reload`'s pages once a burst of changes that
/// `counts` accepts settles. Lost events count.
fn debouncer(
    reload: broadcast::Sender<()>,
    counts: impl Fn(&Path) -> bool + Send + 'static,
) -> Option<Debouncer<RecommendedWatcher>> {
    new_debouncer(DEBOUNCE, move |res: DebounceEventResult| {
        let changed = match res {
            // `AnyContinuous` repeats during a burst: wait for it to settle.
            Ok(events) => events
                .iter()
                .any(|e| e.kind == DebouncedEventKind::Any && counts(&e.path)),
            // Events may have been lost.
            Err(_) => true,
        };
        if changed {
            let _ = reload.send(());
        }
    })
    .ok()
}

/// A recursive watch on `root` that reloads its pages once changes settle.
/// Changes inside `.git` are ignored: git rewrites its index on a status.
/// `None` if the root can't be watched: the site still serves.
fn watch_root(root: &Path, reload: broadcast::Sender<()>) -> Option<Debouncer<RecommendedWatcher>> {
    let depth = root.components().count();
    let in_git = move |p: &Path| {
        p.components()
            .skip(depth)
            .any(|c| matches!(c, Component::Normal(n) if n == ".git"))
    };
    let mut debouncer = debouncer(reload, move |p| !in_git(p))?;
    debouncer
        .watcher()
        .watch(root, RecursiveMode::Recursive)
        .ok()?;
    Some(debouncer)
}

/// A watch on `file`'s folder, not recursive, that reloads its page when
/// `file` itself changes (an editor's save-by-rename included).
fn watch_file(file: &Path, reload: broadcast::Sender<()>) -> Option<Debouncer<RecommendedWatcher>> {
    let dir = file.parent()?;
    let wanted = key(file);
    let mut debouncer = debouncer(reload, move |p| key(p) == wanted)?;
    debouncer
        .watcher()
        .watch(dir, RecursiveMode::NonRecursive)
        .ok()?;
    Some(debouncer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::grants::{canonical, key};
    use crate::preview::Previews;
    use crate::preview::root::RootChoice;
    use crate::preview::serve::EVENTS_PATH;
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::path::{Path, PathBuf};
    use std::time::{Duration, Instant};

    /// A tempdir holding `site/index.html` and `site/style.css`.
    fn fixture() -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let root = canonical(tmp.path()).unwrap().join("site");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("index.html"), "<body>hi</body>").unwrap();
        std::fs::write(root.join("style.css"), "p{}").unwrap();
        (tmp, root)
    }

    fn folder_site(root: &Path) -> Site {
        Site {
            port: 0,
            root: Some(root.to_path_buf()),
            entry: "/index.html".into(),
            alone_file: None,
        }
    }

    fn connect(port: u16) -> TcpStream {
        let s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(Duration::from_millis(100)))
            .unwrap();
        s
    }

    /// One request with `Connection: close`: the head (lowercased) and body.
    fn request(port: u16, method: &str, path: &str, host: &str) -> (String, Vec<u8>) {
        request_with(port, method, path, host, "")
    }

    /// `request` with `extra` header lines, each ending in `\r\n`.
    fn request_with(
        port: u16,
        method: &str,
        path: &str,
        host: &str,
        extra: &str,
    ) -> (String, Vec<u8>) {
        let mut s = connect(port);
        write!(
            s,
            "{method} {path} HTTP/1.1\r\nHost: {host}\r\n{extra}Connection: close\r\n\r\n"
        )
        .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut all = Vec::new();
        let mut buf = [0u8; 4096];
        loop {
            match s.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => all.extend_from_slice(&buf[..n]),
                Err(_) if Instant::now() < deadline => {}
                Err(e) => panic!("no full response within 5 s: {e}"),
            }
        }
        let split = all
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("no end of head");
        let head = String::from_utf8_lossy(&all[..split]).to_ascii_lowercase();
        (head, all[split + 4..].to_vec())
    }

    fn get(port: u16, path: &str) -> (String, Vec<u8>) {
        request(port, "GET", path, &format!("127.0.0.1:{port}"))
    }

    /// Opens the event stream and waits for its greeting, so the stream is
    /// subscribed before the test acts.
    fn events(port: u16) -> TcpStream {
        let mut s = connect(port);
        write!(
            s,
            "GET {EVENTS_PATH} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
        )
        .unwrap();
        assert!(
            read_until(&mut s, ": hi", Duration::from_secs(2)),
            "no greeting"
        );
        s
    }

    /// Reads until `needle` arrives or `wait` passes.
    fn read_until(s: &mut TcpStream, needle: &str, wait: Duration) -> bool {
        let deadline = Instant::now() + wait;
        let mut seen = Vec::new();
        let mut buf = [0u8; 1024];
        while Instant::now() < deadline {
            match s.read(&mut buf) {
                Ok(0) => return false,
                Ok(n) => {
                    seen.extend_from_slice(&buf[..n]);
                    if String::from_utf8_lossy(&seen).contains(needle) {
                        return true;
                    }
                }
                Err(_) => {}
            }
        }
        false
    }

    #[test]
    fn serves_file_with_no_store() {
        let (_t, root) = fixture();
        let h = start_site(folder_site(&root), None, Arc::default(), None).unwrap();
        let (head, body) = get(h.local_addr().port(), "/style.css");
        assert!(head.starts_with("http/1.1 200"), "{head}");
        assert_eq!(body, b"p{}");
        assert!(head.contains("cache-control: no-store"), "{head}");
        assert!(
            head.contains("content-type: text/css; charset=utf-8"),
            "{head}"
        );
        assert!(!head.contains("access-control-"), "{head}");
    }

    #[test]
    fn every_status_has_no_store() {
        let (_t, root) = fixture();
        let h = start_site(folder_site(&root), None, Arc::default(), None).unwrap();
        let port = h.local_addr().port();
        let host = format!("127.0.0.1:{port}");
        for (method, path, host, status) in [
            ("GET", "/missing.css", host.as_str(), "404"),
            ("GET", "/style.css", "localhost", "403"),
            ("POST", "/style.css", host.as_str(), "405"),
        ] {
            let (head, _) = request(port, method, path, host);
            assert!(head.starts_with(&format!("http/1.1 {status}")), "{head}");
            assert!(head.contains("cache-control: no-store"), "{head}");
            assert!(!head.contains("access-control-"), "{head}");
        }
    }

    #[test]
    fn passes_request_headers_and_location() {
        let (_t, root) = fixture();
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("sub/index.html"), "s").unwrap();
        let h = start_site(folder_site(&root), None, Arc::default(), None).unwrap();
        let port = h.local_addr().port();
        let host = format!("127.0.0.1:{port}");
        let with = |path: &str, extra: &str| request_with(port, "GET", path, &host, extra);
        for sw in [
            "Service-Worker: script\r\n",
            "Sec-Fetch-Dest: serviceworker\r\n",
        ] {
            let (head, _) = with("/style.css", sw);
            assert!(head.starts_with("http/1.1 403"), "{head}");
        }
        let (head, body) = with("/gone", "Sec-Fetch-Dest: iframe\r\n");
        assert!(head.starts_with("http/1.1 404"), "{head}");
        assert!(
            head.contains("content-type: text/html; charset=utf-8"),
            "{head}"
        );
        assert_eq!(body, crate::preview::serve::NOT_FOUND_HTML.as_bytes());
        let (head, _) = get(port, "/sub?a=1");
        assert!(head.starts_with("http/1.1 301"), "{head}");
        assert!(head.contains("\r\nlocation: /sub/?a=1"), "{head}");
        assert!(head.contains("cache-control: no-store"), "{head}");
    }

    #[test]
    fn head_sends_no_body() {
        let (_t, root) = fixture();
        let h = start_site(folder_site(&root), None, Arc::default(), None).unwrap();
        let port = h.local_addr().port();
        let (head, body) = request(port, "HEAD", "/style.css", &format!("127.0.0.1:{port}"));
        assert!(head.starts_with("http/1.1 200"), "{head}");
        assert!(
            head.contains("content-type: text/css; charset=utf-8"),
            "{head}"
        );
        assert!(head.contains("cache-control: no-store"), "{head}");
        assert!(body.is_empty(), "{body:?}");
    }

    #[test]
    fn binds_loopback_only() {
        let (_t, root) = fixture();
        let h = start_site(folder_site(&root), None, Arc::default(), None).unwrap();
        assert!(h.local_addr().ip().is_loopback());
        assert_eq!(
            h.origin(),
            format!("http://127.0.0.1:{}", h.local_addr().port())
        );
    }

    #[test]
    fn event_stream_has_no_store() {
        let (_t, root) = fixture();
        let h = start_site(folder_site(&root), None, Arc::default(), None).unwrap();
        let port = h.local_addr().port();
        let mut s = events(port);
        h.reload();
        assert!(read_until(
            &mut s,
            "data: reload\n\n",
            Duration::from_secs(2)
        ));
        // The head arrived with the greeting; ask again for a fresh copy.
        let mut s = connect(port);
        write!(
            s,
            "GET {EVENTS_PATH} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
        )
        .unwrap();
        let mut head = Vec::new();
        let mut buf = [0u8; 1024];
        let deadline = Instant::now() + Duration::from_secs(2);
        while !String::from_utf8_lossy(&head).contains("\r\n\r\n") && Instant::now() < deadline {
            if let Ok(n) = s.read(&mut buf) {
                head.extend_from_slice(&buf[..n]);
            }
        }
        let head = String::from_utf8_lossy(&head).to_ascii_lowercase();
        assert!(head.contains("content-type: text/event-stream"), "{head}");
        assert!(head.contains("cache-control: no-store"), "{head}");
        assert!(!head.contains("access-control-"), "{head}");
    }

    fn open_index(previews: &Previews, root: &Path) -> u16 {
        let site = previews
            .open_file(
                &root.join("index.html"),
                RootChoice::Folder(root.to_path_buf()),
            )
            .unwrap();
        site.origin.rsplit(':').next().unwrap().parse().unwrap()
    }

    #[test]
    fn overlay_set_triggers_reload() {
        let (_t, root) = fixture();
        let previews = Previews::default();
        let port = open_index(&previews, &root);
        let mut s = events(port);
        previews.set_overlay(&key(&root.join("style.css")), Some("overlay{}".into()));
        assert!(read_until(
            &mut s,
            "data: reload\n\n",
            Duration::from_secs(2)
        ));
        assert_eq!(get(port, "/style.css").1, b"overlay{}");
    }

    #[test]
    fn overlay_clear_triggers_reload() {
        let (_t, root) = fixture();
        let previews = Previews::default();
        let port = open_index(&previews, &root);
        let css = key(&root.join("style.css"));
        previews.set_overlay(&css, Some("overlay{}".into()));
        let mut s = events(port);
        previews.set_overlay(&css, None);
        assert!(read_until(
            &mut s,
            "data: reload\n\n",
            Duration::from_secs(2)
        ));
        assert_eq!(get(port, "/style.css").1, b"p{}");
    }

    #[test]
    fn disk_change_triggers_reload() {
        let (_t, root) = fixture();
        let h = start_site(folder_site(&root), None, Arc::default(), None).unwrap();
        let mut s = events(h.local_addr().port());
        // A watch may take a moment to arm: write again until it is seen.
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut seen = false;
        let mut n = 0;
        while !seen && Instant::now() < deadline {
            n += 1;
            std::fs::write(root.join("style.css"), format!("p{{}}/*{n}*/")).unwrap();
            seen = read_until(&mut s, "data: reload\n\n", Duration::from_millis(400));
        }
        assert!(seen, "no reload within 2 s ({n} writes)");
    }

    #[test]
    fn same_root_reuses_port() {
        let (t, root) = fixture();
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("sub/b c.html"), "b").unwrap();
        let other = canonical(t.path()).unwrap().join("other");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("index.html"), "o").unwrap();

        let previews = Previews::default();
        let folder = || RootChoice::Folder(root.clone());
        let a = previews
            .open_file(&root.join("index.html"), folder())
            .unwrap();
        let b = previews
            .open_file(&root.join("sub/b c.html"), folder())
            .unwrap();
        let c = previews
            .open_file(&other.join("index.html"), RootChoice::Folder(other.clone()))
            .unwrap();
        assert_eq!(a.origin, b.origin);
        assert_ne!(a.origin, c.origin);
        assert_eq!(a.url, format!("{}/index.html", a.origin));
        assert_eq!(b.url, format!("{}/sub/b%20c.html", b.origin));
        assert_eq!(a.root.as_deref(), Some(root.to_string_lossy().as_ref()));
        assert_eq!(a.refused, None);
        let port: u16 = b.origin.rsplit(':').next().unwrap().parse().unwrap();
        assert_eq!(
            get(port, "/sub/b%20c.html").0.lines().next().unwrap(),
            "http/1.1 200 ok"
        );
    }

    #[test]
    fn alone_file_gets_its_own_site() {
        let (_t, root) = fixture();
        let file = root.join("index.html");
        let previews = Previews::default();
        let site = previews
            .open_file(
                &file,
                RootChoice::Alone {
                    refused: root.clone(),
                },
            )
            .unwrap();
        assert_eq!(site.url, format!("{}/index.html", site.origin));
        assert_eq!(site.root, None);
        assert_eq!(
            site.refused.as_deref(),
            Some(root.to_string_lossy().as_ref())
        );
        let port: u16 = site.origin.rsplit(':').next().unwrap().parse().unwrap();
        assert!(get(port, "/").1.starts_with(b"<body>hi"));
        assert_eq!(
            get(port, "/style.css").0.lines().next().unwrap(),
            "http/1.1 404 not found"
        );
        // A Folder site for the same folder is a different origin.
        let folder = previews
            .open_file(&file, RootChoice::Folder(root.clone()))
            .unwrap();
        assert_ne!(folder.origin, site.origin);
        let again = previews
            .open_file(
                &file,
                RootChoice::Alone {
                    refused: root.clone(),
                },
            )
            .unwrap();
        assert_eq!(again, site);
    }

    #[test]
    fn scratchpad_is_served_from_its_overlay() {
        let previews = Previews::default();
        let site = previews.open_scratchpad("pad1").unwrap();
        assert_eq!(site.url, format!("{}/index.html", site.origin));
        assert_eq!((site.root.clone(), site.refused.clone()), (None, None));
        let port: u16 = site.origin.rsplit(':').next().unwrap().parse().unwrap();
        let mut s = events(port);
        previews.set_overlay("scratchpad:pad1", Some("<p>pad</p>".into()));
        assert!(read_until(
            &mut s,
            "data: reload\n\n",
            Duration::from_secs(2)
        ));
        assert!(get(port, "/index.html").1.starts_with(b"<p>pad</p>"));
        assert_eq!(previews.open_scratchpad("pad1").unwrap(), site);
    }

    #[test]
    fn reloads_go_only_to_sites_serving_the_key() {
        let (t, root) = fixture();
        let other = canonical(t.path()).unwrap().join("site2");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("index.html"), "o").unwrap();
        let previews = Previews::default();
        let file = root.join("index.html");
        previews
            .open_file(&file, RootChoice::Folder(root.clone()))
            .unwrap();
        previews
            .open_file(&other.join("index.html"), RootChoice::Folder(other.clone()))
            .unwrap();
        previews
            .open_file(
                &file,
                RootChoice::Alone {
                    refused: root.clone(),
                },
            )
            .unwrap();
        previews.open_scratchpad("pad").unwrap();
        let rx = |k: &str| previews.sites().get(k).unwrap().subscribe();
        let (mut folder, mut site2) = (rx(&key(&root)), rx(&key(&other)));
        let (mut alone, mut pad) = (
            rx(&format!("alone:{}", key(&file))),
            rx("alone:scratchpad:pad"),
        );

        previews.set_overlay(&key(&file), Some("x".into()));
        assert!(folder.try_recv().is_ok());
        assert!(alone.try_recv().is_ok());
        assert!(site2.try_recv().is_err());
        assert!(pad.try_recv().is_err());

        previews.set_overlay("scratchpad:pad", None);
        assert!(pad.try_recv().is_ok());
        assert!(folder.try_recv().is_err());
        assert!(alone.try_recv().is_err());
    }

    #[test]
    fn rename_of_previewed_root_succeeds_while_released() {
        // Windows refuses to rename a folder with a handle open inside it:
        // the folder holding a Preview root (the root itself can be renamed).
        let tmp = tempfile::tempdir().unwrap();
        let base = canonical(tmp.path()).unwrap();
        let root = base.join("proj").join("site");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("index.html"), "<body>hi</body>").unwrap();
        let previews = Previews::default();
        let port = open_index(&previews, &root);
        // A page listening, so the watcher runs.
        let _page = events(port);
        let site = previews.sites().get(&key(&root)).unwrap().clone();
        assert!(until(Duration::from_secs(2), || site.watching()));
        let (from, to) = (base.join("proj"), base.join("renamed"));
        let rename = || std::fs::rename(&from, &to).map_err(FileError::from);
        // The premise: with the watcher running, Windows refuses.
        #[cfg(windows)]
        assert!(
            rename().is_err(),
            "expected the watcher to hold the folder open"
        );
        let mut released = false;
        let out = crate::library::commands::retry_released(rename, || {
            previews.pause();
            released = true;
        });
        previews.resume();
        out.unwrap();
        #[cfg(windows)]
        assert!(released);
        assert!(to.join("site").join("index.html").is_file());
        // The site still answers: its root is gone, so with a 404.
        let (head, _) = get(port, "/index.html");
        assert!(head.starts_with("http/1.1 404"), "{head}");
    }

    #[test]
    fn resumed_watcher_reloads_again() {
        let (_t, root) = fixture();
        let previews = Previews::default();
        let port = open_index(&previews, &root);
        previews.pause();
        previews.resume();
        let mut s = events(port);
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut seen = false;
        let mut n = 0;
        while !seen && Instant::now() < deadline {
            n += 1;
            std::fs::write(root.join("style.css"), format!("p{{}}/*{n}*/")).unwrap();
            seen = read_until(
                &mut s,
                "data: reload

",
                Duration::from_millis(400),
            );
        }
        assert!(seen, "no reload within 2 s ({n} writes)");
    }

    /// True once `cond` holds, checked until `wait` passes.
    fn until(wait: Duration, cond: impl Fn() -> bool) -> bool {
        let deadline = Instant::now() + wait;
        while Instant::now() < deadline {
            if cond() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        cond()
    }

    /// Writes `file` until the stream `s` sees a reload (a watch may take a
    /// moment to arm), for up to 2 s.
    fn write_until_reload(s: &mut TcpStream, file: &Path) -> bool {
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut n = 0;
        while Instant::now() < deadline {
            n += 1;
            std::fs::write(file, format!("<p>{n}</p>")).unwrap();
            if read_until(s, "data: reload\n\n", Duration::from_millis(400)) {
                return true;
            }
        }
        false
    }

    #[test]
    fn watcher_starts_on_first_subscriber() {
        let (_t, root) = fixture();
        let h = start_site(folder_site(&root), None, Arc::default(), None).unwrap();
        let mut rx = h.subscribe();
        // No page listening: a disk change reloads nothing.
        std::fs::write(root.join("style.css"), "p{color:red}").unwrap();
        std::thread::sleep(DEBOUNCE * 4);
        assert!(rx.try_recv().is_err(), "reloaded with no subscriber");
        assert!(!h.watching());
        let mut s = events(h.local_addr().port());
        assert!(until(Duration::from_secs(2), || h.watching()));
        assert!(write_until_reload(&mut s, &root.join("style.css")));
    }

    #[test]
    fn watcher_stops_when_last_subscriber_leaves() {
        let tmp = tempfile::tempdir().unwrap();
        let base = canonical(tmp.path()).unwrap();
        let root = base.join("proj").join("site");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("index.html"), "<body>hi</body>").unwrap();
        let h = start_site(folder_site(&root), None, Arc::default(), None).unwrap();
        let port = h.local_addr().port();
        let (a, b) = (events(port), events(port));
        assert!(until(Duration::from_secs(2), || h.watching()));
        let (from, to) = (base.join("proj"), base.join("renamed"));
        #[cfg(windows)]
        assert!(
            std::fs::rename(&from, &to).is_err(),
            "expected the watcher to hold the folder open"
        );
        // One page leaving is not the last.
        drop(a);
        std::thread::sleep(WATCH_GRACE + Duration::from_millis(500));
        assert!(h.watching(), "stopped with a page still listening");
        // The last one: still watching within the grace period (a reload
        // reconnects in it), stopped after it.
        let left = Instant::now();
        drop(b);
        std::thread::sleep(Duration::from_millis(300));
        assert!(h.watching(), "stopped before the grace period");
        assert!(until(WATCH_GRACE + Duration::from_secs(3), || !h.watching()));
        assert!(left.elapsed() >= WATCH_GRACE);
        std::fs::rename(&from, &to).unwrap();
        // The listener stays: its root is gone, so a 404.
        let (head, _) = get(port, "/index.html");
        assert!(head.starts_with("http/1.1 404"), "{head}");
    }

    #[test]
    fn paused_site_stays_unwatched_until_resume() {
        let (_t, root) = fixture();
        let h = start_site(folder_site(&root), None, Arc::default(), None).unwrap();
        let port = h.local_addr().port();
        // Resumed with no page listening: still nothing to watch for.
        h.pause();
        h.resume();
        assert!(!h.watching());
        let first = events(port);
        assert!(until(Duration::from_secs(2), || h.watching()));
        h.pause();
        assert!(!h.watching());
        // A page arriving while paused doesn't restart it.
        let _second = events(port);
        std::thread::sleep(Duration::from_millis(300));
        assert!(!h.watching(), "a subscriber restarted a paused watcher");
        h.resume();
        assert!(h.watching());
        drop(first);
    }

    #[test]
    fn alone_file_change_triggers_reload() {
        let (_t, root) = fixture();
        let file = root.join("page.html");
        std::fs::write(&file, "<p>0</p>").unwrap();
        let site = Site {
            port: 0,
            root: None,
            entry: "/index.html".into(),
            alone_file: Some(file.clone()),
        };
        let h = start_site(site, Some(key(&file)), Arc::default(), None).unwrap();
        assert!(!h.watching());
        let mut s = events(h.local_addr().port());
        assert!(write_until_reload(&mut s, &file));
        // Settle, then a sibling's change reloads nothing.
        read_until(&mut s, "never", DEBOUNCE * 4);
        std::fs::write(root.join("style.css"), "p{color:blue}").unwrap();
        assert!(!read_until(&mut s, "data: reload\n\n", DEBOUNCE * 4));
        // Paused like a root's watcher.
        h.pause();
        assert!(!h.watching());
        h.resume();
        assert!(h.watching());
    }

    /// True once nothing accepts connections on `port`.
    fn closed(port: u16) -> bool {
        TcpStream::connect(("127.0.0.1", port)).is_err()
    }

    #[test]
    fn idle_site_closes_its_port() {
        let (_t, root) = fixture();
        let previews = Previews::with_idle(Duration::from_millis(300));
        let port = open_index(&previews, &root);
        assert_eq!(get(port, "/index.html").0.get(..12), Some("http/1.1 200"));
        // No page connects: the port closes once the idle time passes.
        assert!(until(Duration::from_secs(3), || closed(port)));
        assert_eq!(previews.site_count(), 0);
    }

    #[test]
    fn listening_page_keeps_the_port_open() {
        let (_t, root) = fixture();
        let previews = Previews::with_idle(Duration::from_millis(300));
        let port = open_index(&previews, &root);
        let page = events(port);
        std::thread::sleep(Duration::from_millis(900));
        assert!(!closed(port), "closed with a page listening");
        assert!(get(port, "/style.css").0.starts_with("http/1.1 200"));
        // The page leaves: closed after the idle time, not before.
        let left = Instant::now();
        drop(page);
        std::thread::sleep(Duration::from_millis(100));
        assert!(!closed(port), "closed before the idle time");
        assert!(until(Duration::from_secs(3), || closed(port)));
        assert!(left.elapsed() >= Duration::from_millis(300));
    }

    #[test]
    fn requests_keep_an_idle_site_open() {
        let (_t, root) = fixture();
        let previews = Previews::with_idle(Duration::from_millis(500));
        let port = open_index(&previews, &root);
        // A page whose client can't run (its CSP blocks it) still loads
        // files: each request counts as use.
        for _ in 0..6 {
            std::thread::sleep(Duration::from_millis(200));
            assert!(get(port, "/style.css").0.starts_with("http/1.1 200"));
        }
        assert!(until(Duration::from_secs(3), || closed(port)));
    }

    #[test]
    fn opening_again_keeps_or_restarts_the_site() {
        let (_t, root) = fixture();
        let previews = Previews::with_idle(Duration::from_millis(400));
        let port = open_index(&previews, &root);
        // Opening the same root again counts as use.
        std::thread::sleep(Duration::from_millis(250));
        assert_eq!(open_index(&previews, &root), port);
        std::thread::sleep(Duration::from_millis(250));
        assert!(!closed(port), "closed though opened again");
        // Once closed, opening again starts a working site.
        assert!(until(Duration::from_secs(3), || closed(port)));
        let again = open_index(&previews, &root);
        assert!(get(again, "/index.html").0.starts_with("http/1.1 200"));
        assert_eq!(previews.site_count(), 1);
    }

    #[test]
    fn overlays_outlive_a_closed_site() {
        let (_t, root) = fixture();
        let previews = Previews::with_idle(Duration::from_millis(300));
        let port = open_index(&previews, &root);
        let css = key(&root.join("style.css"));
        previews.set_overlay(&css, Some("p{color:green}".into()));
        assert!(until(Duration::from_secs(3), || closed(port)));
        let again = open_index(&previews, &root);
        assert_eq!(get(again, "/style.css").1, b"p{color:green}");
    }
}
