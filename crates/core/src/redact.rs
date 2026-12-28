//! Removes secrets from all text that comes in, before any other work.
//!
//! `clean` walks the full input as JSON. So a new text field is covered without more code.
//! Known formats are always secrets. A pair such as `password=…` needs a judgement, because
//! `password: string` and `token=next_token` are code, not secrets.

use crate::error::{Error, Result};
use regex::{Captures, Match, Regex};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value;
use std::sync::LazyLock;

pub const REDACTED: &str = "[redacted]";

struct Rule {
    find: Regex,
    /// Is this match a secret? It gets the text after the match too.
    judge: fn(&str, &Captures) -> bool,
}

/// The part of a match that is the secret: the first of these groups that matched, else the full match.
const SECRET_GROUPS: [&str; 5] = ["a", "b", "c", "d", "e"];

fn secret_of<'t>(found: &Captures<'t>) -> Match<'t> {
    SECRET_GROUPS.iter().find_map(|group| found.name(group)).unwrap_or_else(|| found.get_match())
}

fn pattern(pattern: &str) -> Regex {
    Regex::new(pattern).expect("the patterns are constant")
}

/// The last part of a name in capital letters, as in `PASSWORD_PROD`, and what such a name can be about instead.
const NOT_A_SECRET: &str = " BITS CHARS COUNT DAYS EXPIRES EXPIRY FILE HASH HEADER HOURS ID IDS LEN LENGTH LIFETIME \
    LIMIT MAX MIN MINUTES NAME PATH POLICY REQUIRED ROTATION SECONDS SIZE TTL TYPE URI URL ";

static RULES: LazyLock<Vec<Rule>> = LazyLock::new(|| {
    let rule = |text: &str, judge| Rule { find: pattern(text), judge };
    let always = [
        // A block that is not closed is removed to its end: the writer said that it is private.
        r"(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|\z)",
        r"\beyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?",
        r"\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b",
        r"\bgh[pousr]_[A-Za-z0-9]{30,}",
        r"\bgithub_pat_\w{40,}",
        r"\bglpat-[\w-]{20,}",
        r"\b[srp]k_(?:live|test)_[A-Za-z0-9]{10,}",
        r"\bwhsec_[A-Za-z0-9+/=]{16,}",
        r"\bxox[a-z]-[A-Za-z0-9-]{10,}",
        r"\bxapp-[A-Za-z0-9-]{20,}",
        r"\bhooks\.slack\.com/services/(?P<a>[\w/]{20,})",
        r"\bAIza[\w-]{35}",
        r"\bya29\.[\w-]{20,}",
        r"\bGOCSPX-[\w-]{20,}",
        r"\bnpm_[A-Za-z0-9]{36}",
        r"\bpypi-[\w-]{50,}",
        r"\bhf_[A-Za-z0-9]{30,}",
        r"\bgsk_[A-Za-z0-9]{30,}",
        r"\bdckr_pat_[\w-]{20,}",
        r"\bdo[opr]_v1_[a-f0-9]{64}",
        r"\bSG\.[\w-]{16,}\.[\w-]{16,}",
        r"\bhvs\.[\w-]{20,}",
        r"\btskey-[\w-]{20,}",
        r"\b\d{8,10}:[\w-]{35}\b",
        r"\bAGE-SECRET-KEY-1[A-Z0-9]{50,}",
        r"\bmm_[A-Za-z0-9]{40}",
    ];
    let mut rules: Vec<Rule> = always.iter().map(|text| rule(text, |_, _| true)).collect();
    // `sk-` and `bearer` are also the start of normal words. A digit makes the difference.
    rules.push(rule(r"\bsk-[\w-]{20,}", |_, m| has_digit(&m[0])));
    rules.push(rule(r"(?i)\bbearer\s+(?P<a>[\w.~+/=-]{16,})", |_, m| has_digit(&m["a"])));
    rules.push(rule(
        r#"(?i)\bauthorization\b\\?["']?[ \t]*[:=][ \t]*\\?["']?(?P<scheme>(?:bearer|basic|token|digest|negotiate|apikey)[ \t]+)?(?P<a>[^\s"'`\\]+)"#,
        |rest, m| {
            let value = &m["a"];
            !is_placeholder(value, rest)
                && !is_type(value)
                && if m.name("scheme").is_some() {
                    value.len() >= 6
                } else {
                    value.len() >= 12 && has_digit(value)
                }
        },
    ));
    rules.push(rule(r#"(?i)\b[a-z][a-z0-9+.-]*://[^\s/:@"'<>]*:(?P<a>[^\s/"'<>]+)@"#, |rest, m| {
        !is_placeholder(&m["a"], rest)
    }));
    let name = r"(?P<name>[\w.-]*(?:password|passwd|passphrase|pwd|_pass|contrase(?:ñ|n\u{303}?|ny)a|passwort|kennwort|senha|secret|token|credential|(?:api|access|account|private|secret|encryption|signing|auth)[_-]?key))(?P<suffix>(?-i:(?:_[A-Z0-9]+)+)|_(?:base|prod|production|dev|staging|test|local|old|new|\d+))?";
    let value = r#"(?:\\"(?P<a>[^"\n]*?)\\"|"(?P<b>(?:[^"\\\n]|\\.)*)"|'(?P<c>(?:[^'\\\n]|\\.)*)'|`(?P<d>[^`\n]*)`|\\?["'`]?(?P<e>[^\s"'`]+))"#;
    rules
        .push(rule(&format!(r#"(?i){name}\\?["'`]?(?P<sep>[ \t]*(?:=>|:=|={{1,3}}|:)[ \t]*){value}"#), is_secret_pair));
    // The value alone on the next line, as in YAML.
    rules.push(rule(&format!(r"(?i){name}:[ \t]*\n[ \t]+(?P<a>\S{{5,}})[ \t]*(?:\n|\z)"), |rest, m| {
        has_digit(&m["a"]) && !is_placeholder(&m["a"], rest) && !is_prose(&m["a"]) && !m["a"].ends_with(':')
    }));
    rules.push(rule(&format!(r"(?i)--{name}(?P<sep>[ \t]+){value}"), is_secret_pair));
    // A sentence: "the password of the router is …", "la contraseña es …", "clave del wifi: …".
    let name = r"(?P<name>[\w.-]*(?:password|passwd|passphrase|passcode|contrase(?:ñ|n\u{303}?|ny)a|passwort|kennwort|senha|mot de passe)|\bclave|\b(?:secret|token|(?:api|access|private|secret)[ _-]?key))";
    let of =
        r"(?P<of>[ \t]+(?:de|del|da|do|para|en|of|for|on|in|from|für|von|vom|pour|du)\b(?:[^\n.,;:=?!]|\.\w){0,60}?)?";
    // The limit keeps the time linear when no value is a secret. `text` takes the rest of a longer secret.
    let value = value.replace(r#"[^\s"'`]+))"#, r#"[^\s"'`]{1,200}))"#);
    let is = r"(?P<is>[ \t]+(?:es|is|era|was|ist|war|est|é|és)(?:[ \t]+(?:ahora|now))?(?:[ \t]*:)?[ \t]+)";
    rules.push(rule(
        &format!(
            r#"(?i)(?P<word>\bpalabras?[ \t]+)?{name}{of}(?:{is}|\\?["'`]?(?P<sep>[ \t]*(?:=>|:=|={{1,3}}|:)[ \t]*)){value}"#
        ),
        is_secret_sentence,
    ));
    rules
});

fn has_digit(text: &str) -> bool {
    text.contains(|c: char| c.is_ascii_digit())
}

/// `$NAME`, `${NAME}`, `<your key>`, `{{ key }}`, `%NAME%`, `****`, and what this module wrote before.
/// `rest` is the text after the value.
fn is_placeholder(value: &str, rest: &str) -> bool {
    static EXACT: LazyLock<Regex> = LazyLock::new(|| {
        pattern(r"^(?:\$[A-Z_][A-Z0-9_]*|\$[a-z_]+|\$\{[^}]*\}?|\$\(.*|\{\{.*|\{[\w.]*\}|<[^<>]*>|%\w+%|[*x.X•_-]+)$")
    });
    let end = value.trim_end_matches([',', ';', '.', ')', ']', '}', '&']);
    let open = value.starts_with('<') && !value.contains('>') && rest.lines().next().is_some_and(|l| l.contains('>'));
    let variable = value.strip_prefix('$').is_some_and(is_named_after_a_secret);
    let removed = value.strip_prefix(REDACTED).is_some_and(|more| more.chars().all(|c| c.is_ascii_punctuation()));
    removed || open || variable || EXACT.is_match(value) || EXACT.is_match(end)
}

/// A type or an empty value of a program or a schema. It is never the secret itself.
fn is_type(value: &str) -> bool {
    const TYPES: &str = " any array bool boolean bytes char false input int integer nil none null number object \
        optional option private protected public required secretstr self static str string text true undefined \
        unknown varchar void ";
    listed(value, TYPES)
}

/// Words that come after `password:` or `token:` in a sentence, and the names of algorithms.
fn is_prose(value: &str) -> bool {
    const WORDS: &str = " basic bearer empty env environment expired expires header hidden incorrect invalid literal \
        missing never rejected rotated stored unset value wrong yes ";
    const ABOUT_SECRETS: &str = " average based bit bits byte bytes char character characters chars day days encoded \
        encrypted every generated hashed hour hours length lifetime long managed max maximum min minimum minute \
        minutes month months only random rotate rotated second seconds signed week weeks year years ";
    static ALGORITHM: LazyLock<Regex> = LazyLock::new(|| {
        pattern(
            r"(?i)^(?:base(?:16|32|58|64)(?:url)?|sha-?\d+|md5|[rhep]s(?:256|384|512)|aes-?\d*|argon2(?:id|i|d)?|bcrypt|scrypt|pbkdf2|ed25519|x25519|x509|oauth2?|pkcs\d+|uuid(?:v?\d)?|utf-?8|k8s|sqlite3?|s3|ec2)$",
        )
    });
    let parts = |value: &str| value.split(['-', '_', '/']).map(str::to_lowercase).collect::<Vec<_>>();
    let about = parts(value).iter().any(|part| ABOUT_SECRETS.contains(&format!(" {part} ")));
    listed(value, WORDS) || ALGORITHM.is_match(value) || about
}

fn listed(value: &str, words: &str) -> bool {
    value.split('|').all(|word| {
        let word = word.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
        word.is_empty() || words.contains(&format!(" {word} "))
    })
}

/// `get_key()`, `Option<String>`, `os.environ["X"]`, `cfg.password`: clearly a part of a program.
fn is_call_or_member(value: &str, rest: &str) -> bool {
    static CALL: LazyLock<Regex> = LazyLock::new(|| {
        pattern(r"^[&*]?[A-Za-z_]\w*(?:(?:\.|::|->)[A-Za-z_]\w*)*(?:\(.*\)|<.*>|\[.*\])(?:[?.\w()]*)$")
    });
    static OPEN: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[&*]?[A-Za-z_]\w*(?:(?:\.|::|->)[A-Za-z_]\w*)*[(\[]$"));
    static MEMBER: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[A-Za-z_]+(?:(?:\.|::|->)[A-Za-z_]+)+$"));
    const ROOTS: &str = " args body cfg conf config ctx data env event form input opts options os params process props \
        req request self settings state this user ";
    let member = || {
        let root = value.split(['.', ':', '-']).next().unwrap_or_default().to_lowercase();
        ROOTS.contains(&format!(" {root} ")) || value.split(['.', ':']).any(names_a_secret)
    };
    CALL.is_match(value)
        || (OPEN.is_match(value) && rest.starts_with(['"', '\'', '`']))
        || (MEMBER.is_match(value) && member())
}

const SECRET_WORDS: [&str; 9] =
    ["password", "passwd", "passphrase", "pwd", "secret", "token", "credential", "credentials", "key"];

/// The words of a name: `userPassword` and `user_password` have two.
fn name_parts(name: &str) -> Vec<String> {
    static PART: LazyLock<Regex> = LazyLock::new(|| pattern(r"[A-Z]?[a-z]+|[A-Z]+"));
    PART.find_iter(name).map(|part| part.as_str().to_lowercase()).collect()
}

fn names_a_secret(name: &str) -> bool {
    name_parts(name).iter().any(|part| SECRET_WORDS.contains(&part.as_str()))
}

/// A variable with a name such as `userPassword` or `next_token`. `mysecretpassword` is not one: it has no parts.
fn is_named_after_a_secret(name: &str) -> bool {
    name.chars().all(|c| c.is_ascii_alphabetic() || c == '_') && name_parts(name).len() > 1 && names_a_secret(name)
}

fn is_secret_pair(rest: &str, found: &Captures) -> bool {
    let name = &found["name"];
    let lower = name.to_lowercase();
    let sep = &found["sep"];
    let tight = sep == "=";
    if let Some(suffix) = found.name("suffix")
        && NOT_A_SECRET.contains(&format!(" {} ", suffix.as_str().rsplit('_').next().unwrap_or_default()))
    {
        return false;
    }
    let is_password = names_a_password(&lower)
        || ["password", "passwd", "passphrase", "pwd", "_pass", "secret", "secret_key"]
            .iter()
            .any(|end| lower.ends_with(end));
    let group = secret_of(found);
    let quoted = found.name("e").is_none();
    let value =
        if quoted { group.as_str() } else { group.as_str().trim_end_matches([',', ';', '.', ')', ']', '}', '&']) };
    // `{password:string,token:string}`: the first part tells what it is.
    let head = value.split([',', ';']).next().unwrap_or_default();
    // `password=password` gives a variable to an argument with the same name.
    let same_name = name_parts(name).last().is_some_and(|last| head.eq_ignore_ascii_case(last));
    if head.is_empty() || is_placeholder(group.as_str(), rest) || is_type(head) || same_name {
        return false;
    }
    let (length, digit) = (value.chars().count(), has_digit(value));
    if quoted {
        let spaces = value.contains(char::is_whitespace);
        return match is_password {
            true if tight => true,
            true if spaces => !is_description(value),
            true => !is_prose(value),
            false => !spaces && !is_prose(value) && ((length >= 6 && digit) || length >= 16),
        };
    }
    // The closing bracket of a call was perhaps removed as punctuation.
    let code = [head, value, group.as_str(), group.as_str().trim_end_matches([',', ';', '.'])];
    if code.iter().any(|code| is_call_or_member(code, rest))
        || (lower.ends_with("pwd") && value.starts_with(['/', '~']))
    {
        return false;
    }
    // The names of environment variables: `API_KEY=…` is always a value, not code.
    let environment = tight && !name.contains(|c: char| c.is_lowercase());
    if is_password && tight {
        return true;
    }
    let ends_line = value.len() == group.len() && (rest.is_empty() || rest.starts_with(['\n', '"', '\'', '`']));
    if is_prose(head) {
        return false;
    }
    if is_password {
        let symbol = value.contains(|c: char| c.is_ascii_punctuation() && !"-_./".contains(c));
        return !is_named_after_a_secret(head)
            && ((length >= 5 && (digit || symbol)) || (sep.contains(':') && ends_line && length >= 6));
    }
    let snake = head.contains('_') && head.chars().all(|c| c.is_ascii_lowercase() || c == '_');
    let variable = !environment && (snake || is_named_after_a_secret(head));
    let letter = value.contains(|c: char| c.is_alphabetic());
    length >= 8 && letter && !variable && (digit || tight || length >= 20)
}

/// The words for "password" in other languages than English.
fn names_a_password(lower: &str) -> bool {
    ["contraseña", "contrasen\u{303}a", "contrasena", "contrasenya", "passwort", "kennwort", "senha", "mot de passe"]
        .iter()
        .any(|end| lower.ends_with(end))
}

/// In a sentence, the word after "is" is normally not a secret: "the password is required". So the value must look like
/// one. "Clave" is also "the main point" and "the key of a table", and a token has a normal meaning too: more is necessary.
/// A text that is removed does not come back, so a name of a thing, a version or a date is not a secret here.
fn is_secret_sentence(rest: &str, found: &Captures) -> bool {
    // A version, a date, a constant, or a file with its folder.
    static PLAIN: LazyLock<Regex> =
        LazyLock::new(|| pattern(r"^v?\d+(?:\.\d+)+\S*$|^\d{4}-\d\d-\d\d|^[A-Z0-9]+(?:_[A-Z0-9]+)+$|/.*\.\w{1,5}$"));
    // `billing-db-v2`
    static WORDS: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[a-z]+(?:[-_.][a-z]+)*(?:[-_.]?v?\d{1,4})?$"));
    static ACCESS: LazyLock<Regex> = LazyLock::new(|| {
        pattern(
            r"(?i)\b(?:wi-?fi|router|r[ée]d|vpn|ssh|root|admin\w*|usuario|user|cuenta|correo|e?mail|acceso|login|panel|servidor|server|nas|banco)\b",
        )
    });
    let name = found["name"].to_lowercase();
    let is_clave = name == "clave";
    let is_pair = found.name("sep").is_some();
    // `is_secret_pair` has the judgement about `password: …`.
    if found.name("word").is_some() || (is_pair && found.name("of").is_none() && !is_clave) {
        return false;
    }
    let group = secret_of(found);
    let quoted = found.name("e").is_none();
    let value = group.as_str().trim_matches(|c: char| "*_,;.:!?()[]{}<>\"'`&".contains(c));
    if value.is_empty()
        || value.contains("://")
        || is_placeholder(group.as_str(), rest)
        || is_type(value)
        || is_prose(value)
        || is_call_or_member(value, rest)
        || PLAIN.is_match(value)
    {
        return false;
    }
    let (length, digit) = (value.chars().count(), has_digit(value));
    let strict = names_a_password(&name)
        || ["password", "passwd", "passphrase", "passcode"].iter().any(|end| name.ends_with(end));
    if strict {
        let spaces = value.contains(char::is_whitespace);
        let symbol = value.contains(|c: char| "@#$%^&*+=!?~|".contains(c));
        return if spaces {
            (digit || symbol) && !is_description(value)
        } else {
            quoted || (length >= 4 && (digit || symbol))
        };
    }
    let letter = value.contains(char::is_alphabetic);
    if !digit || !letter || value.contains(|c: char| c.is_whitespace() || c == '/') {
        return false;
    }
    if !is_clave {
        return length >= 12 && !WORDS.is_match(value);
    }
    // "La clave del wifi es …" is a password. Without such a word, only a mixed value is: `Tr0mbon`, not `PostgreSQL17`.
    if found.name("of").is_some_and(|of| ACCESS.is_match(of.as_str())) {
        return length >= 6 && !value.contains('_');
    }
    let marks: Vec<char> = value.chars().collect();
    let inner = marks.windows(3).any(|c| c[0].is_alphabetic() && c[1].is_ascii_digit() && c[2].is_alphabetic());
    length >= 8 && inner && value.contains(char::is_lowercase) && value.contains(char::is_uppercase)
}

/// The text that a schema or a form has for a password: "The password of the user", "At least 8 characters".
fn is_description(value: &str) -> bool {
    let mut words = value.split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty());
    let first = words.clone().next().unwrap_or_default().to_lowercase();
    ["the", "a", "an", "your", "enter", "must", "at"].contains(&first.as_str())
        && words.any(|word| is_prose(word) || ["password", "token"].contains(&word.to_lowercase().as_str()))
}

/// Removes `<private>…</private>`, also when one is in another one. A block that is not closed goes to the end.
fn remove_private(text: &str) -> (String, usize) {
    static TAG: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)<(/?)private(?:\s[^>]*)?>"));
    let (mut out, mut count, mut depth, mut end) = (String::new(), 0, 0_usize, 0);
    for tag in TAG.captures_iter(text) {
        let at = tag.get_match();
        if tag[1].is_empty() {
            if depth == 0 {
                out.push_str(&text[end..at.start()]);
                out.push_str(REDACTED);
                count += 1;
            }
            depth += 1;
        } else if depth > 0 {
            depth -= 1;
            end = at.end();
        }
    }
    if depth == 0 {
        out.push_str(&text[end..]);
    }
    (out, count)
}

/// Removes the secrets of one text. Gives the new text and how many were removed.
pub fn text(input: &str) -> (String, usize) {
    // Characters that nobody sees have no use in a memory, and could hide a secret or break the marks of a snippet.
    let unseen =
        |c: char| (c.is_control() && !matches!(c, '\n' | '\t')) || "\u{200b}\u{2060}\u{feff}\u{ad}".contains(c);
    let visible: String = input.chars().filter(|c| !unseen(*c)).collect();
    let (mut text, mut count) = remove_private(&visible);
    for rule in RULES.iter() {
        let (mut out, mut end, mut from) = (String::new(), 0, 0);
        while let Some(found) = rule.find.captures_at(&text, from) {
            let secret = secret_of(&found);
            let all = found.get_match();
            if (rule.judge)(&text[all.end()..], &found) {
                out.push_str(&text[end..secret.start()]);
                out.push_str(REDACTED);
                let rest = &text[secret.end()..];
                let more = if found.name("e").is_some() {
                    rest.find(|c: char| c.is_whitespace() || "\"'`".contains(c)).unwrap_or(rest.len())
                } else {
                    0
                };
                end = secret.end() + more;
                count += 1;
                from = all.end().max(end);
            } else {
                // What is not a secret can have one in it: `{password:null,api_key:…}`.
                from = if secret.start() > all.start() { secret.start() } else { all.end() };
            }
        }
        if end > 0 {
            out.push_str(&text[end..]);
            text = out;
        }
    }
    (text, count)
}

fn walk(value: &mut Value) -> usize {
    match value {
        Value::String(string) => {
            let (clean, count) = text(string);
            *string = clean;
            count
        }
        Value::Array(items) => items.iter_mut().map(walk).sum(),
        Value::Object(fields) => {
            let mut count = 0;
            *fields = std::mem::take(fields)
                .into_iter()
                .map(|(key, mut value)| {
                    let (key, in_key) = text(&key);
                    count += in_key + walk(&mut value);
                    (key, value)
                })
                .collect();
            count
        }
        _ => 0,
    }
}

/// Removes the secrets of each text in an input.
pub fn clean<T: Serialize + DeserializeOwned>(input: T) -> Result<(T, usize)> {
    let mut value = serde_json::to_value(input)?;
    let count = walk(&mut value);
    let input = serde_json::from_value(value).map_err(|_| {
        Error::invalid("The input is not correct after its secrets were removed.", "Remove the secret.")
    })?;
    Ok((input, count))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secrets_are_removed() {
        let long = "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0";
        for (input, secret) in [
            ("password=hunter2".to_string(), "hunter2"),
            ("password=swordfish".into(), "swordfish"),
            ("password: hunter2 is the login".into(), "hunter2"),
            ("db:\n  password: swordfish\n  user: x".into(), "swordfish"),
            ("Password: S3cret!pass.".into(), "S3cret"),
            (r#"{"password": "swordfish"}"#.into(), "swordfish"),
            (r#"{\"password\":\"hunter2\"}"#.into(), "hunter2"),
            (r#"password="hunter2"#.into(), "hunter2"),
            ("PASSWORD='correct horse battery'".into(), "horse"),
            ("passphrase: \"correct horse battery\"".into(), "horse"),
            ("export DB_PASS=letmein".into(), "letmein"),
            ("Server=x;Password=ab,cd;ef12;".into(), "ef12"),
            ("contraseña: gatito99".into(), "gatito99"),
            ("API_KEY=abcdefghijkl".into(), "abcdefghijkl"),
            ("apiKey: 'x9y8z7w6v5'".into(), "x9y8z7w6v5"),
            ("https://x.io/?access_token=ab12cd34ef&x=1".into(), "ab12cd34ef"),
            ("mysql --password hunter2 -h db".into(), "hunter2"),
            ("Authorization: Bearer abcdefgh".into(), "abcdefgh"),
            ("curl -H 'Authorization: Basic dXNlcjpwYXNz'".into(), "dXNlcjpwYXNz"),
            (r#""authorization": "Bearer abc.def.ghi""#.into(), "abc.def.ghi"),
            ("send bearer abcdef0123456789abcd".into(), "abcdef0123456789abcd"),
            ("postgres://app:pw@db/x".into(), "pw"),
            ("postgres://app:p@ss@db/x".into(), "p@ss"),
            ("redis://:foobared@cache".into(), "foobared"),
            (format!("mm_{long}"), long),
            (format!("ghp_{long}"), long),
            (format!("sk-ant-api03-{long}"), long),
            ("AKIAIOSFODNN7EXAMPLE".into(), "AKIAIOSFODNN7EXAMPLE"),
            ("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl".into(), "eyJzdWIi"),
            ("a <private>my home\naddress</private> b".into(), "address"),
            ("a <PRIVATE>not closed".into(), "closed"),
            ("-----BEGIN OPENSSH PRIVATE KEY-----\nb3Blbn\n-----END OPENSSH PRIVATE KEY-----".into(), "b3Blbn"),
            ("-----BEGIN RSA PRIVATE KEY-----\nMIIEcut".into(), "MIIEcut"),
            ("pass\u{0}word=hunter2".into(), "hunter2"),
            ("pass\u{200b}word=hunter2".into(), "hunter2"),
            ("DB_PASSWORD=supersecret".into(), "supersecret"),
            ("password=mysecretpassword".into(), "mysecretpassword"),
            ("db:\n  password: mysecretpassword".into(), "mysecretpassword"),
            ("password=correct_horse_battery".into(), "correct_horse"),
            ("password=Tr0ub4dor.and3".into(), "Tr0ub4dor"),
            ("password=abc(def123".into(), "def123"),
            ("password=$uperS3cret".into(), "uperS3cret"),
            (r#"{"password": "$uperS3cret"}"#.into(), "uperS3cret"),
            (r#"{"password": "correct horse battery"}"#.into(), "horse"),
            ("{password:null,api_key:abcd1234efgh}".into(), "abcd1234efgh"),
            ("Password=;AccessToken=abcd1234efgh5678".into(), "abcd1234efgh5678"),
            ("SECRET_KEY_BASE=8f3a9c1b2d4e5f60718293".into(), "8f3a9c1b2d4e"),
            ("secret_key_base: 8f3a9c1b2d4e5f60718293".into(), "8f3a9c1b2d4e"),
            ("PASSWORD_PROD=hunter2".into(), "hunter2"),
            ("password=<private>x</private>hunter2".into(), "hunter2"),
            ("<private>a<private>b</private>topsecret</private> c".into(), "topsecret"),
            ("<private note=\"x\">hidden</private>".into(), "hidden"),
            ("password=<abc123".into(), "abc123"),
            ("password=1111".into(), "1111"),
            ("password:\n  hunter2\nuser: x".into(), "hunter2"),
            ("la contraseña es Tr0mbon-Azul-99".into(), "Tr0mbon"),
            ("La contrasen\u{303}a del router de casa es: Tr0mbon-Azul-99.".into(), "Tr0mbon"),
            ("contrasena: gatito99".into(), "gatito99"),
            ("La clave del wifi es gatito99, no la cambies".into(), "gatito99"),
            ("clave: Tr0mbon-Azul-99".into(), "Tr0mbon"),
            (r#"{"clave": "Tr0mbon-Azul-99"}"#.into(), "Tr0mbon"),
            ("the password is 'correct horse 77'".into(), "horse"),
            (format!("the password is {}", "a1B2c3D4".repeat(60)), "a1B2c3D4"),
            ("contraseña de admin en db.example.com: gatito99".into(), "gatito99"),
            ("The password is hunter2.".into(), "hunter2"),
            ("the password for db.example.com is now `swordfish`".into(), "swordfish"),
            ("The DB password is **hunter2**".into(), "hunter2"),
            ("the api key is 8f3a9c1b2d4e5f60718293".into(), "8f3a9c1b2d4e"),
            ("Das Passwort ist Katze!2024".into(), "Katze"),
            ("le mot de passe est chaton99".into(), "chaton99"),
            ("a senha é gatinho99".into(), "gatinho99"),
        ] {
            let (clean, count) = text(&input);
            assert!(!clean.contains(secret), "{input:?} became {clean:?}");
            assert!(clean.contains(REDACTED) && count > 0, "{input:?} became {clean:?}");
            assert_eq!(text(&clean), (clean.clone(), 0), "a second pass changes nothing");
        }
    }

    #[test]
    fn prose_and_code_stay() {
        for input in [
            "password: string",
            "password: string;",
            "password?: string | null",
            "password: string | null",
            "{password:string,token:string}",
            "fn login(password: &str, token: Option<String>)",
            "password: Option<SecretString>,",
            "password VARCHAR(255) NOT NULL",
            "the token expires after 15 minutes",
            "token: expires in 5 minutes",
            "The token: it is rotated each day",
            "max_token: 4096, tokens: 128000",
            "tokenizer: unicode61",
            "password = os.environ[\"DB_PASSWORD\"]",
            "password=config.password",
            "password=get_password()",
            "password=getpass(\"Password: \")",
            "PASSWORD_MIN_LENGTH=12",
            "password:\n  type: string\n  minLength: 12",
            "TOKEN_TTL=3600",
            "{\"password\": \"The password of the user\"}",
            "const login = { password: userPassword, token: nextToken };",
            "The secret: sqlite3 needs WAL.",
            "Token: base64url encoded text",
            "token: RS256-signed",
            "password: minimum-12-chars",
            "password policy: argon2id",
            "client_secret: 32-byte value",
            "api_key: rotate-every-90-days",
            "secret: k8s-managed",
            "token = sha256(x)",
            "refresh token: 30-day lifetime",
            "login(user=user, password=password)",
            "token=next_page_token",
            "let secret = read_secret();",
            "DB_PASSWORD=$DB_PASSWORD",
            "DB_PASSWORD=${DB_PASSWORD}",
            "API_KEY=<your key>",
            "password: ********",
            "Password: must have 12 characters or more",
            "PWD=/home/pablo/project",
            "primary key: id",
            "Authorization: Bearer <key>",
            "Authorization: Bearer $TOKEN",
            "Authorization: required for each call",
            "the bearer of authentication-information",
            "sk-learn-is-a-python-library-name",
            "see https://example.com:8080/a@b",
            "http://127.0.0.1:4748/#x",
            "commit 3f2a9c1be0d94f7a8b6c5d4e3f2a1b0c9d8e7f6a",
            "a[0] = \"x\"\n\tif x { y }",
            "La clave es usar 3 índices en la tabla",
            "La clave es PostgreSQL-16 con pgvector",
            "La clave primaria es user_id2",
            "la clave del diccionario es user_id2",
            "Palabras clave: rust2024, sqlite3wal",
            "clave: sha256",
            "clave: utf8mb4",
            "clave: INV-2024-001",
            "La clave es PostgreSQL17",
            "La clave de partición es tenantId2",
            "La clave del objeto en S3 es logs-2024-01.json",
            "The password in the release was v2.1.0",
            "Changed the password for the deploy on: 2026-12-27",
            "The password for the db is DB_PASS_2",
            "The password for tests is tests/fixtures/user1.json",
            "The password for staging is `vault kv get secret/app`",
            "The password is \"too short\" is what the user sees",
            "The secret in k8s is billing-db-credentials-v2",
            "The token for the CI job is GITHUB_TOKEN_V2",
            "The design token for the accent is blue-accent-500",
            "la contraseña es obligatoria",
            "la contraseña del usuario es necesaria para 12 pasos",
            "The password is required and has 12 characters",
            "the password is hashed with argon2id",
            "The password for the test user is in 1Password",
            "The secret is to use 3 workers",
            "The token is v2.1.0-beta-only",
            "the token is valid for 3600 seconds",
            "The private key is in ~/.ssh/id_ed25519",
        ] {
            assert_eq!(text(input), (input.to_string(), 0));
        }
    }

    #[test]
    fn the_time_does_not_explode() {
        text("The rules are ready.");
        for part in ["clave:", "clave=ab&", "password:", "password is ", "password is \"", "la clave de la ", "a-b.c_d"]
        {
            let long = part.repeat(40_000 / part.len());
            let start = std::time::Instant::now();
            text(&long);
            assert!(start.elapsed() < std::time::Duration::from_secs(2), "{part}: {:?}", start.elapsed());
        }
    }
}
