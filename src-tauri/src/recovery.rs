// One locked slot per running editor. OS locks are released on process exit,
// including a crash. A second window must never replace another editor's work.
use crate::storage::stage;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;

pub struct Slot {
    _lock: File,
    path: PathBuf,
}

type Recovery = Mutex<Option<Slot>>;

fn try_lock(path: &Path) -> io::Result<Option<File>> {
    let mut options = OpenOptions::new();
    options.create(true).read(true).write(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(0);
    }
    let lock = match options.open(path) {
        #[cfg(windows)]
        Err(e) if e.raw_os_error() == Some(32) => return Ok(None),
        result => result?,
    };
    #[cfg(unix)]
    {
        use rustix::fs::{flock, FlockOperation};
        match flock(&lock, FlockOperation::NonBlockingLockExclusive) {
            Err(rustix::io::Errno::WOULDBLOCK) => return Ok(None),
            result => result?,
        }
    }
    Ok(Some(lock))
}

impl Slot {
    fn claim(dir: &Path, fresh: bool) -> io::Result<Self> {
        fs::create_dir_all(dir)?;
        // Check all existing slots for abandoned work before using an empty one.
        let mut empty = None;
        for index in 0u32.. {
            let key = dir.join(index.to_string());
            let lock_path = key.with_extension("lock");
            if !lock_path.try_exists()? && empty.is_some() {
                break;
            }
            let Some(lock) = try_lock(&lock_path)? else {
                continue;
            };
            let slot = Slot {
                _lock: lock,
                path: key.with_extension("json"),
            };
            if slot.path.try_exists()? {
                if !fresh {
                    return Ok(slot);
                }
            } else if fresh || empty.is_none() {
                if fresh {
                    return Ok(slot);
                }
                empty = Some(slot);
            }
        }
        empty.ok_or_else(|| io::Error::other("No recovery slot available"))
    }

    fn read(&self) -> io::Result<Option<String>> {
        match fs::read_to_string(&self.path) {
            Ok(text) => Ok(Some(text)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        }
    }

    fn write(&self, data: Option<&str>) -> io::Result<()> {
        if let Some(text) = data {
            stage(&self.path, text.as_bytes())?.persist(&self.path)?;
        } else if self.path.try_exists()? {
            fs::remove_file(&self.path)?;
        }
        Ok(())
    }
}

#[tauri::command]
pub fn start_recovery(
    app: tauri::AppHandle,
    state: tauri::State<Recovery>,
    fresh: bool,
) -> Result<Option<String>, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("recovery");
    let mut current = state.lock().map_err(|e| e.to_string())?;
    if fresh || current.is_none() {
        *current = Some(Slot::claim(&dir, fresh).map_err(|e| e.to_string())?);
    }
    current.as_ref().unwrap().read().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn write_recovery(
    state: tauri::State<'_, Recovery>,
    data: Option<String>,
) -> Result<(), String> {
    state
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .ok_or("Recovery is unavailable")?
        .write(data.as_deref())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn independent_sessions_recover_after_exit_and_respect_deferral() {
        let dir = tempfile::tempdir().unwrap();
        let claim = |fresh| Slot::claim(dir.path(), fresh).unwrap();
        let first = claim(false);
        first.write(Some("draft")).unwrap();
        let second = claim(false);
        assert_eq!(second.read().unwrap(), None);
        second.write(Some("other draft")).unwrap();
        drop(first);
        let recovery = claim(false);
        assert_eq!(recovery.read().unwrap().as_deref(), Some("draft"));
        let later = claim(true);
        assert_eq!(later.read().unwrap(), None);
        drop(recovery);
        let reopened = claim(false);
        reopened.write(None).unwrap();
        assert_eq!(reopened.read().unwrap(), None);
        drop(reopened);
        drop(second);
        assert_eq!(claim(false).read().unwrap().as_deref(), Some("other draft"));
    }
}
