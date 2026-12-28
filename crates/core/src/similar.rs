//! When do two texts say the same? Only `key` decides that a save is a repetition. The rest are hints.

use crate::store::sha256;
use std::collections::{BTreeMap, HashMap, HashSet};

/// Equal for two texts that differ only in case and white space. Each other sign can change the meaning:
/// `C++` and `C#`, `-5` and `5`.
pub fn key(title: &str, content: &str) -> String {
    let normal = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    sha256(&format!("{}\n{}", normal(title), normal(content)))
}

pub fn words(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect()
}

/// The part of the words that the two texts have in common, 0 to 1.
pub fn overlap(a: &[String], b: &[String]) -> f64 {
    let (a, b): (HashSet<_>, HashSet<_>) = (a.iter().collect(), b.iter().collect());
    let both = a.intersection(&b).count();
    both as f64 / (a.len() + b.len() - both).max(1) as f64
}

/// How many traces a text has.
const TRACES: u64 = 8;

/// Numbers that similar texts of a workspace probably have in common (MinHash): for each of eight orders of all words,
/// the first word of the text. Two texts with 60 % of the words in common share at least one in 99.9 % of all cases.
/// The numbers are in the database, so the calculation must stay the same.
pub fn traces(workspace: &str, words: &[String]) -> Vec<i64> {
    let mix = |mut n: u64| {
        n = (n ^ (n >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        n = (n ^ (n >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        n ^ (n >> 31)
    };
    let hash = |text: &str| {
        let step = |n: u64, byte: u8| (n ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
        mix(text.bytes().fold(0xcbf2_9ce4_8422_2325, step))
    };
    let place = hash(workspace);
    let words: HashSet<u64> = words.iter().map(|word| hash(word)).collect();
    let first = |order: u64| words.iter().map(|word| mix(word ^ mix(order))).min();
    (1..=TRACES).filter_map(|order| first(order).map(|word| mix(word ^ place ^ order) as i64)).collect()
}

/// An item for `groups`. Only items with the same scope are compared.
pub struct Text {
    pub scope: String,
    /// `key`, or empty if it is not known.
    pub key: String,
    /// The start of the text.
    pub start: String,
    /// The length of the full text.
    pub length: usize,
}

/// The words of a text as numbers, calculated one time.
struct Prepared {
    /// Sorted, each one time.
    words: Vec<u32>,
    /// Sorted, each one time: two words that follow each other.
    pairs: Vec<u64>,
}

/// How many texts with the same rare word are compared.
const NEIGHBOURS: usize = 20;
/// The maximum number of steps for all comparisons. After it, only equal texts are found.
/// It is a limit for a memory with many long texts and few different words.
const WORK: usize = 100_000_000;

/// The number of values that two sorted lists have in common.
fn common<T: Ord>(a: &[T], b: &[T]) -> usize {
    let (mut i, mut j, mut both) = (0, 0, 0);
    while i < a.len() && j < b.len() {
        match a[i].cmp(&b[j]) {
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
            std::cmp::Ordering::Equal => (i, j, both) = (i + 1, j + 1, both + 1),
        }
    }
    both
}

/// At least 80 % of the pairs of words are the same.
fn near(a: &Prepared, b: &Prepared) -> bool {
    let both = common(&a.pairs, &b.pairs);
    both > 0 && both * 10 >= (a.pairs.len() + b.pairs.len() - both) * 8
}

/// Groups of items that say nearly the same. They are for an agent that reads them and decides.
pub fn groups(items: &[Text]) -> Vec<Vec<usize>> {
    let mut numbers: HashMap<String, u32> = HashMap::new();
    let mut frequency: Vec<usize> = Vec::new();
    // Numbers and "not" change the meaning.
    let mut strict: Vec<bool> = Vec::new();
    let mut prepare = |text: &str| {
        let sequence: Vec<u32> = words(text)
            .into_iter()
            .map(|word| {
                *numbers.entry(word).or_insert_with_key(|word| {
                    let not = ["not", "no", "never", "without", "cannot", "don", "t", "sin", "nunca"];
                    strict.push(word.contains(|c: char| c.is_ascii_digit()) || not.contains(&word.as_str()));
                    frequency.push(0);
                    strict.len() as u32 - 1
                })
            })
            .collect();
        let mut pairs: Vec<u64> = sequence.windows(2).map(|w| (u64::from(w[0]) << 32) | u64::from(w[1])).collect();
        let mut words = sequence;
        words.sort_unstable();
        words.dedup();
        pairs.sort_unstable();
        pairs.dedup();
        for word in &words {
            frequency[*word as usize] += 1;
        }
        Prepared { words, pairs }
    };
    let prepared: Vec<Prepared> = items.iter().map(|item| prepare(&item.start)).collect();

    let mut groups: Vec<Vec<usize>> = Vec::new();
    let mut equal: HashMap<(&str, &str), usize> = HashMap::new();
    let mut by_word: HashMap<(&str, u32), Vec<usize>> = HashMap::new();
    let mut work = 0;
    for (index, (item, text)) in items.iter().zip(&prepared).enumerate() {
        let key = (item.scope.as_str(), item.key.as_str());
        if let Some(group) = equal.get(&key).filter(|_| !item.key.is_empty()) {
            groups[*group].push(index);
            continue;
        }
        let mut rarest = text.words.clone();
        rarest.sort_by_key(|word| (frequency[*word as usize], *word));
        rarest.truncate(6);
        let mut shared: BTreeMap<usize, usize> = BTreeMap::new();
        for word in &rarest {
            for group in by_word.get(&(item.scope.as_str(), *word)).into_iter().flatten().rev().take(NEIGHBOURS) {
                *shared.entry(*group).or_default() += 1;
            }
        }
        // A small difference changes few of the rarest words, so most of them are the same.
        let found =
            shared.into_iter().filter(|(_, count)| count * 2 >= rarest.len()).map(|(group, _)| group).find(|group| {
                let (first, other) = (groups[*group][0], &prepared[groups[*group][0]]);
                let (short, long) = (item.length.min(items[first].length), item.length.max(items[first].length));
                if work > WORK || short * 10 < long * 8 {
                    return false;
                }
                work += text.pairs.len() + other.pairs.len();
                let same_strict = || {
                    let strict =
                        |words: &[u32]| words.iter().filter(|w| strict[**w as usize]).copied().collect::<Vec<_>>();
                    strict(&text.words) == strict(&other.words)
                };
                near(text, other) && same_strict()
            });
        let group = found.unwrap_or(groups.len());
        if found.is_some() {
            groups[group].push(index);
        } else {
            for word in rarest {
                by_word.entry((&item.scope, word)).or_default().push(group);
            }
            groups.push(vec![index]);
        }
        equal.insert(key, group);
    }
    groups.retain(|group| group.len() > 1);
    groups
}
