//! HTML preview: one loopback site per Preview root, serving a page with
//! the UI's unsaved text (overlays) over the files on disk.

pub mod inject;
pub mod root;
pub mod serve;
pub mod server;

use std::collections::HashMap;
use std::fmt::Write;
use std::io;
use std::path::{Component, MAIN_SEPARATOR, Path};
use std::sync::{Arc, Mutex, MutexGuard};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::files::FileError;
use crate::files::commands::blocking;
use crate::files::grants::key;
use root::{Broad, RootChoice, choose_root};
use serve::{Overlays, Site};
use server::{SiteHandle, start_site};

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

/// Unsaved text by key: `grants::key(canonical path)` or `scratchpad:<id>`.
#[derive(Default)]
pub struct OverlayMap(Mutex<HashMap<String, String>>);

impl OverlayMap {
    fn map(&self) -> MutexGuard<'_, HashMap<String, String>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

impl Overlays for OverlayMap {
    fn get(&self, key: &str) -> Option<String> {
        self.map().get(key).cloned()
    }
}

/// Managed state: the overlays and the running sites. A site starts on the
/// first `preview_open` for its root and runs until quit.
#[derive(Default)]
pub struct Previews {
    overlays: Arc<OverlayMap>,
    /// By `grants::key(root)`, or `alone:<page key>` for a lone page.
    sites: Mutex<HashMap<String, SiteHandle>>,
}

impl Previews {
    fn sites(&self) -> MutexGuard<'_, HashMap<String, SiteHandle>> {
        self.sites.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The origin of the site `site_key`, started with `site()` if new.
    fn site(
        &self,
        site_key: String,
        alone_page: Option<String>,
        site: impl FnOnce() -> Site,
    ) -> Result<String, FileError> {
        let mut sites = self.sites();
        if let Some(h) = sites.get(&site_key) {
            return Ok(h.origin());
        }
        let h = start_site(site(), alone_page, self.overlays.clone())?;
        let origin = h.origin();
        sites.insert(site_key, h);
        Ok(origin)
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

    /// Sets (`Some`) or clears (`None`) the overlay `k`, then reloads every
    /// site that serves it: each Folder site whose root holds it, and the
    /// lone page `alone:<k>`.
    pub fn set_overlay(&self, k: &str, text: Option<String>) {
        {
            let mut map = self.overlays.map();
            match text {
                Some(t) => map.insert(k.to_owned(), t),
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
                let choice = choose_root(&file, g.root_of(&file).as_deref(), &Broad::system());
                previews.open_file(&file, choice)
            }
            Target::Scratchpad(id) => previews.open_scratchpad(&id),
        }
    })
    .await
}

/// `text` sets the overlay; `None` clears it (on save, close or revert).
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
        let k = match target {
            Target::Path(p) => key(&g.check(&p)?),
            Target::Scratchpad(id) => format!("scratchpad:{id}"),
        };
        handle.state::<Previews>().set_overlay(&k, text);
        Ok(())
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
}
