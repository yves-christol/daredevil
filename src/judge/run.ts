import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import type { Report } from '../types.ts';
import type { BatchReport } from '../batch.ts';
import { collectReportEvidence, type PageEvidence } from './evidence.ts';
import { judgeEvidence, judgeMarkdown, type Budget, type JudgeOptions, type JudgeReport } from './judge.ts';

/**
 * `daredevil judge <reportDir | batchDir>`: collect the judge evidence of each report's pages
 * (own browser pass, the way the audit loads them), then judge it. Writes, per report folder:
 *   judge/evidence.json, judge/crops/*.png   the evidence (deterministic)
 *   judge.json, judge.md                     the verdicts (scored by src/judge/score.ts)
 */

export interface JudgeRunOptions extends Omit<JudgeOptions, 'log'> {
  dryRun: boolean;
  screenshots: boolean;
}

export async function reportDirsOf(dir: string): Promise<string[]> {
  if (existsSync(join(dir, 'report.json'))) return [dir];
  const batchFile = join(dir, 'batch.json');
  if (!existsSync(batchFile)) throw new Error(`${dir}: neither report.json nor batch.json`);
  const batch: BatchReport = JSON.parse(await readFile(batchFile, 'utf8'));
  return batch.entries.filter((e) => e.status === 'ok' && e.reportDir).map((e) => join(dir, e.reportDir!));
}

export async function judgeDirs(dirs: string[], o: JudgeRunOptions, log: (m: string) => void): Promise<{ dir: string; judge?: JudgeReport; items: number; error?: string }[]> {
  const browser = await chromium.launch();
  const budget: Budget = { spent: 0 };
  const out: { dir: string; judge?: JudgeReport; items: number; error?: string }[] = [];
  try {
    for (const dir of dirs) {
      try {
        const report: Report = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'));
        const evidenceDir = join(dir, 'judge');
        await mkdir(evidenceDir, { recursive: true });
        const evidence: PageEvidence[] = await collectReportEvidence(browser, report, evidenceDir, { screenshots: o.screenshots, log });
        await writeFile(join(evidenceDir, 'evidence.json'), JSON.stringify(evidence, null, 1) + '\n');
        const items = evidence.reduce((n, e) => n + e.items.filter((i) => o.checks.includes(i.check)).length, 0);
        if (o.dryRun) {
          out.push({ dir, items });
          continue;
        }
        // Absolute: the judge runs from an empty temporary folder.
        const judge = await judgeEvidence(report, evidence, o.screenshots ? resolve(evidenceDir, 'crops') : undefined, { ...o, log }, budget);
        await writeFile(join(dir, 'judge.json'), JSON.stringify(judge, null, 1) + '\n');
        await writeFile(join(dir, 'judge.md'), judgeMarkdown(judge));
        out.push({ dir, judge, items });
        log(`${dir}: ${judge.stats.fail} fail, ${judge.stats.unsure} unsure of ${judge.stats.items} items ($${judge.stats.costUsd}, ${judge.stats.cached} cached)`);
      } catch (e) {
        out.push({ dir, items: 0, error: (e as Error).message.split('\n')[0] });
        log(`${dir}: ${(e as Error).message.split('\n')[0]}`);
      }
    }
  } finally {
    await browser.close();
  }
  return out;
}
