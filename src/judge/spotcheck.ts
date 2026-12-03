import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JudgeItem, PageEvidence } from './evidence.ts';
import type { ItemVerdict, JudgeReport } from './judge.ts';
import { countedFail } from './score.ts';

/**
 * Precision gate (docs/judged-review-plan.md, section 4): a sample of "fail" verdicts per check
 * for a human to confirm. Manual audits are not exhaustive, so they cannot measure precision.
 *
 *   spotcheck  -> CSV (semicolon-separated, opens in Excel), one row per sampled fail, column
 *                 `agree` left empty for the reviewer: y (right), n (wrong), ? (cannot tell)
 *   precision  <- the filled CSV: per check, agreed / (agreed + disagreed)
 *
 * The sample is deterministic (ordered by a hash of the item id) and spread over the reports.
 */

export const SPOTCHECK_COLUMNS = ['n', 'check', 'problem', 'confidence', 'page', 'element', 'evidence', 'verdict_rationale', 'fix', 'agree', 'note'] as const;

const csvCell = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

function evidenceText(item: JudgeItem | undefined): string {
  if (!item) return '';
  const e = item.evidence;
  if (item.check === 'link-text') return `name: "${e.name}" | href: ${e.href} | context (${e.contextKind}): "${e.context}" | heading: "${e.heading}"`;
  if (item.check === 'alt-text') return `alt: ${e.alt === null ? '(none)' : `"${e.alt}"`} | file: ${e.file} | link: ${e.link ?? '-'} | nearby: "${e.nearbyText}"${item.image ? ` | crop: judge/crops/${item.image}` : ''}`;
  return `title: "${e.title}" | h1: "${e.h1}" | url: ${e.url}`;
}

export async function spotcheckCsv(reportDirs: string[], perCheck: number): Promise<{ csv: string; rows: number }> {
  const fails: { v: ItemVerdict; url: string; item?: JudgeItem; dir: string }[] = [];
  for (const dir of reportDirs) {
    const jf = join(dir, 'judge.json');
    if (!existsSync(jf)) continue;
    const j: JudgeReport = JSON.parse(await readFile(jf, 'utf8'));
    const ev: PageEvidence[] = existsSync(join(dir, 'judge', 'evidence.json')) ? JSON.parse(await readFile(join(dir, 'judge', 'evidence.json'), 'utf8')) : [];
    const items = new Map(ev.flatMap((p) => p.items.map((i) => [`${p.path}|${i.id}`, i] as const)));
    // Precision is measured on what counts in the judged score: high-confidence fails.
    for (const p of j.pages) for (const v of p.items) if (countedFail(v)) fails.push({ v, url: p.url, item: items.get(`${p.path}|${v.id}`), dir });
  }
  const order = (s: string) => createHash('sha256').update(s).digest('hex');
  const rows: string[] = [SPOTCHECK_COLUMNS.join(';')];
  let n = 0;
  for (const check of [...new Set(fails.map((f) => f.v.check))].sort()) {
    // Round-robin over reports, each report's fails in hash order: the sample is spread across sites.
    const byDir = new Map<string, typeof fails>();
    for (const f of fails.filter((x) => x.v.check === check).sort((a, b) => order(a.v.id + a.url).localeCompare(order(b.v.id + b.url)))) {
      if (!byDir.has(f.dir)) byDir.set(f.dir, []);
      byDir.get(f.dir)!.push(f);
    }
    const queues = [...byDir.values()];
    let taken = 0;
    for (let round = 0; taken < perCheck && queues.some((q) => q.length > round); round++) {
      for (const q of queues) {
        if (taken >= perCheck || round >= q.length) continue;
        const f = q[round];
        taken++;
        rows.push(
          [String(++n), check, f.v.problem, f.v.confidence, f.url, f.v.selector, evidenceText(f.item), f.v.rationale, f.v.fix, '', '']
            .map((x) => csvCell(String(x).replace(/\s+/g, ' ').trim()))
            .join(';'),
        );
      }
    }
  }
  return { csv: rows.join('\n') + '\n', rows: n };
}

/** Parse the CSV written by spotcheckCsv (quoted cells); the separator is `;` when the header line has one (as written, and as Excel saves it in French locales), `,` otherwise. */
export function parseCsv(text: string): string[][] {
  const sep = (text.split(/\r?\n/, 1)[0] ?? '').includes(';') ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

export interface Precision {
  check: string;
  agreed: number;
  disagreed: number;
  unsure: number;
  open: number;
  precision?: number;
}

export function precisionOf(csv: string): Precision[] {
  const [head, ...rows] = parseCsv(csv);
  const ci = head.indexOf('check');
  const ai = head.indexOf('agree');
  if (ci < 0 || ai < 0) throw new Error('not a spot-check sheet: columns "check" and "agree" are needed');
  const by = new Map<string, Precision>();
  for (const r of rows) {
    const check = r[ci];
    if (!by.has(check)) by.set(check, { check, agreed: 0, disagreed: 0, unsure: 0, open: 0 });
    const p = by.get(check)!;
    const a = (r[ai] ?? '').trim().toLowerCase();
    if (/^(y|yes|o|oui|1)$/.test(a)) p.agreed++;
    else if (/^(n|no|non|0)$/.test(a)) p.disagreed++;
    else if (a) p.unsure++;
    else p.open++;
  }
  for (const p of by.values()) if (p.agreed + p.disagreed > 0) p.precision = Math.round((100 * p.agreed) / (p.agreed + p.disagreed)) / 100;
  return [...by.values()];
}

/**
 * Agreement gate: the same items judged in several runs with the cache off (`--no-cache`), one
 * judge.json per run. Per check: share of the items judged in every run that got the same verdict
 * (pass / fail / unsure) each time, and (`countedAgreement`, the gate, >= 0.9) the share whose
 * "counted fail or not" outcome is the same every time.
 */
export function agreementOf(runs: JudgeReport[]): { check: string; items: number; agreed: number; agreement?: number; countedAgreed: number; countedAgreement?: number }[] {
  const verdicts = new Map<string, { check: string; v: string[]; c: boolean[] }>();
  for (const [ri, r] of runs.entries()) {
    for (const p of r.pages) {
      for (const v of p.items) {
        if (v.unjudged) continue;
        const k = `${p.path}|${v.id}`;
        if (!verdicts.has(k)) verdicts.set(k, { check: v.check, v: [], c: [] });
        verdicts.get(k)!.v[ri] = v.verdict;
        verdicts.get(k)!.c[ri] = countedFail(v);
      }
    }
  }
  const by = new Map<string, { check: string; items: number; agreed: number; agreement?: number; countedAgreed: number; countedAgreement?: number }>();
  for (const { check, v, c } of verdicts.values()) {
    if (v.filter(Boolean).length !== runs.length) continue;
    if (!by.has(check)) by.set(check, { check, items: 0, agreed: 0, countedAgreed: 0 });
    const s = by.get(check)!;
    s.items++;
    if (v.every((x) => x === v[0])) s.agreed++;
    if (c.every((x) => x === c[0])) s.countedAgreed++;
  }
  for (const s of by.values()) {
    s.agreement = s.items ? Math.round((100 * s.agreed) / s.items) / 100 : undefined;
    // The gate: does the item count as a fail in the judged score, in every run?
    s.countedAgreement = s.items ? Math.round((100 * s.countedAgreed) / s.items) / 100 : undefined;
  }
  return [...by.values()].sort((a, b) => a.check.localeCompare(b.check));
}
