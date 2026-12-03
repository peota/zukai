//! The loopback listener for one Preview site: HTTP/1.1 over hyper on the
//! Tauri runtime, the reload event stream, and the root's file watcher.

use std::convert::Infallible;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Component, Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::Bytes;
use http_body_util::combinators::BoxBody;
use http_body_util::{BodyExt, Empty, Full};
use hyper::body::{Frame, Incoming};
use hyper::header::{CACHE_CONTROL, CONTENT_LENGTH, CONTENT_TYPE, HOST};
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

/// How long the watcher waits for a burst of changes to settle.
pub const DEBOUNCE: Duration = Duration::from_millis(200);
/// How often an idle event stream sends a comment, so it stays open.
const PING_EVERY: Duration = Duration::from_secs(15);

const HELLO: &[u8] = b": hi\n\n";
const RELOAD: &[u8] = b"data: reload\n\n";
const PING: &[u8] = b": ping\n\n";

type Out = BoxBody<Bytes, Infallible>;

/// A running site. It serves until dropped (in the app: until quit).
pub struct SiteHandle {
    addr: SocketAddr,
    reload: broadcast::Sender<()>,
    listener: JoinHandle<()>,
    /// The watched root; `None` for a lone page.
    root: Option<PathBuf>,
    /// `None` for a lone page, while paused, or if the root can't be watched.
    watcher: Mutex<Option<Debouncer<RecommendedWatcher>>>,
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

    /// Stops watching the root, closing its handles: Windows won't rename or
    /// move a folder with a handle open inside it. Changes meanwhile are
    /// not replayed.
    pub fn pause(&self) {
        let old = self.watcher().take();
        drop(old);
    }

    /// Watches the root again after `pause`. A root that is gone (renamed
    /// away) stays unwatched.
    pub fn resume(&self) {
        let Some(root) = &self.root else {
            return;
        };
        let mut w = self.watcher();
        if w.is_none() {
            *w = watch(root, self.reload.clone());
        }
    }

    fn watcher(&self) -> std::sync::MutexGuard<'_, Option<Debouncer<RecommendedWatcher>>> {
        self.watcher.lock().unwrap_or_else(|e| e.into_inner())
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

/// What each connection needs.
struct Shared {
    site: Site,
    alone_page: Option<String>,
    overlays: Arc<OverlayMap>,
    reload: broadcast::Sender<()>,
}

/// Starts serving `site` on `127.0.0.1` at a port the OS picks (`site.port`
/// is set to it). `alone_page` is the overlay key of a lone page. A site
/// with a root gets a recursive watcher that reloads its pages.
pub fn start_site(
    mut site: Site,
    alone_page: Option<String>,
    overlays: Arc<OverlayMap>,
) -> Result<SiteHandle, FileError> {
    let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    listener.set_nonblocking(true)?;
    let addr = listener.local_addr()?;
    site.port = addr.port();
    let (reload, _) = broadcast::channel(8);
    let root = site.root.clone();
    let watcher = root.as_deref().and_then(|r| watch(r, reload.clone()));
    let shared = Arc::new(Shared {
        site,
        alone_page,
        overlays,
        reload: reload.clone(),
    });
    Ok(SiteHandle {
        addr,
        reload,
        listener: async_runtime::spawn(accept(listener, shared)),
        root,
        watcher: Mutex::new(watcher),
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
    let (host, fetch_site, fetch_mode) = (
        header(HOST.as_str()),
        header("sec-fetch-site"),
        header("sec-fetch-mode"),
    );
    let method = req.method().as_str().to_owned();
    let path = req
        .uri()
        .path_and_query()
        .map_or("/", |p| p.as_str())
        .to_owned();
    let head = method == "HEAD";
    // `respond` reads the disk: off the async threads.
    let s = shared.clone();
    let resp = async_runtime::spawn_blocking(move || {
        let req = Req {
            method: &method,
            path: &path,
            host: host.as_deref(),
            fetch_site: fetch_site.as_deref(),
            fetch_mode: fetch_mode.as_deref(),
        };
        respond(&req, &s.site, s.alone_page.as_deref(), s.overlays.as_ref())
    })
    .await;
    let Ok(resp) = resp else {
        return Ok(build(500, None, None, Empty::new().boxed()));
    };
    // HEAD: the same status and headers, never a body.
    let (length, body) = match resp.body {
        Body::Bytes(b) if head => (Some(b.len()), Empty::new().boxed()),
        Body::Bytes(b) => (Some(b.len()), Full::new(Bytes::from(b)).boxed()),
        Body::Events if head => (None, Empty::new().boxed()),
        Body::Events => (None, events(&shared.reload).boxed()),
    };
    Ok(build(resp.status, resp.content_type, length, body))
}

/// Every response: `no-store`, and never an `Access-Control-*` header.
fn build(
    status: u16,
    content_type: Option<&str>,
    length: Option<usize>,
    body: Out,
) -> Response<Out> {
    let mut r = Response::builder()
        .status(status)
        .header(CACHE_CONTROL, "no-store");
    if let Some(ct) = content_type {
        r = r.header(CONTENT_TYPE, ct);
    }
    if let Some(n) = length {
        r = r.header(CONTENT_LENGTH, n);
    }
    r.body(body).expect("status and headers are valid")
}

/// The reload stream: a greeting, `data: reload` per broadcast and a ping
/// when idle. Subscribes before returning, so the greeting proves it.
fn events(reload: &broadcast::Sender<()>) -> EventBody {
    let mut rx = reload.subscribe();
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
    EventBody(out)
}

struct EventBody(mpsc::Receiver<Bytes>);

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

/// A recursive watch on `root` that reloads its pages once changes settle.
/// Changes inside `.git` are ignored: git rewrites its index on a status.
/// `None` if the root can't be watched: the site still serves.
fn watch(root: &Path, reload: broadcast::Sender<()>) -> Option<Debouncer<RecommendedWatcher>> {
    let depth = root.components().count();
    let in_git = move |p: &Path| {
        p.components()
            .skip(depth)
            .any(|c| matches!(c, Component::Normal(n) if n == ".git"))
    };
    let mut debouncer = new_debouncer(DEBOUNCE, move |res: DebounceEventResult| {
        let changed = match res {
            // `AnyContinuous` repeats during a burst: wait for it to settle.
            Ok(events) => events
                .iter()
                .any(|e| e.kind == DebouncedEventKind::Any && !in_git(&e.path)),
            // Events may have been lost.
            Err(_) => true,
        };
        if changed {
            let _ = reload.send(());
        }
    })
    .ok()?;
    debouncer
        .watcher()
        .watch(root, RecursiveMode::Recursive)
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
        let mut s = connect(port);
        write!(
            s,
            "{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"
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
        let h = start_site(folder_site(&root), None, Arc::default()).unwrap();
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
        let h = start_site(folder_site(&root), None, Arc::default()).unwrap();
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
    fn head_sends_no_body() {
        let (_t, root) = fixture();
        let h = start_site(folder_site(&root), None, Arc::default()).unwrap();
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
        let h = start_site(folder_site(&root), None, Arc::default()).unwrap();
        assert!(h.local_addr().ip().is_loopback());
        assert_eq!(
            h.origin(),
            format!("http://127.0.0.1:{}", h.local_addr().port())
        );
    }

    #[test]
    fn event_stream_has_no_store() {
        let (_t, root) = fixture();
        let h = start_site(folder_site(&root), None, Arc::default()).unwrap();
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
        let h = start_site(folder_site(&root), None, Arc::default()).unwrap();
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
}
