//! Which folder a Preview serves: the project around an HTML file, so its
//! relative assets resolve, without serving a broad folder like Downloads.

use std::path::{Path, PathBuf};

use crate::files::grants::{canonical, key};
use crate::library::added::is_mount_point;

/// Folders too broad to serve for a file that isn't in a granted root.
pub struct Broad {
    pub home: Option<PathBuf>,
    /// Desktop, downloads and documents.
    pub named: Vec<PathBuf>,
}

impl Broad {
    pub fn system() -> Broad {
        let canon = |p: Option<PathBuf>| p.and_then(|p| canonical(&p).ok());
        Broad {
            home: canon(dirs::home_dir()),
            named: [
                dirs::desktop_dir(),
                dirs::download_dir(),
                dirs::document_dir(),
            ]
            .into_iter()
            .filter_map(canon)
            .collect(),
        }
    }

    /// True if `dir` (canonical) is a drive or volume root, the home folder
    /// or one of the named folders.
    pub fn refuses(&self, dir: &Path) -> bool {
        if dir.parent().is_none() || is_mount_point(dir) {
            return true;
        }
        let k = key(dir);
        self.home.iter().chain(&self.named).any(|b| key(b) == k)
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum RootChoice {
    Folder(PathBuf),
    /// Only the file itself may be served; `refused` is the broad folder.
    Alone {
        refused: PathBuf,
    },
}

/// `file` canonical; `granted` = the granted root holding it
/// (`Grants::root_of`), if any; `granted_is_library` = that root is the
/// Library (`Grants::root`), not an Added folder.
pub fn choose_root(
    file: &Path,
    granted: Option<&Path>,
    granted_is_library: bool,
    broad: &Broad,
) -> RootChoice {
    let dir = file.parent().unwrap_or(file);
    let Some(root) = granted else {
        // A root the user didn't choose: refuse broad folders.
        return if broad.refuses(dir) {
            RootChoice::Alone {
                refused: dir.to_path_buf(),
            }
        } else {
            RootChoice::Folder(dir.to_path_buf())
        };
    };
    let root_key = key(root);
    // Nearest folder with `.git`, searching up but never above the root.
    // The Library's own `.git` (git sync) doesn't make it one project; an
    // Added folder's does.
    for d in dir.ancestors() {
        let k = key(d);
        let library = granted_is_library && k == root_key;
        if !library && d.join(".git").exists() {
            return RootChoice::Folder(d.to_path_buf());
        }
        if k == root_key || d.parent().is_none() {
            break;
        }
    }
    // No repository: the top-level folder of the root holding the file.
    let top = dir
        .strip_prefix(root)
        .ok()
        .and_then(|rel| rel.components().next())
        .map(|c| root.join(c.as_os_str()))
        .unwrap_or_else(|| root.to_path_buf());
    RootChoice::Folder(top)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn canon(p: &Path) -> PathBuf {
        canonical(p).unwrap()
    }

    fn setup() -> (tempfile::TempDir, PathBuf, Broad) {
        let tmp = tempfile::tempdir().unwrap();
        let base = canon(tmp.path());
        let home = base.join("home");
        let dl = home.join("Downloads");
        fs::create_dir_all(&dl).unwrap();
        let broad = Broad {
            home: Some(home),
            named: vec![dl],
        };
        (tmp, base, broad)
    }

    fn file_in(dir: &Path, name: &str) -> PathBuf {
        fs::create_dir_all(dir).unwrap();
        let f = dir.join(name);
        fs::write(&f, "<html></html>").unwrap();
        f
    }

    #[test]
    fn granted_file_uses_nearest_git_folder() {
        let (_t, base, broad) = setup();
        let r = base.join("R");
        fs::create_dir_all(r.join("proj/.git")).unwrap();
        let f = file_in(&r.join("proj/site"), "index.html");
        assert_eq!(
            choose_root(&f, Some(&r), false, &broad),
            RootChoice::Folder(r.join("proj"))
        );
    }

    #[test]
    fn git_search_stops_at_granted_root() {
        let (_t, base, broad) = setup();
        fs::create_dir_all(base.join(".git")).unwrap();
        let r = base.join("R");
        let f = file_in(&r.join("proj/site"), "index.html");
        assert_eq!(
            choose_root(&f, Some(&r), false, &broad),
            RootChoice::Folder(r.join("proj"))
        );
    }

    #[test]
    fn granted_file_without_git_uses_top_level_folder() {
        let (_t, base, broad) = setup();
        let r = base.join("R");
        let f = file_in(&r.join("proj/site"), "index.html");
        assert_eq!(
            choose_root(&f, Some(&r), false, &broad),
            RootChoice::Folder(r.join("proj"))
        );
    }

    #[test]
    fn file_directly_in_granted_root_uses_root() {
        let (_t, base, broad) = setup();
        let r = base.join("R");
        let f = file_in(&r, "index.html");
        assert_eq!(
            choose_root(&f, Some(&r), false, &broad),
            RootChoice::Folder(r.clone())
        );
    }

    #[test]
    fn outside_file_uses_its_folder() {
        let (_t, base, broad) = setup();
        let f = file_in(&base.join("X/site"), "index.html");
        assert_eq!(
            choose_root(&f, None, false, &broad),
            RootChoice::Folder(base.join("X/site"))
        );
    }

    #[test]
    fn outside_file_in_broad_folder_is_alone() {
        let (_t, base, broad) = setup();
        let dl = base.join("home").join("Downloads");
        let f = file_in(&dl, "r.html");
        assert_eq!(
            choose_root(&f, None, false, &broad),
            RootChoice::Alone { refused: dl }
        );
        let home = base.join("home");
        let f = file_in(&home, "r.html");
        assert_eq!(
            choose_root(&f, None, false, &broad),
            RootChoice::Alone { refused: home }
        );
    }

    #[test]
    fn drive_root_is_alone() {
        let broad = Broad {
            home: None,
            named: vec![],
        };
        assert!(broad.refuses(Path::new("/")));
        #[cfg(windows)]
        assert!(broad.refuses(Path::new(r"C:\")));
    }

    #[test]
    fn library_root_git_is_ignored() {
        // A Library kept in git (sync on): its own .git is not a project.
        let (_t, base, broad) = setup();
        let r = base.join("Library");
        fs::create_dir_all(r.join(".git")).unwrap();
        let f = file_in(&r.join("proj/site"), "index.html");
        assert_eq!(
            choose_root(&f, Some(&r), true, &broad),
            RootChoice::Folder(r.join("proj"))
        );
        // A repository inside the Library still counts.
        fs::create_dir_all(r.join("proj/.git")).unwrap();
        assert_eq!(
            choose_root(&f, Some(&r), true, &broad),
            RootChoice::Folder(r.join("proj"))
        );
        let f = file_in(&r.join("notes/deep"), "a.html");
        assert_eq!(
            choose_root(&f, Some(&r), true, &broad),
            RootChoice::Folder(r.join("notes"))
        );
        // A page directly in the Library: the Library is the top.
        let f = file_in(&r, "top.html");
        assert_eq!(
            choose_root(&f, Some(&r), true, &broad),
            RootChoice::Folder(r.clone())
        );
    }

    #[test]
    fn added_folder_root_git_counts() {
        // An Added folder that is a repository serves as one project.
        let (_t, base, broad) = setup();
        let r = base.join("Repo");
        fs::create_dir_all(r.join(".git")).unwrap();
        let f = file_in(&r.join("proj/site"), "index.html");
        assert_eq!(
            choose_root(&f, Some(&r), false, &broad),
            RootChoice::Folder(r.clone())
        );
    }
}
