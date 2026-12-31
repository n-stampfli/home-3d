//! Files as Starlette serves them: FileResponse (ranges, Last-Modified, ETag) and StaticFiles(html=True).

use crate::http::{Content, Piece, Request, Response};
use crate::{date, py};
use std::sync::Arc;
use std::collections::HashMap;
use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};

pub fn detail(status: u16, text: &str) -> Response {
    let mut body = b"{\"detail\":".to_vec();
    body.extend_from_slice(&crate::json::quoted(text));
    body.push(b'}');
    Response::json(status, body)
}

/// The built-in table of Python 3.13's mimetypes; the system's mime.types files are read over it, as Python does.
const TYPES: &str = "js text/javascript,mjs text/javascript,json application/json,webmanifest application/manifest+json,\
doc application/msword,dot application/msword,wiz application/msword,nq application/n-quads,nt application/n-triples,\
bin application/octet-stream,a application/octet-stream,dll application/octet-stream,exe application/octet-stream,\
o application/octet-stream,obj application/octet-stream,so application/octet-stream,oda application/oda,pdf application/pdf,\
p7c application/pkcs7-mime,ps application/postscript,ai application/postscript,eps application/postscript,trig application/trig,\
m3u application/vnd.apple.mpegurl,m3u8 application/vnd.apple.mpegurl,xls application/vnd.ms-excel,xlb application/vnd.ms-excel,\
ppt application/vnd.ms-powerpoint,pot application/vnd.ms-powerpoint,ppa application/vnd.ms-powerpoint,\
pps application/vnd.ms-powerpoint,pwz application/vnd.ms-powerpoint,wasm application/wasm,bcpio application/x-bcpio,\
cpio application/x-cpio,csh application/x-csh,dvi application/x-dvi,gtar application/x-gtar,hdf application/x-hdf,\
h5 application/x-hdf5,latex application/x-latex,mif application/x-mif,cdf application/x-netcdf,nc application/x-netcdf,\
p12 application/x-pkcs12,pfx application/x-pkcs12,ram application/x-pn-realaudio,pyc application/x-python-code,\
pyo application/x-python-code,sh application/x-sh,shar application/x-shar,swf application/x-shockwave-flash,\
sv4cpio application/x-sv4cpio,sv4crc application/x-sv4crc,tar application/x-tar,tcl application/x-tcl,tex application/x-tex,\
texi application/x-texinfo,texinfo application/x-texinfo,roff application/x-troff,t application/x-troff,tr application/x-troff,\
man application/x-troff-man,me application/x-troff-me,ms application/x-troff-ms,ustar application/x-ustar,\
src application/x-wais-source,xsl application/xml,rdf application/xml,wsdl application/xml,xpdl application/xml,\
zip application/zip,3gp audio/3gpp,3gpp audio/3gpp,3g2 audio/3gpp2,3gpp2 audio/3gpp2,aac audio/aac,adts audio/aac,\
loas audio/aac,ass audio/aac,au audio/basic,snd audio/basic,mp3 audio/mpeg,mp2 audio/mpeg,opus audio/opus,aif audio/x-aiff,\
aifc audio/x-aiff,aiff audio/x-aiff,ra audio/x-pn-realaudio,wav audio/x-wav,avif image/avif,bmp image/bmp,gif image/gif,\
ief image/ief,jpg image/jpeg,jpe image/jpeg,jpeg image/jpeg,heic image/heic,heif image/heif,png image/png,svg image/svg+xml,\
tiff image/tiff,tif image/tiff,ico image/vnd.microsoft.icon,webp image/webp,ras image/x-cmu-raster,\
pnm image/x-portable-anymap,pbm image/x-portable-bitmap,pgm image/x-portable-graymap,ppm image/x-portable-pixmap,\
rgb image/x-rgb,xbm image/x-xbitmap,xpm image/x-xpixmap,xwd image/x-xwindowdump,eml message/rfc822,mht message/rfc822,\
mhtml message/rfc822,nws message/rfc822,css text/css,csv text/csv,html text/html,htm text/html,md text/markdown,\
markdown text/markdown,n3 text/n3,txt text/plain,bat text/plain,c text/plain,h text/plain,ksh text/plain,pl text/plain,\
srt text/plain,rtx text/richtext,rtf text/rtf,tsv text/tab-separated-values,vtt text/vtt,py text/x-python,rst text/x-rst,\
etx text/x-setext,sgm text/x-sgml,sgml text/x-sgml,vcf text/x-vcard,xml text/xml,mp4 video/mp4,mpeg video/mpeg,\
m1v video/mpeg,mpa video/mpeg,mpe video/mpeg,mpg video/mpeg,mov video/quicktime,qt video/quicktime,webm video/webm,\
avi video/x-msvideo,movie video/x-sgi-movie";

const SYSTEM_FILES: [&str; 9] = [
    "/etc/mime.types",
    "/etc/httpd/mime.types",
    "/etc/httpd/conf/mime.types",
    "/etc/apache/mime.types",
    "/etc/apache2/mime.types",
    "/usr/local/etc/httpd/conf/mime.types",
    "/usr/local/lib/netscape/mime.types",
    "/usr/local/etc/httpd/conf/mime.types",
    "/usr/local/etc/mime.types",
];

fn table() -> &'static HashMap<String, String> {
    static TABLE: OnceLock<HashMap<String, String>> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut map: HashMap<String, String> =
            TYPES.split(',').filter_map(|e| e.split_once(' ')).map(|(x, t)| (format!(".{x}"), t.to_string())).collect();
        for path in SYSTEM_FILES {
            let Ok(text) = fs::read(path) else { continue };
            for line in String::from_utf8_lossy(&text).lines() {
                let mut words = line.split_whitespace().take_while(|w| !w.starts_with('#'));
                let Some(kind) = words.next() else { continue };
                for suffix in words {
                    map.insert(format!(".{suffix}"), kind.to_string());
                }
            }
        }
        map
    })
}

/// posixpath.splitext of a file name: (stem, ".ext").
fn split_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if name[..i].bytes().any(|b| b != b'.') => name.split_at(i),
        _ => (name, ""),
    }
}

/// mimetypes.guess_type(path)[0]
fn guess_type(path: &Path) -> Option<&'static str> {
    let name = path.file_name()?.to_string_lossy().into_owned();
    let (mut stem, mut ext) = split_extension(&name);
    let owned;
    let unpacked = match ext.to_ascii_lowercase().as_str() {
        ".svgz" => Some(".svg.gz"),
        ".tgz" | ".taz" | ".tz" => Some(".tar.gz"),
        ".tbz2" => Some(".tar.bz2"),
        ".txz" => Some(".tar.xz"),
        _ => None,
    };
    if let Some(suffix) = unpacked {
        owned = format!("{stem}{suffix}");
        (stem, ext) = split_extension(&owned);
    }
    if matches!(ext, ".gz" | ".Z" | ".bz2" | ".xz" | ".br") {
        ext = split_extension(stem).1;
    }
    table().get(&ext.to_lowercase()).map(String::as_str)
}

/// The content type FileResponse sends for a media type.
pub fn with_charset(kind: &str) -> String {
    if kind.starts_with("text/") && !kind.to_lowercase().contains("charset=") {
        format!("{kind}; charset=utf-8")
    } else {
        kind.to_string()
    }
}

pub fn type_of(path: &Path) -> String {
    with_charset(guess_type(path).unwrap_or("application/octet-stream"))
}

/// MD5, only for the same ETag as Python's.
fn md5(data: &[u8]) -> String {
    const SHIFTS: [u32; 16] = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
    let k: [u32; 64] = std::array::from_fn(|i| (f64::from(i as u32 + 1).sin().abs() * 4_294_967_296.0) as u32);
    let mut state: [u32; 4] = [0x6745_2301, 0xefcd_ab89, 0x98ba_dcfe, 0x1032_5476];
    let mut message = data.to_vec();
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&(data.len() as u64 * 8).to_le_bytes());
    for block in message.chunks(64) {
        let [mut a, mut b, mut c, mut d] = state;
        for i in 0..64 {
            let (f, g) = match i / 16 {
                0 => ((b & c) | (!b & d), i),
                1 => ((d & b) | (!d & c), (5 * i + 1) % 16),
                2 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | !d), 7 * i % 16),
            };
            let word = u32::from_le_bytes([block[g * 4], block[g * 4 + 1], block[g * 4 + 2], block[g * 4 + 3]]);
            let sum = a.wrapping_add(f).wrapping_add(k[i]).wrapping_add(word);
            (a, d, c, b) = (d, c, b, b.wrapping_add(sum.rotate_left(SHIFTS[(i / 16) * 4 + i % 4])));
        }
        for (s, v) in state.iter_mut().zip([a, b, c, d]) {
            *s = s.wrapping_add(v);
        }
    }
    state.iter().flat_map(|s| s.to_le_bytes()).map(|b| format!("{b:02x}")).collect()
}

/// An opened regular file and what is known about it.
pub struct Opened {
    pub file: File,
    pub meta: Metadata,
}

impl Opened {
    pub fn new(path: &Path) -> io::Result<Opened> {
        // (a pipe would block the open)
        if !fs::metadata(path)?.is_file() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let file = File::open(path)?;
        let meta = file.metadata()?;
        Ok(Opened { file, meta })
    }

    fn last_modified(&self) -> String {
        // formatdate() rounds to microseconds first
        let micros = (self.meta.mtime_nsec() as f64 / 1000.0).round_ties_even() as i64;
        date::http(self.meta.mtime() + micros / 1_000_000)
    }

    fn etag(&self) -> String {
        let mtime = self.meta.mtime() as f64 + self.meta.mtime_nsec() as f64 * 1e-9;
        format!("\"{}\"", md5(format!("{}-{}", py::float_repr(mtime), self.meta.len()).as_bytes()))
    }
}

enum RangeError {
    Malformed(&'static str),
    Unsatisfiable,
}

/// The ranges of a Range header as (start, end past the last byte), merged.
fn ranges(header: &str, size: i64) -> Result<Vec<(i64, i64)>, RangeError> {
    let space = |c: char| py::is_space(c.into());
    let (units, list) = header.split_once('=').ok_or(RangeError::Malformed("Malformed range header."))?;
    if units.trim_matches(space).to_lowercase() != "bytes" {
        return Err(RangeError::Malformed("Only support bytes range"));
    }
    let int = |s: &str| {
        let text = py::int_text(s.as_bytes())?;
        Some(text.parse::<i64>().unwrap_or(if text.starts_with('-') { i64::MIN } else { i64::MAX }))
    };
    let mut out = Vec::new();
    for part in list.split(',') {
        let part = part.trim_matches(space);
        let Some((start, end)) = part.split_once('-').filter(|_| part != "-") else { continue };
        let (start, end) = (start.trim_matches(space), end.trim_matches(space));
        let parsed = (|| {
            let first = if start.is_empty() { size.saturating_sub(int(end)?).max(0) } else { int(start)? };
            let past = match (start.is_empty() || end.is_empty()).then_some(()) {
                Some(()) => size,
                None => Some(int(end)?).filter(|&e| e < size).map_or(size, |e| e.saturating_add(1)),
            };
            Some((first, past))
        })();
        out.extend(parsed);
    }
    if out.is_empty() {
        return Err(RangeError::Malformed("Range header: range must be requested"));
    }
    if out.iter().any(|r| !(0..size).contains(&r.0)) {
        return Err(RangeError::Unsatisfiable);
    }
    if out.iter().any(|r| r.0 > r.1) {
        return Err(RangeError::Malformed("Range header: start must be less than end"));
    }
    if out.len() > 1 {
        out.sort_unstable();
        let mut merged = vec![out[0]];
        for &(start, end) in &out[1..] {
            let last = merged.len() - 1;
            if start <= merged[last].1 {
                merged[last].1 = merged[last].1.max(end);
            } else {
                merged.push((start, end));
            }
        }
        out = merged;
    }
    Ok(out)
}

fn boundary() -> String {
    let mut bytes = [0u8; 13];
    // (only has to differ between answers; without /dev/urandom it is zeros)
    let _ = File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut bytes));
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// FileResponse. `content_type` is the header's value; `before` are the headers it was made with.
pub fn file_response(req: &Request, o: Opened, content_type: Vec<u8>, before: Vec<(&'static str, Vec<u8>)>, status: u16) -> Response {
    let size = o.meta.len();
    let (modified, etag) = (o.last_modified(), o.etag());
    let mut headers = before;
    headers.push(("content-type", content_type.clone()));
    headers.push(("accept-ranges", b"bytes".to_vec()));
    headers.push(("last-modified", modified.clone().into_bytes()));
    headers.push(("etag", etag.clone().into_bytes()));
    let range = req.header("range").filter(|_| req.header("if-range").is_none_or(|v| v == modified || v == etag));
    let Some(range) = range else {
        return Response { status, headers, body: Content::File(o.file, vec![Piece::Range(0, size)]) };
    };
    let list = match ranges(range, i64::try_from(size).unwrap_or(i64::MAX)) {
        Ok(list) => list,
        Err(RangeError::Malformed(text)) => return Response::new(400, "text/plain; charset=utf-8", text.into()),
        Err(RangeError::Unsatisfiable) => {
            return Response::new(416, "text/plain; charset=utf-8", Vec::new()).header("content-range", &format!("bytes */{size}"));
        }
    };
    // (an end before its start cannot get here; an empty range can)
    if let [(start, end)] = list[..] {
        headers.push(("content-range", format!("bytes {start}-{}/{size}", end - 1).into_bytes()));
        let piece = Piece::Range(start as u64, (end - start) as u64);
        return Response { status: 206, headers, body: Content::File(o.file, vec![piece]) };
    }
    let boundary = boundary();
    // (the start of every part head is the same, and may be long: kept once)
    let mut start_of_part = format!("--{boundary}\r\nContent-Type: ").into_bytes();
    start_of_part.extend_from_slice(&content_type);
    let start_of_part = Arc::new(start_of_part);
    let mut pieces = Vec::with_capacity(list.len() * 4 + 1);
    for (start, end) in list {
        pieces.push(Piece::Shared(start_of_part.clone()));
        pieces.push(Piece::Data(format!("\r\nContent-Range: bytes {start}-{}/{size}\r\n\r\n", end - 1).into_bytes()));
        pieces.push(Piece::Range(start as u64, (end - start) as u64));
        pieces.push(Piece::Data(b"\r\n".to_vec()));
    }
    pieces.push(Piece::Data(format!("--{boundary}--").into_bytes()));
    headers.retain(|h| h.0 != "content-type");
    headers.push(("content-type", format!("multipart/byteranges; boundary={boundary}").into_bytes()));
    Response { status: 206, headers, body: Content::File(o.file, pieces) }
}

/// quote(url, safe=":/%#?=@[]!$&'()*+,;")
fn quote(url: &str) -> String {
    url.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"_.-~:/%#?=@[]!$&'()*+,;".contains(&b) {
                char::from(b).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

/// _HOST_RE of Starlette: a Host header that may be copied into an address.
fn plain_host(host: &str) -> bool {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if let Some(rest) = host.strip_prefix('[') {
        let Some((inside, port)) = rest.split_once(']') else { return false };
        let address = inside.split_once(':').is_some_and(|(a, b)| {
            a.bytes().all(|c| c.is_ascii_hexdigit()) && !b.is_empty() && b.bytes().all(|c| c.is_ascii_hexdigit() || c == b'.' || c == b':')
        });
        return address && (port.is_empty() || port.strip_prefix(':').is_some_and(digits));
    }
    let (name, port) = host.split_once(':').map_or((host, None), |(n, p)| (n, Some(p)));
    !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') && port.is_none_or(digits)
}

/// The 307 to the same address with another path. `split`: the path is read again as part of a URL first
/// (URL.replace of Starlette), so a "?" or "#" in it keeps its meaning.
pub fn redirect(req: &Request, path: &str, split: bool) -> Response {
    let netloc = match req.header("host").filter(|h| plain_host(h)) {
        Some(h) => h.to_string(),
        None if req.server.port() == 80 => req.server.ip().to_string(),
        None => format!("{}:{}", req.server.ip(), req.server.port()),
    };
    let slash = |p: &str| if p.is_empty() || p.starts_with('/') { p.to_string() } else { format!("/{p}") };
    let mut rest = slash(path);
    if !req.query.is_empty() {
        rest = format!("{rest}?{}", req.query);
    }
    if split {
        rest.retain(|c| !matches!(c, '\t' | '\r' | '\n'));
        let (rest_, fragment) = rest.split_once('#').map_or((rest.as_str(), ""), |(a, b)| (a, b));
        let (path, query) = rest_.split_once('?').unwrap_or((rest_, ""));
        let mut out = format!("{path}/");
        out = slash(&out);
        if !query.is_empty() {
            out = format!("{out}?{query}");
        }
        if !fragment.is_empty() {
            out = format!("{out}#{fragment}");
        }
        rest = out;
    }
    Response::new(307, "", Vec::new()).header("location", &quote(&format!("http://{netloc}{rest}")))
}

/// os.path.normpath(os.path.join(*path.split("/")))
fn normalize(path: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." if out.last().is_some_and(|&l| l != "..") => {
                out.pop();
            }
            p => out.push(p),
        }
    }
    if out.is_empty() { ".".into() } else { out.join("/") }
}

/// os.path.realpath(): follows the links as far as that can be done and keeps the rest as written. Nothing
/// here fails: what cannot be looked at is judged by stat() afterwards, and only if it is inside the folder.
fn realpath(path: &Path) -> io::Result<PathBuf> {
    let mut done = if path.is_absolute() { PathBuf::from("/") } else { std::env::current_dir()? };
    // the parts still to do, the next one last
    let parts = |p: &Path| p.iter().rev().map(|c| c.to_os_string()).collect::<Vec<_>>();
    let mut todo = parts(path);
    let mut links = 0;
    while let Some(part) = todo.pop() {
        match part.to_str() {
            Some("/") => done = PathBuf::from("/"),
            Some(".") => {}
            Some("..") => {
                done.pop();
            }
            _ => {
                let next = done.join(&part);
                match fs::read_link(&next) {
                    Ok(target) if links < 40 => {
                        links += 1;
                        todo.extend(parts(&target));
                    }
                    _ => done = next,
                }
            }
        }
    }
    Ok(done)
}

enum Found {
    File(PathBuf),
    Folder,
    Nothing,
    Failed(Response),
}

/// StaticFiles(directory, html=True)
pub struct Static {
    pub directory: PathBuf,
    checked: AtomicBool,
}

impl Static {
    pub fn new(directory: PathBuf) -> Self {
        Static { directory, checked: AtomicBool::new(false) }
    }

    fn lookup(&self, path: &str) -> Found {
        if path.starts_with(['/', '\\']) {
            return Found::Nothing;
        }
        // (a NUL byte is a ValueError in Python)
        if path.contains('\0') {
            return Found::Failed(detail(404, "Not Found"));
        }
        let found = realpath(&self.directory.join(path)).and_then(|full| {
            // never outside the folder, whatever links say
            if full.starts_with(realpath(&self.directory)?) {
                let meta = fs::metadata(&full)?;
                Ok(if meta.is_file() {
                    Found::File(full)
                } else if meta.is_dir() {
                    Found::Folder
                } else {
                    Found::Nothing
                })
            } else {
                Ok(Found::Nothing)
            }
        });
        found.unwrap_or_else(|e| match e.kind() {
            io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => Found::Nothing,
            io::ErrorKind::InvalidInput | io::ErrorKind::InvalidFilename => Found::Failed(detail(404, "Not Found")),
            io::ErrorKind::PermissionDenied => Found::Failed(detail(401, "Unauthorized")),
            _ => Found::Failed(detail(500, "the file cannot be read")),
        })
    }

    fn file(&self, req: &Request, path: &Path, status: u16) -> Response {
        let Ok(o) = Opened::new(path) else { return detail(500, "the file cannot be read") };
        let kind = type_of(path);
        if status == 200 {
            let etag = o.etag();
            let fresh = match req.header("if-none-match").filter(|v| !v.is_empty()) {
                Some(tags) => tags.split(',').any(|t| {
                    let t = t.trim_matches(|c: char| py::is_space(c.into()));
                    t.strip_prefix("W/").unwrap_or(t) == etag
                }),
                None => req
                    .header("if-modified-since")
                    .and_then(date::parsedate)
                    .zip(date::parsedate(&o.last_modified()))
                    .is_some_and(|(since, last)| since >= last),
            };
            if fresh {
                return Response::new(304, "", Vec::new()).header("etag", &etag);
            }
        }
        file_response(req, o, kind.into_bytes(), Vec::new(), status)
    }

    pub fn respond(&self, req: &Request) -> Response {
        if !self.checked.load(Ordering::Relaxed) {
            if !fs::metadata(&self.directory).is_ok_and(|m| m.is_dir()) {
                return detail(500, "the folder of the app is missing");
            }
            self.checked.store(true, Ordering::Relaxed);
        }
        if req.method != "GET" && req.method != "HEAD" {
            return detail(405, "Method Not Allowed");
        }
        let path = normalize(&req.path);
        match self.lookup(&path) {
            Found::File(full) => return self.file(req, &full, 200),
            Found::Failed(r) => return r,
            Found::Folder => {
                let index = if path == "." { "index.html".into() } else { format!("{path}/index.html") };
                match self.lookup(&index) {
                    Found::File(full) if req.path.ends_with('/') => return self.file(req, &full, 200),
                    Found::File(_) => return redirect(req, &req.path, true),
                    Found::Failed(r) => return r,
                    _ => {}
                }
            }
            Found::Nothing => {}
        }
        match self.lookup("404.html") {
            Found::File(full) => self.file(req, &full, 404),
            Found::Failed(r) => r,
            _ => detail(404, "Not Found"),
        }
    }
}
