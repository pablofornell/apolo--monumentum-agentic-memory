//! The export to the Open Knowledge Format 0.2: Markdown files with YAML frontmatter.

use crate::error::{Error, Result};
use crate::model::*;
use crate::store::{all, random};
use crate::{changes, pages, workspace};
use rusqlite::Connection;
use std::fmt::Write as _;
use std::fs;
use std::io::Write as _;
use std::path::Path;

/// A JSON string is also a YAML string, so no text can break the frontmatter.
fn yaml(text: &str) -> String {
    serde_json::Value::from(text).to_string()
}

fn time(conn: &Connection, at: i64) -> Result<String> {
    Ok(conn.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%SZ', ? / 1000, 'unixepoch')", [at], |row| row.get(0))?)
}

fn page_file(conn: &Connection, page: &Page) -> Result<String> {
    let mut out = String::from("---\n");
    let _ = writeln!(out, "type: {}\ntitle: {}\nstatus: {}", yaml(&page.r#type), yaml(&page.title), page.status);
    if let (Some(by), Some(at)) = (&page.verified_by, page.verified_at) {
        let _ = writeln!(out, "verified:\n  by: {}\n  at: {}", yaml(by), yaml(&time(conn, at)?));
    }
    let _ = writeln!(out, "timestamp: {}", yaml(&time(conn, page.updated_at)?));
    let sources = pages::source_infos(conn, &page.id)?;
    if !sources.is_empty() {
        out.push_str("sources:\n");
        for source in sources {
            let _ = writeln!(out, "  - ref: {}", yaml(&source.r#ref));
            if let (Some(title), Some(revision)) = (source.title, source.entry_revision) {
                let _ = writeln!(out, "    title: {}\n    revision: {revision}", yaml(&title));
            }
        }
    }
    let links = pages::links_out(conn, &page.id)?;
    if !links.is_empty() {
        out.push_str("links:\n");
        for link in links {
            let _ = writeln!(out, "  - to: {}\n    kind: {}", yaml(&link.address), link.kind);
        }
    }
    let _ = write!(out, "---\n\n{}\n", page.body.as_deref().unwrap_or_default());
    Ok(out)
}

fn is_link(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|data| data.file_type().is_symlink())
}

fn refuse_link(path: &Path) -> Result<()> {
    if is_link(path) {
        return Err(Error::invalid(
            format!("`{}` is a symbolic link. The export does not write through it.", path.display()),
            "Remove the link, or export into a different folder.",
        ));
    }
    Ok(())
}

/// Makes the folders of `path` below `dir`, and writes the file. `dir` can be a link, but nothing below it:
/// a link there could send the text to a place that nobody expects. A reader never sees half of a file.
fn write_file(dir: &Path, path: &Path, text: &str) -> Result<()> {
    let mut folder = dir.to_path_buf();
    for part in path.parent().into_iter().flat_map(Path::components) {
        folder.push(part);
        refuse_link(&folder)?;
        fs::create_dir_all(&folder)?;
    }
    let file = dir.join(path);
    refuse_link(&file)?;
    let new = folder.join(format!(".{}.new", random(12)?));
    let mut options = fs::OpenOptions::new();
    let written = options
        .write(true)
        .create_new(true)
        .open(&new)
        .and_then(|mut out| out.write_all(text.as_bytes()))
        .and_then(|()| fs::rename(&new, &file));
    if written.is_err() {
        let _ = fs::remove_file(&new);
    }
    Ok(written?)
}

pub fn export(conn: &Connection, actor: &Actor, dir: &Path, name: Option<&str>) -> Result<ExportReport> {
    let scope = workspace::scope(conn, actor, name)?;
    let names = all(
        conn,
        "SELECT name FROM workspace WHERE ?1 IS NULL OR name IN (SELECT value FROM json_each(?1)) ORDER BY name",
        [&scope],
        |row| row.get::<_, String>(0),
    )?;
    fs::create_dir_all(dir)?;
    let mut count = 0;
    for name in &names {
        let folder = Path::new(name);
        let list = all(
            conn,
            "SELECT * FROM memory WHERE kind = 'page' AND workspace = ? ORDER BY name",
            [name],
            pages::from_row,
        )?;
        let mut index = format!("# {name}\n\n{}\n\n", workspace::get(conn, name)?.purpose);
        for page in &list {
            let file = folder.join(format!("{}.md", page.address));
            write_file(dir, &file, &page_file(conn, page)?)?;
            let title = page.title.replace('[', "(").replace(']', ")");
            let status = if page.status == PageStatus::Stable { String::new() } else { format!(" ({})", page.status) };
            let _ = writeln!(index, "- [{title}]({}.md){status}", page.address);
        }
        write_file(dir, &folder.join("index.md"), &index)?;
        let mut log = format!("# Changes of {name}\n\n");
        for [day, id, author, state, note] in changes::history(conn, name)? {
            let note = note.split_whitespace().collect::<Vec<_>>().join(" ");
            let _ = writeln!(log, "- {day} `{id}` {state}, {author}: {note}");
        }
        write_file(dir, &folder.join("log.md"), &log)?;
        count += list.len();
    }
    Ok(ExportReport { workspaces: names, pages: count })
}
