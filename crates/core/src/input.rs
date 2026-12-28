//! The form of the text that comes in: sizes, names, addresses.

use crate::error::{Error, Result};

/// Text on more than one line. Not empty.
pub fn text(field: &str, value: &str, max: usize) -> Result<String> {
    let value = value.trim();
    if value.is_empty() {
        return Err(Error::invalid(format!("`{field}` is empty."), format!("Send text in `{field}`.")));
    }
    short(field, value, max)?;
    Ok(value.to_string())
}

/// Refuses a text with too many characters.
pub fn short(field: &str, value: &str, max: usize) -> Result<()> {
    let length = value.chars().count();
    if length > max {
        return Err(Error::invalid(
            format!("`{field}` has {length} characters. The maximum is {max}."),
            "Make it shorter, or divide it into parts that each have one subject.",
        ));
    }
    Ok(())
}

/// Text on one line. Not empty.
pub fn line(field: &str, value: &str, max: usize) -> Result<String> {
    text(field, &value.split_whitespace().collect::<Vec<_>>().join(" "), max)
}

/// Text that can be absent. Empty is the same as absent.
pub fn optional(field: &str, value: Option<&str>, max: usize) -> Result<Option<String>> {
    value.filter(|v| !v.trim().is_empty()).map(|v| text(field, v, max)).transpose()
}

pub fn at_most(field: &str, length: usize, max: usize) -> Result<()> {
    if length > max {
        return Err(Error::invalid(
            format!("`{field}` has {length} items. The maximum is {max}."),
            "Use more than one call.",
        ));
    }
    Ok(())
}

/// `[a-z0-9][a-z0-9._-]{0,63}`. Capital letters, spaces and `/` are changed first.
pub fn workspace(name: &str) -> Result<String> {
    let name: String =
        name.trim().to_lowercase().chars().map(|c| if c.is_whitespace() || c == '/' { '-' } else { c }).collect();
    let good = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit();
    if name.len() <= 64 && name.starts_with(good) && name.chars().all(|c| good(c) || "._-".contains(c)) {
        Ok(name)
    } else {
        Err(Error::invalid(
            "The name of the workspace is not correct.",
            "Use 1 to 64 letters a-z, digits, `.`, `_` and `-`, with a letter or a digit first. Example: `my-project`.",
        ))
    }
}

/// The address of a page, or `None` when the text is not one.
pub fn as_address(text: &str) -> Option<String> {
    let address = text.trim().to_lowercase();
    let good =
        |part: &str| !part.is_empty() && part.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    (address.len() <= 200 && address.split('/').all(good)).then_some(address)
}

pub fn address(text: &str) -> Result<String> {
    as_address(text).ok_or_else(|| {
        Error::invalid(
            "The address of a page is not correct.",
            "Use a path such as `build/cargo-limits`: letters a-z, digits and `-`, with `/` between the parts.",
        )
    })
}

/// The type of a page is free, but it is one short word: it is shown to models outside of the marked text.
pub fn page_type(text: &str) -> Result<String> {
    let kind = text.trim().to_lowercase().replace(char::is_whitespace, "-");
    // Only people make corrections, and a correction is an entry.
    if kind == "correction" {
        return Err(Error::invalid(
            "A page cannot have the type `correction`.",
            "Use a different type. A person makes a correction as an entry.",
        ));
    }
    if (1..=40).contains(&kind.len()) && as_address(&kind).is_some() && !kind.contains('/') {
        Ok(kind)
    } else {
        Err(Error::invalid(
            "The type of the page is not correct.",
            "Use one of `concept`, `guide`, `reference`, `decision`, `project`, `incident`, or a short word of your own.",
        ))
    }
}
