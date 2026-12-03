//! HTML preview: one loopback site per Preview root, serving a page with
//! the UI's unsaved text (overlays) over the files on disk.

pub mod inject;
pub mod root;
pub mod serve;
pub mod server;

use std::collections::HashMap;
use std::fmt::Write;
use std::io;
use std::path::{Component, MAIN_SEPARATOR, Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::files::FileError;
use crate::files::commands::blocking;
use crate::files::grants::key;
use root::{Broad, RootChoice, choose_root};
use serve::{Overlays, Site};
use server::{IDLE_CLOSE, Idle, SiteHandle, start_site};

/// Where a lone page is served.
const ALONE_PAGE: &str = "/index.html";

/// What a Preview shows, as the UI names it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewSite {
    /// `http://127.0.0.1:<port>/<path relative to the root>`.
    pub url: String,
    /// `http://127.0.0.1:<port>`.
    pub origin: String,
    /// The Preview root, or `None` for a page served alone.
    pub root: Option<String>,
    /// The broad folder refused as a root, for the notice.
    pub refused: Option<String>,
}

struct Overlay {
    text: String,
    /// The path as the UI sent it, so the overlay can still be cleared
    /// once that path is no longer granted (renamed, folder removed).
    ui_path: Option<String>,
}

/// Unsaved text by key: `grants::key(canonical path)` or `scratchpad:<id>`.
#[derive(Default)]
pub struct OverlayMap(Mutex<HashMap<String, Overlay>>);

impl OverlayMap {
    fn map(&self) -> MutexGuard<'_, HashMap<String, Overlay>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The key of the overlay set for the UI's path `ui_path`.
    fn key_of(&self, ui_path: &str) -> Option<String> {
        self.map()
            .iter()
            .find(|(_, o)| o.ui_path.as_deref() == Some(ui_path))
            .map(|(k, _)| k.clone())
    }
}

impl Overlays for OverlayMap {
    fn get(&self, key: &str) -> Option<String> {
        self.map().get(key).map(|o| o.text.clone())
    }
}

type Sites = Mutex<HashMap<String, Arc<SiteHandle>>>;

fn lock(sites: &Sites) -> MutexGuard<'_, HashMap<String, Arc<SiteHandle>>> {
    sites.lock().unwrap_or_else(|e| e.into_inner())
}

/// Managed state: the overlays and the running sites. A site starts on the
/// first `preview_open` for its root and closes, freeing its port, once no
/// page has listened and nothing has asked it for anything for
/// `IDLE_CLOSE`; opening it again starts it on a new port. Its watcher runs
/// only while a page listens (`server::Watch`). Overlays outlive sites.
pub struct Previews {
    overlays: Arc<OverlayMap>,
    /// By `grants::key(root)`, or `alone:<page key>` for a lone page.
    sites: Arc<Sites>,
    idle_after: Duration,
}

impl Default for Previews {
    fn default() -> Self {
        Previews::with_idle(IDLE_CLOSE)
    }
}

impl Previews {
    /// Sites close after `idle_after` unused (tests use a short one).
    pub fn with_idle(idle_after: Duration) -> Self {
        Previews {
            overlays: Arc::default(),
            sites: Arc::default(),
            idle_after,
        }
    }

    fn sites(&self) -> MutexGuard<'_, HashMap<String, Arc<SiteHandle>>> {
        lock(&self.sites)
    }

    #[cfg(test)]
    pub fn site_count(&self) -> usize {
        self.sites().len()
    }

    /// Closes the site `site_key` on `port` if it's still unused since
    /// `seen`. Under the sites lock, so `site()` either hands it out first
    /// (counting as use: it stays) or finds it gone and starts a new one.
    fn idle(&self, site_key: String) -> Idle {
        let sites = Arc::downgrade(&self.sites);
        let close = move |port: u16, seen: u64| {
            let Some(sites) = sites.upgrade() else {
                return true;
            };
            let closed = {
                let mut map = lock(&sites);
                match map.get(&site_key) {
                    Some(h) if h.local_addr().port() == port => {
                        if !h.idle_since(seen) {
                            return false;
                        }
                        map.remove(&site_key)
                    }
                    // Replaced, or a site that lost the race to start.
                    _ => return true,
                }
            };
            // Stops its listener, after the lock is released.
            drop(closed);
            true
        };
        Idle {
            after: self.idle_after,
            close: Arc::new(close),
        }
    }

    /// The origin of the site `site_key`, started with `site()` if new.
    fn site(
        &self,
        site_key: String,
        alone_page: Option<String>,
        site: impl FnOnce() -> Site,
    ) -> Result<String, FileError> {
        if let Some(h) = self.sites().get(&site_key) {
            // Handed out again: not idle.
            h.touch();
            return Ok(h.origin());
        }
        // Started without the lock: binding takes a moment, and overlay
        // pushes must not wait for it.
        let idle = self.idle(site_key.clone());
        let ours = Arc::new(start_site(
            site(),
            alone_page,
            self.overlays.clone(),
            Some(idle),
        )?);
        // Another call may have started the same site meanwhile: the first
        // one in wins, so a root keeps one origin. Ours stops when dropped,
        // after the lock is released.
        let kept = self
            .sites()
            .entry(site_key)
            .or_insert_with(|| ours.clone())
            .clone();
        Ok(kept.origin())
    }

    fn handles(&self) -> Vec<Arc<SiteHandle>> {
        self.sites().values().cloned().collect()
    }

    /// The site for `file` (canonical), as `choice` (`choose_root`) says.
    pub fn open_file(&self, file: &Path, choice: RootChoice) -> Result<PreviewSite, FileError> {
        match choice {
            RootChoice::Folder(root) => {
                let rel = file
                    .strip_prefix(&root)
                    .map_err(|_| other("the page is outside its Preview root"))?;
                let path = url_path(rel)?;
                let origin = self.site(key(&root), None, || Site {
                    port: 0,
                    root: Some(root.clone()),
                    entry: path.clone(),
                    alone_file: None,
                })?;
                Ok(PreviewSite {
                    url: format!("{origin}{path}"),
                    origin,
                    root: Some(root.to_string_lossy().into_owned()),
                    refused: None,
                })
            }
            RootChoice::Alone { refused } => {
                let page = key(file);
                let origin = self.site(format!("alone:{page}"), Some(page), || Site {
                    port: 0,
                    root: None,
                    entry: ALONE_PAGE.into(),
                    alone_file: Some(file.to_path_buf()),
                })?;
                Ok(PreviewSite {
                    url: format!("{origin}{ALONE_PAGE}"),
                    origin,
                    root: None,
                    refused: Some(refused.to_string_lossy().into_owned()),
                })
            }
        }
    }

    /// A Scratchpad's lone page, served from its overlay.
    pub fn open_scratchpad(&self, id: &str) -> Result<PreviewSite, FileError> {
        let page = format!("scratchpad:{id}");
        let origin = self.site(format!("alone:{page}"), Some(page), || Site {
            port: 0,
            root: None,
            entry: ALONE_PAGE.into(),
            alone_file: None,
        })?;
        Ok(PreviewSite {
            url: format!("{origin}{ALONE_PAGE}"),
            origin,
            root: None,
            refused: None,
        })
    }

    /// Stops every site's watcher, so Zukai can rename, move or trash a
    /// folder holding a Preview root or lone page (Windows). See `resume`.
    pub fn pause(&self) {
        for h in self.handles() {
            h.pause();
        }
    }

    /// Watches again after `pause`, for sites with a page listening.
    pub fn resume(&self) {
        for h in self.handles() {
            h.resume();
        }
    }

    /// `preview_overlay`, with `check` the grant check. Setting needs the
    /// grant; clearing never does: an overlay whose path is no longer
    /// granted is found by the path the UI set it with.
    fn overlay(
        &self,
        target: Target,
        check: impl Fn(&str) -> Result<PathBuf, FileError>,
        text: Option<String>,
    ) -> Result<(), FileError> {
        match (target, text) {
            (Target::Scratchpad(id), text) => self.store(&format!("scratchpad:{id}"), None, text),
            (Target::Path(p), Some(text)) => {
                let k = key(&check(&p)?);
                self.store(&k, Some(p), Some(text));
            }
            (Target::Path(p), None) => {
                let k = match check(&p) {
                    Ok(file) => Some(key(&file)),
                    Err(_) => self.overlays.key_of(&p),
                };
                if let Some(k) = k {
                    self.store(&k, None, None);
                }
            }
        }
        Ok(())
    }

    /// `store` without a UI path.
    #[cfg(test)]
    pub fn set_overlay(&self, k: &str, text: Option<String>) {
        self.store(k, None, text);
    }

    /// Sets or clears the overlay `k` (recording the UI's path for it), then
    /// reloads every site that serves it: each Folder site whose root holds
    /// it, and the lone page `alone:<k>`.
    fn store(&self, k: &str, ui_path: Option<String>, text: Option<String>) {
        {
            let mut map = self.overlays.map();
            match text {
                Some(text) => map.insert(k.to_owned(), Overlay { text, ui_path }),
                None => map.remove(k),
            };
        }
        let alone = format!("alone:{k}");
        for (site_key, h) in self.sites().iter() {
            // A Folder site's key is its root's key; an `alone:` key is
            // never a path, so `under` can't match it.
            if *site_key == alone || under(k, site_key) {
                h.reload();
            }
        }
    }
}

fn other(why: &str) -> FileError {
    FileError::Io(io::Error::other(why.to_owned()))
}

/// True if the key `k` is `root_key` or a path under it.
fn under(k: &str, root_key: &str) -> bool {
    match k.strip_prefix(root_key) {
        Some("") => true,
        Some(rest) => root_key.ends_with(MAIN_SEPARATOR) || rest.starts_with(MAIN_SEPARATOR),
        None => false,
    }
}

/// `/` plus `rel`'s parts, each percent-encoded.
fn url_path(rel: &Path) -> Result<String, FileError> {
    let mut out = String::new();
    for part in rel.components() {
        let Component::Normal(name) = part else {
            return Err(other("the page path isn't plain"));
        };
        let name = name
            .to_str()
            .ok_or_else(|| other("path is not valid UTF-8"))?;
        out.push('/');
        for b in name.bytes() {
            if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                out.push(b as char);
            } else {
                let _ = write!(out, "%{b:02X}");
            }
        }
    }
    if out.is_empty() {
        out.push('/');
    }
    Ok(out)
}

enum Target {
    Path(String),
    Scratchpad(String),
}

impl Target {
    fn new(path: Option<String>, scratchpad: Option<String>) -> Result<Target, FileError> {
        match (path, scratchpad) {
            (Some(p), None) => Ok(Target::Path(p)),
            (None, Some(id)) => Ok(Target::Scratchpad(id)),
            _ => Err(FileError::Io(io::Error::new(
                io::ErrorKind::InvalidInput,
                "give exactly one of path or scratchpad",
            ))),
        }
    }
}

#[tauri::command]
pub async fn preview_open(
    app: AppHandle,
    path: Option<String>,
    scratchpad: Option<String>,
) -> Result<PreviewSite, FileError> {
    let target = Target::new(path, scratchpad)?;
    let handle = app.clone();
    blocking(app, move |g| {
        let previews = handle.state::<Previews>();
        match target {
            Target::Path(p) => {
                let file = g.check(&p)?;
                let granted = g.root_of(&file);
                // Slot 0 is the Library; any other granted root is Added.
                let is_library = match (&granted, g.root()) {
                    (Some(r), Some(lib)) => key(r) == key(&lib),
                    _ => false,
                };
                let choice = choose_root(&file, granted.as_deref(), is_library, &Broad::system());
                previews.open_file(&file, choice)
            }
            Target::Scratchpad(id) => previews.open_scratchpad(&id),
        }
    })
    .await
}

/// `text` sets the overlay (the path must be granted); `None` clears it (on
/// save, close or revert), even once the path is no longer granted.
#[tauri::command]
pub async fn preview_overlay(
    app: AppHandle,
    path: Option<String>,
    scratchpad: Option<String>,
    text: Option<String>,
) -> Result<(), FileError> {
    let target = Target::new(path, scratchpad)?;
    let handle = app.clone();
    blocking(app, move |g| {
        handle
            .state::<Previews>()
            .overlay(target, |p| g.check(p), text)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_path_encodes_each_segment() {
        let rel = Path::new("sub dir").join("a#b?.html");
        assert_eq!(url_path(&rel).unwrap(), "/sub%20dir/a%23b%3F.html");
        assert_eq!(url_path(Path::new("café.html")).unwrap(), "/caf%C3%A9.html");
        assert_eq!(
            url_path(Path::new("a-b_c.~x.html")).unwrap(),
            "/a-b_c.~x.html"
        );
    }

    #[test]
    fn under_compares_whole_parts() {
        let sep = std::path::MAIN_SEPARATOR;
        let root = format!("{sep}p{sep}proj");
        assert!(under(&root, &root));
        assert!(under(&format!("{root}{sep}a.css"), &root));
        assert!(!under(&format!("{root}ect{sep}a.css"), &root));
        assert!(!under("scratchpad:x", &root));
        let drive = format!("{sep}");
        assert!(under(&format!("{sep}a.css"), &drive));
    }

    #[test]
    fn target_needs_exactly_one() {
        assert!(matches!(
            Target::new(Some("a".into()), None),
            Ok(Target::Path(p)) if p == "a"
        ));
        assert!(matches!(
            Target::new(None, Some("x".into())),
            Ok(Target::Scratchpad(id)) if id == "x"
        ));
        for (p, s) in [(None, None), (Some("a".into()), Some("x".into()))] {
            let e = Target::new(p, s).err().unwrap();
            assert_eq!(serde_json::to_value(e).unwrap()["kind"], "io");
        }
    }

    #[test]
    fn preview_site_json_is_camel_case() {
        let v = serde_json::to_value(PreviewSite {
            url: "u".into(),
            origin: "o".into(),
            root: None,
            refused: Some("r".into()),
        })
        .unwrap();
        assert_eq!(
            v,
            serde_json::json!({"url": "u", "origin": "o", "root": null, "refused": "r"})
        );
    }

    #[test]
    fn clear_overlay_after_grant_lost() {
        let tmp = tempfile::tempdir().unwrap();
        let root = crate::files::grants::canonical(tmp.path()).unwrap();
        let css = root.join("a.css");
        std::fs::write(&css, "disk{}").unwrap();
        let previews = Previews::default();
        previews
            .open_file(&css, RootChoice::Folder(root.clone()))
            .unwrap();
        let ui = css.to_string_lossy().into_owned();
        let granted = |p: &str| Ok(Path::new(p).to_path_buf());
        let lost = |_: &str| Err(FileError::NotGranted);
        let k = key(&css);

        previews
            .overlay(Target::Path(ui.clone()), granted, Some("x{}".into()))
            .unwrap();
        assert_eq!(previews.overlays.get(&k).as_deref(), Some("x{}"));
        // Setting still needs the grant.
        assert!(matches!(
            previews.overlay(Target::Path(ui.clone()), lost, Some("y{}".into())),
            Err(FileError::NotGranted)
        ));
        assert_eq!(previews.overlays.get(&k).as_deref(), Some("x{}"));

        let mut rx = previews.sites().get(&key(&root)).unwrap().subscribe();
        previews.overlay(Target::Path(ui), lost, None).unwrap();
        assert_eq!(previews.overlays.get(&k), None);
        assert!(rx.try_recv().is_ok(), "no reload broadcast");
    }

    #[test]
    fn clear_overlay_with_grant_uses_checked_key() {
        let previews = Previews::default();
        let file = std::env::temp_dir().join("zukai-preview-clear.css");
        let k = key(&file);
        let checked = {
            let file = file.clone();
            move |_: &str| Ok(file.clone())
        };
        // The UI may spell the path differently from its canonical form.
        previews
            .overlay(
                Target::Path("ui-spelling".into()),
                checked.clone(),
                Some("x".into()),
            )
            .unwrap();
        assert_eq!(previews.overlays.get(&k).as_deref(), Some("x"));
        previews
            .overlay(Target::Path("other-spelling".into()), checked, None)
            .unwrap();
        assert_eq!(previews.overlays.get(&k), None);
    }
}
