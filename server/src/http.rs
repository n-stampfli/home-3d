//! The HTTP side, behaving like uvicorn with h11: the same requests are accepted and refused, connections are
//! kept alive. Added: time limits and a limit on open connections.

use socket2::SockRef;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use crate::date;
use crate::home::lock;

/// h11's limit for a head (request line and headers) that is not complete yet.
const MAX_HEAD: usize = 16 * 1024;
const HEAD_TIME: Duration = Duration::from_secs(30);
/// A kept connection with nothing on it (uvicorn's keep-alive time).
const IDLE_TIME: Duration = Duration::from_secs(5);
/// The longest pause of a body or an answer.
const PAUSE: Duration = Duration::from_secs(60);
const CONNECTIONS: usize = 512;
const SEND_BUFFER: usize = 128 * 1024;
/// The most that is read and thrown away of a body nobody wanted.
const DRAIN: u64 = 256 << 20;

pub struct Request {
    pub method: String,
    /// Percent-decoded, as uvicorn gives it.
    pub path: String,
    pub query: String,
    /// The target as sent.
    pub target: String,
    /// Names in lower case; values as latin-1 text.
    pub headers: Vec<(String, String)>,
    pub server: SocketAddr,
}

impl Request {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|h| h.0 == name).map(|h| h.1.as_str())
    }

    fn lists(&self, name: &str, word: &str) -> bool {
        self.headers.iter().filter(|h| h.0 == name).any(|h| h.1.split(',').any(|v| v.trim().eq_ignore_ascii_case(word)))
    }
}

pub enum Piece {
    Data(Vec<u8>),
    /// text that many parts repeat
    Shared(Arc<Vec<u8>>),
    /// (first byte, number of bytes) of the file
    Range(u64, u64),
}

pub enum Content {
    Bytes(Arc<Vec<u8>>),
    File(File, Vec<Piece>),
}

pub struct Response {
    pub status: u16,
    pub headers: Vec<(&'static str, Vec<u8>)>,
    pub body: Content,
}

impl Response {
    pub fn new(status: u16, content_type: &str, body: Vec<u8>) -> Self {
        let mut headers = Vec::new();
        if !content_type.is_empty() {
            headers.push(("content-type", content_type.into()));
        }
        Response { status, headers, body: Content::Bytes(Arc::new(body)) }
    }

    pub fn json(status: u16, body: Vec<u8>) -> Self {
        Self::new(status, "application/json", body)
    }

    pub fn header(mut self, name: &'static str, value: &str) -> Self {
        self.headers.push((name, value.into()));
        self
    }

    pub fn without(mut self, name: &str) -> Self {
        self.headers.retain(|h| h.0 != name);
        self
    }

    fn length(&self) -> u64 {
        match &self.body {
            Content::Bytes(b) => b.len() as u64,
            Content::File(_, pieces) => pieces.iter().map(|p| match p {
                Piece::Data(d) => d.len() as u64,
                Piece::Shared(d) => d.len() as u64,
                Piece::Range(_, n) => *n,
            }).sum(),
        }
    }
}

#[derive(Debug)]
pub enum BodyError {
    /// The bytes are not HTTP: uvicorn answers 400 and closes.
    Protocol,
    /// The client left or stopped sending.
    Gone,
}

struct Wire {
    stream: TcpStream,
    buffer: Vec<u8>,
}

impl Wire {
    fn fill(&mut self, timeout: Duration) -> io::Result<usize> {
        if timeout.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        self.stream.set_read_timeout(Some(timeout))?;
        // (h11 limits only a head that is not complete after a read, and asyncio reads this much at once or more)
        let mut chunk = [0; 64 * 1024];
        let n = self.stream.read(&mut chunk)?;
        self.buffer.extend_from_slice(&chunk[..n]);
        Ok(n)
    }

    fn more(&mut self) -> Result<(), BodyError> {
        match self.fill(PAUSE) {
            Ok(n) if n > 0 => Ok(()),
            _ => Err(BodyError::Gone),
        }
    }

    /// The next line that ends with CRLF, without it.
    fn crlf_line(&mut self) -> Result<Vec<u8>, BodyError> {
        loop {
            if let Some(i) = self.buffer.windows(2).position(|w| w == b"\r\n") {
                let mut line: Vec<u8> = self.buffer.drain(..i + 2).collect();
                line.truncate(i);
                return Ok(line);
            }
            if self.buffer.len() > MAX_HEAD {
                return Err(BodyError::Protocol);
            }
            self.more()?;
        }
    }
}

#[derive(Clone, Copy)]
enum Framing {
    /// Bytes still to come.
    Length(u64),
    /// Bytes still to come of the current chunk (0: the next line is a chunk header).
    Chunk(u64),
    Done,
}

pub struct Body<'a> {
    wire: &'a mut Wire,
    framing: Framing,
    /// The client waits for "100 Continue" before it sends.
    expects: bool,
    /// When reading began, and how much came: a body may not trickle in for ever.
    began: Option<Instant>,
    received: u64,
}

impl Body<'_> {
    pub fn done(&self) -> bool {
        matches!(self.framing, Framing::Done | Framing::Length(0))
    }

    /// The next part of the body; None at its end.
    pub fn next(&mut self) -> Result<Option<Vec<u8>>, BodyError> {
        if self.expects && !self.done() {
            self.expects = false;
            self.wire.stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").map_err(|_| BodyError::Gone)?;
        }
        let left = match self.framing {
            Framing::Done | Framing::Length(0) => {
                self.framing = Framing::Done;
                return Ok(None);
            }
            Framing::Length(n) => n,
            Framing::Chunk(0) => {
                let size = chunk_size(&self.wire.crlf_line()?).ok_or(BodyError::Protocol)?;
                if size == 0 {
                    // trailers (header lines), up to a blank line
                    let mut first = true;
                    loop {
                        let line = self.wire.crlf_line()?;
                        if line.is_empty() {
                            break;
                        }
                        let folded = !first && (line.starts_with(b" ") || line.starts_with(b"\t"));
                        if !folded && header_line(&line).is_none() {
                            return Err(BodyError::Protocol);
                        }
                        first = false;
                    }
                    self.framing = Framing::Done;
                    return Ok(None);
                }
                size
            }
            Framing::Chunk(n) => n,
        };
        // after the first minute, 1 KB a second on average
        if self.began.get_or_insert_with(Instant::now).elapsed() > PAUSE + Duration::from_secs(self.received >> 10) {
            return Err(BodyError::Gone);
        }
        if self.wire.buffer.is_empty() {
            self.wire.more()?;
        }
        let take = self.wire.buffer.len().min(usize::try_from(left).unwrap_or(usize::MAX));
        let data: Vec<u8> = self.wire.buffer.drain(..take).collect();
        self.received += take as u64;
        let left = left - take as u64;
        self.framing = match self.framing {
            Framing::Length(_) => Framing::Length(left),
            _ => {
                if left == 0 {
                    while self.wire.buffer.len() < 2 {
                        self.wire.more()?;
                    }
                    if !self.wire.buffer.starts_with(b"\r\n") {
                        return Err(BodyError::Protocol);
                    }
                    self.wire.buffer.drain(..2);
                }
                Framing::Chunk(left)
            }
        };
        Ok(Some(data))
    }

    fn drain(&mut self) -> bool {
        let (mut read, began) = (0, Instant::now());
        while read <= DRAIN && began.elapsed() < PAUSE {
            match self.next() {
                Ok(Some(part)) => read += part.len() as u64,
                Ok(None) => return true,
                Err(_) => return false,
            }
        }
        false
    }
}

fn chunk_size(line: &[u8]) -> Option<u64> {
    let digits = line.iter().take_while(|b| b.is_ascii_hexdigit()).count();
    let rest = &line[digits..];
    let extension = rest.first() == Some(&b';') && !rest.contains(&b'\n');
    if !(1..=20).contains(&digits) || !(extension || rest.iter().all(|&b| b == b' ' || b == b'\t')) {
        return None;
    }
    u64::from_str_radix(std::str::from_utf8(&line[..digits]).ok()?, 16).ok()
}

fn is_token(s: &[u8]) -> bool {
    !s.is_empty() && s.iter().all(|&b| b.is_ascii_alphanumeric() || b"-!#$%&'*+.^_`|~".contains(&b))
}

/// "name: value" as h11 takes it.
fn header_line(line: &[u8]) -> Option<(&[u8], &[u8])> {
    let colon = line.iter().position(|&b| b == b':')?;
    let (name, mut value) = (&line[..colon], &line[colon + 1..]);
    while let [b' ' | b'\t', rest @ ..] = value {
        value = rest;
    }
    while let [rest @ .., b' ' | b'\t'] = value {
        value = rest;
    }
    (is_token(name) && !value.iter().any(|&b| matches!(b, 0 | b'\r' | b'\n' | 11 | 12))).then_some((name, value))
}

struct Head {
    request: Request,
    framing: Framing,
    /// Version 1.1 or later.
    modern: bool,
}

fn percent_decode(s: &[u8]) -> String {
    let hex = |b: u8| char::from(b).to_digit(16);
    let mut out = Vec::with_capacity(s.len());
    let mut i = 0;
    while i < s.len() {
        if s[i] == b'%'
            && let (Some(h), Some(l)) = (s.get(i + 1).copied().and_then(hex), s.get(i + 2).copied().and_then(hex))
        {
            out.push((h * 16 + l) as u8);
            i += 3;
        } else {
            out.push(s[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// h11's reading of a complete head; None for what it refuses.
fn parse_head(block: &[u8], server: SocketAddr) -> Option<Head> {
    let mut lines: Vec<&[u8]> = block.split(|&b| b == b'\n').map(|l| l.strip_suffix(b"\r").unwrap_or(l)).collect();
    lines.truncate(lines.len().checked_sub(2)?);
    let mut words = lines.first()?.split(|&b| b == b' ');
    let (method, target, version) = (words.next()?, words.next()?, words.next()?);
    let version = version.strip_prefix(b"HTTP/")?;
    let [major, b'.', minor] = *version else { return None };
    let visible = |s: &[u8]| !s.is_empty() && s.iter().all(|b| (0x21..0x7f).contains(b));
    if words.next().is_some() || !is_token(method) || !visible(target) || !major.is_ascii_digit() || !minor.is_ascii_digit() {
        return None;
    }
    let mut folded: Vec<Vec<u8>> = Vec::new();
    for line in &lines[1..] {
        if line.starts_with(b" ") || line.starts_with(b"\t") {
            let last = folded.last_mut()?;
            last.push(b' ');
            last.extend_from_slice(line.trim_ascii_start());
        } else {
            folded.push(line.to_vec());
        }
    }
    let mut headers: Vec<(String, String)> = Vec::new();
    let (mut length, mut chunked, mut hosts) = (None::<Vec<u8>>, false, 0);
    for line in &folded {
        let (name, value) = header_line(line)?;
        let name = String::from_utf8_lossy(name).to_ascii_lowercase();
        let mut value = value.to_vec();
        match name.as_str() {
            "content-length" => {
                let mut all = value.split(|&b| b == b',').map(<[u8]>::trim_ascii);
                let first = all.next()?;
                if all.any(|v| v != first) || first.is_empty() || first.len() > 20 || !first.iter().all(u8::is_ascii_digit) {
                    return None;
                }
                let first = first.to_vec();
                match &length {
                    Some(seen) if *seen != first => return None,
                    Some(_) => continue,
                    None => length = Some(first.clone()),
                }
                value = first;
            }
            "transfer-encoding" => {
                if chunked || !value.eq_ignore_ascii_case(b"chunked") {
                    return None;
                }
                chunked = true;
            }
            "host" => hosts += 1,
            _ => {}
        }
        headers.push((name, value.iter().map(|&b| char::from(b)).collect()));
    }
    let modern = version >= b"1.1".as_slice();
    if hosts > 1 || (version == b"1.1" && hosts == 0) {
        return None;
    }
    let framing = match (chunked, length) {
        (true, _) => Framing::Chunk(0),
        (false, Some(n)) => Framing::Length(std::str::from_utf8(&n).ok()?.parse().unwrap_or(u64::MAX)),
        (false, None) => Framing::Done,
    };
    let text = |s: &[u8]| s.iter().map(|&b| char::from(b)).collect::<String>();
    let query_at = target.iter().position(|&b| b == b'?');
    let request = Request {
        method: text(method),
        path: percent_decode(&target[..query_at.unwrap_or(target.len())]),
        query: query_at.map_or_else(String::new, |i| text(&target[i + 1..])),
        target: text(target),
        headers,
        server,
    };
    Some(Head { request, framing, modern })
}

enum Read1 {
    Head(Box<Head>),
    /// Not HTTP; `true` if it began as a HEAD request.
    Bad(bool),
    Closed,
}

fn read_head(wire: &mut Wire, kept: bool, server: SocketAddr) -> Read1 {
    let deadline = Instant::now() + HEAD_TIME;
    let mut searched = 0;
    loop {
        let b = &wire.buffer;
        let head = b.starts_with(b"HEAD ");
        if b.starts_with(b"\n") || b.starts_with(b"\r\n") {
            return Read1::Bad(false);
        }
        // a blank line: "\n\n" or "\n\r\n"
        let end = (searched..b.len()).find_map(|i| match &b[i..] {
            [b'\n', b'\n', ..] => Some(i + 2),
            [b'\n', b'\r', b'\n', ..] => Some(i + 3),
            _ => None,
        });
        if let Some(end) = end {
            let block: Vec<u8> = wire.buffer.drain(..end).collect();
            return match parse_head(&block, server) {
                Some(h) => Read1::Head(Box::new(h)),
                None => Read1::Bad(head),
            };
        }
        if b.len() > MAX_HEAD || b.first().is_some_and(|&c| c < 0x21) {
            return Read1::Bad(head);
        }
        searched = b.len().saturating_sub(2);
        let limit = if kept && b.is_empty() { IDLE_TIME } else { deadline.saturating_duration_since(Instant::now()) };
        if !matches!(wire.fill(limit), Ok(n) if n > 0) {
            return Read1::Closed;
        }
    }
}

fn reason(code: u16) -> &'static str {
    match code {
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        304 => "Not Modified",
        307 => "Temporary Redirect",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        413 => "Content Too Large",
        415 => "Unsupported Media Type",
        416 => "Range Not Satisfiable",
        422 => "Unprocessable Content",
        501 => "Not Implemented",
        502 => "Bad Gateway",
        _ => "Internal Server Error",
    }
}

fn send(stream: &mut TcpStream, mut r: Response, head: bool, close: bool) -> io::Result<()> {
    let mut out = format!("HTTP/1.1 {} {}\r\ndate: {}\r\nserver: home3d\r\n", r.status, reason(r.status), date::now()).into_bytes();
    let length = r.length();
    for (name, value) in &r.headers {
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(b": ");
        out.extend_from_slice(value);
        out.extend_from_slice(b"\r\n");
    }
    if !matches!(r.status, 204 | 304) {
        out.extend_from_slice(format!("content-length: {length}\r\n").as_bytes());
    }
    if close {
        out.extend_from_slice(b"connection: close\r\n");
    }
    out.extend_from_slice(b"\r\n");
    if head {
        return stream.write_all(&out);
    }
    match &mut r.body {
        Content::Bytes(b) => {
            if b.len() <= 16 * 1024 {
                out.extend_from_slice(b);
                stream.write_all(&out)
            } else {
                stream.write_all(&out)?;
                stream.write_all(b)
            }
        }
        Content::File(file, pieces) => {
            stream.write_all(&out)?;
            let mut chunk = vec![0; 64 * 1024];
            for piece in pieces {
                match piece {
                    Piece::Data(d) => stream.write_all(d)?,
                    Piece::Shared(d) => stream.write_all(d)?,
                    Piece::Range(start, length) => {
                        file.seek(SeekFrom::Start(*start))?;
                        let mut left = *length;
                        while left > 0 {
                            let want = chunk.len().min(usize::try_from(left).unwrap_or(usize::MAX));
                            let n = file.read(&mut chunk[..want])?;
                            if n == 0 {
                                // the file shrank: the announced length cannot be kept
                                return Err(io::ErrorKind::UnexpectedEof.into());
                            }
                            stream.write_all(&chunk[..n])?;
                            left -= n as u64;
                        }
                    }
                }
            }
            Ok(())
        }
    }
}

fn log(line: std::fmt::Arguments) {
    // (println! would panic if the output is gone)
    let _ = writeln!(io::stdout(), "{line}");
}

pub type Handler = dyn Fn(&Request, &mut Body) -> Result<Response, BodyError> + Send + Sync;

/// Answers the requests of one connection.
fn converse(handler: &Handler, wire: &mut Wire) -> io::Result<()> {
    let server = wire.stream.local_addr()?;
    let bad = || Response::new(400, "text/plain; charset=utf-8", b"Invalid HTTP request received.".to_vec());
    let mut kept = false;
    loop {
        let head = match read_head(wire, kept, server) {
            Read1::Head(h) => *h,
            Read1::Bad(head) => return send(&mut wire.stream, bad(), head, true),
            Read1::Closed => return Ok(()),
        };
        let Head { request, framing, modern } = head;
        let close = !modern || request.lists("connection", "close");
        let expects = modern && request.lists("expect", "100-continue");
        let is_head = request.method == "HEAD";
        let mut body = Body { wire, framing, expects, began: None, received: 0 };
        let answer = catch_unwind(AssertUnwindSafe(|| handler(&request, &mut body)));
        let response = match answer {
            Ok(Ok(r)) => r,
            Ok(Err(BodyError::Protocol)) => {
                log(format_args!("\"{} {}\" 400", request.method, request.target));
                return send(&mut body.wire.stream, bad(), is_head, true);
            }
            Ok(Err(BodyError::Gone)) => return Ok(()),
            Err(_) => Response::json(500, b"{\"detail\":\"internal error\"}".to_vec()),
        };
        // only what went wrong: the pages poll all day (Python runs with --log-level warning)
        if response.status >= 400 {
            log(format_args!("\"{} {}\" {}", request.method, request.target, response.status));
        }
        // a client that was never told to go on will not send: nothing can follow on this connection
        let stuck = body.expects && !body.done();
        send(&mut body.wire.stream, response, is_head, close || stuck)?;
        if stuck {
            return Ok(());
        }
        if !body.done() {
            // the client may still be sending and only read afterwards: take the rest, or the answer is lost
            if close {
                let _ = body.wire.stream.shutdown(Shutdown::Write);
            }
            if !body.drain() {
                return Ok(());
            }
        }
        if close {
            return Ok(());
        }
        kept = true;
    }
}

fn handle(handler: &Handler, stream: TcpStream) {
    if stream.set_write_timeout(Some(PAUSE)).and_then(|()| stream.set_nodelay(true)).is_err() {
        return;
    }
    let mut wire = Wire { stream, buffer: Vec::new() };
    if converse(handler, &mut wire).is_ok() {
        // Read what the client is still sending, or closing would reset the connection and lose the answer.
        let _ = wire.stream.shutdown(Shutdown::Write);
        let (deadline, mut drained) = (Instant::now() + Duration::from_secs(2), 0);
        while drained < 4 << 20 {
            wire.buffer.clear();
            match wire.fill(deadline.saturating_duration_since(Instant::now())) {
                Ok(n) if n > 0 => drained += n,
                _ => break,
            }
        }
    }
}

/// Serves until the process ends.
pub fn serve(listener: TcpListener, handler: Arc<Handler>) {
    // A panic message could quote a value: print only where it happened.
    std::panic::set_hook(Box::new(|info| {
        let place = info.location().map_or_else(String::new, |l| format!(" in {}:{}", l.file(), l.line()));
        let _ = writeln!(io::stderr(), "internal error{place}");
    }));
    // Accepted connections inherit this. (A failure leaves the system's size: more memory, nothing wrong.)
    let _ = SockRef::from(&listener).set_send_buffer_size(SEND_BUFFER);
    let open = Arc::new((Mutex::new(0usize), Condvar::new()));
    loop {
        {
            let mut used = lock(&open.0);
            while *used >= CONNECTIONS {
                used = open.1.wait(used).unwrap_or_else(std::sync::PoisonError::into_inner);
            }
            *used += 1;
        }
        let slot = Slot(open.clone());
        let Ok((stream, _)) = listener.accept() else {
            std::thread::sleep(Duration::from_millis(100));
            continue;
        };
        let handler = handler.clone();
        // (the stack is large for deeply nested JSON; only what is touched costs memory)
        let spawned = std::thread::Builder::new().stack_size(16 << 20).spawn(move || {
            let _slot = slot;
            handle(&*handler, stream);
        });
        if spawned.is_err() {
            let _ = writeln!(io::stderr(), "cannot start a thread");
        }
    }
}

struct Slot(Arc<(Mutex<usize>, Condvar)>);

impl Drop for Slot {
    fn drop(&mut self) {
        *lock(&self.0.0) -= 1;
        self.0.1.notify_one();
    }
}
