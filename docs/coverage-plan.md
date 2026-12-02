# Coverage plan: closing the gap with manual audits

*2026-12-02. Follows [`bench.md`](bench.md): today daredevil would report about 9 % of the manual
Orange findings with the engine alone, and about 18 % with the agent's review. Target: 40-45 %.
About half of all findings will stay human work.*

## Principles

- **Scored = deterministic and rarely wrong.** Pattern-based guesses go to the agent's review,
  never into the score. The score stays computed by code only.
- **One format.** New checks produce `RuleResult`s with a `dd-` prefix (`dd-reflow-320`), so
  grouping, fix prompt, diffs and `explanations.json` (enforced by the unit test) work unchanged.
- **Scoring changes**: the first scored `dd-` rule bumps `SCORING_VERSION` to 3.0.0. During a
  transition, reports also show an "axe only" score so older runs stay comparable.
- **Safety**: interaction checks are off in logged-in audits by default. Wherever daredevil clicks
  or submits, non-GET requests are blocked (`page.route`).
- **Every phase is measured** with the bench from phase 0, before and after.

## Phase 0: measure (prerequisite)

- Reference data: `bench/orange.json`, imported from `docs/Accessibilite-Suivi-Audits.xlsx`
  (`npm run -s bench -- import`). One record per manual finding: page, URL when known,
  family (F01-F57, see `src/bench.ts`), priority, status, where it sits (public, login, journey
  state, PDF). No owner names, comments or ticket links.
- `npm run -s bench -- list` prints a batch (one page per entry) of the reachable reference
  pages; `npm run -s bench -- score` matches a batch's reports against the reference and gives
  recall per family at three levels: engine, + probes / needs-review, + agent review.
- Matching is per page and family (a manual finding counts as detected when daredevil reports
  something of the same family on the same page): lenient, but stable from run to run.
- Fixture pages in `test/fixtures/site` come with each new check (phases 1-3).

### Baseline (2026-12-02, batch `reports/_batches/bench-orange/20261202-120812`)

Done: `src/bench.ts`, `bench/orange.json` (835 findings, 113 pages), `npm run -s bench`.

| | Findings | Engine (strict) | Engine | + probes | + agent |
|---|--:|--:|--:|--:|--:|
| Measured | 147 open findings on 25 public pages | 7 % | 14 % | 22 % | not run yet |

- *Engine (strict)* ignores the 9 site-wide root causes (shared Orange header and footer: broken
  lists, duplicate landmarks…), which otherwise "match" a family on every page. Lists: 11 %
  strict vs 100 % lenient; the strict figure matches the estimate (10 %).
- Only 147 of the 835 findings could be measured: 432 are on pages without a URL in the workbook
  (Assistance 2026 Q1, online shop 2026, customer area), 164 are closed, 87 are on logged-in,
  journey or replaced pages.
- The reference is two years old for this campaign (orange.fr 2024 Q4): some "misses" are pages
  that changed. Headings (14 % vs 70 % estimated) and missing alt (33 % vs 90 %) are probably that.

Follow-ups for phase 0:
1. **Add URLs for the Assistance 2026 Q1 pages** in "Liste Pages" (214 findings, mostly public,
   recent): the best reference available, about 2.5 times the measured base.
2. Run the agent review on the bench batch (`review: all`) to fill the "+ agent" column.
3. Gaps found while running it, to add to the plan: error pages are refused (HTTP 404 = error,
   but the 404 template had 4 findings); login.orange.fr sends the headless browser to a 403 page.

## Phase 1: viewport and CSS checks, scored (about 80 findings, +5 points)

| Check | How | Findings |
|---|---|--:|
| Reflow 320 px | Viewport 320 px wide: horizontal scroll and newly clipped text | 22 |
| Text spacing | Inject the WCAG 1.4.12 CSS, count new clipping or overlap | 17 |
| Text 200 % | Double text font sizes, same before/after comparison | 35 |
| Focus obscured | Keyboard probe: is each focused element on screen and not covered (`elementFromPoint`) | 9 |
| Weak focus indicator | Keyboard probe: focus outline contrast ≥ 3:1 and thickness, not only "changes or not" | ~10 of 23 |

Before/after comparison keeps false positives down. About +3 s per page; `--skip-viewport`.

### Phase 1 result (2026-12-02, batch `reports/_batches/bench-orange/20261202-151339`, same pages)

Done: `src/layout.ts` (`dd-reflow`, `dd-text-spacing`, `dd-resize-text`, scored, scoring v3 with
`axeOnly`), keyboard probe `hiddenFocus` / `weakFocus` (not scored), `--skip-layout`.

| | Engine (strict) | Engine | + probes |
|---|--:|--:|--:|
| Baseline | 7 % | 14 % | 22 % |
| Phase 1 | **16 %** | **22 %** | **31 %** |

Text at 200 %: 8 % -> 69 % (13 findings); reflow 0 % -> 43 % (7); text spacing 0 % -> 33 % (3); weak
focus 60 % -> 80 % (probes). Spot check of the new findings: clamped card headlines and
breadcrumbs, a 990 px header at 320 px, and two pages whose scripts freeze below 330 px (reported as
reflow failures; every layout step is now time-bounded so such a page cannot stall an audit).

## Phase 2: DOM checks (about 110 findings, +6 points)

Scored:
- Hover and focus contrast: force `:hover` / `:focus` (CDP `CSS.forcePseudoState`), re-run axe
  `color-contrast` on links and buttons.
- Radio buttons / checkboxes sharing a `name` without `fieldset` or `radiogroup`.
- `target=_blank` with no hint in the accessible name.
- Missing `autocomplete` on identity fields (name, id or label: email, tel, nom, adresse…).
- `<a>` without `href`, with `href="#"` / `javascript:`, or with `role=button`.
- Same `<title>` on several distinct pages of the crawl, or a title that is only the site name.

Candidates for the agent, not scored: text that looks like a heading but is not marked up,
groups of 3+ similar links outside a list, loose text in `<div>`, clickable `div`/`span` that
cannot get focus, fields without a visible format hint or required marker.

## Phase 3: interaction checks, public pages (about 60 findings, +5 points)

`src/interact.ts`, at `--depth deep`:
- Disclosures and popups (`aria-controls`, `aria-haspopup`, carousels, dialogs): click, then
  check that `aria-expanded` changes, focus moves in, Escape closes, focus comes back, and the
  page behind is inert.
- Forms: submit empty with non-GET blocked; check that errors appear, are linked to their field
  (`aria-invalid`, `aria-describedby`), are announced (live region or focus moved), and that the
  title changes.
- Moving content: watch for 6 s; anything that moves on its own needs a pause control.

## Phase 4: reach (291 findings sit on states audited only partly)

- Audit the consent dialog before rejecting it, as its own entry (12 findings).
- Scripted journeys (YAML steps, checkpoints audited as pages `/path#step`), public only, stop
  before payment, non-GET blocked.
- Seed from `sitemap.xml`; opt-in sibling subdomains.

## Phase 5: richer agent review (+5-8 points, not scored)

Full-page screenshot (public, or with the screenshot yes) plus the phase 2 candidates. New
categories: title relevance, headings vs. visual titles, lists, language changes, alt text
against its context, link and button wording in context. Each finding with a confidence level.

## Expected trajectory (to confirm with the bench)

| After | Coverage |
|---|--:|
| Today | ~18 % |
| Phase 1 | ~24 % |
| Phase 2 | ~30 % |
| Phase 3 | ~35 % |
| Phases 4 + 5 | ~40-45 % |

Stays human: relevance of alt texts and labels in context, reading order, actual screen-reader
behaviour, PDF, CAPTCHA alternatives, understandability.

Side effect: phases 1-3 add penalties where there were none, so sites heavy in forms and
interaction drop the most. That corrects the optimistic bias measured in the bench.
