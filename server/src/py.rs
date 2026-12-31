//! The bits of Python's behaviour the server relies on.

use crate::json::{codes, push_code};
use crate::unicode::{DIGIT_ZEROS, NOT_PRINTABLE, OTHER_DIGITS};

/// str.isspace()
pub fn is_space(c: u32) -> bool {
    matches!(c, 9..=13 | 28..=32 | 0x85 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000)
}

/// The value of a Unicode decimal digit.
fn digit(c: u32) -> Option<u32> {
    let i = DIGIT_ZEROS.partition_point(|&zero| zero <= c);
    let zero = *DIGIT_ZEROS.get(i.checked_sub(1)?)?;
    (c - zero < 10).then(|| c - zero)
}

/// str.isdigit()
pub fn isdigit(s: &[u8]) -> bool {
    !s.is_empty()
        && codes(s).all(|c| {
            let i = OTHER_DIGITS.partition_point(|&(first, _)| first <= c);
            (48..=57).contains(&c) || (c >= 128 && digit(c).is_some()) || (i > 0 && c <= OTHER_DIGITS[i - 1].1)
        })
}

/// int(str) as its decimal text ("-12", "0"); None where Python raises ValueError.
pub fn int_text(s: &[u8]) -> Option<String> {
    let ascii: Vec<u8> = codes(s)
        .map(|c| match c {
            0..127 => c as u8,
            c if is_space(c) => b' ',
            c => digit(c).map_or(b'?', |d| b'0' + d as u8),
        })
        .collect();
    let space = |b: &u8| matches!(b, 9..=13 | b' ');
    let start = ascii.iter().position(|b| !space(b))?;
    let end = ascii.iter().rposition(|b| !space(b))? + 1;
    let mut t = &ascii[start..end];
    let negative = t.first() == Some(&b'-');
    if matches!(t.first(), Some(b'-' | b'+')) {
        t = &t[1..];
    }
    let mut digits = String::new();
    for (i, &b) in t.iter().enumerate() {
        match b {
            b'0'..=b'9' => digits.push(char::from(b)),
            // one underscore between two digits
            b'_' if i > 0 && t[i - 1].is_ascii_digit() && t.get(i + 1).is_some_and(u8::is_ascii_digit) => {}
            _ => return None,
        }
    }
    if digits.is_empty() || digits.len() > 4300 {
        return None;
    }
    let trimmed = digits.trim_start_matches('0');
    Some(match (trimmed.is_empty(), negative) {
        (true, _) => "0".into(),
        (false, true) => format!("-{trimmed}"),
        (false, false) => trimmed.into(),
    })
}

/// int(float): cut towards zero, exactly; None for NaN and Infinity.
pub fn float_to_int_text(f: f64) -> Option<String> {
    f.is_finite().then(|| {
        let s = format!("{:.0}", f.trunc());
        if s == "-0" { "0".into() } else { s }
    })
}

/// n + 1 for a decimal integer text.
pub fn add_one(n: &str) -> String {
    let (negative, digits) = n.strip_prefix('-').map_or((false, n), |d| (true, d));
    let mut d: Vec<u8> = digits.bytes().collect();
    let turns_over = if negative { b'0' } else { b'9' };
    let mut i = d.len();
    loop {
        if i == 0 {
            d.insert(0, b'1');
            break;
        }
        i -= 1;
        if d[i] == turns_over {
            d[i] = if negative { b'9' } else { b'0' };
        } else {
            d[i] = if negative { d[i] - 1 } else { d[i] + 1 };
            break;
        }
    }
    let text: String = d.into_iter().map(char::from).collect();
    let text = text.trim_start_matches('0');
    match (text.is_empty(), negative) {
        (true, _) => "0".into(),
        (false, true) => format!("-{text}"),
        (false, false) => text.into(),
    }
}

/// repr(float)
pub fn float_repr(f: f64) -> String {
    if f.is_nan() {
        return "nan".into();
    }
    if f.is_infinite() {
        return if f > 0.0 { "inf".into() } else { "-inf".into() };
    }
    let mut sci = format!("{f:e}");
    // Of two shortest texts that are equally near, Python takes the correctly rounded one (half to even).
    let count = sci.split('e').next().unwrap_or("").bytes().filter(u8::is_ascii_digit).count();
    let rounded = format!("{f:.*e}", count.saturating_sub(1));
    if rounded != sci && rounded.parse() == Ok(f) {
        sci = rounded;
    }
    let (mantissa, exp) = sci.split_once('e').unwrap_or((&sci, "0"));
    let exp: i32 = exp.parse().unwrap_or(0);
    let (sign, mantissa) = mantissa.strip_prefix('-').map_or(("", mantissa), |m| ("-", m));
    let digits: String = mantissa.chars().filter(|&c| c != '.').collect();
    let n = digits.len() as i32;
    let body = if !(-4..16).contains(&exp) {
        let tail = if n > 1 { format!(".{}", &digits[1..]) } else { String::new() };
        format!("{}{tail}e{}{:02}", &digits[..1], if exp < 0 { '-' } else { '+' }, exp.abs())
    } else if exp < 0 {
        format!("0.{}{digits}", "0".repeat((-exp - 1) as usize))
    } else if n <= exp + 1 {
        format!("{digits}{}.0", "0".repeat((exp + 1 - n) as usize))
    } else {
        format!("{}.{}", &digits[..(exp + 1) as usize], &digits[(exp + 1) as usize..])
    };
    format!("{sign}{body}")
}

/// round(x, 1): correctly rounded from the binary value, halves to even.
pub fn round1(x: f64) -> f64 {
    format!("{x:.1}").parse().unwrap_or(x)
}

/// repr(str)
pub fn str_repr(s: &[u8], out: &mut Vec<u8>) {
    let quote = if s.contains(&b'\'') && !s.contains(&b'"') { b'"' } else { b'\'' };
    out.push(quote);
    for c in codes(s) {
        let i = NOT_PRINTABLE.partition_point(|&(first, _)| first <= c);
        let escaped = match c {
            9 => "\\t".to_string(),
            10 => "\\n".to_string(),
            13 => "\\r".to_string(),
            92 => "\\\\".to_string(),
            c if c == u32::from(quote) => format!("\\{}", char::from(quote)),
            c if i == 0 || NOT_PRINTABLE[i - 1].1 < c => {
                push_code(out, c);
                continue;
            }
            c if c < 0x100 => format!("\\x{c:02x}"),
            c if c < 0x10000 => format!("\\u{c:04x}"),
            c => format!("\\U{c:08x}"),
        };
        out.extend_from_slice(escaped.as_bytes());
    }
    out.push(quote);
}
