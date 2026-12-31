//! The routes: projects, plan images, 3D models, lights, room climate, TV and blinds.

use crate::client::Upstream;
use crate::files::{self, Opened, Static, detail};
use crate::home::{Failure, SmartHome, Tv, lock};
use crate::http::{Body, BodyError, Request, Response};
use crate::json::{self, Doc, Kind, Node};
use crate::{py, store};
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_PROJECT: usize = 5 << 20;
const MAX_IMAGE: u64 = 25 << 20;
const MAX_MODEL: u64 = 50 << 20;
/// The most of a switch request (Python reads any size).
const MAX_COMMAND: usize = 1 << 20;
const MODEL_TYPES: [&str; 3] = ["model/gltf-binary", "model/gltf+json", "application/octet-stream"];
const FOREVER: &str = "max-age=31536000, immutable";
/// Project files kept parsed, so that many readers share one copy: at most this many, and this large together.
const KEPT: usize = 2;
const KEPT_BYTES: u64 = 12 << 20;
/// A switch request up to this size is kept in memory while it arrives; a longer one goes to a file.
const SMALL_COMMAND: usize = 16 << 10;

/// A project file as it was read, and its answer once someone asked for it.
struct Loaded {
    doc: Doc,
    answer: OnceLock<Option<Arc<Vec<u8>>>>,
}

type Stamp = (u64, u64, i64, i64, i64, i64, u64);

fn stamp(m: &std::fs::Metadata) -> Stamp {
    (m.dev(), m.ino(), m.mtime(), m.mtime_nsec(), m.ctime(), m.ctime_nsec(), m.len())
}

fn project_answer(body: Arc<Vec<u8>>) -> Response {
    Response {
        status: 200,
        headers: vec![("cache-control", b"no-store".to_vec()), ("content-type", b"application/json".to_vec())],
        body: crate::http::Content::Bytes(body),
    }
}

enum Stored {
    Missing,
    Broken,
    Project(Arc<Loaded>),
}

/// The body of a switch request. The guard is held while a long one is used.
struct Command<'a> {
    text: Vec<u8>,
    held: Option<std::sync::MutexGuard<'a, ()>>,
}

pub struct App {
    data: PathBuf,
    mounted: Option<Static>,
    pub home: SmartHome,
    pub tv: Tv,
    /// Held while the data folder changes.
    saving: Mutex<()>,
    loaded: Mutex<Vec<(Stamp, Arc<Loaded>)>>,
    /// Project answers that are still being sent, shared with whoever asks for the same file version.
    sending: Mutex<Vec<(Stamp, Weak<Vec<u8>>)>>,
    /// Listing reads every project file whole: one at a time.
    listing: Mutex<()>,
    /// Long switch requests are read back from their file one at a time.
    long_command: Mutex<()>,
}

#[derive(Clone, Copy)]
enum Route {
    Health,
    List,
    GetProject,
    GetMeta,
    PutProject,
    PutBg,
    GetBg,
    DeleteBg,
    PutModel,
    GetModel,
    Blind,
    Devices,
    Light,
    Climate,
    TvState,
    TvSwitch,
}

/// In the order they are tried; "*" is one part of the path.
const ROUTES: [(&str, &str, Route); 16] = [
    ("GET", "/api/health", Route::Health),
    ("GET", "/api/projects", Route::List),
    ("GET", "/api/projects/*", Route::GetProject),
    ("GET", "/api/projects/*/meta", Route::GetMeta),
    ("PUT", "/api/projects/*", Route::PutProject),
    ("PUT", "/api/projects/*/bg", Route::PutBg),
    ("GET", "/api/projects/*/bg", Route::GetBg),
    ("DELETE", "/api/projects/*/bg", Route::DeleteBg),
    ("PUT", "/api/models/*", Route::PutModel),
    ("GET", "/api/models/*", Route::GetModel),
    ("POST", "/api/home/blind", Route::Blind),
    ("GET", "/api/home/devices", Route::Devices),
    ("POST", "/api/home/light", Route::Light),
    ("GET", "/api/home/climate", Route::Climate),
    ("GET", "/api/home/tv", Route::TvState),
    ("POST", "/api/home/tv", Route::TvSwitch),
];

/// The value of "*" if the path fits. As with Python's "$", one line break may follow a fixed last part.
fn fits<'a>(pattern: &str, path: &'a str) -> Option<&'a str> {
    let fixed_end = |path: &'a str, end: &str| path.strip_suffix(end).or_else(|| path.strip_suffix('\n')?.strip_suffix(end));
    match pattern.split_once('*') {
        None => fixed_end(path, pattern).filter(|rest| rest.is_empty()),
        Some((before, after)) => {
            let rest = path.strip_prefix(before)?;
            let value = if after.is_empty() { rest } else { fixed_end(rest, after)? };
            (!value.is_empty() && !value.contains('/')).then_some(value)
        }
    }
}

/// Whether the mounted folder takes this path (its pattern "^/(.*)$" stops at line breaks).
fn mount_fits(path: &str) -> bool {
    path.starts_with('/') && !path.strip_suffix('\n').unwrap_or(path).contains('\n')
}

fn check_pid(pid: &str) -> bool {
    (1..=40).contains(&pid.len()) && pid.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn check_id(id: &str) -> bool {
    (1..=40).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn unreadable_project() -> Response {
    detail(500, "the stored project cannot be read; nothing was changed")
}

fn unwritable_project() -> Response {
    detail(500, "the stored project holds NaN, Infinity or a broken character")
}

fn not_saved() -> Response {
    detail(500, "the server could not write its data; nothing was saved")
}

fn not_project() -> Response {
    detail(400, "not a Home 3D project")
}

fn too_big_project() -> Response {
    detail(413, "project too big")
}

/// The value of the query parameter as FastAPI reads it (the last one wins).
fn query(req: &Request, name: &str) -> Option<String> {
    let decode = |s: &str| {
        let hex = |b: u8| char::from(b).to_digit(16);
        let b = s.as_bytes();
        let (mut out, mut i) = (Vec::with_capacity(b.len()), 0);
        while i < b.len() {
            if b[i] == b'%'
                && let (Some(h), Some(l)) = (b.get(i + 1).copied().and_then(hex), b.get(i + 2).copied().and_then(hex))
            {
                out.push((h * 16 + l) as u8);
                i += 3;
            } else {
                out.push(if b[i] == b'+' { b' ' } else { b[i] });
                i += 1;
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    };
    req.query
        .split('&')
        .filter(|p| !p.is_empty())
        .map(|p| p.split_once('=').unwrap_or((p, "")))
        .filter(|(k, _)| decode(k) == name)
        .map(|(_, v)| decode(v))
        .next_back()
}

/// Reads an upload into a temporary file in `dir`. Err(None): the disk failed; the body is then unread.
/// Ok(None): empty or longer than `limit` (read to its end, nothing kept).
fn receive(dir: &Path, body: &mut Body, limit: u64, sniff: &mut (Vec<u8>, Option<u8>)) -> Result<io::Result<Option<store::Upload>>, BodyError> {
    let mut upload = None;
    let mut size = 0u64;
    let mut failed = None;
    while let Some(part) = body.next()? {
        size = size.saturating_add(part.len() as u64);
        if size > limit || failed.is_some() {
            upload = None;
            continue;
        }
        let want = 4usize.saturating_sub(sniff.0.len());
        sniff.0.extend_from_slice(&part[..part.len().min(want)]);
        sniff.1 = sniff.1.or_else(|| part.iter().copied().find(|b| !matches!(b, 9..=13 | b' ')));
        let written = match &mut upload {
            Some(u) => store::Upload::write(u, &part),
            None => store::Upload::new(dir).and_then(|mut u| {
                u.write(&part)?;
                upload = Some(u);
                Ok(())
            }),
        };
        if let Err(e) = written {
            failed = Some(e);
            upload = None;
        }
    }
    if size == 0 || size > limit {
        return Ok(Ok(None));
    }
    Ok(match (failed, upload) {
        (None, Some(mut u)) => u.finish().map(|()| Some(u)),
        (Some(e), _) => Err(e),
        (None, None) => Err(io::ErrorKind::Other.into()),
    })
}

impl App {
    pub fn new(data: PathBuf, dist: PathBuf, home: SmartHome, tv: Tv) -> io::Result<App> {
        for folder in ["projects", "images", "models"] {
            std::fs::create_dir_all(data.join(folder))?;
            store::clean_up(&data.join(folder))?;
        }
        let mounted = if store::exists(&dist)? {
            if !dist.is_dir() {
                return Err(io::Error::other("HOME3D_DIST is not a folder"));
            }
            Some(Static::new(dist))
        } else {
            None
        };
        Ok(App { data, mounted, home, tv, saving: Mutex::new(()), loaded: Mutex::new(Vec::new()), sending: Mutex::new(Vec::new()), listing: Mutex::new(()), long_command: Mutex::new(()) })
    }

    pub fn handle(&self, req: &Request, body: &mut Body) -> Result<Response, BodyError> {
        let mut response = self.route(req, body)?;
        let html = response.headers.iter().any(|h| h.0 == "content-type" && h.1.starts_with(b"text/html"));
        if html {
            response.headers.retain(|h| h.0 != "cache-control");
            response.headers.push(("cache-control", b"no-cache".to_vec())); // always the newest app after a deploy
        }
        Ok(response)
    }

    fn route(&self, req: &Request, body: &mut Body) -> Result<Response, BodyError> {
        let path = req.path.as_str();
        let mut partial = None;
        for (method, pattern, route) in ROUTES {
            if let Some(value) = fits(pattern, path) {
                if method == req.method {
                    return self.run(route, value, req, body);
                }
                partial = partial.or(Some(method));
            }
        }
        if let Some(folder) = self.mounted.as_ref().filter(|_| mount_fits(path)) {
            return Ok(folder.respond(req));
        }
        if let Some(method) = partial {
            return Ok(detail(405, "Method Not Allowed").header("allow", method));
        }
        if path != "/" {
            // redirect_slashes
            let other = if path.ends_with('/') { path.trim_end_matches('/').to_string() } else { format!("{path}/") };
            let known = ROUTES.iter().any(|r| fits(r.1, &other).is_some()) || (self.mounted.is_some() && mount_fits(&other));
            if known {
                return Ok(files::redirect(req, &other, false));
            }
        }
        Ok(detail(404, "Not Found"))
    }

    fn run(&self, route: Route, value: &str, req: &Request, body: &mut Body) -> Result<Response, BodyError> {
        let bad_pid = || detail(400, "bad project id");
        let bad_model = || detail(400, "bad model id");
        Ok(match route {
            Route::Health => Response::json(200, b"{\"ok\":true}".to_vec()),
            Route::List => self.list(),
            Route::GetProject | Route::GetMeta | Route::GetBg | Route::DeleteBg | Route::PutProject | Route::PutBg
                if !check_pid(value) =>
            {
                // FastAPI looks for the query parameter first
                if matches!(route, Route::PutBg) && query(req, "img").is_none() { missing_img() } else { bad_pid() }
            }
            Route::GetProject => self.get_project(value),
            Route::GetMeta => self.get_meta(value),
            Route::PutProject => self.put_project(value, body)?,
            Route::PutBg => self.put_bg(value, req, body)?,
            Route::GetBg => self.get_pair(req, "images", value, "no image"),
            Route::DeleteBg => self.delete_bg(value),
            Route::PutModel | Route::GetModel if !check_id(value) => bad_model(),
            Route::PutModel => self.put_model(value, req, body)?,
            Route::GetModel => self.get_pair(req, "models", value, "no model"),
            Route::Blind => match self.command(body)? {
                Ok(Command { text, held: _held }) => blind(text),
                Err(refused) => refused,
            },
            Route::Devices => self.devices(),
            Route::Light => self.light(body)?,
            Route::Climate => self.climate(),
            Route::TvState => self.tv_state(),
            Route::TvSwitch => self.tv_switch(body)?,
        })
    }

    /// The project file, parsed once for all who read the same version of it.
    fn stored(&self, path: &Path) -> Stored {
        let mut loaded = lock(&self.loaded);
        let meta = match std::fs::metadata(path) {
            Ok(m) => m,
            Err(e) if matches!(e.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => return Stored::Missing,
            Err(_) => return Stored::Broken,
        };
        let key = stamp(&meta);
        if let Some((_, found)) = loaded.iter().find(|l| l.0 == key) {
            return Stored::Project(found.clone());
        }
        // room first, so that the old copy and the new one are not both held
        loaded.retain(|l| l.0.1 != key.1);
        while !loaded.is_empty() && (loaded.len() >= KEPT || loaded.iter().map(|l| l.0.6).sum::<u64>() + key.6 > KEPT_BYTES) {
            loaded.remove(0);
        }
        let Ok(doc) = store::read_json(path) else { return Stored::Broken };
        let found = Arc::new(Loaded { doc, answer: OnceLock::new() });
        loaded.push((key, found.clone()));
        Stored::Project(found)
    }

    fn project_path(&self, pid: &str) -> PathBuf {
        self.data.join("projects").join(format!("{pid}.json"))
    }

    fn list(&self) -> Response {
        let _listing = lock(&self.listing);
        let folder = self.data.join("projects");
        let Ok(entries) = std::fs::read_dir(&folder) else { return detail(500, "the projects cannot be listed") };
        let mut names: Vec<_> = entries.flatten().map(|e| e.file_name()).filter(|n| n.as_encoded_bytes().ends_with(b".json")).collect();
        names.sort();
        let mut out = Vec::new();
        for name in names {
            let Some(name) = name.to_str() else { return detail(500, "a project file has a name that is not text") };
            let Ok(text) = store::read_file(&folder.join(name)) else { continue };
            let doc = match json::loads_file(text) {
                Ok(d) => d,
                Err(json::Error::Invalid) => continue,
                Err(json::Error::TooDeep) => return detail(500, &format!("the project file {name} is nested too deeply")),
            };
            let d = doc.root();
            if !d.is_dict() {
                return detail(500, &format!("the project file {name} is not a project"));
            }
            let (Some(rev), Some(updated)) = (d.get("rev"), d.get("updated")) else { continue };
            let stem = name.strip_suffix(".json").filter(|s| !s.is_empty()).unwrap_or(name);
            let (Ok(rev), Ok(updated)) = (answer_of(rev), answer_of(updated)) else { return unwritable_project() };
            out.push(json::object(&[("id", json::quoted(stem)), ("rev", rev), ("updated", updated)]));
        }
        Response::json(200, json::array(&out))
    }

    fn get_project(&self, pid: &str) -> Response {
        let path = self.project_path(pid);
        // held until the answer is noted, so that many who ask at once build it once
        let mut sending = lock(&self.sending);
        sending.retain(|s| s.1.strong_count() > 0);
        let key = std::fs::metadata(&path).ok().map(|m| stamp(&m));
        if let Some(body) = sending.iter().find(|s| Some(s.0) == key).and_then(|s| s.1.upgrade()) {
            return project_answer(body);
        }
        let loaded = match self.stored(&path) {
            Stored::Missing => return detail(404, "no project yet"),
            Stored::Broken => return unreadable_project(),
            Stored::Project(l) => l,
        };
        let root = loaded.doc.root();
        if matches!(root.kind(), Kind::Null) {
            return detail(404, "no project yet");
        }
        let answer = loaded.answer.get_or_init(|| answer_of(root).ok().map(Arc::new));
        let Some(body) = answer else { return unwritable_project() };
        if let Some(key) = key {
            sending.push((key, Arc::downgrade(body)));
        }
        project_answer(body.clone())
    }

    fn get_meta(&self, pid: &str) -> Response {
        let loaded = match self.stored(&self.project_path(pid)) {
            Stored::Missing => return detail(404, "no project yet"),
            Stored::Broken => return unreadable_project(),
            Stored::Project(l) => l,
        };
        let d = loaded.doc.root();
        if matches!(d.kind(), Kind::Null) {
            return detail(404, "no project yet");
        }
        let (Some(rev), Some(updated)) = (d.get("rev"), d.get("updated")) else { return unreadable_project() };
        let (Ok(rev), Ok(updated)) = (answer_of(rev), answer_of(updated)) else { return unwritable_project() };
        Response::json(200, json::object(&[("rev", rev), ("updated", updated)])).header("cache-control", "no-store")
    }

    fn put_project(&self, pid: &str, body: &mut Body) -> Result<Response, BodyError> {
        // to a file first: many large saves at once must not all be in memory
        let folder = self.data.join("projects");
        let mut size = 0;
        let mut upload = match store::Upload::new(&folder) {
            Ok(u) => u,
            Err(_) => return Ok(not_saved()),
        };
        let mut failed = false;
        while let Some(part) = body.next()? {
            size += part.len();
            if size <= MAX_PROJECT && !failed {
                failed = upload.write(&part).is_err();
                            }
        }
        if size > MAX_PROJECT {
            return Ok(too_big_project());
        }
        if failed {
            return Ok(not_saved());
        }
        let _saving = lock(&self.saving);
        let Ok(text) = store::read_file(&upload.path) else { return Ok(not_saved()) };
        drop(upload);
        Ok(self.save(pid, text))
    }

    /// The rev rule. Call with the saving lock held.
    fn save(&self, pid: &str, text: Vec<u8>) -> Response {
        let Ok(req) = json::loads(text) else { return not_project() };
        let req = req.root();
        if !req.is_dict() {
            return not_project();
        }
        let base = match req.get("base_rev").map(|n| n.kind()) {
            None => Some("0".to_string()),
            Some(Kind::Int(n)) => Some(n.to_string()),
            Some(Kind::Float(f)) => py::float_to_int_text(f),
            Some(Kind::Bool(b)) => Some(u8::from(b).to_string()),
            Some(Kind::Str(s)) => py::int_text(&s),
            _ => None,
        };
        let (Some(base), Some(project)) = (base, req.get("project")) else { return not_project() };
        if !project.is_dict() || !project.get("walls").is_some_and(|w| w.is_list()) {
            return not_project();
        }
        let mut text = Vec::new();
        if project.write(&mut text, true).is_err() {
            return not_project();
        }
        // what could be saved but never sent again is refused here
        let text = match json::loads_file(text) {
            Ok(d) if !d.not_finite && !d.lone_surrogate => d.into_text(),
            _ => return detail(400, "the project holds NaN, Infinity or a broken character; nothing was saved"),
        };
        let path = self.project_path(pid);
        let current = match self.stored(&path) {
            Stored::Missing => None,
            Stored::Broken => return unreadable_project(),
            Stored::Project(l) => Some(l),
        };
        let mut rev = "1".to_string();
        if let Some(current) = current.as_ref().map(|c| c.doc.root()).filter(|c| !matches!(c.kind(), Kind::Null)) {
            let Some(stored) = current.get("rev") else { return unreadable_project() };
            // (in Python 2.0 == 2 and True == 1)
            let (same, next) = match stored.kind() {
                Kind::Int(n) => (*n == *base, py::add_one(n)),
                Kind::Float(f) => (py::float_to_int_text(f).is_some_and(|i| f.fract() == 0.0 && i == base), py::float_repr(f + 1.0)),
                Kind::Bool(b) => (u8::from(b).to_string() == base, (u8::from(b) + 1).to_string()),
                _ => (false, String::new()),
            };
            if !same {
                let Some(updated) = current.get("updated") else { return unreadable_project() };
                let (Ok(rev), Ok(updated)) = (answer_of(stored), answer_of(updated)) else { return unwritable_project() };
                return Response::json(409, json::object(&[("rev", rev), ("updated", updated)]));
            }
            rev = next;
        }
        drop(current);
        let updated = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs()).to_string();
        let head = format!("{{\"rev\":{rev},\"updated\":{updated},\"project\":");
        if store::write_atomic(&self.data.join("projects"), &format!("{pid}.json"), &[head.as_bytes(), &text, b"}"]).is_err() {
            return not_saved();
        }
        Response::json(200, json::object(&[("rev", rev.into_bytes()), ("updated", updated.into_bytes())]))
    }

    fn put_bg(&self, pid: &str, req: &Request, body: &mut Body) -> Result<Response, BodyError> {
        let Some(img) = query(req, "img") else { return Ok(missing_img()) };
        if !check_id(&img) {
            return Ok(detail(400, "bad image id"));
        }
        let kind = req.header("content-type").unwrap_or("");
        if !kind.starts_with("image/") {
            return Ok(detail(415, "send an image"));
        }
        let folder = self.data.join("images");
        let upload = match receive(&folder, body, MAX_IMAGE, &mut (Vec::new(), None))? {
            Ok(Some(u)) => u,
            Ok(None) => return Ok(detail(413, "image too big (max 25 MB)")),
            Err(_) => return Ok(not_saved()),
        };
        // json.dumps of the latin-1 header text
        let mut meta = b"{\"type\": ".to_vec();
        let _ = json::write_str(kind.as_bytes(), &mut meta, true);
        meta.extend_from_slice(format!(", \"img\": \"{img}\"}}").as_bytes());
        let _saving = lock(&self.saving);
        Ok(match store::put_pair(&folder, pid, upload, &meta) {
            Ok(()) => Response::json(200, json::object(&[("img", json::quoted(&img))])),
            Err(_) => not_saved(),
        })
    }

    fn put_model(&self, mid: &str, req: &Request, body: &mut Body) -> Result<Response, BodyError> {
        let kind = req.header("content-type").unwrap_or("").split(';').next().unwrap_or("");
        if !MODEL_TYPES.contains(&kind.trim_matches(|c: char| py::is_space(c.into()))) {
            return Ok(detail(415, "send a .glb or .gltf file"));
        }
        let too_big = || detail(413, "model too big (max 50 MB)");
        let announced = req.header("content-length").map(|v| v.parse::<u64>().unwrap_or(u64::MAX));
        if announced.is_some_and(|n| n > MAX_MODEL) {
            return Ok(too_big());
        }
        let folder = self.data.join("models");
        let mut sniff = (Vec::new(), None);
        let upload = match receive(&folder, body, MAX_MODEL, &mut sniff)? {
            Ok(Some(u)) => u,
            Ok(None) => return Ok(too_big()),
            Err(_) => return Ok(not_saved()),
        };
        let kind = if sniff.0 == b"glTF" {
            "model/gltf-binary"
        } else if sniff.1 == Some(b'{') {
            "model/gltf+json"
        } else {
            return Ok(detail(415, "not a GLB or glTF file"));
        };
        let _saving = lock(&self.saving);
        Ok(match store::put_pair(&folder, mid, upload, format!("{{\"type\": \"{kind}\"}}").as_bytes()) {
            Ok(()) => Response::json(200, json::object(&[("model", json::quoted(mid))])),
            Err(_) => not_saved(),
        })
    }

    /// GET of an image or a model.
    fn get_pair(&self, req: &Request, folder: &str, id: &str, none: &str) -> Response {
        let folder = self.data.join(folder);
        let (file, meta) = (folder.join(format!("{id}.bin")), folder.join(format!("{id}.json")));
        let broken = || detail(500, "the stored file cannot be read");
        // both are opened under the lock, so that they belong together
        let (opened, text) = {
            let _saving = lock(&self.saving);
            if store::recover(&folder, id).is_err() {
                return broken();
            }
            match (store::exists(&file), store::exists(&meta)) {
                (Ok(true), Ok(true)) => {}
                (Ok(_), Ok(_)) => return detail(404, none),
                _ => return broken(),
            }
            (Opened::new(&file), store::read_json(&meta))
        };
        let (Ok(opened), Ok(text)) = (opened, text) else { return broken() };
        // the media type: a string, or null for a guess from the name; sent as a latin-1 header
        let kind = match text.root().get("type").map(|n| n.kind()) {
            Some(Kind::Str(s)) => {
                let latin1: Option<Vec<u8>> = json::codes(&s).map(|c| u8::try_from(c).ok()).collect();
                let Some(value) = latin1 else { return broken() };
                let text: String = value.iter().map(|&b| char::from(b)).collect();
                files::with_charset(&text).chars().map(|c| c as u8).collect()
            }
            Some(Kind::Null) => files::type_of(&file).into_bytes(),
            _ => return broken(),
        };
        // the address carries the id of the content, so the file can be cached for good
        let response = files::file_response(req, opened, kind, vec![("cache-control", FOREVER.into())], 200);
        // h11 refuses such a header when the answer goes out (a range error or several ranges carry another one)
        let fine = |v: &[u8]| !v.iter().any(|&b| matches!(b, 0 | 10..=13)) && v.trim_ascii() == v;
        if response.headers.iter().any(|h| !fine(&h.1)) {
            return broken();
        }
        response
    }

    fn delete_bg(&self, pid: &str) -> Response {
        let _saving = lock(&self.saving);
        match store::delete_pair(&self.data.join("images"), pid) {
            Ok(()) => Response::new(204, "", Vec::new()),
            Err(_) => detail(500, "the image could not be removed"),
        }
    }

    /// A home answer: never stored by the browser, and never with a token in it.
    fn home_answer(&self, status: u16, mut body: Vec<u8>) -> Response {
        for token in [self.home.token(), self.tv.token.as_str()] {
            // (a short "token" would match ordinary text)
            if token.len() >= 8 {
                let written = json::quoted(token);
                for secret in [token.as_bytes(), &written[1..written.len() - 1]] {
                    body = hide(body, secret);
                }
            }
        }
        Response::json(status, body).header("cache-control", "no-store")
    }

    fn error(&self, status: u16, text: &[u8]) -> Response {
        let mut value = Vec::new();
        if json::write_str(text, &mut value, false).is_err() {
            return self.error(502, b"The smart home answered with an error Home 3D cannot read.");
        }
        self.home_answer(status, json::object(&[("error", value)]))
    }

    /// The light route's own errors: the browser may store them.
    fn error_as(&self, status: u16, text: &[u8]) -> Response {
        let response = self.error(status, text);
        // (not the one that replaces a text which cannot be written)
        if response.status == status { response.without("cache-control") } else { response }
    }

    /// The answer when the smart home or TV system does not do what was asked.
    fn down(&self, e: &Upstream, system: &str, silent: &str, token_name: &str) -> Response {
        let msg = if e.msg == b"not answering" {
            silent.as_bytes().to_vec()
        } else if e.status == 401 || e.status == 403 {
            format!("The {system} refused Home 3D (token required). Set {token_name} for the Home 3D server.").into_bytes()
        } else {
            [format!("The {system} answered with an error: ").as_bytes(), &e.msg].concat()
        };
        self.error(502, &msg)
    }

    fn home_down(&self, e: &Upstream) -> Response {
        let silent = "The smart home is not answering. Check that it is running.";
        self.down(e, "smart home", silent, "SMARTHOME_TOKEN")
    }

    fn unreadable_home(&self) -> Response {
        self.error(502, b"The smart home sent an answer Home 3D cannot read.")
    }

    fn device_list(&self, devices: Result<Vec<crate::home::Device>, Failure>, name: Option<&[u8]>) -> Response {
        match devices {
            Ok(list) => match list.iter().map(crate::home::Device::write).collect::<Result<Vec<_>, _>>() {
                Ok(items) => self.home_answer(200, json::object(&[("devices", json::array(&items))])),
                Err(_) => self.unreadable_home(),
            },
            Err(Failure::Upstream(e)) => match (name, e.status) {
                (Some(name), 404) => {
                    let mut text = b"The smart home has no light called ".to_vec();
                    py::str_repr(name, &mut text);
                    text.push(b'.');
                    self.error_as(404, &text)
                }
                (Some(name), 400) => {
                    let mut text = b"The light ".to_vec();
                    py::str_repr(name, &mut text);
                    text.extend_from_slice(b" cannot do that: ");
                    text.extend_from_slice(&e.msg);
                    self.error_as(400, &text)
                }
                _ => self.home_down(&e),
            },
            Err(Failure::Shape) => self.unreadable_home(),
        }
    }

    fn devices(&self) -> Response {
        if !self.home.configured() {
            return self.error(501, b"The smart home is not connected.");
        }
        self.device_list(self.home.state(), None)
    }

    /// The body of a switch request, or the answer that refuses it. The guard is held while a long one is used.
    fn command(&self, body: &mut Body) -> Result<Result<Command<'_>, Response>, BodyError> {
        let (mut text, mut file, mut size) = (Vec::new(), None::<store::Upload>, 0);
        let mut failed = false;
        while let Some(part) = body.next()? {
            size += part.len();
            if size > MAX_COMMAND || failed {
                continue;
            }
            if file.is_none() && text.len() + part.len() > SMALL_COMMAND {
                match store::Upload::new(&self.data.join("projects")) {
                    Ok(mut f) => {
                        failed = f.write(&text).is_err();
                        text = Vec::new();
                        file = Some(f);
                    }
                    Err(_) => failed = true,
                }
            }
            match &mut file {
                Some(f) => failed |= f.write(&part).is_err(),
                None => text.extend_from_slice(&part),
            }
        }
        if size > MAX_COMMAND {
            return Ok(Err(detail(413, "request too big")));
        }
        let unheld = || detail(500, "the server could not hold the request; nothing was switched");
        if failed {
            return Ok(Err(unheld()));
        }
        let Some(file) = file else { return Ok(Ok(Command { text, held: None })) };
        let guard = lock(&self.long_command);
        Ok(match store::read_file(&file.path) {
            Ok(text) => Ok(Command { text, held: Some(guard) }),
            Err(_) => Err(unheld()),
        })
    }

    fn light(&self, body: &mut Body) -> Result<Response, BodyError> {
        let bad = || detail(400, "send {\"name\", \"on\": true|false} or {\"name\", \"level\": 1-100}");
        let Command { text, held } = match self.command(body)? {
            Ok(c) => c,
            Err(refused) => return Ok(refused),
        };
        let Ok(doc) = json::loads(if text.is_empty() { b"null".to_vec() } else { text }) else { return Ok(bad()) };
        let b = doc.root();
        let given = |key: &str| b.get(key).map(|n| n.kind()).filter(|k| !matches!(k, Kind::Null));
        let Some(Kind::Str(name)) = b.get("name").map(|n| n.kind()) else { return Ok(bad()) };
        if name.is_empty() || json::codes(&name).count() > 80 {
            return Ok(bad());
        }
        let on = match given("on") {
            None => None,
            Some(Kind::Bool(v)) => Some(v),
            Some(_) => return Ok(bad()),
        };
        let level = match given("level") {
            None => None,
            Some(Kind::Int(n)) => match n.parse::<u8>() {
                Ok(v) if (1..=100).contains(&v) => Some(v),
                _ => return Ok(bad()),
            },
            Some(_) => return Ok(bad()),
        };
        if on.is_none() && level.is_none() {
            return Ok(bad());
        }
        if !self.home.configured() {
            return Ok(self.error(501, b"The smart home is not connected."));
        }
        // nothing of the request is kept while the smart home is asked
        let name = name.to_vec();
        drop(doc);
        drop(held);
        Ok(self.device_list(self.home.set_state(&name, on, level), Some(&name)))
    }

    fn climate(&self) -> Response {
        let mut values = Vec::new();
        let mut status = Vec::new();
        for (key, read) in [("home", SmartHome::home_sensor as fn(&SmartHome) -> _), ("printer", SmartHome::printer_sensor)] {
            let (value, state) = match read(&self.home) {
                Ok(Some(c)) => (c.write(), "ok"),
                Ok(None) => (Ok(b"null".to_vec()), "not set up"),
                Err(Failure::Upstream(_)) => (Ok(b"null".to_vec()), "not answering"),
                // Python stops here: the next source is not asked
                Err(Failure::Shape) => return self.unreadable_home(),
            };
            values.push((key, value));
            status.push((key, json::quoted(state)));
        }
        let mut out = Vec::new();
        for (key, value) in values {
            let Ok(value) = value else { return self.unreadable_home() };
            out.push((key, value));
        }
        out.push(("status", json::object(&status)));
        self.home_answer(200, json::object(&out))
    }

    fn tv_answer(&self, result: Result<Vec<u8>, Upstream>) -> Response {
        match result {
            Ok(body) => self.home_answer(200, body),
            Err(e) if e.broken => self.error(502, b"The TV system sent an answer Home 3D cannot read."),
            Err(e) => self.down(&e, "TV system", "The TV system is not answering.", "TV_TOKEN"),
        }
    }

    fn tv_state(&self) -> Response {
        self.tv_answer(self.tv.state())
    }

    fn tv_switch(&self, body: &mut Body) -> Result<Response, BodyError> {
        let bad = || detail(400, "send {\"on\": true|false}");
        let Command { text, held } = match self.command(body)? {
            Ok(c) => c,
            Err(refused) => return Ok(refused),
        };
        let Ok(doc) = json::loads(if text.is_empty() { b"null".to_vec() } else { text }) else { return Ok(bad()) };
        let Some(Kind::Bool(on)) = doc.root().get("on").map(|n| n.kind()) else { return Ok(bad()) };
        drop(doc);
        drop(held);
        if self.tv.url.is_empty() {
            return Ok(self.error(501, b"The TV is not connected yet."));
        }
        Ok(self.tv_answer(self.tv.switch(on)))
    }
}

/// The body with every `secret` replaced by "***", in one pass.
fn hide(body: Vec<u8>, secret: &[u8]) -> Vec<u8> {
    let Some(first) = body.windows(secret.len()).position(|w| w == secret) else { return body };
    let mut out = body[..first].to_vec();
    let mut i = first;
    while i < body.len() {
        if body[i..].starts_with(secret) {
            out.extend_from_slice(b"***");
            i += secret.len();
        } else {
            out.push(body[i]);
            i += 1;
        }
    }
    out
}

/// A value as part of an answer.
fn answer_of(node: Node) -> Result<Vec<u8>, json::Unwritable> {
    let mut out = Vec::new();
    node.write(&mut out, false)?;
    Ok(out)
}

fn missing_img() -> Response {
    Response::json(422, b"{\"detail\":[{\"type\":\"missing\",\"loc\":[\"query\",\"img\"],\"msg\":\"Field required\",\"input\":null}]}".to_vec())
}

/// Storen (exterior blinds): there is no hardware connection, so a valid command is answered with 501.
fn blind(text: Vec<u8>) -> Response {
    let bad = || detail(400, "send {dev, cmd}");
    let error = |status, text: &str| Response::json(status, json::object(&[("error", json::quoted(text))]));
    let Ok(doc) = json::loads(text) else { return bad() };
    let (Some(dev), Some(cmd)) = (doc.root().get("dev"), doc.root().get("cmd")) else { return bad() };
    let named = match dev.kind() {
        Kind::Str(s) => {
            // (Python's "$" lets one line break through)
            let s = s.strip_suffix(b"\n").unwrap_or(&s);
            (1..=60).contains(&s.len()) && s.iter().all(|&b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
        }
        _ => false,
    };
    if !named {
        return error(400, "Device names use letters, digits and . _ : - (up to 60).");
    }
    if !matches!(cmd.kind(), Kind::Str(s) if [b"up".as_slice(), b"down", b"stop"].contains(&&*s)) {
        return error(400, "cmd must be up, down or stop.");
    }
    error(501, "Storen are not connected yet")
}
