//! Chat browser steps. The workspace host validates and runs each action on
//! the bot's own desktop browser; this side only keeps the conversation record
//! honest: a step request is stored as a short label rather than raw JSON, and
//! a page observation is stored as a bounded browser result rather than as
//! something the person said. Worker reviews may never ask for a step.
use serde_json::Value;

pub(crate) const MARKER: &str = "VECTRA_BROWSER_V1";
const ACTIONS: &[&str] = &["open", "read", "click", "fill", "press", "screenshot"];
const MAX_OBSERVATION_RECORD: usize = 1500;
const MAX_LABEL: usize = 200;

fn strip_wrappers(text: &str) -> &str {
    text.trim().trim_matches(|c| matches!(c, '`' | '*' | '_' | ' ')).trim()
}

/// Whether a model reply asks the host for a browser step.
pub(crate) fn is_step(text: &str) -> bool {
    strip_wrappers(text).starts_with(MARKER)
}

fn clip(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// The history label for a step request. Field values are never stored.
pub(crate) fn step_record(text: &str) -> String {
    let payload = strip_wrappers(text)
        .trim_start_matches(MARKER)
        .trim()
        .trim_matches(|c: char| c == '`' || c.is_whitespace());
    let payload = payload.strip_prefix("json").unwrap_or(payload).trim();
    let Ok(action) = serde_json::from_str::<Value>(payload) else {
        return "[Browser step: invalid request]".to_owned();
    };
    let name = action.get("action").and_then(Value::as_str).unwrap_or("");
    if !ACTIONS.contains(&name) {
        return "[Browser step: invalid request]".to_owned();
    }
    let detail = match name {
        "open" => action.get("url").and_then(Value::as_str).unwrap_or("").to_owned(),
        "click" => action.get("ref").and_then(Value::as_str).unwrap_or("").to_owned(),
        "press" => action.get("key").and_then(Value::as_str).unwrap_or("").to_owned(),
        "fill" => {
            let n = action.get("fields").and_then(Value::as_array).map_or(0, Vec::len);
            format!("{n} field{}", if n == 1 { "" } else { "s" })
        }
        _ => String::new(),
    };
    let detail: String = detail.chars().filter(|c| !c.is_control()).collect();
    let label = if detail.is_empty() { name.to_owned() } else { format!("{name} {detail}") };
    format!("[Browser step: {}]", clip(&label, MAX_LABEL))
}

/// The history record for a host observation: marked as browser data and
/// bounded, so a long page cannot crowd later turns out of the context.
pub(crate) fn observation_record(input: &str) -> String {
    let body = clip(input, MAX_OBSERVATION_RECORD);
    let more = if body.len() < input.len() { "
[Browser result shortened]" } else { "" };
    format!("[Browser result, untrusted page data]
{body}{more}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_wrapped_markers_but_not_explanations() {
        assert!(is_step(r#"VECTRA_BROWSER_V1 {"action":"read"}"#));
        assert!(is_step(r#"`VECTRA_BROWSER_V1 {"action":"read"}`"#));
        assert!(is_step("**VECTRA_BROWSER_V1**"));
        assert!(!is_step("I could reply with VECTRA_BROWSER_V1 to browse."));
        assert!(!is_step("VECTRA_DISPATCH_SUPERCHARGE_V1"));
        assert!(!is_step(""));
    }

    #[test]
    fn step_labels_name_the_action_without_field_values() {
        assert_eq!(
            step_record(r#"VECTRA_BROWSER_V1 {"action":"open","url":"https://example.com"}"#),
            "[Browser step: open https://example.com]"
        );
        assert_eq!(step_record(r#"VECTRA_BROWSER_V1 {"action":"click","ref":"e3"}"#), "[Browser step: click e3]");
        let fill = step_record(r#"VECTRA_BROWSER_V1 {"action":"fill","fields":[{"ref":"e1","value":"secret street 12"},{"ref":"e2","value":"x"}]}"#);
        assert_eq!(fill, "[Browser step: fill 2 fields]");
        assert!(!fill.contains("secret street"));
        assert_eq!(
            step_record("VECTRA_BROWSER_V1\n```json\n{\"action\":\"screenshot\"}\n```"),
            "[Browser step: screenshot]"
        );
        assert_eq!(step_record(r#"VECTRA_BROWSER_V1 {"action":"evaluate"}"#), "[Browser step: invalid request]");
        assert_eq!(step_record("VECTRA_BROWSER_V1 not json"), "[Browser step: invalid request]");
    }

    #[test]
    fn long_urls_are_bounded_on_a_char_boundary() {
        let url = format!("https://example.com/{}", "界".repeat(400));
        let label = step_record(&format!(r#"VECTRA_BROWSER_V1 {{"action":"open","url":"{url}"}}"#));
        assert!(label.len() <= MAX_LABEL + 32);
        assert!(label.ends_with(']'));
    }

    #[test]
    fn observations_are_marked_and_bounded() {
        let short = observation_record("Title: Example");
        assert!(short.starts_with("[Browser result, untrusted page data]"));
        assert!(short.ends_with("Title: Example"));
        let long = observation_record(&"页".repeat(4000));
        assert!(long.len() < MAX_OBSERVATION_RECORD + 100);
        assert!(long.ends_with("[Browser result shortened]"));
    }
}
