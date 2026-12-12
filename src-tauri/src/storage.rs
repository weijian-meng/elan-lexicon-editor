use crate::lexicon::validate::check_xml;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{self, Write};
use std::path::Path;
use tempfile::NamedTempFile;

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SaveResult {
    Saved { version: String },
    Conflict,
    Incomplete { message: String },
}

fn version(path: &Path, data: &[u8]) -> String {
    let mut digest = Sha256::new();
    digest.update(path.as_os_str().as_encoded_bytes());
    digest.update([0]);
    digest.update(data);
    format!("{:x}", digest.finalize())
}

pub fn read(path: &Path) -> io::Result<(String, String)> {
    let target = path.canonicalize()?;
    let content = fs::read_to_string(&target)?;
    let stamp = version(&target, content.as_bytes());
    Ok((content, stamp))
}

// Always stage on the same filesystem. Dropping the temporary file on any
// failure before persist leaves the destination untouched.
pub fn stage(path: &Path, bytes: &[u8]) -> io::Result<NamedTempFile> {
    let mut temp = NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    Ok(temp)
}

pub fn save(
    path: &Path,
    content: &str,
    expected: Option<&str>,
    allow_incomplete: bool,
) -> Result<SaveResult, String> {
    if let Some(message) = check_xml(content)? {
        if !allow_incomplete {
            return Ok(SaveResult::Incomplete { message });
        }
    }
    write_checked(path, content.as_bytes(), expected)
        .map_err(|e| format!("{}: {e}", path.display()))
}

fn write_checked(path: &Path, bytes: &[u8], expected: Option<&str>) -> io::Result<SaveResult> {
    // Resolve the final symlink as well as parent symlinks. Never replace a link.
    let target = match path.canonicalize() {
        Ok(target) if expected.is_some() => target,
        Ok(_) => return Ok(SaveResult::Conflict),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            if expected.is_some() || path.symlink_metadata().is_ok() {
                return Ok(SaveResult::Conflict);
            }
            path.parent()
                .unwrap()
                .canonicalize()?
                .join(path.file_name().unwrap())
        }
        Err(e) => return Err(e),
    };
    let temp = stage(&target, bytes)?;
    if let Some(expected) = expected {
        let meta = match target.metadata() {
            Ok(m) => m,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(SaveResult::Conflict),
            Err(e) => return Err(e),
        };
        if meta.permissions().readonly() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "File is read-only",
            ));
        }
        temp.as_file().set_permissions(meta.permissions())?;
        // Compare actual bytes immediately before replacement, even if size
        // and modification time are unchanged.
        if version(&target, &fs::read(&target)?) != expected || path.canonicalize()? != target {
            return Ok(SaveResult::Conflict);
        }
        temp.persist(&target)?;
    } else if let Err(error) = temp.persist_noclobber(&target) {
        if error.error.kind() == io::ErrorKind::AlreadyExists {
            return Ok(SaveResult::Conflict);
        }
        return Err(error.error);
    }
    Ok(SaveResult::Saved {
        version: version(&target, bytes),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const XML: &str = "<lexicon><header><name>A</name></header></lexicon>";

    #[test]
    fn refuses_changed_missing_and_unexpected_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.xml");
        let SaveResult::Saved { version } = save(&path, XML, None, false).unwrap() else {
            panic!()
        };
        assert_eq!(version, read(&path).unwrap().1);
        assert_eq!(save(&path, XML, None, false).unwrap(), SaveResult::Conflict);
        let changed = XML.replace(">A<", ">B<");
        fs::write(&path, &changed).unwrap();
        assert_eq!(
            save(&path, XML, Some(&version), false).unwrap(),
            SaveResult::Conflict
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), changed);
        fs::remove_file(&path).unwrap();
        assert_eq!(
            save(&path, XML, Some(&version), false).unwrap(),
            SaveResult::Conflict
        );
        assert!(!path.exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn invalid_or_unconfirmed_input_never_replaces_good_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.xml");
        fs::write(&path, XML).unwrap();
        let stamp = read(&path).unwrap().1;
        let draft = XML.replace("</lexicon>", "<entry id='e'/></lexicon>");
        assert!(save(&path, "<lexicon>", Some(&stamp), true).is_err());
        assert!(matches!(
            save(&path, &draft, Some(&stamp), false),
            Ok(SaveResult::Incomplete { .. })
        ));
        assert_eq!(fs::read_to_string(&path).unwrap(), XML);
        assert!(matches!(
            save(&path, &draft, Some(&stamp), true),
            Ok(SaveResult::Saved { .. })
        ));
    }

    #[cfg(unix)]
    #[test]
    fn follows_symlinks_preserves_mode_and_rejects_retargeting() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("data.xml");
        let link = dir.path().join("link.xml");
        fs::write(&path, XML).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        symlink("data.xml", &link).unwrap();
        let stamp = read(&link).unwrap().1;
        let changed = XML.replace(">A<", ">C<");
        let SaveResult::Saved { version } = save(&link, &changed, Some(&stamp), false).unwrap()
        else {
            panic!()
        };
        assert!(link.is_symlink());
        assert_eq!(fs::read_to_string(&path).unwrap(), changed);
        assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o640);
        fs::remove_file(&link).unwrap();
        fs::write(dir.path().join("other.xml"), changed).unwrap();
        symlink("other.xml", &link).unwrap();
        assert_eq!(
            save(&link, XML, Some(&version), false).unwrap(),
            SaveResult::Conflict
        );
    }
}
