import { readFileSync } from 'node:fs';
import type { AssistedFinding, Impact, Report } from '../types.ts';
import { IMPACT_WEIGHT, round, worstPageCount } from '../score.ts';
import type { JudgeCheck } from './evidence.ts';
import type { ItemVerdict, JudgeReport } from './judge.ts';

/**
 * Judged score (docs/judged-review-plan.md, phase J1), computed only by code from recorded verdicts.
 *
 *   counted item  a pass, or a fail at high confidence; unsure, unjudged and medium- or
 *                 low-confidence fails are left out (measured on the bench: high-confidence fails
 *                 agree over repeated runs at 0.98-0.99, medium ones at 0.73-0.91)
 *   check score   100 x passes / (passes + sum of fail weights), fail weight = impact weight / 5
 *                 (serious 1, critical 2, moderate 0.4, minor 0.2): one serious fail costs as much
 *                 as one pass earns, so the score reads close to "share of what works"
 *   page score    mean of its check scores; none when fewer than MIN_ITEMS items counted
 *   site score    mean of the worst pages (same rule as the automated score)
 *   index         0.6 x automated overall + 0.4 x judged site score, for ranking only
 *
 * A pass rate rather than a penalty sum: judged checks have many items (30 links, most fine), and a
 * page must not score worse for having more links.
 *
 * Two variants: `qualified` counts only the checks that passed calibration
 * (assets/judge-qualification.json: agreement >= 0.9 and precision >= 0.8 on the bench), and is the
 * one used by the index; `provisional` counts every check, and is only shown, labelled as such,
 * until checks qualify.
 */

export const JUDGED_SCORING_VERSION = '1.1.0';

/** A fail counts only at this confidence (and is a "to confirm" finding otherwise). */
export const countedFail = (v: { verdict: string; confidence: string; unjudged?: string }) => !v.unjudged && v.verdict === 'fail' && v.confidence === 'high';
export const MIN_ITEMS = 5;
export const INDEX_WEIGHTS = { automated: 0.6, judged: 0.4 };

export interface Qualification {
  check: JudgeCheck;
  qualified: boolean;
  rubricVersion: number;
  agreement?: number;
  precision?: number;
  note?: string;
}

export function loadQualification(): Qualification[] {
  try {
    return JSON.parse(readFileSync(new URL('../../assets/judge-qualification.json', import.meta.url), 'utf8')).checks;
  } catch {
    return [];
  }
}

/** Checks that count in the qualified score: qualified, for the rubric version the verdicts were made with. */
export function qualifiedChecks(q: Qualification[], rubrics: Record<string, number>): JudgeCheck[] {
  return q.filter((x) => x.qualified && rubrics[x.check] === x.rubricVersion).map((x) => x.check);
}

export interface JudgedPageScore {
  path: string;
  score?: number;
  byCheck: Partial<Record<JudgeCheck, { score: number; pass: number; fail: number }>>;
  counted: number;
}

export interface JudgedVariant {
  checks: JudgeCheck[];
  /** Site score; undefined when no page has MIN_ITEMS counted items, or no check counts. */
  score?: number;
  pages: JudgedPageScore[];
  scoredPages: number;
  worstPages?: number;
}

export interface JudgedScore {
  scoringVersion: string;
  qualified: JudgedVariant;
  provisional: JudgedVariant;
  /** Ranking index from the qualified judged score; undefined until a check qualifies. */
  index?: number;
}

const failWeight = (i: Impact) => IMPACT_WEIGHT[i] / IMPACT_WEIGHT.serious;
const counts = (v: ItemVerdict) => (!v.unjudged && v.verdict === 'pass') || countedFail(v);

function pageScore(path: string, items: ItemVerdict[], checks: JudgeCheck[]): JudgedPageScore {
  const byCheck: JudgedPageScore['byCheck'] = {};
  let counted = 0;
  for (const check of checks) {
    const its = items.filter((v) => v.check === check && counts(v));
    if (!its.length) continue;
    const pass = its.filter((v) => v.verdict === 'pass').length;
    const fails = its.filter((v) => v.verdict === 'fail');
    const w = fails.reduce((a, v) => a + failWeight(v.impact), 0);
    byCheck[check] = { score: round((100 * pass) / (pass + w)), pass, fail: fails.length };
    counted += its.length;
  }
  const scores = Object.values(byCheck).map((c) => c!.score);
  return { path, byCheck, counted, ...(counted >= MIN_ITEMS && scores.length ? { score: round(scores.reduce((a, b) => a + b, 0) / scores.length) } : {}) };
}

function variant(j: JudgeReport, checks: JudgeCheck[]): JudgedVariant {
  const pages = j.pages.map((p) => pageScore(p.path, p.items, checks));
  const scored = pages.filter((p) => p.score !== undefined).map((p) => p.score!);
  if (!checks.length || !scored.length) return { checks, pages, scoredPages: scored.length };
  const n = worstPageCount(scored.length);
  const tail = [...scored].sort((a, b) => a - b).slice(0, n);
  return { checks, pages, scoredPages: scored.length, worstPages: n, score: round(tail.reduce((a, b) => a + b, 0) / tail.length) };
}

export function judgedScore(j: JudgeReport, automatedOverall: number, q: Qualification[] = loadQualification()): JudgedScore {
  const all = Object.keys(j.rubrics) as JudgeCheck[];
  const qualified = variant(j, qualifiedChecks(q, j.rubrics));
  const provisional = variant(j, all);
  return {
    scoringVersion: JUDGED_SCORING_VERSION,
    qualified,
    provisional,
    ...(qualified.score !== undefined ? { index: round(INDEX_WEIGHTS.automated * automatedOverall + INDEX_WEIGHTS.judged * qualified.score) } : {}),
  };
}

/** Warnings when two judged reviews cannot be compared (as diffReports does for the automated score). */
export function judgeDiffWarnings(a: JudgeReport, b: JudgeReport): string[] {
  const w: string[] = [];
  if (a.model !== b.model) w.push(`judge model differs (${a.model} → ${b.model})`);
  if (a.effort !== b.effort) w.push(`judge effort differs (${a.effort} → ${b.effort})`);
  for (const c of new Set([...Object.keys(a.rubrics), ...Object.keys(b.rubrics)])) {
    if (a.rubrics[c] !== b.rubrics[c]) w.push(`rubric ${c} differs (v${a.rubrics[c] ?? '-'} → v${b.rubrics[c] ?? '-'})`);
  }
  if (a.screenshots !== b.screenshots) w.push(`image crops ${a.screenshots ? 'on' : 'off'} → ${b.screenshots ? 'on' : 'off'}`);
  return w;
}

/** The judged review of a report, when its judge.json belongs to this report (same audit run). */
export function judgeFor(report: Report, j: JudgeReport | undefined): JudgeReport | undefined {
  return j && j.reportGeneratedAt === report.generatedAt ? j : undefined;
}

const CHECK_WCAG: Record<string, string> = { 'link-text': '2.4.4', 'alt-text': '1.1.1', 'page-title': '2.4.2' };
const CHECK_CATEGORY: Record<string, string> = { 'link-text': 'wording', 'alt-text': 'alt-quality', 'page-title': 'wording' };

/** Judged fails (high or medium confidence) as findings for the fix prompt, which buckets them by category; medium ones are marked "to confirm". */
export function judgedFindings(j: JudgeReport): AssistedFinding[] {
  const out: AssistedFinding[] = [];
  for (const p of j.pages) {
    for (const v of p.items) {
      if (v.unjudged || v.verdict !== 'fail' || v.confidence === 'low') continue;
      out.push({
        id: `J${out.length + 1}`,
        category: CHECK_CATEGORY[v.check] ?? 'other',
        wcag: [CHECK_WCAG[v.check]],
        impact: v.impact,
        confidence: v.confidence,
        page: p.path,
        selector: v.selector,
        evidence: `Judged review (${v.check}, ${v.problem}${v.confidence === 'high' ? '' : ', to confirm'}): ${v.rationale}`,
        recommendation: v.fix,
      });
    }
  }
  return out;
}

/** The judged review section of report.md. */
export function judgedReportMarkdown(j: JudgeReport, s: JudgedScore, q: Qualification[]): string {
  const counted = s.qualified.checks;
  const lines = [
    '## Judged review',
    '',
    `${j.model} (effort ${j.effort}) judged ${j.stats.items} items: ${j.stats.fail} fail, ${j.stats.unsure} unsure. ` +
      (counted.length
        ? `Counted: ${counted.join(', ')}. Judged score ${s.qualified.score ?? '–'}, index ${s.index ?? '–'} (60 % automated, 40 % judged).`
        : `Provisional, not part of any score: no check has passed calibration yet. Provisional judged score: ${s.provisional.score ?? '–'}.`),
    '',
    '| Check | Rubric | Counted | Agreement | Precision |',
    '|---|---|---|---|---|',
    ...Object.entries(j.rubrics).map(([c, v]) => {
      const x = q.find((y) => y.check === c);
      return `| ${c} | v${v} | ${counted.includes(c as JudgeCheck) ? 'yes' : 'not yet'} | ${x?.agreement ?? '–'} | ${x?.precision ?? 'not measured'} |`;
    }),
    '',
    'Each fail, with why and the fix: `judge.md`.',
    '',
  ];
  return lines.join('\n');
}
