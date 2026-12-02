import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FAMILIES,
  FAMILY_BY_CODE,
  RULE_FAMILIES,
  benchBatch,
  buildReference,
  classifyFinding,
  detectedFamilies,
  parseXlsxParts,
  reachOf,
  scoreBench,
  type Reference,
} from '../src/bench.ts';
import type { PageResult, RuleResult } from '../src/types.ts';

const rule = (ruleId: string): RuleResult => ({
  ruleId, impact: 'serious', description: '', help: '', helpUrl: '', tags: [], wcag: [], level: 'A', principle: 'perceivable',
  nodes: [{ target: ['x'], html: '', failureSummary: '', groupId: `g-${ruleId}` } as unknown as RuleResult['nodes'][number]],
});
const page = (over: Partial<PageResult> = {}): PageResult => ({ url: 'https://a.fr/x', path: '/x', status: 'ok', violations: [], incomplete: [], passes: [], ...over });

test('bench: every family code used by the tables has a name', () => {
  for (const f of FAMILIES) assert.ok(FAMILY_BY_CODE.has(f.code), f.code);
  for (const [r, codes] of Object.entries(RULE_FAMILIES)) for (const c of codes) assert.ok(FAMILY_BY_CODE.has(c), `${r} -> ${c}`);
});

test('bench: findings are classified from the test question or the summary', () => {
  assert.equal(classifyFinding('Les images possédent-elles un texte de remplacement pertinent&nbsp;?', "Le ALT d'une image décorative n'est pas pertinent"), 'F14');
  assert.equal(classifyFinding('Les images possèdent-elles un texte de remplacement pertinent ?', 'Absence de ALT sur des images'), 'F12');
  assert.equal(classifyFinding('Le contenu est-il structuré sémantiquement ?', 'Inversion de sémantique bouton/lien'), 'F03');
  assert.equal(classifyFinding('Le contenu est-il structuré sémantiquement ?', 'Absence de sémantique de liste HTML'), 'F02');
  assert.equal(classifyFinding("L'information est-elle structurée par l'utilisation appropriée de titres de niveaux ?", 'Hiérarchisation des niveaux de titres non logique'), 'F05');
  assert.equal(classifyFinding('Le texte reste-t-il lisible lorsque la taille des caractères est augmentée de 200% ?', 'Textes tronqués'), 'F19');
  assert.equal(classifyFinding('PDF - Les tableaux sont-ils correctement structurés ?', ''), 'F53');
  assert.equal(classifyFinding('Une question inconnue', 'rien'), undefined);
});

test('bench: page reachability from name and service', () => {
  assert.equal(reachOf('Boutique - Accueil (non connecté)', 'Boutique'), 'public');
  assert.equal(reachOf('Paiement', 'Boutique en ligne'), 'state');
  assert.equal(reachOf('Etre rappelé immédiatement (popup)', 'Boutique en ligne'), 'state');
  assert.equal(reachOf('Suivi conso', 'Espace client'), 'login');
  assert.equal(reachOf('Espace client (non connecté)', 'Espace client'), 'public');
  assert.equal(reachOf("Page d'accueil (non connecté avant ALOHA)", 'Accueils'), 'gone');
  assert.equal(reachOf('PDF', 'Espace client'), 'pdf');
});

test('bench: xlsx parts are parsed (shared strings, inline strings, sparse cells, entities)', () => {
  const parts: Record<string, string> = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="S&amp;1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>Page</t></si><si><r><t>a &lt;</t></r><r><t xml:space="preserve"> b</t></r></si></sst>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>x</t></is></c></row>' +
      '<row r="3"><c r="B3" t="s"><v>1</v></c><c r="C3" s="2"/><c r="D3"><v>42</v></c></row></sheetData></worksheet>',
  };
  const sheets = parseXlsxParts((p) => parts[p]);
  assert.deepEqual(sheets.get('S&1'), [['Page', '', 'x'], [], ['', 'a < b', '', '42']]);
});

const HEADER = ['Service', 'Page', 'SC', 'Source', 'ID', 'test', 'reco', 'résumé', 'desc', 'solution', 'tech', 'ppt', 'incont', 'priorité', 'Porteur', 'Statut'];
const finding = (service: string, page: string, id: string, test: string, summary: string, prio: string, status: string, owner = 'Jane Owner') => {
  const r = Array<string>(HEADER.length).fill('');
  Object.assign(r, { 0: service, 1: page, 3: 'Audit X', 4: id, 5: test, 7: summary, 13: prio, 14: owner, 15: status });
  return r;
};

function sampleSheets() {
  return new Map<string, string[][]>([
    [
      'Suivi Non-conformités',
      [
        HEADER,
        finding('Plan de site', 'Plan de site', 'i-1', 'Les images possèdent-elles un texte de remplacement pertinent ?', 'Absence de ALT sur des images', 'P0', 'Analyse en cours'),
        finding('Plan de site', 'Plan de site', 'i-2', 'Chaque libellé de lien est-il explicite ?', 'Présence de libellés de lien non-compréhensibles', 'P3', 'Corrigé - vérifié'),
        finding('Plan de site', 'Plan de site', 'i-3', 'Le texte reste-t-il lisible lorsque la taille des caractères est augmentée de 200% ?', 'Textes tronqués', 'P2', 'Analyse en attente'),
        finding('Boutique en ligne', 'Paiement', 'i-4', 'Les champs en erreur sont-ils identifiables ?', '', 'P1', ''),
        finding('Boutique', 'Boutique - Accueil', 'i-5', 'Le contraste entre la couleur du texte et la couleur de son arrière-plan est-il suffisamment élevé ?', '', 'P1', ''),
        finding('Boutique', 'Boutique - Accueil', 'i-6', 'Question inconnue', '', 'P1', ''),
      ],
    ],
    [
      'Liste Pages',
      [
        ['Source', 'SC', 'Service', 'Nom', 'URL'],
        ['Audit X', 'X', 'Plan du site', 'Plan du site', 'https://a.fr/plan?x=1&amp;amp;y=2'],
        ['Audit X', '', 'Boutique', 'Boutique - Accueil', 'https://a.fr/plan?x=1&y=2'],
        ['Audit X', '', 'Boutique en ligne', 'Paiement', 'https://a.fr/pay'],
      ],
    ],
  ]);
}

test('bench: reference import groups findings per page, joins URLs, never imports owners', () => {
  const { reference, unclassified } = buildReference(sampleSheets(), 't', 't.xlsx');
  assert.deepEqual(unclassified.map((u) => u.id), ['i-6']);
  const byName = new Map(reference.pages.map((p) => [p.name, p]));
  assert.equal(byName.get('Plan de site')?.url, 'https://a.fr/plan?x=1&y=2'); // "du" / "de", double-escaped &
  assert.equal(byName.get('Plan de site')?.findings.length, 3);
  assert.equal(byName.get('Paiement')?.reach, 'state');
  assert.deepEqual(reference.pages.map((p) => p.id), ['p001', 'p002', 'p003']);
  assert.ok(!JSON.stringify(reference).includes('Jane Owner'));

  // Batch: public pages with a URL, one entry per distinct URL, query kept.
  const { batch: b, skipped } = benchBatch(reference);
  assert.equal(b.defaults.maxPages, 1);
  assert.equal(b.entries.length, 1);
  assert.equal(b.entries[0].keepQuery, true);
  assert.match(b.entries[0].label, /^p\d{3} .+, p\d{3}$/);
  assert.deepEqual(skipped, []);

  // Two pages in the same folder: a batch refuses the same scope twice, keep the one with more open findings.
  const two: Reference = {
    ...reference,
    pages: [
      { id: 'p1', service: 's', name: 'A', url: 'https://a.fr/legal/a.html', reach: 'public', findings: [] },
      { id: 'p2', service: 's', name: 'B', url: 'https://a.fr/legal/b.html', reach: 'public', findings: [{ id: '1', source: '', family: 'F12', priority: 'P0', status: '', test: '', summary: '' }] },
    ],
  };
  const t = benchBatch(two);
  assert.deepEqual(t.batch.entries.map((e) => e.label), ['p2 B']);
  assert.deepEqual(t.skipped.map((x) => x.id), ['p1']);
});

test('bench: detected families are cumulative per level', () => {
  const p = page({
    violations: [rule('image-alt'), rule('color-contrast')],
    incomplete: [rule('video-caption')],
    keyboard: { tabStops: 10, tabbableElements: 10, hasSkipLink: true, noVisibleFocus: [{ selector: 'a', html: '<a>' }] },
  });
  const d = detectedFamilies(p, [
    { id: 'A1', category: 'wording', wcag: ['2.4.4'], evidence: '', recommendation: '' },
    { id: 'A2', category: 'alt-quality', evidence: '', recommendation: '' },
  ]);
  assert.deepEqual([...d.engine].sort(), ['F12', 'F29']);
  assert.deepEqual([...d.engineStrict].sort(), ['F12', 'F29']);
  assert.deepEqual([...d.probes].sort(), ['F12', 'F22', 'F23', 'F29', 'F47']);
  assert.deepEqual([...d.agent].sort(), ['F12', 'F13', 'F14', 'F15', 'F17', 'F22', 'F23', 'F29', 'F47']);
});

test('bench: site-wide groups do not count in the strict engine level', () => {
  const node = (groupId: string) => ({ target: ['x'], html: '', failureSummary: '', groupId }) as unknown as RuleResult['nodes'][number];
  const p = page({ violations: [{ ...rule('list'), nodes: [node('hdr')] }, { ...rule('image-alt'), nodes: [node('hdr'), node('own')] }] });
  const d = detectedFamilies(p, [], new Set(['hdr']));
  assert.deepEqual([...d.engine].sort(), ['F02', 'F12']);
  assert.deepEqual([...d.engineStrict], ['F12']);
});

test('bench: score a batch against the reference', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dd-bench-'));
  try {
    const ref: Reference = {
      schemaVersion: '1.0.0',
      name: 't',
      source: 't.xlsx',
      importedAt: '',
      pages: [
        {
          id: 'p001', service: 's', name: 'Home', url: 'https://a.fr/', reach: 'public',
          findings: [
            { id: '1', source: '', family: 'F12', priority: 'P0', status: '', test: '', summary: '' },
            { id: '2', source: '', family: 'F17', priority: 'P3', status: '', test: '', summary: '' },
            { id: '3', source: '', family: 'F19', priority: 'P2', status: 'Corrigé - vérifié', test: '', summary: '' },
          ],
        },
        { id: 'p002', service: 's', name: 'Gone', url: 'https://a.fr/gone', reach: 'public', findings: [{ id: '4', source: '', family: 'F29', priority: 'P1', status: '', test: '', summary: '' }] },
        { id: 'p003', service: 's', name: 'Pay', url: 'https://a.fr/pay', reach: 'state', findings: [{ id: '5', source: '', family: 'F44', priority: 'P1', status: '', test: '', summary: '' }] },
        { id: 'p004', service: 's', name: 'Popup', url: null, reach: 'public', findings: [{ id: '6', source: '', family: 'F44', priority: 'P1', status: '', test: '', summary: '' }] },
      ],
    };
    await mkdir(join(dir, 'r1'));
    await writeFile(join(dir, 'batch.json'), JSON.stringify({ complete: true, generatedAt: 'g', entries: [{ url: 'https://a.fr', label: 'p001 Home', status: 'ok', reportDir: 'r1' }] }));
    await writeFile(join(dir, 'r1', 'report.json'), JSON.stringify({ pages: [page({ url: 'https://a.fr/', path: '/', violations: [rule('image-alt'), rule('region')] })] }));
    await writeFile(join(dir, 'r1', 'assisted.json'), JSON.stringify({ findings: [{ id: 'A1', category: 'wording', wcag: ['2.4.4'], page: '/', evidence: '', recommendation: '' }] }));
    const r = await scoreBench(ref, dir);
    assert.deepEqual(r.total, { findings: 2, engine: 1, engineStrict: 1, probes: 1, agent: 2, judge: 2 });
    assert.deepEqual(r.excluded, { closed: 1, notReachable: 1, noUrl: 1, notScanned: 1 });
    assert.equal(r.pages.find((p) => p.id === 'p002')?.status, 'not-scanned');
    assert.deepEqual(r.daredevilOnly, [{ ruleId: 'region', families: ['F33'], pages: 1 }]);
    assert.deepEqual(r.byPriority.map((p) => [p.priority, p.findings]), [['P0', 1], ['P3', 1]]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
