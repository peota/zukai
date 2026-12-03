//! Answers one request for a Preview site: pure apart from reading disk.

use std::path::{Path, PathBuf};

use crate::files::grants::{canonical, key, link_out_on};
use crate::preview::inject::{CLIENT, CLIENT_PATH, inject};

pub const EVENTS_PATH: &str = "/__zukai/events";

pub struct Req<'a> {
    pub method: &'a str,
    /// Raw, percent-encoded, may have a query.
    pub path: &'a str,
    pub host: Option<&'a str>,
    pub fetch_site: Option<&'a str>,
    pub fetch_mode: Option<&'a str>,
    /// `Sec-Fetch-Dest`.
    pub fetch_dest: Option<&'a str>,
    /// `Service-Worker`: `script` when registering a service worker.
    pub service_worker: Option<&'a str>,
}

pub enum Body {
    Bytes(Vec<u8>),
    /// The Server-Sent Events stream, handled by the listener.
    Events,
}

pub struct Resp {
    pub status: u16,
    pub content_type: Option<&'static str>,
    /// The `Location` of a redirect.
    pub location: Option<String>,
    pub body: Body,
}

/// What a site serves: a folder (none for a lone page) plus its entry page.
pub struct Site {
    pub port: u16,
    pub root: Option<PathBuf>,
    /// Where the UI points the frame, e.g. "/site/index.html". Informational:
    /// "/" is always the root's `index.html`.
    #[allow(dead_code)]
    pub entry: String,
    /// For a lone page that is a File: its path, read when it has no overlay.
    pub alone_file: Option<PathBuf>,
}

/// Unsaved text by key: `grants::key(canonical path)` or `scratchpad:<id>`.
pub trait Overlays {
    fn get(&self, key: &str) -> Option<String>;
}

const TEXT: &str = "text/plain; charset=utf-8";
const HTML: &str = "text/html; charset=utf-8";

/// The body of a 404 for a page: quiet, and dark in the dark theme.
pub const NOT_FOUND_HTML: &str = "<!doctype html><meta name=\"color-scheme\" content=\"light dark\"><title>Not found</title><p style=\"font:13px system-ui;opacity:.6;padding:16px\">Not found</p>";

fn plain(status: u16) -> Resp {
    Resp {
        status,
        content_type: Some(TEXT),
        location: None,
        body: Body::Bytes(Vec::new()),
    }
}

impl Resp {
    fn with_status(self, status: u16) -> Resp {
        Resp { status, ..self }
    }
}

fn ok(content_type: &'static str, bytes: Vec<u8>) -> Resp {
    Resp {
        status: 200,
        content_type: Some(content_type),
        location: None,
        body: Body::Bytes(bytes),
    }
}

pub fn mime(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        _ => "application/octet-stream",
    }
}

fn is_html(path: &Path) -> bool {
    mime(path).starts_with("text/html")
}

fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The path's parts, decoded, or None if any part could leave the root.
fn segments(raw: &str) -> Option<Vec<String>> {
    let path = raw.split(['?', '#']).next().unwrap_or("");
    let mut out = Vec::new();
    for part in percent_decode(path)?.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.contains(['\\', '\0']) || (cfg!(windows) && part.contains(':')) {
            return None;
        }
        out.push(part.to_string());
    }
    Some(out)
}

/// `root` + `segs`, canonical, if it stays inside `root` with no link out.
fn resolve(root: &Path, segs: &[String]) -> Option<PathBuf> {
    let mut joined = root.to_path_buf();
    joined.extend(segs);
    let canon = canonical(&joined).ok()?;
    (canon.starts_with(root) && !link_out_on(&joined, root)).then_some(canon)
}

fn page(path: &Path, text: String) -> Resp {
    ok(mime(path), serve_text(path, text.into_bytes()))
}

fn serve_text(path: &Path, bytes: Vec<u8>) -> Vec<u8> {
    if is_html(path) {
        inject(&String::from_utf8_lossy(&bytes)).into_bytes()
    } else {
        bytes
    }
}

fn from_disk(path: &Path) -> Resp {
    match std::fs::read(path) {
        Ok(bytes) => ok(mime(path), serve_text(path, bytes)),
        Err(_) => plain(404),
    }
}

/// The raw path without its query or fragment.
fn raw_path<'a>(req: &Req<'a>) -> &'a str {
    req.path.split(['?', '#']).next().unwrap_or("")
}

/// True if the request is for a page: a navigation, or a path that names
/// an HTML file or a directory.
fn wants_page(req: &Req) -> bool {
    if matches!(req.fetch_dest, Some("document" | "iframe")) {
        return true;
    }
    let p = raw_path(req).to_ascii_lowercase();
    p.is_empty() || p.ends_with('/') || p.ends_with(".html") || p.ends_with(".htm")
}

/// A 301 to the directory `segs` with a trailing slash, keeping the query.
/// Built from the decoded parts, so it never leaves the site.
fn to_directory(req: &Req, segs: &[String]) -> Resp {
    let mut to = String::new();
    for s in segs {
        to.push('/');
        for b in s.bytes() {
            if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                to.push(b as char);
            } else {
                to.push_str(&format!("%{b:02X}"));
            }
        }
    }
    to.push('/');
    let path = req.path.split('#').next().unwrap_or("");
    if let Some(q) = path.find('?') {
        to.push_str(&path[q..]);
    }
    Resp {
        status: 301,
        content_type: Some(TEXT),
        location: Some(to),
        body: Body::Bytes(Vec::new()),
    }
}

pub fn respond(req: &Req, site: &Site, alone_page: Option<&str>, ov: &dyn Overlays) -> Resp {
    let r = route(req, site, alone_page, ov);
    if r.status == 404 && wants_page(req) {
        return ok(HTML, NOT_FOUND_HTML.as_bytes().to_vec()).with_status(404);
    }
    r
}

fn route(req: &Req, site: &Site, alone_page: Option<&str>, ov: &dyn Overlays) -> Resp {
    if req.host != Some(format!("127.0.0.1:{}", site.port).as_str()) {
        return plain(403);
    }
    if req.method != "GET" && req.method != "HEAD" {
        return plain(405);
    }
    // A service worker would outlive the page and serve stale files.
    if req.service_worker == Some("script") || req.fetch_dest == Some("serviceworker") {
        return plain(403);
    }
    if matches!(req.fetch_site, Some("cross-site" | "same-site"))
        && req.fetch_mode != Some("navigate")
    {
        return plain(403);
    }
    let Some(segs) = segments(req.path) else {
        return plain(404);
    };
    if segs.len() == 1 && format!("/{}", segs[0]) == EVENTS_PATH
        || segs.len() == 2 && segs[0] == "__zukai" && segs[1] == "events"
    {
        return Resp {
            status: 200,
            content_type: Some("text/event-stream"),
            location: None,
            body: Body::Events,
        };
    }
    if segs.len() == 2 && format!("/{}/{}", segs[0], segs[1]) == CLIENT_PATH {
        return ok("text/javascript; charset=utf-8", CLIENT.as_bytes().to_vec());
    }
    let Some(root) = site.root.as_deref() else {
        return alone(&segs, site, alone_page, ov);
    };
    let Some(mut file) = resolve(root, &segs) else {
        return plain(404);
    };
    if file.is_dir() {
        // Relative links in its index resolve against the directory.
        if !segs.is_empty() && !raw_path(req).ends_with('/') {
            return to_directory(req, &segs);
        }
        let mut with_index = segs;
        with_index.push("index.html".to_string());
        match resolve(root, &with_index) {
            Some(f) => file = f,
            None => return plain(404),
        }
    }
    match ov.get(&key(&file)) {
        Some(text) => page(&file, text),
        None => from_disk(&file),
    }
}

fn alone(segs: &[String], site: &Site, alone_page: Option<&str>, ov: &dyn Overlays) -> Resp {
    let wanted = segs.is_empty() || (segs.len() == 1 && segs[0] == "index.html");
    if !wanted {
        return plain(404);
    }
    let html = Path::new("index.html");
    if let Some(text) = alone_page.and_then(|k| ov.get(k)) {
        return page(html, text);
    }
    match &site.alone_file {
        Some(f) => match std::fs::read(f) {
            Ok(bytes) => ok(mime(html), serve_text(html, bytes)),
            Err(_) => plain(404),
        },
        None => plain(404),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::preview::inject::{CLIENT, CLIENT_TAG};
    use std::collections::HashMap;

    struct Map(HashMap<String, String>);
    impl Overlays for Map {
        fn get(&self, key: &str) -> Option<String> {
            self.0.get(key).cloned()
        }
    }

    fn none() -> Map {
        Map(HashMap::new())
    }

    fn req(path: &str) -> Req<'_> {
        Req {
            method: "GET",
            path,
            host: Some("127.0.0.1:4000"),
            fetch_site: None,
            fetch_mode: None,
            fetch_dest: None,
            service_worker: None,
        }
    }

    /// `<tmp>/site` with an index, js, css and a sibling secret.
    fn fixture() -> (tempfile::TempDir, Site) {
        let tmp = tempfile::tempdir().unwrap();
        let base = dunce::canonicalize(tmp.path()).unwrap();
        let root = base.join("site");
        std::fs::create_dir_all(root.join("js")).unwrap();
        std::fs::create_dir_all(root.join("empty")).unwrap();
        std::fs::write(root.join("index.html"), "<body>hi</body>").unwrap();
        std::fs::write(root.join("js/app.js"), "import './util.js'").unwrap();
        std::fs::write(root.join("js/util.js"), "export {}").unwrap();
        std::fs::write(root.join("a b.css"), "p{}").unwrap();
        std::fs::write(root.join("style.css"), "disk{}").unwrap();
        std::fs::write(base.join("secret.txt"), "secret").unwrap();
        let site = Site {
            port: 4000,
            root: Some(root),
            entry: "/index.html".into(),
            alone_file: None,
        };
        (tmp, site)
    }

    fn bytes(r: &Resp) -> &[u8] {
        match &r.body {
            Body::Bytes(b) => b,
            Body::Events => panic!("events"),
        }
    }

    fn text(r: &Resp) -> String {
        String::from_utf8_lossy(bytes(r)).into_owned()
    }

    #[test]
    fn rejects_wrong_host() {
        let (_t, site) = fixture();
        for host in [Some("localhost:4000"), Some("127.0.0.1:4001"), None] {
            let r = respond(
                &Req {
                    host,
                    ..req("/index.html")
                },
                &site,
                None,
                &none(),
            );
            assert_eq!(r.status, 403);
        }
    }

    #[test]
    fn rejects_post() {
        let (_t, site) = fixture();
        let r = respond(
            &Req {
                method: "POST",
                ..req("/")
            },
            &site,
            None,
            &none(),
        );
        assert_eq!(r.status, 405);
    }

    #[test]
    fn rejects_cross_site_subresource() {
        let (_t, site) = fixture();
        for s in ["cross-site", "same-site"] {
            let r = Req {
                fetch_site: Some(s),
                fetch_mode: Some("no-cors"),
                ..req("/style.css")
            };
            assert_eq!(respond(&r, &site, None, &none()).status, 403);
        }
    }

    #[test]
    fn allows_cross_site_navigation() {
        let (_t, site) = fixture();
        let r = Req {
            fetch_site: Some("cross-site"),
            fetch_mode: Some("navigate"),
            ..req("/index.html")
        };
        assert_eq!(respond(&r, &site, None, &none()).status, 200);
    }

    #[test]
    fn allows_missing_fetch_headers_and_same_origin() {
        let (_t, site) = fixture();
        assert_eq!(
            respond(&req("/style.css"), &site, None, &none()).status,
            200
        );
        let r = Req {
            fetch_site: Some("same-origin"),
            fetch_mode: Some("cors"),
            ..req("/style.css")
        };
        assert_eq!(respond(&r, &site, None, &none()).status, 200);
    }

    #[test]
    fn serves_root_relative_and_nested_paths() {
        let (_t, site) = fixture();
        for (p, body) in [
            ("/js/app.js", "import './util.js'"),
            ("/js/util.js", "export {}"),
        ] {
            let r = respond(&req(p), &site, None, &none());
            assert_eq!(r.status, 200);
            assert_eq!(r.content_type, Some("text/javascript; charset=utf-8"));
            assert_eq!(bytes(&r), body.as_bytes());
        }
    }

    #[test]
    fn strips_query_and_decodes() {
        let (_t, site) = fixture();
        let r = respond(&req("/a%20b.css?v=2"), &site, None, &none());
        assert_eq!(r.status, 200);
        assert_eq!(bytes(&r), b"p{}");
    }

    #[test]
    fn refuses_traversal() {
        let (_t, site) = fixture();
        for p in [
            "/../secret.txt",
            "/%2e%2e/secret.txt",
            "/js/..%2f..%2fsecret.txt",
            "/js/%5c..%5csecret.txt",
        ] {
            assert_eq!(respond(&req(p), &site, None, &none()).status, 404, "{p}");
        }
    }

    #[test]
    fn refuses_link_out_of_root() {
        let (t, site) = fixture();
        let base = dunce::canonicalize(t.path()).unwrap();
        let link = site.root.as_ref().unwrap().join("out");
        #[cfg(windows)]
        crate::library::tests::junction(&link, &base);
        #[cfg(unix)]
        std::os::unix::fs::symlink(&base, &link).unwrap();
        assert_eq!(
            respond(&req("/out/secret.txt"), &site, None, &none()).status,
            404
        );
    }

    #[test]
    fn directory_serves_index() {
        let (_t, site) = fixture();
        let r = respond(&req("/"), &site, None, &none());
        assert_eq!(r.status, 200);
        assert_eq!(r.content_type, Some("text/html; charset=utf-8"));
        assert!(text(&r).contains("hi"));
    }

    #[test]
    fn directory_without_index_is_404() {
        let (_t, site) = fixture();
        assert_eq!(respond(&req("/empty/"), &site, None, &none()).status, 404);
    }

    #[test]
    fn overlay_wins_over_disk() {
        let (_t, site) = fixture();
        let css = site.root.as_ref().unwrap().join("style.css");
        let ov = Map(HashMap::from([(key(&css), "overlay{}".to_string())]));
        let r = respond(&req("/style.css"), &site, None, &ov);
        assert_eq!(bytes(&r), b"overlay{}");
    }

    #[test]
    fn html_gets_client_script() {
        let (_t, site) = fixture();
        let html = text(&respond(&req("/index.html"), &site, None, &none()));
        assert_eq!(html.matches(CLIENT_TAG).count(), 1);
        assert!(!html.contains(CLIENT));
        let js = text(&respond(&req("/js/app.js"), &site, None, &none()));
        assert!(!js.contains(CLIENT_TAG));
    }

    #[test]
    fn serves_client_script() {
        let (_t, site) = fixture();
        let alone = Site {
            port: 4000,
            root: None,
            entry: "/index.html".into(),
            alone_file: None,
        };
        for site in [&site, &alone] {
            let r = respond(&req("/__zukai/client.js"), site, None, &none());
            assert_eq!(r.status, 200);
            assert_eq!(r.content_type, Some("text/javascript; charset=utf-8"));
            assert_eq!(text(&r), CLIENT);
            // The same Host and Sec-Fetch rules as every other path.
            let wrong_host = Req {
                host: Some("localhost:4000"),
                ..req("/__zukai/client.js")
            };
            assert_eq!(respond(&wrong_host, site, None, &none()).status, 403);
            let cross = Req {
                fetch_site: Some("cross-site"),
                fetch_mode: Some("no-cors"),
                ..req("/__zukai/client.js")
            };
            assert_eq!(respond(&cross, site, None, &none()).status, 403);
        }
    }

    #[test]
    fn alone_site_serves_only_its_page() {
        let site = Site {
            port: 4000,
            root: None,
            entry: "/index.html".into(),
            alone_file: None,
        };
        let ov = Map(HashMap::from([(
            "scratchpad:x".to_string(),
            "<p>pad</p>".to_string(),
        )]));
        for p in ["/index.html", "/"] {
            let r = respond(&req(p), &site, Some("scratchpad:x"), &ov);
            assert_eq!(r.status, 200);
            let t = text(&r);
            assert_eq!(t, format!("<p>pad</p>{CLIENT_TAG}"));
        }
        assert_eq!(
            respond(&req("/x.css"), &site, Some("scratchpad:x"), &ov).status,
            404
        );
    }

    #[test]
    fn alone_file_falls_back_to_disk() {
        let (_t, fx) = fixture();
        let file = fx.root.as_ref().unwrap().join("index.html");
        let site = Site {
            port: 4000,
            root: None,
            entry: "/index.html".into(),
            alone_file: Some(file.clone()),
        };
        let r = respond(&req("/index.html"), &site, Some(&key(&file)), &none());
        assert_eq!(r.status, 200);
        assert_eq!(text(&r), format!("<body>hi{CLIENT_TAG}</body>"));
    }

    #[test]
    fn events_path_is_events() {
        let (_t, site) = fixture();
        let r = respond(&req("/__zukai/events"), &site, None, &none());
        assert!(matches!(r.body, Body::Events));
        assert_eq!(r.content_type, Some("text/event-stream"));
        let alone = Site {
            port: 4000,
            root: None,
            entry: "/index.html".into(),
            alone_file: None,
        };
        assert!(matches!(
            respond(&req("/__zukai/events"), &alone, None, &none()).body,
            Body::Events
        ));
    }

    #[test]
    fn every_2xx_has_a_content_type() {
        let (_t, site) = fixture();
        for p in ["/", "/js/app.js", "/style.css", "/__zukai/events"] {
            let r = respond(&req(p), &site, None, &none());
            assert!(r.content_type.is_some(), "{p}");
        }
    }

    #[test]
    fn html_404_respects_color_scheme() {
        let (_t, site) = fixture();
        let alone = Site {
            port: 4000,
            root: None,
            entry: "/index.html".into(),
            alone_file: Some(site.root.as_ref().unwrap().join("gone.html")),
        };
        let page = |r: &Resp| {
            assert_eq!(r.status, 404);
            assert_eq!(r.content_type, Some("text/html; charset=utf-8"));
            assert_eq!(text(r), NOT_FOUND_HTML);
        };
        assert!(NOT_FOUND_HTML.contains(r#"<meta name="color-scheme" content="light dark">"#));
        // By extension, by directory, and by navigation destination.
        for p in ["/gone.html", "/sub/Gone.HTM", "/empty/", "/gone/"] {
            page(&respond(&req(p), &site, None, &none()));
        }
        for dest in ["document", "iframe"] {
            let r = Req {
                fetch_dest: Some(dest),
                ..req("/gone")
            };
            page(&respond(&r, &site, None, &none()));
        }
        // A lone page whose file is gone.
        page(&respond(&req("/index.html"), &alone, None, &none()));
        // A missing script or image stays a bare 404.
        for (p, dest) in [("/gone.css", None), ("/gone.js", Some("script"))] {
            let r = respond(
                &Req {
                    fetch_dest: dest,
                    ..req(p)
                },
                &site,
                None,
                &none(),
            );
            assert_eq!(r.status, 404);
            assert_eq!(r.content_type, Some(TEXT));
            assert!(bytes(&r).is_empty());
        }
    }

    #[test]
    fn refuses_service_worker_scripts() {
        let (_t, site) = fixture();
        assert_eq!(
            respond(&req("/js/app.js"), &site, None, &none()).status,
            200
        );
        let header = Req {
            service_worker: Some("script"),
            ..req("/js/app.js")
        };
        assert_eq!(respond(&header, &site, None, &none()).status, 403);
        let dest = Req {
            fetch_dest: Some("serviceworker"),
            ..req("/js/app.js")
        };
        assert_eq!(respond(&dest, &site, None, &none()).status, 403);
    }

    #[test]
    fn directory_without_slash_redirects() {
        let (_t, site) = fixture();
        let root = site.root.as_ref().unwrap();
        std::fs::create_dir_all(root.join("sub dir")).unwrap();
        std::fs::write(root.join("sub dir/index.html"), "sub").unwrap();
        for (p, to) in [
            ("/sub%20dir", "/sub%20dir/"),
            ("/sub%20dir?v=1&x", "/sub%20dir/?v=1&x"),
            ("/js", "/js/"),
        ] {
            let r = respond(&req(p), &site, None, &none());
            assert_eq!(r.status, 301, "{p}");
            assert_eq!(r.location.as_deref(), Some(to), "{p}");
        }
        let r = respond(&req("/sub%20dir/"), &site, None, &none());
        assert_eq!((r.status, r.location.is_none()), (200, true));
        assert!(text(&r).starts_with("sub"));
        assert_eq!(respond(&req("/"), &site, None, &none()).status, 200);
        assert_eq!(respond(&req(""), &site, None, &none()).status, 200);
    }

    #[test]
    fn mime_table() {
        assert_eq!(mime(Path::new("a.wasm")), "application/wasm");
        assert_eq!(mime(Path::new("A.PNG")), "image/png");
        assert_eq!(mime(Path::new("a.bin")), "application/octet-stream");
    }
}
