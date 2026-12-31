//! The smart home's lights, the room climate and the TV.

use crate::client::{Upstream, call};
use crate::json::{self, Doc, Kind, Node, Unwritable};
use crate::py;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

/// GET answers are reused this long.
const CACHE: Duration = Duration::from_secs(5);

/// The tests make it long, so that comparing with Python does not depend on timing. Only they set the first
/// variable (it also keeps the server from calling any address but this computer's).
fn cache_time() -> Duration {
    static TIME: OnceLock<Duration> = OnceLock::new();
    *TIME.get_or_init(|| {
        let test = std::env::var_os("HOME3D_LOOPBACK_ONLY").and_then(|_| std::env::var("HOME3D_TEST_CACHE_S").ok());
        test.and_then(|s| s.parse().ok()).map_or(CACHE, Duration::from_secs)
    })
}

/// A lock that stays usable after a panic.
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Why there is no answer.
pub enum Failure {
    Upstream(Upstream),
    /// An answer of a shape Python's code cannot handle (it answers 500).
    Shape,
}

impl From<Upstream> for Failure {
    fn from(e: Upstream) -> Self {
        if e.broken { Failure::Shape } else { Failure::Upstream(e) }
    }
}

/// A value for an answer, or one that cannot be written.
pub type Written = Result<Vec<u8>, Unwritable>;

fn written(node: Option<Node>) -> Written {
    let mut out = Vec::new();
    match node {
        Some(node) => node.write(&mut out, false)?,
        None => out.extend_from_slice(b"null"),
    }
    Ok(out)
}

fn boolean(b: bool) -> Vec<u8> {
    if b { b"true".to_vec() } else { b"false".to_vec() }
}

/// `value or {}` before a .get(): None for the falsy values, an error for other things that have no .get.
fn as_dict(node: Node<'_>) -> Result<Option<Node<'_>>, Failure> {
    if !node.truthy() {
        Ok(None)
    } else if node.is_dict() {
        Ok(Some(node))
    } else {
        Err(Failure::Shape)
    }
}

pub struct Device {
    pub name: Vec<u8>,
    label: Vec<u8>,
    kind: &'static str,
    on: bool,
    level: Option<String>,
    temp: Written,
    reachable: bool,
    dimmable: bool,
}

impl Device {
    /// label(): "Plug Fan" -> "Fan", "7" -> "Light 7".
    fn label_of(name: &[u8]) -> Vec<u8> {
        match name.strip_prefix(b"Plug ") {
            Some(rest) if !rest.is_empty() => rest.to_vec(),
            _ if py::isdigit(name) => [b"Light ".as_slice(), name].concat(),
            _ => name.to_vec(),
        }
    }

    pub fn write(&self) -> Written {
        let text = |s: &[u8]| {
            let mut out = Vec::new();
            json::write_str(s, &mut out, false).map(|()| out)
        };
        Ok(json::object(&[
            ("name", text(&self.name)?),
            ("label", text(&self.label)?),
            ("kind", json::quoted(self.kind)),
            ("on", boolean(self.on)),
            ("level", self.level.clone().map_or_else(|| b"null".to_vec(), String::into_bytes)),
            ("temp", self.temp.clone().map_err(|_| Unwritable)?),
            ("reachable", boolean(self.reachable)),
            ("dimmable", boolean(self.dimmable)),
        ]))
    }
}

fn devices(doc: &Doc) -> Result<Vec<Device>, Failure> {
    let Some(d) = as_dict(doc.root())? else { return Ok(Vec::new()) };
    let Some(list) = d.get("devices").filter(Node::truthy) else { return Ok(Vec::new()) };
    if matches!(list.kind(), Kind::Bool(_) | Kind::Int(_) | Kind::Float(_)) {
        return Err(Failure::Shape); // not iterable
    }
    // (a string or an object gives nothing: its members are not objects)
    let mut out = Vec::new();
    for x in list.items().filter(Node::is_dict) {
        let Some(Kind::Str(name)) = x.get("name").map(|n| n.kind()) else { continue };
        let kind = match x.get("kind").map(|n| n.kind()) {
            Some(Kind::Str(s)) if *s == *b"light" => "light",
            Some(Kind::Str(s)) if *s == *b"plug" => "plug",
            _ => continue,
        };
        // (a bool is an int in Python)
        let level = match x.get("brightness").map(|n| n.kind()) {
            Some(Kind::Int(n)) => Some(n.to_string()),
            Some(Kind::Bool(b)) => Some(b.to_string()),
            _ => None,
        };
        out.push(Device {
            label: Device::label_of(&name),
            name: name.into_owned(),
            kind,
            on: x.get("is_on").is_some_and(|n| n.truthy()),
            dimmable: level.is_some(),
            level,
            temp: written(x.get("color_temp")),
            reachable: !matches!(x.get("reachable").map(|n| n.kind()), Some(Kind::Bool(false))),
        });
    }
    Ok(out)
}

/// isinstance(v, (int, float)): the value round(v, 1) gives, written; bools count when `bools` is set.
fn rounded(node: Option<Node>, bools: bool) -> Option<Written> {
    match node?.kind() {
        Kind::Int(n) => Some(Ok(n.as_bytes().to_vec())),
        Kind::Bool(b) if bools => Some(Ok(vec![b'0' + u8::from(b)])),
        Kind::Float(f) if f.is_finite() => Some(Ok(py::float_repr(py::round1(f)).into_bytes())),
        Kind::Float(_) => Some(Err(Unwritable)),
        _ => None,
    }
}

pub struct Climate {
    pub temp: Written,
    pub humidity: Written,
    pub updated: Written,
    pub online: bool,
}

impl Climate {
    pub fn write(self) -> Written {
        Ok(json::object(&[
            ("temp", self.temp?),
            ("humidity", self.humidity?),
            ("updated", self.updated?),
            ("online", boolean(self.online)),
        ]))
    }
}

#[derive(Default)]
struct Cache {
    answers: HashMap<String, (Instant, Arc<Doc>)>,
    /// Counts the changes of the lights: an answer asked for before one is not kept.
    generation: u64,
    switching: u32,
}

pub struct SmartHome {
    url: String,
    token: String,
    printer: String,
    cache: Mutex<Cache>,
    /// One switch at a time, as in Python, so two never mix their requests.
    switches: Mutex<()>,
}

/// While it lives the lights are being switched; nothing read in that time is kept.
struct Switching<'a>(&'a SmartHome);

impl Drop for Switching<'_> {
    fn drop(&mut self) {
        let mut cache = lock(&self.0.cache);
        cache.switching -= 1;
        cache.generation += 1;
        cache.answers.remove(&self.0.devices_url());
    }
}

impl SmartHome {
    pub fn new(url: &str, token: String, printer: &str) -> Self {
        let trim = |s: &str| s.trim_end_matches('/').to_string();
        SmartHome { url: trim(url), token, printer: trim(printer), cache: Mutex::default(), switches: Mutex::new(()) }
    }

    /// False while SMARTHOME_URL is unset.
    pub fn configured(&self) -> bool {
        !self.url.is_empty()
    }
    pub fn token(&self) -> &str {
        &self.token
    }

    fn devices_url(&self) -> String {
        format!("{}/api/devices", self.url)
    }

    /// `fresh`: ask even if an answer is at hand.
    fn get(&self, url: &str, token: &str, fresh: bool) -> Result<Arc<Doc>, Upstream> {
        let generation = {
            let cache = lock(&self.cache);
            if !fresh
                && let Some((at, doc)) = cache.answers.get(url)
                && at.elapsed() < cache_time()
            {
                return Ok(doc.clone());
            }
            cache.generation
        };
        let doc = Arc::new(call("GET", url, None, token)?);
        let mut cache = lock(&self.cache);
        if cache.generation == generation && cache.switching == 0 {
            cache.answers.insert(url.to_string(), (Instant::now(), doc.clone()));
        }
        Ok(doc)
    }

    pub fn state(&self) -> Result<Vec<Device>, Failure> {
        devices(&*self.get(&self.devices_url(), &self.token, false)?)
    }

    /// Switches a light and/or sets its brightness; gives the devices afterwards, showing what was asked.
    pub fn set_state(&self, name: &[u8], on: Option<bool>, level: Option<u8>) -> Result<Vec<Device>, Failure> {
        let _one = lock(&self.switches);
        {
            let mut cache = lock(&self.cache);
            cache.switching += 1;
            cache.generation += 1;
            cache.answers.remove(&self.devices_url());
        }
        let _switching = Switching(self);
        let body = |key: &str, value: String| {
            let mut out = b"{\"name\": ".to_vec();
            let _ = json::write_str(name, &mut out, true); // (ascii: cannot fail)
            out.extend_from_slice(format!(", \"{key}\": {value}}}").as_bytes());
            out
        };
        if let Some(on) = on {
            call("POST", &format!("{}/api/set", self.url), Some(&body("on", on.to_string())), &self.token)?;
        }
        let level = level.filter(|_| on != Some(false));
        if let Some(level) = level {
            call("POST", &format!("{}/api/light", self.url), Some(&body("level", level.to_string())), &self.token)?;
        }
        let mut out = devices(&*self.get(&self.devices_url(), &self.token, true)?)?;
        for d in out.iter_mut().filter(|d| d.name == name) {
            if let Some(on) = on {
                d.on = on;
            }
            if let Some(level) = level
                && d.dimmable
            {
                d.level = Some(level.to_string());
                d.on = true;
            }
        }
        Ok(out)
    }

    pub fn home_sensor(&self) -> Result<Option<Climate>, Failure> {
        if !self.configured() {
            return Ok(None);
        }
        let doc = self.get(&format!("{}/api/climate?hours=1", self.url), &self.token, false)?;
        let Some(d) = as_dict(doc.root())? else { return Ok(None) };
        let configured = d.get("configured").is_some_and(|n| n.truthy());
        let (true, Some(temp)) = (configured, rounded(d.get("temp"), true)) else { return Ok(None) };
        Ok(Some(Climate {
            temp,
            humidity: rounded(d.get("hum"), false).unwrap_or_else(|| Ok(b"null".to_vec())),
            updated: written(d.get("last_ts")),
            online: d.get("online").is_some_and(|n| n.truthy()),
        }))
    }

    pub fn printer_sensor(&self) -> Result<Option<Climate>, Failure> {
        if self.printer.is_empty() {
            return Ok(None);
        }
        let doc = self.get(&format!("{}/api/room?hours=1", self.printer), "", false)?;
        let Some(d) = as_dict(doc.root())? else { return Ok(None) };
        let Some(s) = d.get("state").filter(Node::is_dict) else { return Ok(None) };
        let Some(temp) = rounded(s.get("temp"), true) else { return Ok(None) };
        let ts = s.get("last").filter(Node::is_dict).and_then(|l| l.get("ts"));
        let updated = match ts.map(|n| n.kind()) {
            Some(Kind::Int(n)) => n.as_bytes().to_vec(),
            Some(Kind::Bool(b)) => vec![b'0' + u8::from(b)],
            // round(nan) and round(inf) raise
            Some(Kind::Float(f)) => py::float_to_int_text(f.round_ties_even()).ok_or(Failure::Shape)?.into_bytes(),
            _ => b"null".to_vec(),
        };
        Ok(Some(Climate {
            temp,
            humidity: rounded(s.get("hum"), false).unwrap_or_else(|| Ok(b"null".to_vec())),
            updated: Ok(updated),
            online: s.get("online").is_some_and(|n| n.truthy()),
        }))
    }
}

pub struct Tv {
    pub url: String,
    pub token: String,
    switches: Mutex<()>,
}

const TV_PATH: &str = "/api/tv/power";

impl Tv {
    pub fn new(url: &str, token: String) -> Self {
        Tv { url: url.trim_end_matches('/').to_string(), token, switches: Mutex::new(()) }
    }

    /// _parse(): (on, reachable).
    fn parse(doc: &Doc) -> Result<(bool, bool), Upstream> {
        let d = doc.root();
        match d.get("on").map(|n| n.kind()) {
            Some(Kind::Bool(on)) => Ok((on, !matches!(d.get("reachable").map(|n| n.kind()), Some(Kind::Bool(false))))),
            _ => Err(Upstream::new("unexpected answer", 502)),
        }
    }

    fn answer(on: bool, reachable: bool) -> Vec<u8> {
        json::object(&[("configured", boolean(true)), ("on", boolean(on)), ("reachable", boolean(reachable))])
    }

    pub fn state(&self) -> Result<Vec<u8>, Upstream> {
        if self.url.is_empty() {
            return Ok(json::object(&[("configured", boolean(false))]));
        }
        let doc = call("GET", &format!("{}{TV_PATH}", self.url), None, &self.token)?;
        let (on, reachable) = Self::parse(&doc)?;
        Ok(Self::answer(on, reachable))
    }

    pub fn switch(&self, on: bool) -> Result<Vec<u8>, Upstream> {
        let _one = lock(&self.switches);
        let body = format!("{{\"on\": {on}}}");
        let doc = call("POST", &format!("{}{TV_PATH}", self.url), Some(body.as_bytes()), &self.token)?;
        let (_, reachable) = Self::parse(&doc)?;
        // a TV takes seconds to wake or sleep: show what was asked, the next read shows the truth
        Ok(Self::answer(on, reachable))
    }
}
