use roxmltree::{Document, Node};
use std::collections::HashMap;

// Check the serialized XML, including names and character escaping, before
// opening it or allowing it to replace a user's file. This is not full XSD validation.
pub fn parse_document(xml: &str) -> Result<Document<'_>, String> {
    let doc = Document::parse(xml).map_err(|e| format!("Invalid XML: {e}"))?;
    let root = doc.root_element();
    if !root.has_tag_name("lexicon")
        || root.children().filter(|n| n.has_tag_name("header")).count() != 1
    {
        return Err("Expected a lexicon with one header.".into());
    }
    Ok(doc)
}

fn register_id<'a>(
    ids: &mut HashMap<&'a str, String>,
    node: Node<'a, '_>,
    label: &str,
) -> Result<(), String> {
    let id = node.attribute("id").unwrap_or("");
    if id.trim().is_empty() || id.chars().any(char::is_whitespace) {
        return Err(format!("{label} needs an ID without whitespace."));
    }
    if let Some(first) = ids.insert(id, label.to_string()) {
        return Err(format!(
            "Duplicate ID “{id}” in {first} and {label}. Each entry and sense needs a unique ID."
        ));
    }
    Ok(())
}

fn filled(node: Node<'_, '_>, name: &str) -> bool {
    node.children()
        .any(|child| child.has_tag_name(name) && !child.text().unwrap_or("").trim().is_empty())
}

// Incomplete content can be intentional while compiling a lexicon. Only
// structural errors are fatal. Return one summary for all unfinished entries.
pub fn check_xml(xml: &str) -> Result<Option<String>, String> {
    let doc = parse_document(xml)?;
    let mut ids = HashMap::new();
    let mut incomplete = Vec::new();
    for (i, entry) in doc
        .root_element()
        .children()
        .filter(|n| n.has_tag_name("entry"))
        .enumerate()
    {
        let label = format!("entry {}", i + 1);
        register_id(&mut ids, entry, &label)?;
        let name = entry
            .children()
            .find(|c| c.has_tag_name("lexical-unit"))
            .and_then(|c| c.text())
            .unwrap_or("")
            .trim();
        let mut missing = Vec::new();
        if name.is_empty() {
            missing.push("lexical unit");
        }
        let senses = entry.children().filter(|n| n.has_tag_name("sense"));
        if senses.clone().next().is_none() {
            missing.push("sense");
        }
        for (j, sense) in senses.enumerate() {
            let location = format!("{label} ({name}), sense {}", j + 1);
            register_id(&mut ids, sense, &location)?;
            if sense
                .attribute("order")
                .and_then(|v| v.parse::<i32>().ok())
                .is_none()
            {
                return Err(format!("{location} needs a numeric order."));
            }
            if !filled(sense, "grammatical-category") && !missing.contains(&"grammatical category")
            {
                missing.push("grammatical category");
            }
            if !filled(sense, "gloss") && !missing.contains(&"gloss") {
                missing.push("gloss");
            }
        }
        if !missing.is_empty() {
            incomplete.push(format!(
                "{label} ({}) is missing {}",
                if name.is_empty() {
                    entry.attribute("id").unwrap()
                } else {
                    name
                },
                missing.join(", ")
            ));
        }
    }
    Ok(incomplete.first().map(|first| {
        format!(
            "Incomplete entries: {}. For example, {first}. Save anyway?",
            incomplete.len()
        )
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    const SAMPLE: &str = r#"<lexicon><header><name>n</name></header><entry id="e1"><lexical-unit>foo</lexical-unit><sense id="s1" order="1"><grammatical-category>n</grammatical-category><gloss>foo</gloss></sense></entry></lexicon>"#;

    #[test]
    fn accepts_representative_lexicon_shape() {
        assert_eq!(check_xml(SAMPLE), Ok(None));
        assert!(check_xml(&SAMPLE.replace("<gloss>foo</gloss>", ""))
            .unwrap()
            .unwrap()
            .contains("gloss"));
    }

    #[test]
    fn rejects_missing_entry_id() {
        assert!(check_xml(&SAMPLE.replace("id=\"e1\"", ""))
            .unwrap_err()
            .contains("entry"));
    }

    #[test]
    fn checks_ids_across_entries_and_senses_and_rejects_invalid_xml() {
        assert!(check_xml(&SAMPLE.replace("s1", "e1"))
            .unwrap_err()
            .contains("Duplicate ID"));
        assert!(check_xml(&SAMPLE.replace("order=\"1\"", "order=\"bad\"")).is_err());
        assert!(check_xml(&SAMPLE.replace("foo", "\u{1}")).is_err());
        assert!(check_xml(&SAMPLE.replace("</lexicon>", "<entry id=\"e1\"/></lexicon>")).is_err());
    }
}
