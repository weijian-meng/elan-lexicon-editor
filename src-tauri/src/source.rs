use serde_json::{Map, Value};
use std::path::Path;
use std::process::Command;

use crate::lexicon::parse_xml;

#[derive(serde::Deserialize, Debug)]
#[serde(tag = "type")]
pub enum Source {
    #[serde(rename = "object")]
    Object { data: Option<Value> },
    #[serde(rename = "disk")]
    Disk { path: String },
    #[serde(rename = "git")]
    Git { path: String, rev: Option<String> },
}

pub fn resolve_source(src: &Source) -> Result<Value, String> {
    match src {
        Source::Object { data } => {
            if let Some(data) = data {
                if let Some(lexicon) = data.get("lexicon") {
                    Ok(lexicon.clone())
                } else {
                    Ok(data.clone())
                }
            } else {
                Ok(Value::Object(Map::new()))
            }
        }
        Source::Disk { path } => {
            let content = std::fs::read_to_string(path).map_err(|err| err.to_string())?;
            parse_lexicon_source(&content)
        }
        Source::Git { path, rev } => {
            let rev = rev.as_deref().unwrap_or("HEAD");
            let path = Path::new(path);
            let workdir = path.parent().ok_or("Invalid path")?;
            let workdir = if workdir.as_os_str().is_empty() {
                Path::new(".")
            } else {
                workdir
            };
            let workdir_str = workdir.to_str().ok_or("Invalid path string")?;

            let top_output = Command::new("git")
                .args(["-C", workdir_str, "rev-parse", "--show-toplevel"])
                .output()
                .map_err(|err| err.to_string())?;

            if !top_output.status.success() {
                return Err(String::from_utf8_lossy(&top_output.stderr).to_string());
            }
            let top = String::from_utf8_lossy(&top_output.stdout)
                .trim()
                .to_string();

            let full_path = workdir
                .canonicalize()
                .map_err(|err| err.to_string())?
                .join(path.file_name().ok_or("Invalid file name")?);
            let top_path = std::fs::canonicalize(&top).map_err(|err| err.to_string())?;
            let rel = full_path
                .strip_prefix(&top_path)
                .map_err(|err| err.to_string())?;
            let rel_str = rel
                .iter()
                .map(|part| part.to_str().ok_or("Invalid path string"))
                .collect::<Result<Vec<_>, _>>()?
                .join("/");

            let show_arg = format!("{}:{}", rev, rel_str);
            let blob = Command::new("git")
                .args(["-C", &top, "show", &show_arg])
                .output()
                .map_err(|err| err.to_string())?;

            if !blob.status.success() {
                return Err(String::from_utf8_lossy(&blob.stderr).to_string());
            }

            let content = String::from_utf8_lossy(&blob.stdout).to_string();
            parse_lexicon_source(&content)
        }
    }
}

fn parse_lexicon_source(content: &str) -> Result<Value, String> {
    let mut parsed = parse_xml(content).map_err(|err| err.to_string())?;
    parsed
        .as_object_mut()
        .and_then(|root| root.remove("lexicon"))
        .filter(Value::is_object)
        .ok_or_else(|| "The comparison source has no lexicon root.".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_source_reads_the_committed_file_even_when_worktree_copy_is_gone() {
        let repo = tempfile::tempdir().unwrap();
        let git = |args: &[&str]| {
            let output = Command::new("git")
                .current_dir(repo.path())
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        git(&["init", "--quiet"]);
        let relative = "fixture directory/lexicon.xml";
        let path = repo.path().join(relative);
        std::fs::create_dir(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            "<lexicon><entry id=\"e\"><lexical-unit>committed</lexical-unit></entry></lexicon>",
        )
        .unwrap();
        git(&["add", "--", relative]);
        git(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.hooksPath=/dev/null",
            "commit",
            "--quiet",
            "-m",
            "Fixture",
        ]);
        std::fs::remove_file(&path).unwrap();
        let lexicon = resolve_source(&Source::Git {
            path: path.to_str().unwrap().into(),
            rev: Some("HEAD".into()),
        })
        .unwrap();
        assert_eq!(lexicon["entry"][0]["lexical-unit"][0], "committed");
    }

    #[test]
    fn unrelated_xml_cannot_be_used_as_an_empty_baseline() {
        assert!(parse_lexicon_source("<unrelated/>").is_err());
    }
}
