//! A task file kept as text, so that what a transition does not touch is
//! written back byte for byte: comments, key order, list style and unknown
//! keys or sections all survive.

/// A Markdown file with YAML frontmatter.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TaskDoc {
    /// Frontmatter lines between the `---` markers, without line endings.
    front: Vec<String>,
    /// The closing marker line as found, with its line ending if it had one.
    close: String,
    /// Everything after the closing marker.
    body: String,
}

impl TaskDoc {
    pub(crate) fn parse(text: &str) -> Result<Self, String> {
        let rest = text
            .strip_prefix("---\n")
            .ok_or("the file must start with a `---` frontmatter line")?;
        let mut offset = 0;
        for line in rest.split_inclusive('\n') {
            if line.trim_end() == "---" {
                return Ok(Self {
                    front: rest[..offset].lines().map(String::from).collect(),
                    close: line.to_string(),
                    body: rest[offset + line.len()..].to_string(),
                });
            }
            offset += line.len();
        }
        Err("the frontmatter has no closing `---` line".into())
    }

    pub(crate) fn render(&self) -> String {
        let mut out = String::from("---\n");
        for line in &self.front {
            out.push_str(line);
            out.push('\n');
        }
        out.push_str(&self.close);
        out.push_str(&self.body);
        out
    }

    /// The YAML between the markers.
    pub(crate) fn frontmatter(&self) -> String {
        self.front.join("\n")
    }

    /// Sets a top-level key to an already formatted YAML value; an empty value
    /// writes `key: ` as the task template does. Replaces the key's line and
    /// any continuation lines; appends the key if it is missing.
    pub(crate) fn set_key(&mut self, key: &str, value: &str) {
        let line = format!("{key}: {value}");
        let prefix = format!("{key}:");
        let Some(start) = self.front.iter().position(|l| l.starts_with(&prefix)) else {
            self.front.push(line);
            return;
        };
        let continuation = |l: &String| l.starts_with([' ', '\t']) || l.starts_with("- ") || l == "-";
        let end = self.front[start + 1..]
            .iter()
            .position(|l| !continuation(l))
            .map_or(self.front.len(), |n| start + 1 + n);
        self.front.splice(start..end, [line]);
    }

    /// Byte range of a section's content: from after its `## name` heading line
    /// to the next `#` or `##` heading outside a code fence, or the end.
    fn section_range(&self, name: &str) -> Option<(usize, usize)> {
        let mut in_fence = false;
        let mut start = None;
        let mut offset = 0;
        for line in self.body.split_inclusive('\n') {
            let trimmed = line.trim_end();
            if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                in_fence = !in_fence;
            } else if !in_fence && (trimmed.starts_with("# ") || trimmed.starts_with("## ")) {
                if let Some(start) = start {
                    return Some((start, offset));
                }
                if trimmed.strip_prefix("## ").map(str::trim) == Some(name) {
                    start = Some(offset + line.len());
                }
            }
            offset += line.len();
        }
        start.map(|start| (start, self.body.len()))
    }

    pub(crate) fn section(&self, name: &str) -> Option<&str> {
        self.section_range(name).map(|(start, end)| &self.body[start..end])
    }

    /// Replaces a section's content, adding the section at the end if missing.
    /// Content is trimmed and followed by one blank line before the next heading.
    pub(crate) fn set_section(&mut self, name: &str, content: &str) {
        let content = content.trim_matches('\n').trim_end();
        match self.section_range(name) {
            Some((start, end)) => {
                let next_heading = end < self.body.len();
                let mut text = format!("{content}\n");
                if next_heading {
                    text.push('\n');
                }
                self.body.replace_range(start..end, &text);
            }
            None => {
                if !self.body.is_empty() && !self.body.ends_with("\n\n") {
                    self.body.push_str(if self.body.ends_with('\n') { "\n" } else { "\n\n" });
                }
                self.body.push_str(&format!("## {name}\n{content}\n"));
            }
        }
    }

    /// Ticks checklist items of a section by number, counting from 1. Items
    /// are top-level `- [ ]` / `- [x]` lines outside code fences; ticked ones
    /// keep their number. Only the box changes. Fails without changing
    /// anything when a number has no item.
    pub(crate) fn check_items(&mut self, name: &str, numbers: &[usize]) -> Result<(), String> {
        let Some((start, end)) = self.section_range(name) else {
            return Err(format!("the task has no «{name}» section"));
        };
        // Offsets of each item's box, the space inside `[ ]`.
        let mut boxes = Vec::new();
        let mut in_fence = false;
        let mut offset = start;
        for line in self.body[start..end].split_inclusive('\n') {
            let trimmed = line.trim_end();
            if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                in_fence = !in_fence;
            } else if !in_fence && ["- [ ]", "- [x]", "- [X]"].iter().any(|item| line.starts_with(item)) {
                boxes.push(offset + 3);
            }
            offset += line.len();
        }
        if let Some(&bad) = numbers.iter().find(|&&n| n == 0 || n > boxes.len()) {
            let count = boxes.len();
            let items = if count == 1 { "item" } else { "items" };
            return Err(format!("«{name}» has {count} {items}; there is no item {bad}"));
        }
        for &n in numbers {
            let at = boxes[n - 1];
            if &self.body[at..at + 1] == " " {
                self.body.replace_range(at..at + 1, "x");
            }
        }
        Ok(())
    }

    /// Adds a line at the end of a section's content.
    pub(crate) fn append_to_section(&mut self, name: &str, line: &str) {
        let existing = self.section(name).unwrap_or("").trim_end().to_string();
        let content = if existing.trim().is_empty() {
            line.to_string()
        } else {
            format!("{existing}\n{line}")
        };
        self.set_section(name, &content);
    }
}

/// A YAML scalar for one line of text: plain when that reads back as the
/// same string, double-quoted otherwise.
pub(crate) fn yaml_str(s: &str) -> String {
    if is_plain_safe(s) {
        s.to_string()
    } else {
        yaml_double_quoted(s)
    }
}

fn yaml_double_quoted(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn is_plain_safe(s: &str) -> bool {
    let Some(first) = s.chars().next() else {
        return false;
    };
    if !first.is_alphanumeric() || s.trim() != s {
        return false;
    }
    if s.contains(": ") || s.contains(" #") || s.ends_with(':') {
        return false;
    }
    if s.chars().any(|c| c.is_control() || "[]{},\"'`".contains(c)) {
        return false;
    }
    // Would read back as a bool, null or number.
    let lower = s.to_ascii_lowercase();
    if matches!(lower.as_str(), "true" | "false" | "yes" | "no" | "on" | "off" | "null") {
        return false;
    }
    s.parse::<f64>().is_err()
}

/// A flow list of double-quoted strings: `["a", "b"]`.
pub(crate) fn yaml_quoted_list(items: &[String]) -> String {
    let quoted: Vec<String> = items.iter().map(|s| yaml_double_quoted(s)).collect();
    format!("[{}]", quoted.join(", "))
}

/// A flow list of plain IDs: `[T-001, T-002]`.
pub(crate) fn yaml_id_list(ids: &[String]) -> String {
    format!("[{}]", ids.join(", "))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "---
id: T-009
title: Sample
status: todo
# a comment
priority: high
owner:\x20
files: [\"web/**\"]
depends_on:
- T-001
- T-002
tags: [tapşırıq]
---
## Tapşırıq
Do it.

## Meyar
- [ ] works

## Kontekst
```sh
## not a heading
```

## Nəticə


## Qeyd
extra section

## Review

";

    #[test]
    fn round_trip_is_byte_identical() {
        let doc = TaskDoc::parse(SAMPLE).unwrap();
        assert_eq!(doc.render(), SAMPLE);
    }

    #[test]
    fn rejects_missing_frontmatter() {
        assert!(TaskDoc::parse("# no frontmatter\n").is_err());
        assert!(TaskDoc::parse("---\nid: T-1\n").is_err());
    }

    #[test]
    fn set_key_changes_only_that_line() {
        let mut doc = TaskDoc::parse(SAMPLE).unwrap();
        doc.set_key("status", "in_progress");
        doc.set_key("owner", "agy");
        let expected = SAMPLE
            .replace("status: todo\n", "status: in_progress\n")
            .replace("owner: \n", "owner: agy\n");
        assert_eq!(doc.render(), expected);
    }

    #[test]
    fn set_key_replaces_block_values_and_appends_missing_keys() {
        let mut doc = TaskDoc::parse(SAMPLE).unwrap();
        doc.set_key("depends_on", "[T-005]");
        doc.set_key("claimed_by", "claude");
        let front = doc.frontmatter();
        assert!(front.contains("depends_on: [T-005]\ntags:"), "{front}");
        assert!(!front.contains("- T-001"), "{front}");
        assert!(front.ends_with("claimed_by: claude"), "{front}");
    }

    #[test]
    fn sections_ignore_headings_in_code_fences() {
        let doc = TaskDoc::parse(SAMPLE).unwrap();
        assert_eq!(doc.section("Tapşırıq"), Some("Do it.\n\n"));
        assert_eq!(doc.section("Kontekst"), Some("```sh\n## not a heading\n```\n\n"));
        assert_eq!(doc.section("Review"), Some("\n"));
        assert_eq!(doc.section("Missing"), None);
    }

    #[test]
    fn set_section_keeps_the_layout() {
        let mut doc = TaskDoc::parse(SAMPLE).unwrap();
        doc.set_section("Nəticə", "\nDone: x\n\n");
        assert!(doc.render().contains("## Nəticə\nDone: x\n\n## Qeyd\nextra section\n"));
        doc.append_to_section("Review", "- one");
        doc.append_to_section("Review", "- two");
        assert!(doc.render().ends_with("## Review\n- one\n- two\n"), "{}", doc.render());
    }

    #[test]
    fn set_section_adds_missing_sections() {
        let mut doc = TaskDoc::parse("---\nid: T-1\n---\n## Tapşırıq\nx\n").unwrap();
        doc.set_section("Nəticə", "done");
        assert_eq!(doc.render(), "---\nid: T-1\n---\n## Tapşırıq\nx\n\n## Nəticə\ndone\n");
    }

    #[test]
    fn check_items_ticks_only_the_boxes() {
        let text = "---\nid: T-1\n---\n## Meyar\n- [ ] one\n- [x] two\n  - [ ] nested, not an item\n```\n- [ ] in a fence\n```\n- [ ] three: `- [ ]` inline\n- [X] four\n\n## Kontekst\n- [ ] not in Meyar\n";
        let mut doc = TaskDoc::parse(text).unwrap();
        doc.check_items("Meyar", &[1, 2, 3, 3]).unwrap();
        let expected = text
            .replace("- [ ] one", "- [x] one")
            .replace("- [ ] three", "- [x] three");
        assert_eq!(doc.render(), expected);
        assert!(doc.render().contains("- [ ] in a fence") && doc.render().contains("- [ ] not in Meyar"));
    }

    #[test]
    fn check_items_refuses_numbers_without_items() {
        let text = "---\nid: T-1\n---\n## Meyar\n- [ ] one\n- [ ] two\n";
        let mut doc = TaskDoc::parse(text).unwrap();
        assert_eq!(doc.check_items("Meyar", &[1, 3]), Err("«Meyar» has 2 items; there is no item 3".into()));
        assert_eq!(doc.check_items("Meyar", &[0]), Err("«Meyar» has 2 items; there is no item 0".into()));
        assert_eq!(doc.render(), text, "nothing changes on error");
        assert_eq!(doc.check_items("Review", &[1]), Err("the task has no «Review» section".into()));
        doc.check_items("Meyar", &[]).unwrap();
        assert_eq!(doc.render(), text);
    }

    #[test]
    fn yaml_strings() {
        assert_eq!(yaml_str("Spike — PTY ⇄ WebSocket"), "Spike — PTY ⇄ WebSocket");
        assert_eq!(yaml_str("pitwall-core: model"), "\"pitwall-core: model\"");
        assert_eq!(yaml_str("say \"hi\""), "\"say \\\"hi\\\"\"");
        assert_eq!(yaml_str("123"), "\"123\"");
        assert_eq!(yaml_str("yes"), "\"yes\"");
        assert_eq!(yaml_str("[x]"), "\"[x]\"");
        assert_eq!(
            yaml_quoted_list(&["web/**".into(), "a\"b".into(), "a\\b".into()]),
            r#"["web/**", "a\"b", "a\\b"]"#
        );
        assert_eq!(yaml_id_list(&["T-001".into(), "T-002".into()]), "[T-001, T-002]");
    }
}
