//! `files` patterns: validation, and whether two patterns can touch the same path.

use globset::Glob;

const META: [char; 4] = ['*', '?', '[', '{'];

fn has_meta(component: &str) -> bool {
    component.contains(META)
}

/// Checks a `files` entry: a relative path or glob, without `..`, that compiles.
pub(crate) fn validate(pattern: &str) -> Result<(), String> {
    let trimmed = pattern.trim();
    if trimmed.is_empty() {
        return Err("empty files pattern".into());
    }
    if trimmed.starts_with('/') || trimmed.starts_with('~') {
        return Err(format!("files pattern must be relative: {pattern}"));
    }
    if trimmed.contains('\\') {
        return Err(format!("use '/' in files patterns: {pattern}"));
    }
    if trimmed.split('/').any(|c| c == "..") {
        return Err(format!("files pattern must not use '..': {pattern}"));
    }
    Glob::new(trimmed).map_err(|err| format!("bad files pattern {pattern}: {err}"))?;
    Ok(())
}

/// Path components. A pattern without wildcards also covers everything below
/// it, as a directory would, so it gets a trailing `**`.
fn components(pattern: &str) -> Vec<&str> {
    let trimmed = pattern.trim();
    let trimmed = trimmed.strip_prefix("./").unwrap_or(trimmed);
    let mut parts: Vec<&str> = trimmed.split('/').filter(|c| !c.is_empty() && *c != ".").collect();
    if !parts.iter().any(|c| has_meta(c)) {
        parts.push("**");
    }
    parts
}

/// Whether one path segment could match both component patterns. Two
/// wildcard components are assumed to overlap: a false alarm only blocks a
/// claim, while a missed overlap would let two agents edit the same file.
fn segment_overlap(a: &str, b: &str) -> bool {
    match (has_meta(a), has_meta(b)) {
        (false, false) => a == b,
        (true, false) => segment_match(a, b),
        (false, true) => segment_match(b, a),
        (true, true) => true,
    }
}

fn segment_match(pattern: &str, segment: &str) -> bool {
    Glob::new(pattern).map_or(true, |glob| glob.compile_matcher().is_match(segment))
}

fn overlap_from(a: &[&str], b: &[&str]) -> bool {
    match (a.first(), b.first()) {
        (None, None) => true,
        // `**` matches zero or more whole segments.
        (Some(&"**"), _) => overlap_from(&a[1..], b) || (!b.is_empty() && overlap_from(a, &b[1..])),
        (_, Some(&"**")) => overlap_from(a, &b[1..]) || (!a.is_empty() && overlap_from(&a[1..], b)),
        (None, Some(_)) | (Some(_), None) => false,
        (Some(x), Some(y)) => segment_overlap(x, y) && overlap_from(&a[1..], &b[1..]),
    }
}

/// Whether some path could be matched by both `files` patterns.
pub fn overlap(a: &str, b: &str) -> bool {
    overlap_from(&components(a), &components(b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlap_table() {
        let cases = [
            ("web/**", "web/src/**", true),
            ("web/**", "web", true),
            ("web", "web/src/App.tsx", true),
            ("web/src/**", "crates/**", false),
            ("Cargo.toml", "Cargo.lock", false),
            ("Cargo.toml", "Cargo.toml", true),
            ("Cargo.toml", "crates/**", false),
            ("crates/pitwall-core/**", "crates/pitwall-pty/**", false),
            ("crates/**", "crates/pitwall-core/src/lib.rs", true),
            ("*.md", "README.md", true),
            ("*.md", "Cargo.toml", false),
            ("web/*.ts", "web/main.ts", true),
            ("web/*.ts", "web/sub/x.ts", false),
            ("web/*.ts", "web/*.css", true), // two wildcards: assumed to overlap
            ("**", "anything/at/all", true),
            ("./web/", "web/index.html", true),
            ("web/src/**", "web/src", true),
        ];
        for (a, b, expected) in cases {
            assert_eq!(overlap(a, b), expected, "{a} vs {b}");
            assert_eq!(overlap(b, a), expected, "{b} vs {a}");
        }
    }

    #[test]
    fn validation() {
        for ok in ["web/**", "Cargo.toml", "crates/pitwall-core/**", "*.md", "web/{a,b}.ts"] {
            assert!(validate(ok).is_ok(), "{ok}");
        }
        for bad in ["", "  ", "/etc/passwd", "~/x", "../x", "web/../../x", "a\\b", "web/[x"] {
            assert!(validate(bad).is_err(), "{bad}");
        }
    }
}
