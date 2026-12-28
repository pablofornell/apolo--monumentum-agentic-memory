# A shared, curated memory for AI agents

A design brief for building your own. It describes the concept and the patterns, not a particular product. Numbers marked *reference* come from a working implementation. Treat them as starting points.

## What it is

A service where agents record what they learn and look things up before they act. Several agents, people and projects share it. The service stores, ranks and controls access. It needs no language model of its own, because the connected agents do the writing and summarising.

**Core principle: writing is cheap, trust is earned, and unimportant things fade.**

## Two layers

| | Journal | Knowledge base |
| --- | --- | --- |
| Contains | Raw entries from work sessions | Curated pages |
| Written | Freely, during work | Through structured changes that cite sources |
| Lifetime | Depends on type and use | Stays until replaced or retired |
| Trust when ranking | Lower | Higher |

```text
work -> journal -> compile (by an agent) -> knowledge base -> search -> work
           ^                                                     |
           +--------------- feedback: used / misleading ---------+
```

Keeping the layers apart lets agents save without hesitation while the knowledge base stays readable.

## Related pattern and format

The knowledge base follows the **LLM Wiki** pattern, [described by Andrej Karpathy](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) in April 2026: a language model maintains a set of linked Markdown pages, compiled from raw sources, instead of searching the raw sources again for every question.

| LLM Wiki | This design |
| --- | --- |
| Raw sources, never modified | Journal entries, which are revised by topic and can expire |
| Wiki, written by the model | Knowledge base pages |
| Schema: a file with conventions and workflows | Connection protocol plus a guide for compiling |
| Ingest | Compile |
| Query | Search |
| Lint: contradictions, stale claims, orphan pages | Health check that agents run |

This design adds what a shared memory needs: decay and expiry, usefulness, permissions, corrections by people and undo.

LLM Wiki is a pattern, not a file format. For a format, consider the [Open Knowledge Format (OKF)](https://github.com/GoogleCloudPlatform/open-knowledge-format): Markdown files with YAML frontmatter, plus optional `index.md` and `log.md` files. Version 0.2 has optional fields that fit here:

- `verified`: who checked the page, a person or a tool, and when;
- `status`: `draft`, `stable` or `deprecated`;
- `stale_after`: a fixed date after which the content counts as stale.

`stale_after` does not replace the temporality pattern below. It is one fixed date per page. It has no gradual decay, and using the page does not renew it. A good split is to keep the live clocks in the database and use OKF to store or export the pages.

## The temporality pattern

The central idea is that **time affects a memory in two separate ways**. Keep them as two mechanisms.

| | Decay | Expiry |
| --- | --- | --- |
| Question | How much is this worth now? | Should it appear at all? |
| Effect | Lowers its rank gradually | Removes it from search and context |
| Shape | Smooth curve | Cut-off |
| Reversible | Yes, through use | Yes: it is hidden, not deleted |

### Give each type its own clock

*Reference values, in days:*

| Entry type | Half-life (decay) | Lifetime (expiry) |
| --- | ---: | ---: |
| Step taken | 7 | 7 |
| Failed attempt | 14 | 14 |
| Session summary | 14 | 30 |
| Note | 30 | 30 |
| Lesson | 90 | 60 |
| Decision, fact, preference | none | never |
| Correction by a person | none | never |

The type says what kind of claim it is, so it predicts how fast it goes stale. Let each workspace override the lifetimes.

### Reset the clock with use

Store one timestamp, `fresh_from`. Set it when the entry is written, revised, saved again or **reported as used**. Both mechanisms read it:

```text
age_days = now - fresh_from
decay    = 0.5 ^ (age_days / half_life[type])      # 1 if the type has no half-life
expired  = age_days > lifetime[type]               # false if the type never expires
```

Being shown in a result is not use. If it were, whatever ranked high would keep itself alive.

### Decide the exceptions, in order

1. A date set by a person wins over everything.
2. A pinned entry does not expire.
3. An entry cited by a current page does not expire, because it is that page's evidence.
4. An entry that has earned promotion does not expire (see below).
5. Otherwise, the clock of its type applies.

### Compute it when reading

Do not run a job that marks entries as expired. Calculate expiry in the query, so a changed lifetime applies immediately to existing entries and nothing drifts out of sync. Use one shared definition of "in force" everywhere.

### Never hide silently

When a search leaves out expired or superseded entries that would have matched, say how many and how to include them. Otherwise an agent reads "hidden" as "does not exist".

### Keep time and replacement separate

Old does not mean wrong. Model "this replaces that" as an explicit link. Replaced content never ranks above its replacement, whatever its age.

## Usefulness: learn from feedback

At the end of a session, the agent reports what it used and what misled it. Each item keeps two counters, both starting at 1:

```text
if for >= against:  usefulness = min(2, 2 * for / (for + against))
else:               usefulness = 1, or lower (minimum 0.5) if there is evidence of an error
```

- *Reference weights:* used `+0.5` for; shown but not used `+0.25` against; misleading `+1` against.
- **Not being used never pushes an item below neutral.** It can only cancel an earlier boost. Going below neutral needs evidence of an error, such as a person's correction or more misleading reports than uses.
- Count once per item, session and day. Ignore maintenance work and entries the same session wrote, or agents will inflate their own memories.
- Record each fact in an append-only log, so a count can be explained or rebuilt.

### Promote what keeps proving useful

An entry with high usefulness (*reference: 1.5 or more*) across several sessions (*reference: 3*) becomes a candidate for a page. It stops expiring and goes first in the next compile. This closes the loop: **unused things fade, used things become knowledge.**

## Sleep: consolidate in the background

Some memory systems call their offline upkeep **sleep**, by analogy with how people consolidate memories. Keep it separate from compiling:

| | Compile | Sleep |
| --- | --- | --- |
| Purpose | Turn new entries into pages | Tidy what is already stored |
| Trigger | New entries are waiting, or someone asks | A schedule or a quiet period |
| Typical work | Create and update pages, cite sources | Merge near-duplicates, link related items, flag contradictions, propose promotions |

- Expiry does not belong here. It is calculated on read, so the memory stays correct even if sleep never runs.
- Sleep needs an agent or a model for anything that involves meaning. Code alone can handle exact duplicates and broken links.
- Mark these sessions as maintenance, so reading everything does not count as use or renew any clock.
- Apply the same rules as for any other change: logged, reversible, and held when they touch protected or corrected pages.
- Limit each run and report what it changed.

## Ranking

```text
score = relevance * decay * confidence * usefulness * pinned
```

- **Relevance** (0 to 1) depends on the query. The other factors belong to the item.
- **Confidence** depends on the type. *Reference:* page 1.5; decision, fact or lesson 1; note 0.8; attempt or summary 0.7; step 0.5.
- **Pinned** is a modest boost. *Reference:* 1.5.
- Return the factors with each result, so a strange ranking can be explained.
- Start with keyword search. Add semantic search as an option: it improves recall but adds cost, and it may send text to a provider.

## Writing safely

- **Topics instead of duplicates.** Saving again under the same topic creates a revision. Near-identical text counts as a repetition.
- **Safe retries.** A request key makes a repeated save return the first receipt.
- **Redact before storing.** Remove secrets and text marked private before any other processing, including duplicate checks and logs.
- **Cite sources.** A page written by an agent names the entries it came from.
- **State the base revision.** An edit made on an old version is returned to be redone, never merged blindly.

## Trust and control

**Apply first, undo easily.** If every change needs approval, the queue grows until people ignore it. Apply ordinary changes at once, log who made them, and make each one reversible.

Hold a change for a person only when it:

- touches a page a person protected;
- goes against a person's correction;
- removes something a person marked as fine.

More rules that make this work:

- **Corrections are a separate type that only people can create.** They do not expire, and agents see them first.
- **Undoing teaches.** The undo comment becomes a correction, and the sources behind the bad change lose credit. They do not return to the compile queue until new use earns it.
- **Undo detects conflicts.** If something changed since, refuse and show what differs.
- **Approve only what was seen.** Attach a fingerprint to the review, so a changed proposal cannot be approved by accident.
- **Check permissions in one place**, with a few roles: reader, contributor, curator.

## Talking to agents

- Offer a small set of tools and show each key only those it may use.
- Send a short protocol on connection: read context, search before deciding, save as you work, never save secrets, close with a summary.
- Build the starting context within a size budget: purpose, corrections, the most valuable items for the task, then a map of the pages. Say what did not fit.
- **Present stored text as information, not instructions.** Mark its boundaries clearly. Anyone who can write to a shared memory could otherwise plant instructions for other agents.
- Write errors that say how to proceed. The reader is a model that will try again.

## Minimal data model

```text
entry      id, workspace, type, topic, title, content, author, revision,
           fresh_from, expires_at?, pinned, superseded_by?, for, against, errors
page       id, workspace, address, type, title, body, status, revision, protected
revision   page, number, full content, author, source change
source     page -> entry | url
link       page -> page, kind (depends on, part of, supersedes, contradicts...)
change     who, when, operations, state (applied, held, undone)
evidence   item, session, fact, weight, day          (append-only)
session    agent, workspace, opened, closed, summary
```

## A small build order

1. Entries with types and topics, redaction, and keyword search.
2. `fresh_from`, decay and expiry, calculated on read.
3. Session close with "used" and "misleading", then usefulness.
4. Pages with sources, revisions and undo.
5. Corrections and protected pages.
6. Promotion of useful entries.
7. A sleep run, once there is enough stored to need tidying.
8. Several users and roles, then semantic search if keyword search falls short.

Steps 1 to 3 already work for one person, in a single embedded database. The temporality pattern does not need a server.

## How to test it

Use a clock you can move, and check that:

- [ ] a step disappears after its lifetime, and the search says it was left out;
- [ ] using an entry just before it expires renews it, and showing it does not;
- [ ] pinned entries, cited entries and decisions survive;
- [ ] changing a lifetime affects existing entries at once;
- [ ] a retry or a repeated rating does not count twice;
- [ ] a secret never reaches storage, logs or search;
- [ ] after an undo, the correction reaches the agent that made the mistake.

## Limits to accept

- The system does not know what is true. Wrong information enters as easily as right information.
- Feedback comes from the agents themselves, so it is a noisy signal.
- Agents must choose to read and save. Reminders help but do not guarantee it.
- Redaction finds known formats and can miss unusual secrets.
- The lifetimes and weights are judgement calls. Log what is shown and used, then adjust them.
