//! The data folder (projects, images, models), written so that a kill loses nothing.
//! A file and its .json (an image or a model and its type) are replaced as a pair: both are written as
//! <name>.new, then <id>.commit says they are complete, then they are renamed. After a kill the pair is
//! finished if the commit mark is there, else thrown away.

use crate::json::{self, Doc};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// Bytes written between two syncs of an upload, so that dirty pages do not pile up in memory.
pub const SYNC_EVERY: usize = 8 << 20;

pub fn sync_dir(dir: &Path) -> io::Result<()> {
    File::open(dir)?.sync_all()
}

fn write_synced(path: &Path, data: &[u8]) -> io::Result<()> {
    let mut f = File::create(path)?;
    f.write_all(data)?;
    f.sync_all()
}

/// write_atomic(), but synced: the file, then the folder. The content is the parts, one after another.
pub fn write_atomic(dir: &Path, name: &str, parts: &[&[u8]]) -> io::Result<()> {
    let tmp = dir.join(format!("{name}.tmp"));
    File::create(&tmp)
        .and_then(|mut f| {
            parts.iter().try_for_each(|p| f.write_all(p))?;
            f.sync_all()
        })
        .and_then(|()| fs::rename(&tmp, dir.join(name)))
        .inspect_err(|_| {
            let _ = fs::remove_file(&tmp);
        })?;
    sync_dir(dir)
}

/// A file being uploaded; removed again unless it is taken.
pub struct Upload {
    pub path: PathBuf,
    file: File,
    unsynced: usize,
    taken: bool,
}

impl Upload {
    pub fn new(dir: &Path) -> io::Result<Upload> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let path = dir.join(format!(".upload-{}-{}.tmp", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        let file = File::create_new(&path)?;
        Ok(Upload { path, file, unsynced: 0, taken: false })
    }

    pub fn write(&mut self, data: &[u8]) -> io::Result<()> {
        self.file.write_all(data)?;
        self.unsynced += data.len();
        if self.unsynced >= SYNC_EVERY {
            self.file.sync_data()?;
            self.unsynced = 0;
        }
        Ok(())
    }

    pub fn finish(&mut self) -> io::Result<()> {
        self.file.sync_all()
    }
}

impl Drop for Upload {
    fn drop(&mut self) {
        if !self.taken {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Finishes or throws away a pair that was being replaced. Call with the store's lock held.
pub fn recover(dir: &Path, id: &str) -> io::Result<()> {
    settle(dir, id, false)
}

/// `live`: the pair was committed just now, by the caller, and goes in whatever the clocks say.
fn settle(dir: &Path, id: &str, live: bool) -> io::Result<()> {
    let mark = dir.join(format!("{id}.commit"));
    let committed = mark.try_exists()?;
    // (the mark is the last thing written: a file changed after it was written by Python, after a kill)
    let marked = fs::metadata(&mark).and_then(|m| m.modified()).ok();
    let mut renamed = false;
    for ext in ["bin", "json"] {
        let (new, old) = (dir.join(format!("{id}.{ext}.new")), dir.join(format!("{id}.{ext}")));
        if !new.try_exists()? {
            continue;
        }
        let later = fs::metadata(&old).and_then(|m| m.modified()).is_ok_and(|t| marked.is_some_and(|m| t > m));
        if committed && (live || !later) {
            fs::rename(&new, &old)?;
            renamed = true;
        } else {
            remove(&new)?;
        }
    }
    if renamed {
        sync_dir(dir)?;
    }
    if committed {
        remove(&mark)?;
    }
    Ok(())
}

/// Replaces <id>.bin and <id>.json. Call with the store's lock held.
pub fn put_pair(dir: &Path, id: &str, mut upload: Upload, meta: &[u8]) -> io::Result<()> {
    recover(dir, id)?;
    let new = |ext: &str| dir.join(format!("{id}.{ext}.new"));
    let prepared = fs::rename(&upload.path, new("bin"))
        .and_then(|()| {
            upload.taken = true;
            write_synced(&new("json"), meta)
        })
        .and_then(|()| sync_dir(dir))
        .and_then(|()| write_synced(&dir.join(format!("{id}.commit")), b""));
    if let Err(e) = prepared {
        // nothing was replaced: throw the new pair away
        let _ = remove(&dir.join(format!("{id}.commit")));
        let _ = remove(&new("bin"));
        let _ = remove(&new("json"));
        return Err(e);
    }
    sync_dir(dir)?;
    settle(dir, id, true)
}

pub fn delete_pair(dir: &Path, id: &str) -> io::Result<()> {
    // the mark goes first, so that no half pair is brought back
    remove(&dir.join(format!("{id}.commit")))?;
    recover(dir, id)?;
    remove(&dir.join(format!("{id}.bin")))?;
    remove(&dir.join(format!("{id}.json")))?;
    sync_dir(dir)
}

/// What a kill left behind: unfinished uploads and pairs.
pub fn clean_up(dir: &Path) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let Ok(name) = entry?.file_name().into_string() else { continue };
        if name.starts_with(".upload-") && name.ends_with(".tmp") {
            remove(&dir.join(&name))?;
        } else if let Some(id) = name.strip_suffix(".commit") {
            recover(dir, id)?;
        } else if let Some(id) = name.strip_suffix(".bin.new").or_else(|| name.strip_suffix(".json.new")) {
            recover(dir, id)?;
        }
    }
    Ok(())
}

/// Path.exists(): missing is false; another failure is an error, never "no file".
pub fn exists(path: &Path) -> io::Result<bool> {
    match fs::metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if matches!(e.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => Ok(false),
        Err(e) => Err(e),
    }
}

pub fn read_file(path: &Path) -> io::Result<Vec<u8>> {
    let mut out = Vec::new();
    let file = File::open(path)?;
    // a pipe or a device would block or never end
    if !file.metadata()?.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    (&file).take(64 << 20).read_to_end(&mut out)?;
    Ok(out)
}

/// The text of a data file as JSON; an error for one that cannot be read or is not JSON.
pub fn read_json(path: &Path) -> Result<Doc, ()> {
    json::loads_file(read_file(path).map_err(|_| ())?).map_err(|_| ())
}
