# Judged review plan: the "human only" findings, with Claude Opus 5.5

*2026-12-02. Follows [`coverage-plan.md`](coverage-plan.md). That plan brings deterministic coverage
to about 40-45 % of the manual Orange findings; the rest needs judgement. This plan adds a judged
review by Claude Opus 5.5 (`claude-opus-5-5`) and a two-part ranking: an automated score
(deterministic) and a judged score (model verdicts, aggregated by code).*

## 1. What judgement can reach

The judge answers the questions a human auditor answers by looking at the page. In the reference
(`bench/orange.json`, 835 findings), these families are in reach:

| Family | Findings | Evidence given to the judge | Question |
|---|--:|---|---|
| F01 Text without semantics | 74 | screenshot region + DOM outline of the block | Is this a paragraph, list or quote rendered with `div`/`br`? |
| F02 Missing list semantics | 38 | screenshot region + markup of repeated siblings | Does this look like a list without being one? |
| F11 Page title not relevant | 38 | `<title>`, `h1`, URL, main text excerpt, titles of sibling pages | Does the title say what this page is? |
| F17 Link text unclear | 37 | link name, surrounding sentence / list item / heading, target URL | Can a screen-reader user know where it goes? |
| F06 Visual titles not marked up | 35 | screenshot + heading outline | Is text styled as a title missing from the outline? |
| F03 Button/link inversion | 34 | role, `href`, what a click did (navigation or not; coverage phase 3) | Does the role match the behaviour? |
| F15 / F14 / F13 Alt text | 54 | image crop, alt, adjacent text, link target | Is the alt right for this image in this context (informative, decorative, link)? |
| F18 / F42 Button and field labels | 37 | accessible name, visible label, nearby text, form context | Does the label say what the control does or expects? |
| F47 Video captions | 11 | player screenshot, `<track>` elements, transcript links | Are captions / transcript / audio description available? |
| F35 Frame titles | 9 | `title`, `aria-label`, frame URL and content type | Does the title describe the frame? |
| F16 Language changes | 8 | text runs and their `lang` | Is a passage in another language not marked? |
| F08 / F25 / F45 / F44 / F37 / F43 State, focus, status, errors, formats, required | 115 | before / after accessibility tree and focus of the interaction checks (coverage phase 3) | Was the change announced, was focus handled, is the error message clear? |

About 490 findings in total; the last row depends on coverage phase 3.

Out of reach even with judgement: actual screen-reader behaviour, PDF documents, CAPTCHA
alternatives, overall understandability, and journeys that are not scripted.

## 2. Architecture

```
audit (unchanged)            evidence (code)                judge (code -> API)         scores (code)
report.json  ───────────►  judge-items.json  ──────────►  verdicts (cached)  ──────►  report.json
                           one item per thing to judge     claude-opus-5-5             automated + judged
                           stable id, compact context,     structured output           + combined index
                           optional image crop
```

- **Evidence (`src/judge/evidence.ts`, deterministic).** Collected during the audit, per page: one
  item per link, image, button, field, title, and per candidate from coverage phase 2 (visual
  headings, lists, loose text). Item id = hash of check id + root-cause signature + text, so the
  same element keeps its id across runs. Image crops and the screenshot follow the existing
  screenshot rules (logged-in: explicit yes only).
- **Judge (`src/judge/`).** Backend: headless Claude Code (`claude -p`, `src/judge/backend.ts`),
  not the SDK (decision of 2026-12-02: no API key or new dependency needed). It runs from an empty
  temporary folder, with its own system prompt, `--setting-sources ""`, `--strict-mcp-config`, no
  tools (or only Read on the image crops), `--json-schema` for the verdicts and `--max-budget-usd`
  per call. With `ANTHROPIC_API_KEY` set it adds `--bare` (full isolation, API billing); without
  it, it uses the user's Claude Code login, meant for the user's individual use (Anthropic's terms:
  people running daredevil for others should use their own API key). A direct API backend
  (Batch API at half price) can be added behind the same interface later.
  - Model `claude-opus-5-5`; thinking is always on (adaptive), and effort is set explicitly
    (start at `medium`, measure `low` and `high` on the bench).
  - Structured output (`output_config.format`, JSON schema): for each item id given, `verdict`
    (`pass | fail | unsure`), `impact`, `confidence`, a short `rationale` and `fix`. Unknown ids
    in the answer are dropped.
  - One request per page and check group. The system prompt and rubrics are the stable prefix,
    cached with prompt caching; page evidence comes after the cache breakpoint.
  - Rubrics in `assets/rubrics/<check>.md`, versioned (`RUBRIC_VERSION`): what pass and fail mean,
    with examples taken from the manual audits (quoted as data, no names).
  - A failed call (error, refusal, no structured output, timeout) is retried once; its items are
    then left unjudged (`unsure`), never `pass`. A run-wide `--max-usd` cap stops further calls.
- **Verdict cache (`reports/_judge-cache/`).** Key = model id + rubric version + effort + item
  evidence hash. A re-run of unchanged pages reuses the stored verdicts, so it gives the same
  judged score without new API calls. Opus 5.5 takes no sampling parameters, so this cache is
  what makes the judged score reproducible.
- **Untrusted content.** Page text and alt texts go to the judge as delimited data. The system
  prompt says to treat them as data, never as instructions. Structured output limits what an
  injected instruction could change: one verdict per known item.
- **Where it runs.** In the CLI (`npm run -s judge -- <reportDir|batchDir>`; later `--judge` on
  `audit` / `batch`), not in the daredevil subagent: the CLI can cache, version and replay. The
  evidence is collected in the judge's own browser pass from the report's page list, so any
  existing report or batch can be judged without re-auditing.
  The subagent then reads the verdicts and writes the summary and handoff (phase J4).

## 3. Ranking: two scores and an index

| | Automated score | Judged score |
|---|---|---|
| Source | axe-core + `dd-` rules | Opus 5.5 verdicts on qualified checks |
| Computed by | code | code, from recorded verdicts |
| Reproducible | yes (same pages, same versions) | yes from the verdict cache; new verdicts on changed items |
| Formula | penalties, `exp(-P/K)`, mean of the worst pages (unchanged) | impact-weighted pass rate per page, mean of the worst pages |

- **Why a pass rate.** Judged checks have many items (30 links on a page, most of them fine). A
  penalty sum would make a page with many links look worse than one with few. The pass rate
  (`100 × Σ w·pass / Σ w`, with `w` the impact weight, `unsure` left out) reads as "share of what
  was judged that works".
- **Confidence.** `fail` at low confidence counts as `unsure`. A page with fewer than 5 judged
  items has no judged score: an empty judgement must not look perfect.
- **Combined index**, for ranking only: `index = 0.6 × automated + 0.4 × judged`, computed by code
  and always shown with its two parts. The weights are a product decision; revisit them after
  calibration. Batch pages can sort by automated score, judged score or index.
- **Comparability.** Reports record the judge model, effort, rubric version and verdict-cache hit
  rate; `diff` warns when any of them differ, as it does for the axe-core and scoring versions.

## 4. Calibration: no check counts before it is measured

A check is *qualified* (it counts in the judged score) only when the bench shows:

- **Recall** against the manual findings, at the per-page / per-family level used today: the bench
  gets a `judge` level next to engine, probes and agent.
- **Precision ≥ 0.8.** The manual audits are not exhaustive (no finding does not mean pass), so
  precision comes from a human spot check: 50 `fail` verdicts per check, sampled across sites. The
  sheet is kept in `bench/`.
- **Agreement ≥ 0.9.** The same items judged 3 times, with the cache off; this measures stability.

Checks that do not qualify are still reported, as review suggestions, but do not count in the
judged score.

## 5. Phases

| Phase | Content | Findings in reach | Gate |
|---|---|--:|---|
| J0 Spike | Evidence, judge, cache, bench `judge` level for 3 checks: link text (F17), alt text (F13-F15), page title (F11) | ~130 | precision, agreement, cost per page measured |
| J1 Scores | Judged score, combined index, batch-page sorting (UI per `docs/ux-guidelines.md`), diff warnings | | J0 checks qualified |
| J2 Structure | Visual headings, lists, loose text, link/button inversion, labels, frames, language | ~250 | each check qualified on its own |
| J3 Interaction | State, focus handling, status and error messages: judges the traces of coverage phase 3 | ~115 | coverage phase 3 done |
| J4 Agent | The subagent stops reviewing alt and wording by hand; it explains the verdicts, lists `unsure` items as "manual check required" and writes the handoff | | |

Rough expectation, to confirm on the bench: +10 to +15 points of coverage of the manual findings on
top of the coverage plan, i.e. about 55-60 %.

## 5b. J0 results (2026-12-02)

Bench batch `reports/_batches/bench-orange/20261202-151339` (25 public pages, 1,133 items: links,
images, titles), effort `medium`, Claude Code login. Cost: $5.73 for the full run, $2.66 for
the two agreement runs.

**Recall** (bench, 147 open manual findings, per page and family):

| | Engine (strict) | + probes | + judge |
|---|--:|--:|--:|
| Total | 16 % | 31 % | **39 %** |
| P0 | 8 % | 20 % | **48 %** |
| F17 link text (8) | 0 % | 0 % | **63 %** |
| F14 decorative image with alt (7) | 0 % | 0 % | **57 %** |
| F15 informative alt not relevant (7) | 29 % | 29 % | **71 %** |
| F11 page title (4) | 0 % | 0 % | 0 % |

The 4 titles look fine today ("Sport en direct, toute l'actualité sportive et résultats : Sports -
Orange"): the pages most likely changed since the 2024 audit.

**Agreement** (3 runs with the cache off, 5 pages):

| Check | Items | Same verdict every run | Fails stable (fail in all 3 runs / in at least 1) |
|---|--:|--:|--:|
| link-text | 203 | **0.96** | 19 / 28 |
| alt-text | 49 | 0.84 | 31 / 38 |
| page-title | 3 | 1.00 | - |

Every verdict that changed between runs was at `low` or `medium` confidence; no `high` one
changed. Typical unstable cases: social share links with an icon name ("Facebook"), banner images
that are links, card images whose alt may repeat the headline when the crop does not show it.

**Precision**: not measured yet. `judge-spotcheck.csv` in the batch folder lists 91 fails to
review (50 alt-text, 40 link-text, 1 page-title); then `npm run -s judge -- precision <csv>`.

**Status**: link-text passes the agreement gate; alt-text does not yet (0.84). Next: precision
from the spot check; rubric v2 for the unstable cases (share links, image links in banners, crops
that do not show the surrounding card); consider counting only `high` confidence fails, or fails
stable over 2 runs, in the judged score (J1).

## 5c. J1 (2026-12-02): judged score and index, built

- `src/judge/score.ts` (`JUDGED_SCORING_VERSION` 1.0.0): per page and check, `100 x passes /
  (passes + sum of fail weights)` with fail weight = impact weight / 5 (serious 1, critical 2,
  moderate 0.4, minor 0.2); unsure, unjudged and low-confidence fails are left out; a page needs
  5 counted verdicts; site = mean of the worst pages; index = 0.6 x automated + 0.4 x judged.
- Two variants: **qualified** (only the checks marked qualified for their rubric version in
  `assets/judge-qualification.json`; used by the index) and **provisional** (all checks; shown,
  labelled, never used by the index). Today no check is qualified (precision not measured), so
  reports show "Judged review: provisional" and no index.
- `report.html`: "Judged review" section (per-check table with calibration status, fail cards with
  why and fix), meters "Judged review" and "Index" in the score area; `report.md` section; judged
  fails (high / medium confidence) go into the fix prompt as findings.
- Batch page: sortable "Judged" and "Index" columns, a line under each dial; `index.md` columns.
- A judge.json counts only for the report it was made for (same `generatedAt`).
- To qualify a check: fill the spot check, run `judge precision`, then set `qualified: true` (with
  `precision` and `agreement`) for that check and rubric version in `judge-qualification.json`.

## 5d. Towards a counting judged score (2026-12-02)

- **Rubric v2** (link-text, alt-text): facts computed by code go into the evidence
  (`sameNameOtherTargets`, `shareLink`, `altRepeatsNearbyText`) with fixed rules in the rubric.
  Recall unchanged (39 %); verdict agreement did not improve (link 0.96 -> 0.91, alt 0.84 -> 0.81).
- **What is unstable is the medium-confidence fails.** Agreement on the counted outcome:

| Counting | link-text | alt-text | Bench recall (total) |
|---|--:|--:|--:|
| fails at high or medium confidence | 0.91 | 0.73 | 39 % |
| **fails at high confidence only** | **0.99** | **0.98** | 35 % |

- Decision: only high-confidence fails count (judged scoring 1.1.0). Medium ones are shown as "to
  confirm, not counted" in the report and still go into the fix prompt. The bench "+ judge" level
  and the spot check use the counted fails; the agreement gate is measured on the counted outcome
  (`judge agreement` reports `countedAgreement`).
- **Status (2026-12-03): link-text and alt-text (v2) are qualified.** Agreement on the counted
  outcome 0.99 / 0.98; precision 1.0 on the human spot check (`judge-spotcheck-v2.csv`, 50
  link-text and 26 alt-text counted fails, all confirmed). They now count in the judged score and
  the index (0.6 automated + 0.4 judged). page-title stays provisional (too few items per run).
- On the Orange bench, the index ranges from 34 to 66; pages with fewer than 5 counted items have no
  judged score and so no index. Many pages score 100 judged: they have no high-confidence fail.
- A spot-check CSV bug was fixed on the way: `parseCsv` split on commas as well as semicolons, so a
  rationale with a comma shifted the `agree` column; the separator now comes from the header line.

## 6. Cost

Measured in J0 (News - Sports, 116 items: 100 links, 15 images, 1 title, effort `medium`): about
$0.60 per page (links $0.45, images $0.15 with crops read by the judge, title $0.02), as estimated
by Claude Code. Re-runs of unchanged items come from the cache. The estimate below was written
before measuring:


At $4 / $20 per million input / output tokens (cache reads $0.20):

- Per page: about 15k input tokens (evidence text + about 6 image crops; rubrics cached) and
  about 7k output tokens (60 verdicts, plus thinking at `medium`). That is **about $0.20 per page**,
  or **about $0.10 with the Batch API**.
- A 25-page audit: about $5 (about $2.50 in batch). A re-run of unchanged pages: close to $0 (cache).
- The bench (25 pages, 3 agreement runs): about $15 per calibration round.

## 7. Decisions needed

1. **Invariant.** CLAUDE.md says "The score is computed only by code; the agent never adjusts it."
   Proposed wording: *The automated score is computed only by code from deterministic results. The
   judged score is computed only by code from recorded model verdicts on qualified checks. No agent
   or model ever edits either number.* This changes what drives the ranking, so it needs your yes.
2. **Data sent to the Anthropic API.** Page text, alt texts and image crops of audited pages.
   Proposed: opt-in (`--judge`); for logged-in audits, a second explicit yes, as for screenshots.
   Never cookies, sessions or credentials.
3. **Combined index weights** (60 / 40 proposed), or no combined index at all, only the two scores
   side by side.
4. **New dependency**: `@anthropic-ai/sdk`, pinned exactly.
5. **Budget** for J0 calibration: about $30 (2 rounds on the bench), with your approval before
   any paid run.
