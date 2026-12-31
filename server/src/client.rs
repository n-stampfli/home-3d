//! Outgoing HTTP: one connection per call, never a retry.

use crate::json::{self, Kind};
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

/// The limit of each step (connect, one read, one write), as urlopen(timeout=3) has it.
const TIMEOUT: Duration = Duration::from_secs(3);
/// The limit of a whole exchange (Python has none: an answer that trickles keeps it waiting for ever).
const TOTAL: Duration = Duration::from_secs(10);
const MAX_ANSWER: usize = 4 << 20;
const MAX_HEAD: usize = 64 << 10;
// urllib's limits: one address is followed this often, and no new one after this many
const MAX_REPEATS: u8 = 4;
const MAX_ADDRESSES: usize = 10;

/// The smart home, printer dashboard or TV did not answer, or refused (Upstream in Python).
#[derive(Debug)]
pub struct Upstream {
    /// str(e.msg), WTF-8.
    pub msg: Vec<u8>,
    pub status: u16,
    /// An answer on which urllib raises something the Python version did not catch (it answered 500).
    pub broken: bool,
}

impl Upstream {
    pub fn new(msg: &str, status: u16) -> Self {
        Upstream { msg: msg.into(), status, broken: false }
    }

    fn silent() -> Self {
        Self::new("not answering", 502)
    }

    fn broken() -> Self {
        Upstream { broken: true, ..Self::silent() }
    }
}

/// Set by the tests: refuse every address that is not this computer's own.
fn loopback_only() -> bool {
    std::env::var_os("HOME3D_LOOPBACK_ONLY").is_some()
}

struct Target {
    /// host:port as written, for the Host header.
    netloc: String,
    host: String,
    port: u16,
    path: String,
}

fn parse(url: &str) -> Option<Target> {
    let url = url.split('#').next()?;
    let rest = url.get(..7).filter(|s| s.eq_ignore_ascii_case("http://")).map(|_| &url[7..])?;
    let end = rest.find(['/', '?']).unwrap_or(rest.len());
    let (netloc, path) = rest.split_at(end);
    let (host, port) = match netloc.strip_prefix('[') {
        Some(v6) => {
            let (host, after) = v6.split_once(']')?;
            (host, after.strip_prefix(':').unwrap_or(""))
        }
        None => netloc.split_once(':').unwrap_or((netloc, "")),
    };
    let port = if port.is_empty() { 80 } else { port.parse().ok()? };
    let path = if path.starts_with('/') { path.to_string() } else { format!("/{path}") };
    // (a space or a control character would break the request line or the headers)
    let clean = |s: &str| s.bytes().all(|b| (33..127).contains(&b));
    (!host.is_empty() && !netloc.contains('@') && clean(netloc) && clean(&path))
        .then(|| Target { netloc: netloc.into(), host: host.into(), port, path })
}

/// Why an exchange failed: no (timely) answer, or one that is not HTTP or ends too soon.
#[derive(Clone, Copy)]
enum Fail {
    Silent,
    Broken,
}

impl From<Fail> for Upstream {
    fn from(f: Fail) -> Self {
        match f {
            Fail::Silent => Upstream::silent(),
            Fail::Broken => Upstream::broken(),
        }
    }
}

struct Answer {
    status: u16,
    location: Option<String>,
    body: Result<Vec<u8>, Fail>,
}

struct Wire {
    stream: TcpStream,
    buffer: Vec<u8>,
    deadline: Instant,
}

impl Wire {
    /// The bytes added to the buffer; 0 at the end of the stream.
    fn fill(&mut self) -> Result<usize, Fail> {
        let left = self.deadline.checked_duration_since(Instant::now()).filter(|d| !d.is_zero()).ok_or(Fail::Silent)?;
        self.stream.set_read_timeout(Some(left.min(TIMEOUT))).map_err(|_| Fail::Silent)?;
        let mut chunk = [0; 8192];
        let n = self.stream.read(&mut chunk).map_err(|_| Fail::Silent)?;
        self.buffer.extend_from_slice(&chunk[..n]);
        Ok(n)
    }

    /// The next line without its end; at the end of the stream what there is (then empty).
    fn line(&mut self) -> Result<String, Fail> {
        loop {
            if let Some(i) = self.buffer.iter().position(|&b| b == b'\n') {
                return Ok(self.buffer.drain(..=i).map(char::from).collect::<String>().trim_end().to_string());
            }
            if self.buffer.len() > MAX_HEAD {
                return Err(Fail::Broken);
            }
            if self.fill()? == 0 {
                return Ok(self.buffer.drain(..).map(char::from).collect::<String>().trim_end().to_string());
            }
        }
    }

    /// Takes exactly `n` more bytes onto `out`.
    fn take(&mut self, n: usize, out: &mut Vec<u8>) -> Result<(), Fail> {
        if n > MAX_ANSWER.saturating_sub(out.len()) {
            return Err(Fail::Broken);
        }
        while self.buffer.len() < n {
            if self.fill()? == 0 {
                return Err(Fail::Broken);
            }
        }
        out.extend(self.buffer.drain(..n));
        Ok(())
    }

    fn head(&mut self) -> Result<(u16, Vec<(String, String)>), Fail> {
        loop {
            if self.buffer.is_empty() && self.fill()? == 0 {
                return Err(Fail::Silent); // closed without a word
            }
            let line = self.line()?;
            let mut words = line.split_ascii_whitespace();
            let version = words.next().ok_or(Fail::Broken)?;
            let status: u16 = words.next().and_then(|w| w.parse().ok()).filter(|s| (100..1000).contains(s)).ok_or(Fail::Broken)?;
            if !version.starts_with("HTTP/1.") && version != "HTTP/0.9" {
                return Err(Fail::Broken);
            }
            let mut headers = Vec::new();
            loop {
                let line = self.line()?;
                if line.is_empty() {
                    break;
                }
                if headers.len() >= 100 {
                    return Err(Fail::Broken);
                }
                if let Some((name, value)) = line.split_once(':') {
                    headers.push((name.to_ascii_lowercase(), value.trim().to_string()));
                }
            }
            if status != 100 {
                return Ok((status, headers));
            }
        }
    }

    fn chunked(&mut self) -> Result<Vec<u8>, Fail> {
        let mut body = Vec::new();
        loop {
            let line = self.line()?;
            let size = line.split(';').next().and_then(|s| usize::from_str_radix(s.trim(), 16).ok()).ok_or(Fail::Broken)?;
            if size == 0 {
                while !self.line()?.is_empty() {}
                return Ok(body);
            }
            self.take(size, &mut body)?;
            self.line()?;
        }
    }

    fn body(&mut self, status: u16, headers: &[(String, String)]) -> Result<Vec<u8>, Fail> {
        let header = |name: &str| headers.iter().find(|h| h.0 == name).map(|h| h.1.as_str());
        if status == 204 || status == 304 {
            return Ok(Vec::new());
        }
        if header("transfer-encoding").is_some_and(|v| v.eq_ignore_ascii_case("chunked")) {
            return self.chunked();
        }
        let mut body = Vec::new();
        match header("content-length").and_then(|v| v.parse::<usize>().ok()) {
            Some(n) => self.take(n, &mut body)?,
            None => {
                while self.fill()? > 0 {
                    if self.buffer.len() > MAX_ANSWER {
                        return Err(Fail::Broken);
                    }
                }
                body = std::mem::take(&mut self.buffer);
            }
        }
        Ok(body)
    }
}

/// One request.
fn exchange(method: &str, to: &Target, body: Option<&[u8]>, token: &str, deadline: Instant) -> Result<Answer, Fail> {
    let mut head = format!("{method} {} HTTP/1.1\r\nHost: {}\r\nAccept: application/json\r\n", to.path, to.netloc).into_bytes();
    if let Some(body) = body {
        head.extend_from_slice(format!("Content-Type: application/json\r\nContent-Length: {}\r\n", body.len()).as_bytes());
    }
    if !token.is_empty() {
        head.extend_from_slice(b"Authorization: Bearer ");
        for c in token.chars() {
            // a header is latin-1 and one line; Python sends nothing otherwise
            head.push(u8::try_from(c).ok().filter(|b| !matches!(b, b'\r' | b'\n' | 0)).ok_or(Fail::Silent)?);
        }
        head.extend_from_slice(b"\r\n");
    }
    head.extend_from_slice(b"Connection: close\r\n\r\n");
    head.extend_from_slice(body.unwrap_or_default());

    // one step may take TIMEOUT, but never more than is left of the whole call
    let step = || deadline.checked_duration_since(Instant::now()).filter(|d| !d.is_zero()).map(|d| d.min(TIMEOUT));
    let mut stream = None;
    for address in (to.host.as_str(), to.port).to_socket_addrs().map_err(|_| Fail::Silent)? {
        if loopback_only() && !address.ip().is_loopback() {
            continue;
        }
        if let Ok(s) = TcpStream::connect_timeout(&address, step().ok_or(Fail::Silent)?) {
            stream = Some(s);
            break;
        }
    }
    let mut stream = stream.ok_or(Fail::Silent)?;
    stream.set_write_timeout(Some(step().ok_or(Fail::Silent)?)).and_then(|()| stream.write_all(&head)).map_err(|_| Fail::Silent)?;
    let mut wire = Wire { stream, buffer: Vec::new(), deadline };
    let (status, headers) = wire.head()?;
    let location = headers.iter().find(|h| h.0 == "location" || h.0 == "uri").map(|h| h.1.clone());
    let body = wire.body(status, &headers);
    Ok(Answer { status, location, body })
}

/// urljoin() for a redirect, but never to another host or port: the token would go with it.
fn same_origin(from: &Target, location: &str) -> Option<Target> {
    let url = if location.contains("://") {
        location.to_string()
    } else if location.starts_with("//") {
        format!("http:{location}")
    } else if location.starts_with('/') {
        format!("http://{}{location}", from.netloc)
    } else {
        let path = from.path.split('?').next().unwrap_or("/");
        let folder = &path[..=path.rfind('/').unwrap_or(0)];
        format!("http://{}{folder}{location}", from.netloc)
    };
    parse(&url).filter(|to| to.host.eq_ignore_ascii_case(&from.host) && to.port == from.port)
}

/// _call(): the answer as JSON ("null" for an empty one).
pub fn call(method: &str, url: &str, body: Option<&[u8]>, token: &str) -> Result<json::Doc, Upstream> {
    let mut to = parse(url).ok_or_else(Upstream::silent)?;
    let (mut method, mut body) = (method, body);
    let deadline = Instant::now() + TOTAL;
    // the addresses redirected to, and how often
    let mut visited: Vec<(String, u8)> = Vec::new();
    loop {
        let answer = exchange(method, &to, body, token, deadline)?;
        let status = answer.status;
        if (200..300).contains(&status) {
            let bytes = answer.body?;
            let bytes = if bytes.is_empty() { b"null".to_vec() } else { bytes };
            return json::loads(bytes).map_err(|e| match e {
                json::Error::Invalid => Upstream::silent(),
                json::Error::TooDeep => Upstream::broken(),
            });
        }
        // urllib follows these; a POST becomes a GET without a body
        let follows = matches!(status, 301..=303) || (method == "GET" && matches!(status, 307 | 308));
        if follows && let Some(next) = answer.location.as_deref().and_then(|l| same_origin(&to, l)) {
            let address = format!("{}{}", next.netloc, next.path);
            let seen = visited.iter().position(|v| v.0 == address);
            let often = seen.map_or(0, |i| visited[i].1);
            if visited.is_empty() || (often < MAX_REPEATS && visited.len() < MAX_ADDRESSES) {
                match seen {
                    Some(i) => visited[i].1 += 1,
                    None => visited.push((address, 1)),
                }
                to = next;
                (method, body) = ("GET", None);
                continue;
            }
        }
        return Err(refused(status, answer.body));
    }
}

/// An HTTPError: the "error" of the answer, else "HTTP <code>".
fn refused(status: u16, body: Result<Vec<u8>, Fail>) -> Upstream {
    let doc = match body {
        Ok(b) => match json::loads(b) {
            Ok(d) => Some(d),
            Err(json::Error::Invalid) => None,
            Err(json::Error::TooDeep) => return Upstream::broken(),
        },
        // (a body that stops coming is ignored, one that ends too soon raises)
        Err(Fail::Silent) => None,
        Err(Fail::Broken) => return Upstream::broken(),
    };
    let error = doc.as_ref().and_then(|d| d.root().get("error")).filter(json::Node::truthy);
    let msg = match error.map(|e| (e.kind(), e)) {
        Some((Kind::Str(s), _)) => s.into_owned(),
        Some((_, node)) => {
            let mut out = Vec::new();
            node.repr(&mut out);
            out
        }
        None => format!("HTTP {status}").into_bytes(),
    };
    Upstream { msg, status, broken: false }
}
