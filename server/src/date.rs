//! HTTP dates, and email.utils.parsedate as Starlette uses it for If-Modified-Since.

use crate::py;
use std::time::{SystemTime, UNIX_EPOCH};

const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const LONG_MONTHS: [&str; 12] =
    ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const DAYS: [&str; 7] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/// Year, month, day of a day number counted from 1970-01-01.
fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let mp = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (year_of_era + era * 400 + i64::from(month <= 2), month, day)
}

/// formatdate(seconds, usegmt=True)
pub fn http(seconds: i64) -> String {
    let days = seconds.div_euclid(86_400);
    let of_day = seconds.rem_euclid(86_400);
    let (year, month, day) = civil(days);
    let weekday = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"][days.rem_euclid(7) as usize];
    let name = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][month as usize - 1];
    format!("{weekday}, {day:02} {name} {year:04} {:02}:{:02}:{:02} GMT", of_day / 3600, of_day / 60 % 60, of_day % 60)
}

pub fn now() -> String {
    http(SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64))
}

/// int(); saturates, which keeps the order of such numbers.
fn int(s: &str) -> Option<i64> {
    let text = py::int_text(s.as_bytes())?;
    Some(text.parse().unwrap_or(if text.starts_with('-') { i64::MIN } else { i64::MAX }))
}

/// The first six fields of parsedate(): [year, month, day, hour, minute, second]. The zone is ignored there.
pub fn parsedate(text: &str) -> Option<[i64; 6]> {
    let mut data: Vec<String> = text.split(|c: char| py::is_space(c.into())).filter(|w| !w.is_empty()).map(String::from).collect();
    let first = data.first()?.clone();
    if first.ends_with(',') || DAYS.contains(&first.to_lowercase().as_str()) {
        data.remove(0);
    } else if let Some(i) = first.rfind(',') {
        data[0] = first[i + 1..].to_string();
    }
    if data.len() == 3 {
        // RFC 850
        let mut date: Vec<String> = data[0].split('-').map(String::from).collect();
        if date.len() == 3 {
            date.extend_from_slice(&data[1..]);
            data = date;
        }
    }
    if data.len() == 4 {
        let s = data[3].clone();
        match s.find('+').or_else(|| s.find('-')) {
            Some(i) if i > 0 => {
                data[3] = s[..i].to_string();
                data.push(s[i..].to_string());
            }
            _ => data.push(String::new()),
        }
    }
    if data.len() < 5 {
        return None;
    }
    let [mut dd, mm, mut yy, mut tm, mut tz]: [String; 5] = std::array::from_fn(|i| data[i].clone());
    if dd.is_empty() || mm.is_empty() || yy.is_empty() {
        return None;
    }
    let number = |m: &str| MONTHS.iter().position(|&x| x == m).or_else(|| LONG_MONTHS.iter().position(|&x| x == m));
    let month = match number(&mm.to_lowercase()) {
        Some(m) => m,
        None => {
            let m = number(&dd.to_lowercase())?;
            dd = mm.to_lowercase();
            m
        }
    } as i64
        + 1;
    if let Some(d) = dd.strip_suffix(',') {
        dd = d.to_string();
    }
    if yy.find(':').is_some_and(|i| i > 0) {
        std::mem::swap(&mut yy, &mut tm);
    }
    if let Some(y) = yy.strip_suffix(',') {
        yy = y.to_string();
    }
    let first = yy.chars().next()?;
    if !py::isdigit(first.to_string().as_bytes()) {
        std::mem::swap(&mut yy, &mut tz);
    }
    if let Some(t) = tm.strip_suffix(',') {
        tm = t.to_string();
    }
    let mut time: Vec<&str> = tm.split(':').collect();
    if time.len() == 1 && time[0].contains('.') {
        time = time[0].split('.').collect();
    }
    let (hour, minute, second) = match time[..] {
        [h, m] => (h, m, "0"),
        [h, m, s] => (h, m, s),
        _ => return None,
    };
    let mut year = int(&yy)?;
    let (day, hour, minute, second) = (int(&dd)?, int(hour)?, int(minute)?, int(second)?);
    if year < 100 {
        year += if year > 68 { 1900 } else { 2000 };
    }
    Some([year, month, day, hour, minute, second])
}
