//! JSON as Python reads and writes it, without building a tree: a `Doc` is the checked text, and values are
//! positions in it. So a 5 MB project costs its own size, not dozens of times that.
//! Kept from Python: NaN and Infinity, integers of any size, lone surrogates, UTF-8/16/32 input, a repeated key
//! keeps its first place and takes the last value, repr() of floats, both ensure_ascii modes.
//! Strings are WTF-8 bytes (UTF-8 that may also hold encoded surrogates).

use crate::py;
use std::borrow::Cow;
use std::collections::HashMap;

/// Containers inside each other; Python raises RecursionError above this.
pub const MAX_DEPTH: usize = 9984;
const MAX_INT_DIGITS: usize = 4300;

#[derive(Debug, PartialEq)]
pub enum Error {
    Invalid,
    TooDeep,
}

pub struct Doc {
    text: Vec<u8>,
    start: usize,
    /// Objects with a repeated key: where each begins -> (key, value) positions in the order Python keeps.
    repeated: HashMap<usize, (usize, Vec<(usize, usize)>)>,
    /// Holds a surrogate that is not half of a pair (it can never be written as UTF-8).
    pub lone_surrogate: bool,
    /// Holds NaN or an infinite number.
    pub not_finite: bool,
    /// The deepest nesting of containers.
    pub depth: usize,
}

fn is_space(c: u8) -> bool {
    matches!(c, b' ' | b'\t' | b'\n' | b'\r')
}

fn skip_space(t: &[u8], mut i: usize) -> usize {
    while t.get(i).copied().is_some_and(is_space) {
        i += 1;
    }
    i
}

/// Appends a code point; surrogates are encoded like any other (WTF-8).
pub fn push_code(out: &mut Vec<u8>, c: u32) {
    match char::from_u32(c) {
        Some(ch) => out.extend_from_slice(ch.encode_utf8(&mut [0; 4]).as_bytes()),
        None => out.extend_from_slice(&[0xe0 | (c >> 12) as u8, 0x80 | (c >> 6 & 63) as u8, 0x80 | (c & 63) as u8]),
    }
}

/// The code points of WTF-8 text.
pub fn codes(s: &[u8]) -> impl Iterator<Item = u32> {
    let mut i = 0;
    std::iter::from_fn(move || {
        let first = *s.get(i)?;
        let (len, init) = match first {
            0..0x80 => (1, u32::from(first)),
            0x80..0xe0 => (2, u32::from(first & 0x1f)),
            0xe0..0xf0 => (3, u32::from(first & 0x0f)),
            _ => (4, u32::from(first & 0x07)),
        };
        let c = s[i + 1..(i + len).min(s.len())].iter().fold(init, |c, &b| (c << 6) | u32::from(b & 0x3f));
        i += len;
        Some(c)
    })
}

/// UTF-8 that may also hold encoded surrogates (errors="surrogatepass").
fn is_wtf8(mut b: &[u8]) -> bool {
    loop {
        match std::str::from_utf8(b) {
            Ok(_) => return true,
            Err(e) => match &b[e.valid_up_to()..] {
                [0xed, 0xa0..=0xbf, 0x80..=0xbf, rest @ ..] => b = rest,
                _ => return false,
            },
        }
    }
}

/// UTF-16 or UTF-32 to WTF-8 (surrogate pairs are joined, as Python's decoder does).
fn wide(b: &[u8], size: usize, little: bool) -> Option<Vec<u8>> {
    if !b.len().is_multiple_of(size) {
        return None;
    }
    let value = |c: &[u8]| {
        let f = |v: u32, &x: &u8| (v << 8) | u32::from(x);
        if little { c.iter().rev().fold(0, f) } else { c.iter().fold(0, f) }
    };
    let mut out = Vec::with_capacity(b.len());
    let mut units = b.chunks(size).map(value).peekable();
    while let Some(mut u) = units.next() {
        if size == 4 && u > 0x10ffff {
            return None;
        }
        if size == 2
            && (0xd800..0xdc00).contains(&u)
            && let Some(low) = units.next_if(|l| (0xdc00..0xe000).contains(l))
        {
            u = 0x10000 + ((u - 0xd800) << 10) + (low - 0xdc00);
        }
        push_code(&mut out, u);
    }
    Some(out)
}

/// json.detect_encoding + bytes.decode(..., "surrogatepass"), giving WTF-8.
fn decode(mut b: Vec<u8>) -> Option<Vec<u8>> {
    if b.starts_with(&[0, 0, 0xfe, 0xff]) || b.starts_with(&[0xff, 0xfe, 0, 0]) {
        return wide(&b[4..], 4, b[0] == 0xff);
    }
    if b.starts_with(&[0xfe, 0xff]) || b.starts_with(&[0xff, 0xfe]) {
        return wide(&b[2..], 2, b[0] == 0xff);
    }
    if b.starts_with(&[0xef, 0xbb, 0xbf]) {
        b.drain(..3);
        return is_wtf8(&b).then_some(b);
    }
    let layout = if b.len() >= 4 {
        if b[0] == 0 {
            Some((if b[1] != 0 { 2 } else { 4 }, false))
        } else if b[1] == 0 {
            Some((if b[2] != 0 || b[3] != 0 { 2 } else { 4 }, true))
        } else {
            None
        }
    } else if b.len() == 2 && b[0] == 0 {
        Some((2, false))
    } else if b.len() == 2 && b[1] == 0 {
        Some((2, true))
    } else {
        None
    };
    match layout {
        Some((size, little)) => wide(&b, size, little),
        None => is_wtf8(&b).then_some(b),
    }
}

/// json.loads(bytes), as for a request body or an answer of another service.
pub fn loads(bytes: Vec<u8>) -> Result<Doc, Error> {
    Doc::new(decode(bytes).ok_or(Error::Invalid)?)
}

/// json.loads(path.read_text("utf-8")): strict UTF-8, no byte-order mark.
pub fn loads_file(bytes: Vec<u8>) -> Result<Doc, Error> {
    if std::str::from_utf8(&bytes).is_err() || bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        return Err(Error::Invalid);
    }
    Doc::new(bytes)
}

/// Reads the string that starts at the quote at `i`; gives its WTF-8 text and the position after it.
fn string(t: &[u8], i: usize) -> Result<(Cow<'_, [u8]>, usize), Error> {
    let mut at = i + 1;
    let plain = |c: u8| c != b'"' && c != b'\\' && c >= 32;
    while t.get(at).copied().is_some_and(plain) {
        at += 1;
    }
    if t.get(at) == Some(&b'"') {
        return Ok((Cow::Borrowed(&t[i + 1..at]), at + 1));
    }
    let mut out = t[i + 1..at].to_vec();
    let hex = |at: usize| -> Option<u32> {
        t.get(at..at + 4)?.iter().try_fold(0, |v, &c| Some(v * 16 + char::from(c).to_digit(16)?))
    };
    loop {
        let c = *t.get(at).ok_or(Error::Invalid)?;
        at += 1;
        match c {
            b'"' => return Ok((Cow::Owned(out), at)),
            0..32 => return Err(Error::Invalid),
            b'\\' => {
                let e = *t.get(at).ok_or(Error::Invalid)?;
                at += 1;
                match e {
                    b'"' | b'\\' | b'/' => out.push(e),
                    b'b' => out.push(8),
                    b'f' => out.push(12),
                    b'n' => out.push(10),
                    b'r' => out.push(13),
                    b't' => out.push(9),
                    b'u' => {
                        let mut u = hex(at).ok_or(Error::Invalid)?;
                        at += 4;
                        if (0xd800..0xdc00).contains(&u)
                            && t.get(at..at + 2) == Some(b"\\u")
                            && let Some(low) = hex(at + 2)
                            && (0xdc00..0xe000).contains(&low)
                        {
                            u = 0x10000 + ((u - 0xd800) << 10) + (low - 0xdc00);
                            at += 6;
                        }
                        push_code(&mut out, u);
                    }
                    _ => return Err(Error::Invalid),
                }
            }
            c => out.push(c),
        }
    }
}

/// The end of the number at `i` and whether it is a float.
fn number(t: &[u8], i: usize) -> Result<(usize, bool), Error> {
    let digits = |mut at: usize| {
        while t.get(at).is_some_and(u8::is_ascii_digit) {
            at += 1;
        }
        at
    };
    let mut at = i + usize::from(t.get(i) == Some(&b'-'));
    let whole = at;
    at = if t.get(at) == Some(&b'0') { at + 1 } else { digits(at) };
    if at == whole {
        return Err(Error::Invalid);
    }
    let (int_end, mut float) = (at, false);
    if t.get(at) == Some(&b'.') && digits(at + 1) > at + 1 {
        at = digits(at + 1);
        float = true;
    }
    if matches!(t.get(at), Some(b'e' | b'E')) {
        let sign = at + 1 + usize::from(matches!(t.get(at + 1), Some(b'+' | b'-')));
        if digits(sign) > sign {
            at = digits(sign);
            float = true;
        }
    }
    if !float && int_end - whole > MAX_INT_DIGITS {
        return Err(Error::Invalid);
    }
    Ok((at, float))
}

/// A surrogate without its other half: Python would keep it and fail when it writes it as UTF-8.
fn has_lone_surrogate(s: &[u8]) -> bool {
    if !s.contains(&0xed) {
        return false;
    }
    let mut all = codes(s).peekable();
    while let Some(c) = all.next() {
        if (0xd800..0xdc00).contains(&c) && all.next_if(|l| (0xdc00..0xe000).contains(l)).is_some() {
            continue;
        }
        if (0xd800..0xe000).contains(&c) {
            return true;
        }
    }
    false
}

impl Doc {
    /// The text the document was read from.
    pub fn into_text(self) -> Vec<u8> {
        self.text
    }

    fn new(text: Vec<u8>) -> Result<Doc, Error> {
        let mut doc = Doc { text: Vec::new(), start: skip_space(&text, 0), repeated: HashMap::new(), lone_surrogate: false, not_finite: false, depth: 0 };
        let end = doc.check(&text, doc.start, 0)?;
        if skip_space(&text, end) != text.len() {
            return Err(Error::Invalid);
        }
        doc.text = text;
        Ok(doc)
    }

    /// Checks the value at `i` and gives the position after it.
    fn check(&mut self, t: &[u8], i: usize, depth: usize) -> Result<usize, Error> {
        let word = |w: &[u8]| t[i..].starts_with(w).then_some(i + w.len());
        match t.get(i).copied().ok_or(Error::Invalid)? {
            b'"' => {
                let (s, end) = string(t, i)?;
                self.lone_surrogate |= has_lone_surrogate(&s);
                Ok(end)
            }
            open @ (b'{' | b'[') => {
                if depth >= MAX_DEPTH {
                    return Err(Error::TooDeep);
                }
                self.depth = self.depth.max(depth + 1);
                self.container(t, i, depth + 1, open == b'{')
            }
            b'n' => word(b"null").ok_or(Error::Invalid),
            b't' => word(b"true").ok_or(Error::Invalid),
            b'f' => word(b"false").ok_or(Error::Invalid),
            b'N' => {
                self.not_finite = true;
                word(b"NaN").ok_or(Error::Invalid)
            }
            b'I' => {
                self.not_finite = true;
                word(b"Infinity").ok_or(Error::Invalid)
            }
            b'-' if t.get(i + 1) == Some(&b'I') => {
                self.not_finite = true;
                word(b"-Infinity").ok_or(Error::Invalid)
            }
            _ => {
                let (end, float) = number(t, i)?;
                if float {
                    let value: Option<f64> = std::str::from_utf8(&t[i..end]).ok().and_then(|s| s.parse().ok());
                    self.not_finite |= !value.ok_or(Error::Invalid)?.is_finite();
                }
                Ok(end)
            }
        }
    }

    fn container(&mut self, t: &[u8], begin: usize, depth: usize, object: bool) -> Result<usize, Error> {
        let close = if object { b'}' } else { b']' };
        let mut i = skip_space(t, begin + 1);
        if t.get(i) == Some(&close) {
            return Ok(i + 1);
        }
        let mut seen: HashMap<Cow<[u8]>, usize> = HashMap::new();
        let mut entries: Vec<(usize, usize)> = Vec::new();
        let mut twice = false;
        loop {
            let mut key = None;
            if object {
                if t.get(i) != Some(&b'"') {
                    return Err(Error::Invalid);
                }
                let (k, end) = string(t, i)?;
                self.lone_surrogate |= has_lone_surrogate(&k);
                key = Some((k, i));
                i = skip_space(t, end);
                if t.get(i) != Some(&b':') {
                    return Err(Error::Invalid);
                }
                i = skip_space(t, i + 1);
            }
            let value = i;
            i = skip_space(t, self.check(t, i, depth)?);
            if let Some((k, at)) = key {
                match seen.get(&k) {
                    Some(&n) => {
                        entries[n] = (entries[n].0, value);
                        twice = true;
                    }
                    None => {
                        seen.insert(k, entries.len());
                        entries.push((at, value));
                    }
                }
            }
            match t.get(i) {
                Some(&c) if c == close => break,
                Some(b',') => i = skip_space(t, i + 1),
                _ => return Err(Error::Invalid),
            }
        }
        if twice {
            self.repeated.insert(begin, (i + 1, entries));
        }
        Ok(i + 1)
    }

    pub fn root(&self) -> Node<'_> {
        Node { doc: self, at: self.start }
    }
}

#[derive(Clone, Copy)]
pub struct Node<'a> {
    doc: &'a Doc,
    at: usize,
}

pub enum Kind<'a> {
    Null,
    Bool(bool),
    /// The digits as written; Python integers have no size limit.
    Int(&'a str),
    Float(f64),
    Str(Cow<'a, [u8]>),
    List,
    Dict,
}

/// A value that Python cannot put into an answer: NaN, Infinity or a surrogate.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Unwritable;

impl<'a> Node<'a> {
    fn text(&self) -> &'a [u8] {
        &self.doc.text
    }

    pub fn kind(&self) -> Kind<'a> {
        let t = self.text();
        match t[self.at] {
            b'"' => string(t, self.at).map_or(Kind::Null, |s| Kind::Str(s.0)),
            b'{' => Kind::Dict,
            b'[' => Kind::List,
            b'n' => Kind::Null,
            b't' => Kind::Bool(true),
            b'f' => Kind::Bool(false),
            b'N' => Kind::Float(f64::NAN),
            b'I' => Kind::Float(f64::INFINITY),
            b'-' if t.get(self.at + 1) == Some(&b'I') => Kind::Float(f64::NEG_INFINITY),
            _ => {
                let (end, float) = number(t, self.at).unwrap_or((self.at, false));
                let s = std::str::from_utf8(&t[self.at..end]).unwrap_or("0");
                if float { Kind::Float(s.parse().unwrap_or(f64::NAN)) } else { Kind::Int(if s == "-0" { "0" } else { s }) }
            }
        }
    }

    /// The position after this value (the text is already checked).
    fn end(&self) -> usize {
        let t = self.text();
        let mut i = self.at;
        let mut open = 0usize;
        loop {
            match t[i] {
                b'"' => {
                    i += 1;
                    while t[i] != b'"' {
                        i += if t[i] == b'\\' { 2 } else { 1 };
                    }
                }
                b'{' | b'[' => open += 1,
                b'}' | b']' => open -= 1,
                _ => {}
            }
            i += 1;
            if open == 0 {
                // a number or a word ends before the next punctuation
                if matches!(t[self.at], b'"' | b'{' | b'[') || i >= t.len() || matches!(t[i], b',' | b']' | b'}') || is_space(t[i]) {
                    return i;
                }
            }
        }
    }

    /// The (key, value) pairs of an object in Python's order; nothing for anything else.
    fn each_entry(&self, mut f: impl FnMut(Cow<'a, [u8]>, Node<'a>)) {
        let (t, doc) = (self.text(), self.doc);
        if t[self.at] != b'{' {
            return;
        }
        if let Some((_, list)) = doc.repeated.get(&self.at) {
            for &(k, v) in list {
                if let Ok((key, _)) = string(t, k) {
                    f(key, Node { doc, at: v });
                }
            }
            return;
        }
        let mut i = skip_space(t, self.at + 1);
        while t[i] != b'}' {
            let Ok((key, end)) = string(t, i) else { return };
            let value = Node { doc, at: skip_space(t, skip_space(t, end) + 1) };
            f(key, value);
            i = skip_space(t, value.end());
            if t[i] == b',' {
                i = skip_space(t, i + 1);
            }
        }
    }

    /// The members of an array; empty for anything else.
    pub fn items(&self) -> impl Iterator<Item = Node<'a>> {
        let (t, doc) = (self.text(), self.doc);
        let mut i = if t[self.at] == b'[' { skip_space(t, self.at + 1) } else { t.len() };
        std::iter::from_fn(move || {
            if i >= t.len() || t[i] == b']' {
                return None;
            }
            let node = Node { doc, at: i };
            i = skip_space(t, node.end());
            if t[i] == b',' {
                i = skip_space(t, i + 1);
            }
            Some(node)
        })
    }

    pub fn is_dict(&self) -> bool {
        self.text()[self.at] == b'{'
    }

    pub fn is_list(&self) -> bool {
        self.text()[self.at] == b'['
    }

    pub fn get(&self, key: &str) -> Option<Node<'a>> {
        let mut found = None;
        self.each_entry(|k, v| {
            if found.is_none() && *k == *key.as_bytes() {
                found = Some(v);
            }
        });
        found
    }

    /// bool(value)
    pub fn truthy(&self) -> bool {
        let t = self.text();
        match self.kind() {
            Kind::Null => false,
            Kind::Bool(b) => b,
            Kind::Int(d) => d != "0",
            Kind::Float(f) => f != 0.0,
            Kind::Str(s) => !s.is_empty(),
            Kind::List => t[skip_space(t, self.at + 1)] != b']',
            Kind::Dict => t[skip_space(t, self.at + 1)] != b'}',
        }
    }

    /// Writes the value as json.dumps(separators=(",", ":")) does. With `ascii` as ensure_ascii=True and
    /// NaN allowed (the data files); without it as an answer: UTF-8, and NaN or a surrogate is an error.
    pub fn write(&self, out: &mut Vec<u8>, ascii: bool) -> Result<(), Unwritable> {
        self.emit(out, Style::Json { ascii }).map(|_| ())
    }

    /// repr(value), as WTF-8.
    pub fn repr(&self, out: &mut Vec<u8>) {
        // (repr writes everything, so this cannot fail)
        let _ = self.emit(out, Style::Repr);
    }

    /// Writes the value and gives the position after it (so that nesting is walked only once).
    fn emit(&self, out: &mut Vec<u8>, style: Style) -> Result<usize, Unwritable> {
        let (t, doc) = (self.text(), self.doc);
        let repr = matches!(style, Style::Repr);
        let ascii = matches!(style, Style::Json { ascii: true });
        let (gap, colon): (&[u8], &[u8]) = if repr { (b", ", b": ") } else { (b",", b":") };
        let text = |s: &[u8], out: &mut Vec<u8>| if repr {
            py::str_repr(s, out);
            Ok(())
        } else {
            write_str(s, out, ascii)
        };
        match t[self.at] {
            b'"' => {
                let (s, end) = string(t, self.at).map_err(|_| Unwritable)?;
                text(&s, out)?;
                Ok(end)
            }
            open @ (b'{' | b'[') => {
                let object = open == b'{';
                let close = if object { b'}' } else { b']' };
                out.push(open);
                let member = |out: &mut Vec<u8>, at: usize, value: Option<usize>| -> Result<usize, Unwritable> {
                    match value {
                        None => Node { doc, at }.emit(out, style),
                        Some(value) => {
                            let (key, _) = string(t, at).map_err(|_| Unwritable)?;
                            text(&key, out)?;
                            out.extend_from_slice(colon);
                            Node { doc, at: value }.emit(out, style)
                        }
                    }
                };
                let end = if let Some((end, list)) = doc.repeated.get(&self.at) {
                    for (n, &(key, value)) in list.iter().enumerate() {
                        out.extend_from_slice(if n > 0 { gap } else { b"" });
                        member(out, key, Some(value))?;
                    }
                    *end
                } else {
                    let mut i = skip_space(t, self.at + 1);
                    let mut n = 0;
                    while t[i] != close {
                        out.extend_from_slice(if n > 0 { gap } else { b"" });
                        n += 1;
                        let value = if object {
                            let (_, end) = string(t, i).map_err(|_| Unwritable)?;
                            Some(skip_space(t, skip_space(t, end) + 1))
                        } else {
                            None
                        };
                        i = skip_space(t, member(out, i, value)?);
                        if t[i] == b',' {
                            i = skip_space(t, i + 1);
                        }
                    }
                    i + 1
                };
                out.push(close);
                Ok(end)
            }
            _ => {
                match self.kind() {
                    Kind::Null => out.extend_from_slice(if repr { b"None" } else { b"null" }),
                    Kind::Bool(b) => out.extend_from_slice(match (repr, b) {
                        (false, true) => b"true",
                        (false, false) => b"false",
                        (true, true) => b"True",
                        (true, false) => b"False",
                    }),
                    Kind::Int(d) => out.extend_from_slice(d.as_bytes()),
                    Kind::Float(f) if repr || f.is_finite() => out.extend_from_slice(py::float_repr(f).as_bytes()),
                    Kind::Float(f) if ascii => {
                        out.extend_from_slice(if f.is_nan() { b"NaN" } else if f > 0.0 { b"Infinity" } else { b"-Infinity" });
                    }
                    _ => return Err(Unwritable),
                }
                Ok(self.end())
            }
        }
    }
}

#[derive(Clone, Copy)]
enum Style {
    Json { ascii: bool },
    Repr,
}

/// A JSON string. `ascii`: ensure_ascii=True; else UTF-8, where a surrogate is an error.
pub fn write_str(s: &[u8], out: &mut Vec<u8>, ascii: bool) -> Result<(), Unwritable> {
    let unit = |out: &mut Vec<u8>, c: u32| out.extend_from_slice(format!("\\u{c:04x}").as_bytes());
    out.push(b'"');
    for c in codes(s) {
        match c {
            34 => out.extend_from_slice(b"\\\""),
            92 => out.extend_from_slice(b"\\\\"),
            8 => out.extend_from_slice(b"\\b"),
            12 => out.extend_from_slice(b"\\f"),
            10 => out.extend_from_slice(b"\\n"),
            13 => out.extend_from_slice(b"\\r"),
            9 => out.extend_from_slice(b"\\t"),
            0..32 => unit(out, c),
            32..127 => out.push(c as u8),
            _ if !ascii => match char::from_u32(c) {
                Some(ch) => out.extend_from_slice(ch.encode_utf8(&mut [0; 4]).as_bytes()),
                None => return Err(Unwritable),
            },
            0x10000.. => {
                unit(out, 0xd800 + ((c - 0x10000) >> 10));
                unit(out, 0xdc00 + ((c - 0x10000) & 0x3ff));
            }
            _ => unit(out, c),
        }
    }
    out.push(b'"');
    Ok(())
}

/// An object for an answer, from values that are already written.
pub fn object(entries: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut out = vec![b'{'];
    for (n, (key, value)) in entries.iter().enumerate() {
        out.extend_from_slice(if n > 0 { b"," } else { b"" });
        out.push(b'"');
        out.extend_from_slice(key.as_bytes());
        out.extend_from_slice(b"\":");
        out.extend_from_slice(value);
    }
    out.push(b'}');
    out
}

/// An array for an answer, from values that are already written.
pub fn array(items: &[Vec<u8>]) -> Vec<u8> {
    let mut out = vec![b'['];
    out.extend_from_slice(&items.join(&b','));
    out.push(b']');
    out
}

/// A Rust string as an answer value.
pub fn quoted(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() + 2);
    let _ = write_str(s.as_bytes(), &mut out, false);
    out
}
