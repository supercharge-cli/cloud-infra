//! Select image references for the model without loading or altering image files.
use serde_json::{Value, json};
use std::collections::HashSet;

pub(crate) const MAX_MANIFEST_BYTES: u64 = 2 * 1024 * 1024;
const DEFAULT_IMAGE_CAP: usize = 4;
const MAX_ATTACHMENTS: usize = 256;
const MAX_DESCRIPTION_BYTES: usize = 8 * 1024;

pub(crate) fn plan(manifest: &Value) -> Result<Value, &'static str> {
    let attachments = manifest
        .get("attachments")
        .and_then(Value::as_array)
        .ok_or("Expected an attachments array ordered oldest to newest.")?;
    if attachments.len() > MAX_ATTACHMENTS {
        return Err("The image manifest is too large.");
    }
    let cap = match manifest.get("modelMaxImages") {
        None | Some(Value::Null) => DEFAULT_IMAGE_CAP,
        Some(n) => n
            .as_u64()
            .ok_or("modelMaxImages must be a nonnegative integer.")?
            .min(DEFAULT_IMAGE_CAP as u64) as usize,
    };
    let pin = match manifest.get("pinId") {
        None | Some(Value::Null) => None,
        Some(value) => Some(value.as_str().ok_or("pinId must be an attachment ID.")?),
    };
    let mut bytes_left = match manifest.get("maxImageBytes") {
        None | Some(Value::Null) => None,
        Some(value) => Some(
            value
                .as_u64()
                .ok_or("maxImageBytes must be a nonnegative integer.")?,
        ),
    };
    let mut checked_ids = HashSet::new();
    let mut parsed = Vec::with_capacity(attachments.len());
    for attachment in attachments {
        let id = attachment
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| {
                !id.is_empty()
                    && id.len() <= 128
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            })
            .ok_or("Invalid image attachment ID.")?;
        if !checked_ids.insert(id) {
            return Err("Image attachment IDs must be unique.");
        }
        let description = match attachment.get("description") {
            None | Some(Value::Null) => None,
            Some(value) => Some(
                value
                    .as_str()
                    .filter(|s| s.len() <= MAX_DESCRIPTION_BYTES)
                    .ok_or("Invalid or oversized image description.")?,
            ),
        };
        let bytes = match attachment.get("bytes") {
            None | Some(Value::Null) => None,
            Some(value) => Some(
                value
                    .as_u64()
                    .filter(|&n| n > 0)
                    .ok_or("Attachment bytes must be a positive integer.")?,
            ),
        };
        parsed.push((id, description, bytes));
    }
    if pin.is_some_and(|id| !checked_ids.contains(id)) {
        return Err("Pinned image is not present in this manifest.");
    }

    let mut images = HashSet::new();
    let pin_index = pin.and_then(|pin| parsed.iter().position(|(id, _, _)| *id == pin));
    for index in pin_index
        .into_iter()
        .chain((0..parsed.len()).rev().filter(|i| Some(*i) != pin_index))
    {
        if images.len() >= cap {
            break;
        }
        let (id, _, bytes) = parsed[index];
        if let Some(left) = bytes_left.as_mut() {
            // No size estimate means we can't safely include an original.
            let Some(bytes) = bytes.filter(|&size| size <= *left) else {
                continue;
            };
            *left -= bytes;
        }
        images.insert(id);
    }
    let mut model_context = Vec::with_capacity(parsed.len());
    let mut needs_descriptions = Vec::new();
    for (id, description, _) in parsed {
        if images.contains(id) {
            model_context.push(json!({"id":id, "mode":"image"}));
        } else if let Some(description) = description.filter(|s| !s.trim().is_empty()) {
            model_context.push(json!({"id":id,"description":description,"mode":"derived_text"}));
        } else {
            model_context.push(json!({"id":id,"mode":"description_pending"}));
            needs_descriptions.push(id);
        }
    }
    Ok(json!({"imageCap":cap,"context":model_context,"needsDescriptions":needs_descriptions}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newest_four_are_images_and_older_ones_are_text_or_pending() {
        let result = plan(&json!({"modelMaxImages":8,"attachments":[
            {"id":"a","description":"Login form."},{"id":"b"},{"id":"c"},{"id":"d"},{"id":"e"},{"id":"f"}
        ]})).unwrap();
        assert_eq!(
            result,
            json!({"imageCap":4,"context":[
            {"id":"a","description":"Login form.","mode":"derived_text"},
            {"id":"b","mode":"description_pending"},
            {"id":"c","mode":"image"},{"id":"d","mode":"image"},{"id":"e","mode":"image"},{"id":"f","mode":"image"}
        ],"needsDescriptions":["b"]})
        );
    }

    #[test]
    fn respects_a_text_only_model_and_never_invents_a_caption() {
        let result = plan(
            &json!({"modelMaxImages":0,"attachments":[{"id":"a","description":" "},{"id":"b"}]}),
        )
        .unwrap();
        assert_eq!(
            result,
            json!({"imageCap":0,"context":[
            {"id":"a","mode":"description_pending"},{"id":"b","mode":"description_pending"}
        ],"needsDescriptions":["a","b"]})
        );
    }

    #[test]
    fn pinning_an_older_image_displaces_a_new_one_without_raising_cap() {
        let result = plan(&json!({"pinId":"a","attachments":[
            {"id":"a"}, {"id":"b"}, {"id":"c"}, {"id":"d"}, {"id":"e"}
        ]}))
        .unwrap();
        assert_eq!(result["imageCap"], 4);
        assert_eq!(result["context"][0]["mode"], "image");
        assert_eq!(result["context"][1]["mode"], "description_pending");
        assert_eq!(result["context"][4]["mode"], "image");
    }

    #[test]
    fn known_sizes_must_fit_total_budget_even_for_the_pin() {
        let result = plan(&json!({"pinId":"a","maxImageBytes":10,"attachments":[
            {"id":"a","bytes":11,"description":"Older notes"},
            {"id":"b","bytes":6}, {"id":"c","bytes":4}, {"id":"d"}
        ]}))
        .unwrap();
        assert_eq!(result["context"][0]["mode"], "derived_text");
        assert_eq!(result["context"][1]["mode"], "image");
        assert_eq!(result["context"][2]["mode"], "image");
        assert_eq!(result["needsDescriptions"], json!(["d"]));
    }

    #[test]
    fn rejects_duplicate_ids_and_invalid_models() {
        assert!(plan(&json!({"attachments":[{"id":"same"},{"id":"same"}]})).is_err());
        assert!(plan(&json!({"modelMaxImages":-1,"attachments":[]})).is_err());
    }
}
