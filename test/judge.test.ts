import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JUDGE_CHECKS, type JudgeItem, type PageEvidence } from '../src/judge/evidence.ts';
import { PROBLEMS, buildPrompt, judgeEvidence, loadRubric, parseChecks, verdictSchema, type JudgeOptions } from '../src/judge/judge.ts';
import type { JudgeCall, JudgeCallResult } from '../src/judge/backend.ts';
import { judgeFamilies } from '../src/bench.ts';
import type { Report } from '../src/types.ts';

const report = { generatedAt: 'g', config: {} } as unknown as Report;
const link = (id: string, name: string): JudgeItem => ({ id, check: 'link-text', page: '/', selector: `a#${id}`, evidence: { name, href: 'https://a.fr/x', context: '', contextKind: 'none', heading: '' } });
const evidence: PageEvidence[] = [{ url: 'https://a.fr/', path: '/', items: [link('l1', 'En savoir plus'), link('l2', 'Contact')] }];

function fakeJudge(calls: JudgeCall[], answer: (c: JudgeCall) => JudgeCallResult) {
  return async (c: JudgeCall) => {
    calls.push(c);
    return answer(c);
  };
}
const verdict = (id: string, v: 'pass' | 'fail') => ({ id, verdict: v, problem: v === 'fail' ? 'unclear' : 'none', impact: 'serious', confidence: 'high', rationale: 'r', fix: v === 'fail' ? 'f' : '' });

test('judge: rubrics load, every check has a schema whose problems include none', () => {
  for (const c of JUDGE_CHECKS) {
    const r = loadRubric(c);
    assert.ok(r.version >= 1 && r.criteria && r.text.length > 200, c);
    assert.ok(PROBLEMS[c].includes('none'));
    assert.ok(JSON.stringify(verdictSchema(c)).includes('"additionalProperties":false'));
  }
  assert.deepEqual(parseChecks('link-text'), ['link-text']);
  assert.throws(() => parseChecks('nope'), /unknown check/);
});

test('judge: page content goes in as delimited data, with image paths only when allowed', () => {
  const p = buildPrompt(loadRubric('alt-text'), 'https://a.fr/', [{ ...link('i1', 'x'), check: 'alt-text', image: 'p1-i1.png' }], '/crops');
  assert.match(p, /<evidence>[\s\S]*"imageFile": "\/crops\/p1-i1.png"[\s\S]*<\/evidence>/);
  assert.ok(!buildPrompt(loadRubric('alt-text'), 'u', [{ ...link('i1', 'x'), image: 'p.png' }]).includes('imageFile'));
});

test('judge: verdicts are cached per item, unknown ids dropped, missing ones not judged', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'dd-judge-cache-'));
  try {
    const calls: JudgeCall[] = [];
    const o: JudgeOptions = {
      checks: ['link-text'], effort: 'low', maxUsd: 5, parallel: 1, cacheDir, log: () => {},
      call: fakeJudge(calls, () => ({ output: { verdicts: [verdict('l1', 'fail'), verdict('zz', 'fail')] }, costUsd: 0.1 })),
    };
    const j = await judgeEvidence(report, evidence, undefined, o);
    assert.equal(calls.length, 1);
    assert.match(calls[0].prompt, /"id": "l1"/);
    assert.equal(calls[0].imageDir, undefined, 'no tools without images');
    const items = j.pages[0].items;
    assert.deepEqual(items.map((v) => [v.id, v.verdict, v.unjudged ?? '']), [['l1', 'fail', ''], ['l2', 'unsure', 'missing from the answer']]);
    assert.equal(j.stats.fail, 1);
    assert.equal(j.stats.unjudged, 1);
    assert.equal((await readdir(cacheDir)).length, 1, 'only real verdicts are cached');

    // Second run: l1 from the cache, only l2 sent.
    const again: JudgeCall[] = [];
    const j2 = await judgeEvidence(report, evidence, undefined, { ...o, call: fakeJudge(again, () => ({ output: { verdicts: [verdict('l2', 'pass')] }, costUsd: 0.05 })) });
    assert.equal(again.length, 1);
    assert.ok(!again[0].prompt.includes('"id": "l1"'));
    assert.equal(j2.pages[0].items.find((v) => v.id === 'l1')?.cached, true);
    assert.equal(j2.stats.cached, 1);
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test('judge: a failed call is retried once, then its items are left unjudged; the budget stops later calls', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'dd-judge-cache-'));
  try {
    const calls: JudgeCall[] = [];
    const failing = await judgeEvidence(report, evidence, undefined, {
      checks: ['link-text'], effort: 'low', maxUsd: 5, parallel: 1, cacheDir, log: () => {},
      call: fakeJudge(calls, () => ({ costUsd: 0.01, error: 'error_max_turns: x' })),
    });
    assert.equal(calls.length, 2);
    assert.equal(failing.stats.failedCalls, 1);
    assert.ok(failing.pages[0].items.every((v) => v.unjudged === 'error_max_turns: x' && v.verdict === 'unsure'));

    const none: JudgeCall[] = [];
    const broke = await judgeEvidence(report, evidence, undefined, { checks: ['link-text'], effort: 'low', maxUsd: 1, parallel: 1, cacheDir, log: () => {}, call: fakeJudge(none, () => ({ costUsd: 0 })) }, { spent: 1 });
    assert.equal(none.length, 0);
    assert.match(broke.pages[0].items[0].unjudged ?? '', /budget/);
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test('bench: judge fails map to families, only counted (high-confidence) ones', () => {
  assert.deepEqual(
    judgeFamilies([
      { check: 'link-text', problem: 'unclear', confidence: 'high' },
      { check: 'alt-text', problem: 'redundant', confidence: 'high' },
      { check: 'alt-text', problem: 'missing-information', confidence: 'high' },
      { check: 'alt-text', problem: 'wrong', confidence: 'medium' },
      { check: 'page-title', problem: 'generic', confidence: 'low' },
    ]),
    ['F17', 'F14', 'F15'],
  );
});

test('spotcheck: CSV cells with separators and quotes survive, precision ignores open and unsure rows', async () => {
  const { parseCsv, precisionOf } = await import('../src/judge/spotcheck.ts');
  assert.deepEqual(parseCsv('a;b\n"x;y";"say ""hi"""\n'), [['a', 'b'], ['x;y', 'say "hi"']]);
  // In a semicolon sheet an unquoted comma is text (rationales have commas); a comma sheet still parses.
  assert.deepEqual(parseCsv('a;b\nwrong, too;y\n'), [['a', 'b'], ['wrong, too', 'y']]);
  assert.deepEqual(parseCsv('a,b\nx,y\n'), [['a', 'b'], ['x', 'y']]);
  const sheet = 'n;check;agree\n1;link-text;y\n2;link-text;n\n3;link-text;oui\n4;link-text;?\n5;alt-text;\n';
  assert.deepEqual(precisionOf(sheet), [
    { check: 'link-text', agreed: 2, disagreed: 1, unsure: 1, open: 0, precision: 0.67 },
    { check: 'alt-text', agreed: 0, disagreed: 0, unsure: 0, open: 1 },
  ]);
});

test('agreement: only items judged in every run count; unjudged ones are left out', async () => {
  const { agreementOf } = await import('../src/judge/spotcheck.ts');
  const run = (vs: [string, string][], unjudged: string[] = []) =>
    ({ pages: [{ path: '/', items: vs.map(([id, verdict]) => ({ id, check: 'link-text', verdict, confidence: 'high', ...(unjudged.includes(id) ? { unjudged: 'x' } : {}) })) }] }) as never;
  const r = agreementOf([run([['a', 'pass'], ['b', 'fail'], ['c', 'fail']]), run([['a', 'pass'], ['b', 'pass'], ['c', 'fail']], ['c'])]);
  assert.deepEqual(r, [{ check: 'link-text', items: 2, agreed: 1, agreement: 0.5, countedAgreed: 1, countedAgreement: 0.5 }]);
});

test('judged score: pass rate per check with impact-weighted fails, provisional until a check qualifies', async () => {
  const { judgedScore, judgedFindings, qualifiedChecks, judgeFor, judgeDiffWarnings, MIN_ITEMS } = await import('../src/judge/score.ts');
  const v = (id: string, check: string, verdict: string, extra: Record<string, unknown> = {}) => ({ id, check, page: '/', selector: id, verdict, problem: verdict === 'fail' ? 'unclear' : 'none', impact: 'serious', confidence: 'high', rationale: 'r', fix: 'f', ...extra });
  const items = [
    ...Array.from({ length: 8 }, (_, i) => v(`l${i}`, 'link-text', 'pass')),
    v('l8', 'link-text', 'fail'), v('l9', 'link-text', 'fail', { impact: 'moderate' }),
    v('l10', 'link-text', 'fail', { confidence: 'low' }), v('l10b', 'link-text', 'fail', { confidence: 'medium' }), v('l11', 'link-text', 'unsure'), v('l12', 'link-text', 'pass', { unjudged: 'x' }),
    v('t', 'page-title', 'fail'),
  ];
  const j = { reportGeneratedAt: 'g', model: 'm', effort: 'medium', screenshots: true, rubrics: { 'link-text': 1, 'page-title': 1 }, pages: [{ path: '/', url: 'u', items }] } as never;
  const none = judgedScore(j, 50, []);
  // links: 8 passes / (8 + 1 serious + 0.4 moderate) = 85.1; title: 0 / (0 + 1) = 0; page = mean 42.6
  assert.equal(none.provisional.pages[0].byCheck['link-text']?.score, 85.1);
  assert.equal(none.provisional.score, 42.6);
  assert.equal(none.qualified.score, undefined);
  assert.equal(none.index, undefined, 'no index before a check qualifies');

  const q = [{ check: 'link-text', qualified: true, rubricVersion: 1 }, { check: 'page-title', qualified: true, rubricVersion: 2 }] as never;
  assert.deepEqual(qualifiedChecks(q, { 'link-text': 1, 'page-title': 1 }), ['link-text'], 'qualification is per rubric version');
  const s = judgedScore(j, 50, q);
  assert.equal(s.qualified.score, 85.1);
  assert.equal(s.index, Math.round((0.6 * 50 + 0.4 * 85.1) * 10) / 10);

  const few = { ...(j as object), pages: [{ path: '/', url: 'u', items: items.slice(0, MIN_ITEMS - 1) }] } as never;
  assert.equal(judgedScore(few, 50, q).qualified.score, undefined, 'too few counted items: no judged score');

  assert.deepEqual(judgedFindings(j).map((f) => [f.wcag?.[0], f.category]), [['2.4.4', 'wording'], ['2.4.4', 'wording'], ['2.4.4', 'wording'], ['2.4.2', 'wording']], 'medium fails go to the fix prompt too, marked to confirm');
  assert.equal(judgeFor({ generatedAt: 'other' } as never, j), undefined, 'a judge.json of another run is ignored');
  assert.deepEqual(judgeDiffWarnings(j, { ...(j as object), effort: 'high', rubrics: { 'link-text': 2 } } as never).length, 3);
});

test('evidence facts: same name with other targets, share links, alt repeating nearby text', async () => {
  const { linkFacts, altRepeatsText, targetKey } = await import('../src/judge/evidence.ts');
  const f = linkFacts([
    { name: 'Football', href: 'https://s.fr/football/?utm=1' },
    { name: 'football ', href: 'https://s.fr/football' },
    { name: 'Football', href: 'https://s.fr/videos/football/' },
    { name: 'Facebook', href: 'https://www.facebook.com/sharer/sharer.php?u=x' },
    { name: 'Facebook', href: 'https://www.facebook.com/orange' },
  ]);
  assert.deepEqual(f.map((x) => x.sameNameOtherTargets), [1, 1, 1, 1, 1]);
  assert.deepEqual(f.map((x) => x.shareLink), [false, false, false, true, false]);
  assert.equal(targetKey('https://a.fr/x/?q=1#top'), 'https://a.fr/x');
  assert.equal(altRepeatsText('PSG : Neymar évoque des tensions', 'Football PSG : Neymar  évoque des tensions avec Mbappé'), true);
  assert.equal(altRepeatsText('', 'anything'), false);
  assert.equal(altRepeatsText('Logo', 'Nouvelle Livebox'), false);
});
