//! Just enough date handling for license expiry, with no extra dependency.
//!
//! Polar sends `expires_at` as an ISO 8601 / RFC 3339 timestamp, e.g.
//! `2026-12-11T20:41:00.123456Z` or `2026-12-11T20:41:00+00:00`. The plugin
//! only ever needs to compare that moment with "now", so it converts it to
//! Unix seconds and compares numbers.

use std::time::{SystemTime, UNIX_EPOCH};

/// Seconds since 1970-01-01T00:00:00Z, now.
pub(crate) fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Days since 1970-01-01 for a proleptic Gregorian date (Howard Hinnant's
/// `days_from_civil`).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn num(s: &str) -> Option<i64> {
    (!s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        .then(|| s.parse().ok())
        .flatten()
}

/// Parses `YYYY-MM-DD[T ]HH:MM:SS[.fraction][Z|±HH:MM]` to Unix seconds.
/// No offset means UTC. Returns `None` for anything else.
pub(crate) fn parse_rfc3339(text: &str) -> Option<i64> {
    let s = text.trim();
    if s.len() < 19 || !s.is_char_boundary(19) {
        return None;
    }
    let (date, rest) = s.split_at(10);
    let sep = rest.as_bytes()[0];
    if sep != b'T' && sep != b't' && sep != b' ' {
        return None;
    }
    let time = &rest[1..9];
    let mut tail = &rest[9..];

    let d: Vec<&str> = date.split('-').collect();
    let t: Vec<&str> = time.split(':').collect();
    if d.len() != 3 || t.len() != 3 || d[0].len() != 4 {
        return None;
    }
    let (year, month, day) = (num(d[0])?, num(d[1])?, num(d[2])?);
    let (hour, minute, second) = (num(t[0])?, num(t[1])?, num(t[2])?);
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }

    // Fractional seconds: ignored (the comparison is to the second).
    if let Some(frac) = tail.strip_prefix('.') {
        let digits = frac.bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 {
            return None;
        }
        tail = &frac[digits..];
    }

    let offset = match tail {
        "" | "Z" | "z" => 0,
        _ => {
            let sign = match tail.as_bytes()[0] {
                b'+' => 1,
                b'-' => -1,
                _ => return None,
            };
            let hm = &tail[1..];
            let (h, m) = match hm.len() {
                5 if hm.as_bytes()[2] == b':' => (num(&hm[..2])?, num(&hm[3..])?),
                4 => (num(&hm[..2])?, num(&hm[2..])?),
                _ => return None,
            };
            sign * (h * 3600 + m * 60)
        }
    };

    let days = days_from_civil(year, month, day);
    Some(days * 86_400 + hour * 3600 + minute * 60 + second - offset)
}

/// Unix seconds → `YYYY-MM-DDTHH:MM:SSZ` (Howard Hinnant's `civil_from_days`).
pub(crate) fn format_rfc3339(unix: i64) -> String {
    let days = unix.div_euclid(86_400);
    let secs = unix.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        secs / 3600,
        secs % 3600 / 60,
        secs % 60
    )
}

/// Whole days left until `expires` (rounded up), never below zero. A key
/// with 13 days and 2 hours left shows "14 days left".
pub(crate) fn days_left(expires: i64, now: i64) -> u32 {
    if expires <= now {
        return 0;
    }
    let secs = expires - now;
    ((secs + 86_399) / 86_400).min(u32::MAX as i64) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_polar_formats() {
        assert_eq!(parse_rfc3339("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_rfc3339("2026-12-11T20:41:00Z"), Some(1_797_021_660));
        assert_eq!(
            parse_rfc3339("2026-12-11T20:41:00.123456Z"),
            Some(1_797_021_660)
        );
        assert_eq!(
            parse_rfc3339("2026-12-11T20:41:00+00:00"),
            Some(1_797_021_660)
        );
        assert_eq!(
            parse_rfc3339("2026-12-11T21:41:00+01:00"),
            Some(1_797_021_660)
        );
        assert_eq!(
            parse_rfc3339("2026-12-11T15:41:00-0500"),
            Some(1_797_021_660)
        );
        assert_eq!(parse_rfc3339("2026-12-11 20:41:00"), Some(1_797_021_660));
        assert_eq!(parse_rfc3339("2024-02-29T00:00:00Z"), Some(1_709_164_800));
    }

    #[test]
    fn rejects_garbage() {
        for bad in [
            "",
            "soon",
            "2026-12-11",
            "2026-13-01T00:00:00Z",
            "2026-12-11T20:41:00.Z",
            "2026-12-11T20:41:00 UTC",
            "2026-12-11T20:41:00+5",
        ] {
            assert_eq!(parse_rfc3339(bad), None, "{bad}");
        }
    }

    #[test]
    fn formats_and_round_trips() {
        assert_eq!(format_rfc3339(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_rfc3339(1_797_021_660), "2026-12-11T20:41:00Z");
        for t in [0, 951_782_400, 1_709_164_800, 1_797_021_660, 4_102_444_799] {
            assert_eq!(parse_rfc3339(&format_rfc3339(t)), Some(t));
        }
    }

    #[test]
    fn days_left_rounds_up() {
        let now = 1_000_000;
        assert_eq!(days_left(now + 14 * 86_400 - 5, now), 14);
        assert_eq!(days_left(now + 3600, now), 1);
        assert_eq!(days_left(now, now), 0);
        assert_eq!(days_left(now - 10, now), 0);
    }
}
