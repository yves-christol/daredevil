import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { AssistedFinding, PageResult, Report } from './types.ts';
import type { BatchReport } from './batch.ts';
import { normalizeUrl, scopeFromUrl } from './crawl.ts';

/**
 * Bench: how much of a manual audit daredevil reports (docs/bench.md, docs/coverage-plan.md).
 *
 *   import  manual-audit spreadsheet (.xlsx) -> reference JSON: pages, URL when known, and per
 *           finding a family (F01-F57, the FAMILIES table), priority, status and reachability.
 *           Owner names, comments and ticket links are never imported.
 *   list    reference -> batch file (JSON, one page per entry) of the reachable pages.
 *   score   reference + batch -> recall per family, at three levels:
 *             engine  scored rules (axe and future dd- rules),
 *             probes  + needs-review results and the keyboard probe (assisted, not scored),
 *             agent   + the agent's assisted.json findings.
 *
 * Matching is per page and family: a manual finding counts as detected when daredevil reports
 * anything of the same family on the same page. Lenient (it cannot match elements), but stable
 * from run to run, which is what a before/after measurement of each coverage phase needs.
 */

export const BENCH_SCHEMA_VERSION = '1.0.0';

export type Tier = 'A' | 'B' | 'C' | 'D';
export type Reach = 'public' | 'login' | 'state' | 'pdf' | 'gone';
export type Level = 'engine' | 'probes' | 'agent' | 'judge';

export interface Family {
  code: string;
  en: string;
  fr: string;
  /** A engine, B agent review, C automatable (not covered yet), D human (see docs/bench.md). */
  tier: Tier;
  /** Matched against the finding's normalised test question and summary; first family wins. */
  match?: RegExp;
  /** Estimated detection probability [engine, engine + agent], from docs/bench.md. */
  est: [number, number];
}

// Order matters: the first family whose pattern matches the test or the summary wins.
export const FAMILIES: Family[] = [
  { code: 'F01', en: 'Text without semantics (div/br instead of p)', fr: 'Texte sans sémantique (div/br au lieu de p)', tier: 'C', match: /texte sans s|texte avec s|mise en forme|style html|citation|<p> vide/, est: [0, 0.05] },
  { code: 'F02', en: 'Missing list semantics', fr: 'Sémantique de liste absente', tier: 'C', match: /liste/, est: [0.1, 0.15] },
  { code: 'F03', en: 'Button/link role inversion', fr: 'Inversion bouton/lien', tier: 'D', match: /inversion|lien html non pertinente|absence de s.mantique de bouton/, est: [0, 0.1] },
  { code: 'F01', en: '', fr: '', tier: 'C', match: /blocs liens|pr.sence d.un lien/, est: [0, 0.05] },
  { code: 'F04', en: 'Headings: empty heading', fr: 'Titre vide', tier: 'A', match: /titre.*vide|<h3> est vide/, est: [0.95, 0.95] },
  { code: 'F05', en: 'Headings: illogical levels', fr: 'Niveaux de titres illogiques', tier: 'A', match: /non logique|incoh.rente/, est: [0.7, 0.75] },
  { code: 'F06', en: 'Headings: visual titles not marked up', fr: 'Titres visuels non balisés', tier: 'C', match: /hi.rarchisation|utilisation de titres pertinents/, est: [0.05, 0.15] },
  { code: 'F07', en: 'Component without accessible name', fr: 'Composant sans nom accessible', tier: 'A', match: /n.a pas de nom accessible|absence de libell.s de bouton/, est: [0.85, 0.85] },
  { code: 'F08', en: 'Component state / screen-reader operability', fr: 'État de composant / usage lecteur d’écran', tier: 'D', match: /composants d.interfaces|onglets|boutons radio|menu d.roulant|tooltips/, est: [0.05, 0.1] },
  { code: 'F09', en: 'Page title missing', fr: 'Titre de page absent', tier: 'A', match: /titre de page non renseign/, est: [1, 1] },
  { code: 'F10', en: 'Page title not updated after submit', fr: 'Titre de page non mis à jour après soumission', tier: 'C', match: /non modifi./, est: [0, 0] },
  { code: 'F11', en: 'Page title not relevant', fr: 'Titre de page non pertinent', tier: 'B', match: /titre de la page/, est: [0, 0.25] },
  { code: 'F12', en: 'Image without alternative', fr: 'Image sans alternative', tier: 'A', match: /absence de alt|svg porteuse|image-lien n.est pas renseign.$/, est: [0.9, 0.9] },
  { code: 'F13', en: 'Decorative SVG not hidden', fr: 'SVG décoratif non masqué', tier: 'B', match: /aria-hidden.*svg/, est: [0, 0.1] },
  { code: 'F14', en: 'Decorative image with non-empty alt', fr: 'Image décorative avec alt non vide', tier: 'B', match: /d.corative/, est: [0.05, 0.45] },
  { code: 'F15', en: 'Informative alt not relevant', fr: 'Alt d’image informative non pertinent', tier: 'B', match: /texte de remplacement|alt|images? de texte|aucune image ne pr.sente/, est: [0.1, 0.55] },
  { code: 'F16', en: 'Language changes not marked', fr: 'Changements de langue non indiqués', tier: 'B', match: /lien en anglais|changements de langues/, est: [0, 0.1] },
  { code: 'F17', en: 'Link text unclear in context', fr: 'Libellé de lien peu explicite', tier: 'B', match: /libell. de lien|libell.s des liens|titres-liens/, est: [0.03, 0.5] },
  { code: 'F18', en: 'Button label unclear', fr: 'Libellé de bouton peu explicite', tier: 'B', match: /libell. de bouton|.tiquettes visibles et les noms des boutons/, est: [0.03, 0.4] },
  { code: 'F19', en: 'Text resize 200 % (truncation)', fr: 'Texte agrandi à 200 % (troncature)', tier: 'C', match: /200%/, est: [0, 0] },
  { code: 'F20', en: 'Text spacing override', fr: 'Espacement du texte redéfini', tier: 'C', match: /espacement du texte/, est: [0, 0] },
  { code: 'F21', en: 'Reflow 320 px / orientation', fr: 'Reflow 320 px / orientation', tier: 'C', match: /320px|orientation/, est: [0, 0] },
  { code: 'F22', en: 'Focus indicator removed', fr: 'Focus supprimé (outline:none)', tier: 'B', match: /outline.*d.sactiv/, est: [0.1, 0.8] },
  { code: 'F23', en: 'Focus indicator weak', fr: 'Focus peu visible', tier: 'B', match: /couleur uniquement permet de visualiser le focus|focus est-il pr.sent/, est: [0.05, 0.2] },
  { code: 'F24', en: 'Positive tabindex', fr: 'tabindex positif', tier: 'A', match: /tabindex/, est: [0.95, 0.95] },
  { code: 'F25', en: 'Focus order / focus management', fr: 'Ordre / gestion du focus', tier: 'D', match: /ordre de prise de focus|ordre de lecture/, est: [0, 0.05] },
  { code: 'F26', en: 'Focus on hidden / obscured element', fr: 'Focus sur élément masqué', tier: 'C', match: /compl.tement masqu./, est: [0.05, 0.15] },
  { code: 'F27', en: 'Not keyboard operable / keyboard trap', fr: 'Non utilisable au clavier / piège', tier: 'B', match: /utilisables au clavier|pi.ges clavier/, est: [0.05, 0.3] },
  { code: 'F28', en: 'Skip links / navigation mechanisms', fr: 'Liens d’évitement / mécanismes de navigation', tier: 'B', match: /liens d..vitement|2 m.canismes/, est: [0.1, 0.4] },
  { code: 'F29', en: 'Text contrast', fr: 'Contraste du texte', tier: 'A', match: /contraste entre la couleur du texte/, est: [0.65, 0.75] },
  { code: 'F30', en: 'Non-text contrast (icons, states)', fr: 'Contraste non textuel (icônes, états)', tier: 'C', match: /couleurs utilis.es dans les composants/, est: [0, 0.05] },
  { code: 'F31', en: 'Colour without background-color', fr: 'color sans background-color', tier: 'D', match: /background-color/, est: [0, 0] },
  { code: 'F32', en: 'Information by colour only', fr: 'Information par la couleur seule', tier: 'C', match: /autre moyen que par la couleur/, est: [0.15, 0.2] },
  { code: 'F33', en: 'Landmarks / page regions', fr: 'Régions / landmarks', tier: 'A', match: /m.canisme pour naviguer|balises pour structurer/, est: [0.7, 0.75] },
  { code: 'F34', en: 'Frame without title', fr: 'Cadre sans titre', tier: 'A', match: /absence de title sur les cadres/, est: [0.95, 0.95] },
  { code: 'F35', en: 'Frame title not relevant / title + aria-label', fr: 'Titre de cadre non pertinent / title + aria-label', tier: 'B', match: /cadre/, est: [0, 0.15] },
  { code: 'F36', en: 'Field grouping (fieldset)', fr: 'Regroupement de champs (fieldset)', tier: 'D', match: /regroup.s/, est: [0, 0.05] },
  { code: 'F37', en: 'Expected data format not indicated', fr: 'Format de saisie non indiqué', tier: 'D', match: /format de donn.es/, est: [0, 0.05] },
  { code: 'F38', en: 'Missing autocomplete', fr: 'autocomplete absent', tier: 'C', match: /autocomplete/, est: [0.1, 0.15] },
  { code: 'F39', en: 'Label in name', fr: 'Nom accessible ⊇ libellé visible', tier: 'A', match: /nom accessible des composants d.interface contient/, est: [0.7, 0.7] },
  { code: 'F40', en: 'Field without accessible name', fr: 'Champ sans nom accessible', tier: 'A', match: /nom accessible pertinent|nom accessible \?|li. programmatiquement/, est: [0.85, 0.85] },
  { code: 'F41', en: 'Field without visible label', fr: 'Champ sans étiquette visible', tier: 'A', match: /.tiquette visible/, est: [0.3, 0.4] },
  { code: 'F42', en: 'Field label not relevant', fr: 'Étiquette de champ non pertinente', tier: 'B', match: /.tiquette.*pertinente/, est: [0, 0.25] },
  { code: 'F43', en: 'Required fields not identified', fr: 'Champs obligatoires non signalés', tier: 'C', match: /obligatoires/, est: [0.05, 0.1] },
  { code: 'F44', en: 'Error identification / suggestions', fr: 'Erreurs : identification / suggestion', tier: 'D', match: /en erreur|messages d.erreur|suggestion/, est: [0, 0] },
  { code: 'F45', en: 'Status messages (aria-live)', fr: 'Messages de statut (aria-live)', tier: 'D', match: /messages de statuts|messages d..tat/, est: [0, 0] },
  { code: 'F46', en: 'Context change / pointer cancellation', fr: 'Changement de contexte / annulation du clic', tier: 'D', match: /changements de contexte|erreurs de clic/, est: [0, 0] },
  { code: 'F47', en: 'Video captions / audio description', fr: 'Vidéo : sous-titres / audiodescription', tier: 'B', match: /vid.o/, est: [0, 0.2] },
  { code: 'F48', en: 'Moving / auto-playing content', fr: 'Contenu en mouvement / son automatique', tier: 'D', match: /mouvement|son est lu/, est: [0, 0] },
  { code: 'F49', en: 'Hover/focus content not dismissible', fr: 'Contenu au survol/focus non fermable', tier: 'D', match: /prise de focus ou au survol/, est: [0, 0] },
  { code: 'F50', en: 'Target size', fr: 'Taille des cibles', tier: 'A', match: /zones cliquables/, est: [0.6, 0.6] },
  { code: 'F51', en: 'New window not announced', fr: 'Nouvelle fenêtre non signalée', tier: 'C', match: /nouvelle fen.tre|liens sortants/, est: [0, 0.1] },
  { code: 'F52', en: 'Page language', fr: 'Langue de la page', tier: 'A', match: /langue principale/, est: [0.4, 0.45] },
  { code: 'F53', en: 'PDF documents', fr: 'Documents PDF', tier: 'D', match: /^pdf/, est: [0, 0] },
  { code: 'F54', en: 'CAPTCHA alternative', fr: 'Alternative au CAPTCHA', tier: 'D', match: /captcha/, est: [0, 0.05] },
  { code: 'F55', en: 'Content without CSS', fr: 'Contenu sans CSS', tier: 'D', match: /d.sactivation du css/, est: [0, 0] },
  { code: 'F56', en: 'Other (cryptic content, QR code)', fr: 'Autres (contenu cryptique, QR code)', tier: 'D', match: /cryptique|qr code/, est: [0, 0.05] },
  { code: 'F57', en: 'Data tables headers', fr: 'Tableaux de données (en-têtes)', tier: 'A', match: /tableaux/, est: [0.3, 0.35] },
];

/** One entry per family code (the matching table above may list a code twice). */
export const FAMILY_BY_CODE: Map<string, Family> = new Map(FAMILIES.filter((f) => f.en).map((f) => [f.code, f]));

export function normText(s: string): string {
  return s.replace(/&nbsp;/g, ' ').replace(/_x000B_/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Family code of a manual finding, from its test question and summary; undefined if none matches. */
export function classifyFinding(test: string, summary: string): string | undefined {
  const t = normText(test);
  const s = normText(summary);
  if (t.startsWith('pdf')) return 'F53';
  return FAMILIES.find((f) => f.match && (f.match.test(s) || f.match.test(t)))?.code;
}

const STATE_PAGE =
  /configurez|coordonn|installation|livraison|modifier l adresse|paiement|portabilit|r.capitulatif|votre identit|point relais|.ligibilit|popup|conseiller vous rappelle|djingo|gestion des cookies|authentification \((2|3)\)|captcha|mot de passe oubli|r.siliation|testez? votre ligne|lancez un diagnostic|formulaire - odr|rdv en boutique|carte sim|quiz|modifier votre mot de passe|proc?urations|infos contact|composer un pack|cartographie/;
const LOGIN_PAGE =
  /connect. \/|\(connect.\)|- connect.|espace client|messagerie|suivi conso|facture|forfait|offres et options|^tv$|s.lecteur de contrat|contact et d.marches|orange et moi|tout votre espace/;
const LOGIN_SERVICES = new Set(['espace client', 'messagerie orange']);

/** Where a page sits, from its name and service: decides whether a single-page audit can reach it. */
export function reachOf(pageName: string, service: string): Reach {
  const p = normText(pageName);
  if (p === 'pdf') return 'pdf';
  if (/avant aloha/.test(p)) return 'gone';
  if (STATE_PAGE.test(p)) return 'state';
  if (/non connect/.test(p)) return 'public';
  if (LOGIN_PAGE.test(p) || LOGIN_SERVICES.has(normText(service))) return 'login';
  return 'public';
}

/** Statuses meaning the finding should no longer be on the page (left out of recall). */
export const CLOSED_STATUSES = new Set(['corrigé - vérifié', 'abandonné', 'ignorer (doublon)', 'ignorer (ancien audit)']);

// ---------------------------------------------------------------------------------------------
// Reference data

export interface RefFinding {
  /** The audit's own id (issue-9-1, PPT 14…). */
  id: string;
  source: string;
  family: string;
  priority: string;
  status: string;
  test: string;
  summary: string;
}

export interface RefPage {
  id: string;
  service: string;
  name: string;
  url: string | null;
  reach: Reach;
  findings: RefFinding[];
}

export interface Reference {
  schemaVersion: string;
  name: string;
  source: string;
  importedAt: string;
  pages: RefPage[];
}

// ---------------------------------------------------------------------------------------------
// Spreadsheet import (xlsx = zip of XML; read with the system `unzip`, no dependency)

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function xmlText(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return XML_ENTITIES[e] ?? m;
  });
}
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
const runsText = (xml: string) => [...xml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1])).join('');
function colIndex(letters: string): number {
  let n = 0;
  for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
}

/** Parse the XML parts of an xlsx: sheet name -> rows of cell strings. */
export function parseXlsxParts(read: (part: string) => string | undefined): Map<string, string[][]> {
  const shared = [...(read('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => runsText(m[1]));
  const rels = new Map([...(read('xl/_rels/workbook.xml.rels') ?? '').matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
  const sheets = new Map<string, string[][]>();
  for (const m of (read('xl/workbook.xml') ?? '').matchAll(/<sheet\b[^>]*>/g)) {
    const name = xmlText(attr(m[0], 'name') ?? '');
    const target = rels.get(attr(m[0], 'r:id'));
    if (!target) continue;
    const xml = read(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    if (!xml) continue;
    const rows: string[][] = [];
    for (const r of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      const rowNum = Number(attr(r[1], 'r')) || rows.length + 1;
      const cells: string[] = [];
      for (const c of r[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(c[1], 'r');
        const body = c[2] ?? '';
        const type = attr(c[1], 't');
        const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        const val = type === 's' && v !== undefined ? shared[Number(v)] ?? '' : type === 'inlineStr' ? runsText(body) : v !== undefined ? xmlText(v) : '';
        const col = ref ? colIndex(ref.replace(/\d+/g, '')) : cells.length;
        cells[col] = val;
      }
      rows[rowNum - 1] = Array.from(cells, (x) => x ?? '');
    }
    sheets.set(name, Array.from(rows, (x) => x ?? []));
  }
  return sheets;
}

export function readXlsx(file: string): Map<string, string[][]> {
  return parseXlsxParts((part) => {
    try {
      return execFileSync('unzip', ['-p', file, part], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return undefined;
    }
  });
}

const FINDINGS_SHEET = 'Suivi Non-conformités';
const PAGES_SHEET = 'Liste Pages';
/** Page names differ slightly between the two sheets ("Plan du site" / "Plan de site", case, accents). */
const pageKey = (s: string) =>
  normText(s)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\b(de|du|des|la|le|les)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
/** Some URLs in the workbook are HTML-escaped more than once (&amp;amp;). */
const unescapeAmp = (u: string): string => (u.includes('&amp;') ? unescapeAmp(u.replace(/&amp;/g, '&')) : u);

function columns(header: string[], wanted: Record<string, string>): Record<string, number> {
  const idx: Record<string, number> = {};
  for (const [key, label] of Object.entries(wanted)) {
    const i = header.findIndex((h) => normText(h) === label);
    if (i < 0) throw new Error(`column "${label}" not found (header: ${header.filter(Boolean).join(', ')})`);
    idx[key] = i;
  }
  return idx;
}

/** Build the reference from the sheets of the tracking workbook ("Suivi Non-conformités" + "Liste Pages"). */
export function buildReference(sheets: Map<string, string[][]>, name: string, source: string): { reference: Reference; unclassified: { id: string; test: string; summary: string }[] } {
  const rows = sheets.get(FINDINGS_SHEET);
  if (!rows?.length) throw new Error(`sheet "${FINDINGS_SHEET}" not found`);
  const c = columns(rows[0], { service: 'service', page: 'page', source: 'source', id: 'id', test: 'test', summary: 'résumé', priority: 'priorité', status: 'statut' });
  const urls = new Map<string, string>();
  const list = sheets.get(PAGES_SHEET);
  if (list?.length) {
    const p = columns(list[0], { name: 'nom', url: 'url' });
    for (const r of list.slice(1)) {
      const url = unescapeAmp((r[p.url] ?? '').trim());
      if (r[p.name] && /^https?:\/\//.test(url)) urls.set(pageKey(r[p.name]), url);
    }
  }
  const pages = new Map<string, RefPage>();
  const unclassified: { id: string; test: string; summary: string }[] = [];
  for (const r of rows.slice(1)) {
    const test = r[c.test] ?? '';
    const page = (r[c.page] ?? '').trim();
    if (!page || !normText(test) || normText(test) === 'gvg') continue;
    const summary = r[c.summary] ?? '';
    const family = classifyFinding(test, summary);
    if (!family) {
      unclassified.push({ id: r[c.id] ?? '', test, summary });
      continue;
    }
    const service = (r[c.service] ?? '').trim();
    const key = `${pageKey(service)}|${pageKey(page)}`;
    let p = pages.get(key);
    if (!p) {
      p = { id: '', service, name: page, url: urls.get(pageKey(page)) ?? null, reach: reachOf(page, service), findings: [] };
      pages.set(key, p);
    }
    p.findings.push({
      id: (r[c.id] ?? '').trim(),
      source: (r[c.source] ?? '').trim(),
      family,
      priority: (r[c.priority] ?? '').trim() || '?',
      status: (r[c.status] ?? '').trim(),
      test: normText(test).replace(/^./, (x) => x.toUpperCase()),
      summary: summary.trim(),
    });
  }
  const sorted = [...pages.values()].sort((a, b) => a.service.localeCompare(b.service, 'fr') || a.name.localeCompare(b.name, 'fr'));
  sorted.forEach((p, i) => (p.id = `p${String(i + 1).padStart(3, '0')}`));
  return { reference: { schemaVersion: BENCH_SCHEMA_VERSION, name, source, importedAt: new Date().toISOString(), pages: sorted }, unclassified };
}

// ---------------------------------------------------------------------------------------------
// Batch list

const benchUrlKey = (u: string) => normalizeUrl(u, true);

/** Pages a batch can audit: a URL, reachable without interaction, not logged in. */
export function benchPages(ref: Reference): RefPage[] {
  return ref.pages.filter((p) => p.url && p.reach === 'public');
}

export const benchBatchName = (ref: Reference) => `bench-${ref.name}`;

const openCount = (p: RefPage) => p.findings.filter((f) => !CLOSED_STATUSES.has(normText(f.status))).length;
const scopeKeyOf = (url: string) => {
  const s = scopeFromUrl(url);
  return s.origin + (s.pathPrefix || '/');
};

/**
 * Batch file (JSON format of src/batch.ts): one single-page audit per distinct URL. A batch refuses
 * two entries with the same scope (same folder, e.g. /legal/a.html and /legal/b.html), so per scope
 * the page with the most open findings is kept and the others are returned in `skipped`.
 */
export function benchBatch(ref: Reference): {
  batch: { name: string; defaults: { maxPages: number }; entries: { url: string; label: string; keepQuery?: boolean }[] };
  skipped: { id: string; name: string; reason: string }[];
} {
  const byUrl = new Map<string, { url: string; label: string; pages: RefPage[] }>();
  for (const p of benchPages(ref)) {
    const key = benchUrlKey(p.url!);
    if (!key) continue;
    const e = byUrl.get(key);
    if (e) {
      e.label += `, ${p.id}`;
      e.pages.push(p);
    } else byUrl.set(key, { url: p.url!, label: `${p.id} ${p.name}`, pages: [p] });
  }
  const byScope = new Map<string, { url: string; label: string; pages: RefPage[] }>();
  const skipped: { id: string; name: string; reason: string }[] = [];
  const weight = (e: { pages: RefPage[] }) => e.pages.reduce((n, p) => n + openCount(p), 0);
  for (const e of [...byUrl.values()].sort((a, b) => weight(b) - weight(a))) {
    const k = scopeKeyOf(e.url);
    const kept = byScope.get(k);
    if (kept) skipped.push(...e.pages.map((p) => ({ id: p.id, name: p.name, reason: `same scope as ${kept.label.split(' ')[0]} (${k})` })));
    else byScope.set(k, e);
  }
  const entries = [...byScope.values()]
    .sort((a, b) => a.label.localeCompare(b.label))
    .map((e) => ({ url: e.url, label: e.label, ...(new URL(e.url).search ? { keepQuery: true } : {}) }));
  return { batch: { name: benchBatchName(ref), defaults: { maxPages: 1 }, entries }, skipped };
}

// ---------------------------------------------------------------------------------------------
// Detection: what daredevil reports, as families

/** Scored rules (axe-core and, later, daredevil's own dd- rules) -> families. */
export const RULE_FAMILIES: Record<string, string[]> = {
  list: ['F02'], listitem: ['F02'], 'definition-list': ['F02'], dlitem: ['F02'],
  'empty-heading': ['F04'], 'heading-order': ['F05'], 'page-has-heading-one': ['F06'], 'p-as-heading': ['F06'],
  'button-name': ['F07'], 'aria-command-name': ['F07'], 'aria-toggle-field-name': ['F07'], 'aria-meter-name': ['F07'],
  'aria-progressbar-name': ['F07'], 'aria-tooltip-name': ['F07'], 'aria-treeitem-name': ['F07'], 'aria-dialog-name': ['F07'],
  'link-name': ['F07', 'F12'],
  'aria-required-attr': ['F08'], 'aria-valid-attr-value': ['F08'],
  'document-title': ['F09'],
  'image-alt': ['F12'], 'input-image-alt': ['F12'], 'role-img-alt': ['F12'], 'svg-img-alt': ['F12'], 'object-alt': ['F12'], 'area-alt': ['F12'],
  'image-redundant-alt': ['F15'],
  'valid-lang': ['F16'],
  'meta-viewport': ['F19'], 'meta-viewport-large': ['F19'],
  tabindex: ['F24'],
  'aria-hidden-focus': ['F26'],
  'scrollable-region-focusable': ['F27'], 'frame-focusable-content': ['F27'],
  bypass: ['F28'], 'skip-link': ['F28'],
  'color-contrast': ['F29'],
  'link-in-text-block': ['F32'],
  region: ['F33'], 'landmark-one-main': ['F33'], 'landmark-no-duplicate-banner': ['F33'], 'landmark-no-duplicate-contentinfo': ['F33'],
  'landmark-no-duplicate-main': ['F33'], 'landmark-unique': ['F33'], 'landmark-banner-is-top-level': ['F33'],
  'landmark-contentinfo-is-top-level': ['F33'], 'landmark-main-is-top-level': ['F33'], 'landmark-complementary-is-top-level': ['F33'],
  'frame-title': ['F34'], 'frame-title-unique': ['F35'],
  'autocomplete-valid': ['F38'],
  'label-content-name-mismatch': ['F39'],
  label: ['F40', 'F41'], 'select-name': ['F40'], 'aria-input-field-name': ['F40'], 'input-button-name': ['F40'], 'label-title-only': ['F41'],
  'video-caption': ['F47'], 'audio-caption': ['F47'],
  blink: ['F48'], marquee: ['F48'], 'meta-refresh': ['F48'],
  'target-size': ['F50'],
  'html-has-lang': ['F52'], 'html-lang-valid': ['F52'], 'html-xml-lang-mismatch': ['F52'],
  'dd-resize-text': ['F19'], 'dd-text-spacing': ['F20'], 'dd-reflow': ['F21'],
  'th-has-data-cells': ['F57'], 'td-headers-attr': ['F57'], 'scope-attr-valid': ['F57'], 'td-has-header': ['F57'],
  'table-fake-caption': ['F57'], 'empty-table-header': ['F57'],
};

/** WCAG success criteria of assisted findings -> families (narrow on purpose: 1.3.1 alone covers a lot). */
const WCAG_FAMILIES: Record<string, string[]> = {
  '1.1.1': ['F12', 'F13', 'F14', 'F15'], '1.2.2': ['F47'], '1.2.3': ['F47'], '1.2.5': ['F47'],
  '1.3.1': ['F01', 'F02', 'F06'], '1.3.5': ['F38'], '1.4.1': ['F32'], '1.4.3': ['F29'], '1.4.4': ['F19'],
  '1.4.10': ['F21'], '1.4.11': ['F30'], '1.4.12': ['F20'], '1.4.13': ['F49'],
  '2.1.1': ['F27'], '2.1.2': ['F27'], '2.2.2': ['F48'], '2.4.1': ['F28'], '2.4.2': ['F11'], '2.4.3': ['F25'],
  '2.4.4': ['F17'], '2.4.6': ['F18', 'F42'], '2.4.7': ['F22', 'F23'], '2.4.11': ['F26'], '2.5.3': ['F39'], '2.5.8': ['F50'],
  '3.1.1': ['F52'], '3.1.2': ['F16'], '3.2.2': ['F46'], '3.3.1': ['F44'], '3.3.2': ['F37', 'F43'], '3.3.3': ['F44'],
  '4.1.2': ['F07', 'F08'], '4.1.3': ['F45'],
};
const CATEGORY_FAMILIES: Record<string, string[]> = {
  'alt-quality': ['F13', 'F14', 'F15'],
  wording: ['F11', 'F17', 'F18', 'F42'],
  keyboard: ['F22', 'F23', 'F27', 'F28'],
};

const addAll = (set: Set<string>, codes: string[] | undefined) => codes?.forEach((c) => set.add(c));

/** Judge verdicts (judge.json) as families: a fail that counts in the judged score (high confidence). */
export interface JudgeFail {
  check: string;
  problem: string;
  confidence: string;
}
export function judgeFamilies(fails: JudgeFail[]): string[] {
  const out: string[] = [];
  for (const f of fails) {
    if (f.confidence !== 'high') continue;
    if (f.check === 'link-text') out.push('F17');
    else if (f.check === 'page-title') out.push('F11');
    else if (f.check === 'alt-text') out.push(f.problem === 'decorative-with-alt' || f.problem === 'redundant' ? 'F14' : 'F15');
  }
  return out;
}

/** Families reported on one page, cumulative per level. */
export function detectedFamilies(page: PageResult, assisted: AssistedFinding[] = [], siteWide: Set<string> = new Set(), judged: JudgeFail[] = []): Record<Level | 'engineStrict', Set<string>> {
  const engine = new Set<string>();
  const engineStrict = new Set<string>();
  for (const v of page.violations) {
    addAll(engine, RULE_FAMILIES[v.ruleId]);
    if (v.nodes.some((n) => !siteWide.has(n.groupId))) addAll(engineStrict, RULE_FAMILIES[v.ruleId]);
  }
  const probes = new Set(engine);
  for (const v of page.incomplete ?? []) addAll(probes, RULE_FAMILIES[v.ruleId]);
  const kb = page.keyboard;
  if (kb) {
    if (kb.noVisibleFocus.length) addAll(probes, ['F22', 'F23']);
    if (kb.weakFocus?.length) probes.add('F23');
    if (kb.hiddenFocus?.length) probes.add('F26');
    if (kb.possibleTrap) probes.add('F27');
    if (!kb.hasSkipLink) probes.add('F28');
    if (!kb.capped && kb.tabbableElements > 0 && kb.tabStops < 0.8 * kb.tabbableElements) probes.add('F27');
  }
  const agent = new Set(probes);
  for (const f of assisted) {
    const fromWcag = (f.wcag ?? []).flatMap((sc) => WCAG_FAMILIES[sc] ?? []);
    addAll(agent, fromWcag.length ? fromWcag : CATEGORY_FAMILIES[f.category]);
  }
  const judge = new Set(agent);
  addAll(judge, judgeFamilies(judged));
  return { engine, engineStrict, probes, agent, judge };
}

// ---------------------------------------------------------------------------------------------
// Scoring a batch against the reference

export interface BenchCounts {
  findings: number;
  engine: number;
  /** Engine, ignoring site-wide groups (see SITE_WIDE_SHARE): a broken shared header matches every page. */
  engineStrict: number;
  probes: number;
  agent: number;
  /** + the judged review's fails (judge.json; high or medium confidence). */
  judge: number;
}
const zero = (): BenchCounts => ({ findings: 0, engine: 0, engineStrict: 0, probes: 0, agent: 0, judge: 0 });

/** A root-cause group present on at least this share of the scanned pages is site-wide (template). */
export const SITE_WIDE_SHARE = 0.5;

export interface BenchResult {
  schemaVersion: string;
  reference: { name: string; source: string; pages: number; findings: number };
  batch: { dir: string; generatedAt?: string };
  generatedAt: string;
  /** Findings out of the measurement, and why. */
  excluded: { closed: number; notReachable: number; noUrl: number; notScanned: number };
  /** Root-cause groups on at least SITE_WIDE_SHARE of the scanned pages (left out of the strict engine count). */
  siteWideGroups: number;
  total: BenchCounts;
  byFamily: (BenchCounts & { code: string; en: string; tier: Tier; est: [number, number] })[];
  byPriority: (BenchCounts & { priority: string })[];
  byTier: (BenchCounts & { tier: Tier })[];
  pages: { id: string; name: string; url: string; status: 'scanned' | 'not-scanned'; reason?: string; reportDir?: string; counts: BenchCounts }[];
  /** Rules daredevil reported on measured pages where the manual audit has no finding of the same family. */
  daredevilOnly: { ruleId: string; families: string[]; pages: number }[];
}

function pick(report: Report, url: string): PageResult | undefined {
  const key = benchUrlKey(url);
  const ok = report.pages.filter((p) => p.status === 'ok');
  return ok.find((p) => benchUrlKey(p.url) === key || (p.redirectedFrom && benchUrlKey(p.redirectedFrom) === key)) ?? ok[0];
}

async function readJson<T>(file: string): Promise<T | undefined> {
  if (!existsSync(file)) return undefined;
  return JSON.parse(await readFile(file, 'utf8')) as T;
}

/** A batch folder (with batch.json), a batch-name folder (latest complete stamp), or 'latest' for the reference's batch name. */
export async function resolveBatchDir(arg: string, ref: Reference, reportsRoot = 'reports'): Promise<string> {
  const dir = arg === 'latest' ? join(reportsRoot, '_batches', benchBatchName(ref)) : arg;
  if (existsSync(join(dir, 'batch.json'))) return dir;
  if (existsSync(dir)) {
    for (const stamp of (await readdir(dir)).sort().reverse()) {
      const b = await readJson<BatchReport>(join(dir, stamp, 'batch.json')).catch(() => undefined);
      if (b?.complete) return join(dir, stamp);
    }
  }
  throw new Error(`no complete batch found at ${dir}`);
}

export async function scoreBench(ref: Reference, batchDir: string): Promise<BenchResult> {
  const batch = await readJson<BatchReport>(join(batchDir, 'batch.json'));
  if (!batch) throw new Error(`${batchDir}: batch.json not found`);
  const entryByUrl = new Map(batch.entries.map((e) => [benchUrlKey(e.url), e]));

  const excluded = { closed: 0, notReachable: 0, noUrl: 0, notScanned: 0 };
  const total = zero();
  const fam = new Map<string, BenchCounts>();
  const prio = new Map<string, BenchCounts>();
  const tier = new Map<Tier, BenchCounts>();
  const pages: BenchResult['pages'] = [];
  const onlyRules = new Map<string, number>();

  // First pass: load the scanned page of every reference page, to find the site-wide groups.
  const loaded = new Map<string, { page: PageResult; reportDir: string }>();
  const groupPages = new Map<string, Set<string>>();
  for (const p of ref.pages) {
    if (!p.url || p.reach !== 'public') continue;
    const entry = entryByUrl.get(benchUrlKey(p.url));
    const report = entry?.reportDir ? await readJson<Report>(join(batchDir, entry.reportDir, 'report.json')) : undefined;
    const page = report && pick(report, p.url);
    if (!page) continue;
    loaded.set(p.id, { page, reportDir: entry!.reportDir! });
    for (const v of page.violations) for (const n of v.nodes) getSet(groupPages, n.groupId).add(page.url);
  }
  const scannedUrls = new Set([...loaded.values()].map((l) => l.page.url)).size;
  const siteWide = new Set([...groupPages].filter(([, urls]) => scannedUrls >= 4 && urls.size >= SITE_WIDE_SHARE * scannedUrls).map(([g]) => g));

  for (const p of ref.pages) {
    const open = p.findings.filter((f) => !CLOSED_STATUSES.has(normText(f.status)));
    excluded.closed += p.findings.length - open.length;
    if (!p.url) {
      excluded.noUrl += open.length;
      continue;
    }
    if (p.reach !== 'public') {
      excluded.notReachable += open.length;
      continue;
    }
    const entry = entryByUrl.get(benchUrlKey(p.url));
    const page = loaded.get(p.id)?.page;
    if (!page) {
      excluded.notScanned += open.length;
      pages.push({ id: p.id, name: p.name, url: p.url, status: 'not-scanned', reason: entry ? entry.error ?? entry.status : 'not in batch', counts: { ...zero(), findings: open.length } });
      continue;
    }
    const assistedFile = await readJson<{ findings: AssistedFinding[] }>(join(batchDir, entry!.reportDir!, 'assisted.json'));
    const assisted = (assistedFile?.findings ?? []).filter((f) => !f.page || f.page === page.path);
    const judgeFile = await readJson<{ pages: { path: string; items: (JudgeFail & { verdict: string; unjudged?: string })[] }[] }>(join(batchDir, entry!.reportDir!, 'judge.json'));
    const judged = (judgeFile?.pages.find((x) => x.path === page.path)?.items ?? []).filter((v) => v.verdict === 'fail' && !v.unjudged);
    const det = detectedFamilies(page, assisted, siteWide, judged);
    const counts = zero();
    for (const f of open) {
      const hit = { findings: 1, engine: +det.engine.has(f.family), engineStrict: +det.engineStrict.has(f.family), probes: +det.probes.has(f.family), agent: +det.agent.has(f.family), judge: +det.judge.has(f.family) };
      const t = FAMILY_BY_CODE.get(f.family)?.tier ?? 'D';
      for (const c of [counts, total, getOr(fam, f.family), getOr(prio, f.priority), getOr(tier, t)]) add(c, hit);
    }
    const manual = new Set(p.findings.map((f) => f.family));
    for (const v of page.violations) {
      const fs = RULE_FAMILIES[v.ruleId] ?? [];
      if (!fs.some((x) => manual.has(x))) onlyRules.set(v.ruleId, (onlyRules.get(v.ruleId) ?? 0) + 1);
    }
    pages.push({ id: p.id, name: p.name, url: p.url, status: 'scanned', reportDir: entry!.reportDir, counts });
  }

  return {
    schemaVersion: BENCH_SCHEMA_VERSION,
    reference: { name: ref.name, source: ref.source, pages: ref.pages.length, findings: ref.pages.reduce((n, p) => n + p.findings.length, 0) },
    batch: { dir: batchDir, generatedAt: batch.generatedAt },
    generatedAt: new Date().toISOString(),
    excluded,
    siteWideGroups: siteWide.size,
    total,
    byFamily: [...fam.entries()]
      .map(([code, c]) => {
        const f = FAMILY_BY_CODE.get(code)!;
        return { code, en: f.en, tier: f.tier, est: f.est, ...c };
      })
      .sort((a, b) => b.findings - a.findings || a.code.localeCompare(b.code)),
    byPriority: [...prio.entries()].map(([priority, c]) => ({ priority, ...c })).sort((a, b) => a.priority.localeCompare(b.priority)),
    byTier: [...tier.entries()].map(([t, c]) => ({ tier: t, ...c })).sort((a, b) => a.tier.localeCompare(b.tier)),
    pages,
    daredevilOnly: [...onlyRules.entries()].map(([ruleId, n]) => ({ ruleId, families: RULE_FAMILIES[ruleId] ?? [], pages: n })).sort((a, b) => b.pages - a.pages || a.ruleId.localeCompare(b.ruleId)),
  };
}

function getSet<K>(m: Map<K, Set<string>>, k: K): Set<string> {
  let s = m.get(k);
  if (!s) m.set(k, (s = new Set()));
  return s;
}
function getOr<K>(m: Map<K, BenchCounts>, k: K): BenchCounts {
  let c = m.get(k);
  if (!c) m.set(k, (c = zero()));
  return c;
}
function add(a: BenchCounts, b: BenchCounts) {
  a.findings += b.findings;
  a.engine += b.engine;
  a.engineStrict += b.engineStrict;
  a.probes += b.probes;
  a.agent += b.agent;
  a.judge += b.judge;
}

const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)} %` : '–');

export function benchMarkdown(r: BenchResult): string {
  const cells = (c: BenchCounts) => `${c.findings} | ${pct(c.engineStrict, c.findings)} | ${pct(c.engine, c.findings)} | ${pct(c.probes, c.findings)} | ${pct(c.agent, c.findings)} | ${pct(c.judge, c.findings)}`;
  const row = (label: string, c: BenchCounts) => `| ${label} | ${cells(c)} |`;
  const head = '| | Findings | Engine (strict) | Engine | + probes | + agent | + judge |\n|---|--:|--:|--:|--:|--:|--:|';
  const scanned = r.pages.filter((p) => p.status === 'scanned').length;
  const out = [
    `# Bench: ${r.reference.name}`,
    '',
    `Reference: ${r.reference.source} (${r.reference.findings} findings on ${r.reference.pages} pages). Batch: \`${r.batch.dir}\`.`,
    '',
    `Measured: **${r.total.findings} open findings** on ${scanned} scanned pages. Left out: ${r.excluded.closed} closed (fixed, abandoned, ignored), ${r.excluded.notReachable} on pages not reachable by a single-page audit (logged in, journey state, PDF, replaced), ${r.excluded.noUrl} on pages without a URL in the reference, ${r.excluded.notScanned} on pages the batch did not scan.`,
    '',
    'A finding counts as detected when daredevil reports something of the same family on the same page.',
    `*Engine (strict)* leaves out the ${r.siteWideGroups} site-wide root causes (the same group on at least ${Math.round(SITE_WIDE_SHARE * 100)} % of the scanned pages, typically a shared header or footer): they match every page whatever the manual finding was about. The truth lies between the strict and the lenient engine figures.`,
    '',
    head,
    row('**Total**', r.total),
    '',
    '## By priority',
    '',
    head,
    ...r.byPriority.map((c) => row(c.priority, c)),
    '',
    '## By tier',
    '',
    'A engine, B agent review, C automatable (not covered yet), D human.',
    '',
    head,
    ...r.byTier.map((c) => row(c.tier, c)),
    '',
    '## By family',
    '',
    'Estimate: engine / engine + agent, from docs/bench.md.',
    '',
    '| Family | Tier | Findings | Engine (strict) | Engine | + probes | + agent | + judge | Estimate |',
    '|---|:-:|--:|--:|--:|--:|--:|--:|--:|',
    ...r.byFamily.map((c) => `| ${c.code} ${c.en} | ${c.tier} | ${cells(c)} | ${Math.round(c.est[0] * 100)} / ${Math.round(c.est[1] * 100)} % |`),
    '',
    '## Pages',
    '',
    '| Page | Findings | Engine (strict) | Engine | + probes | + agent | + judge |',
    '|---|--:|--:|--:|--:|--:|--:|',
    ...r.pages.map((p) => (p.status === 'scanned' ? row(`${p.id} ${p.name}`, p.counts) : `| ${p.id} ${p.name} | ${p.counts.findings} | not scanned: ${p.reason} | | | | |`)),
  ];
  if (r.daredevilOnly.length) {
    out.push('', '## Reported by daredevil only', '', 'Rules reported on measured pages where the manual audit has no finding of the same family.', '', '| Rule | Families | Pages |', '|---|---|--:|');
    out.push(...r.daredevilOnly.map((d) => `| \`${d.ruleId}\` | ${d.families.join(', ') || '(none)'} | ${d.pages} |`));
  }
  return out.join('\n') + '\n';
}

export async function writeBench(r: BenchResult, batchDir: string): Promise<{ json: string; md: string }> {
  const json = join(batchDir, 'bench.json');
  const md = join(batchDir, 'bench.md');
  await writeFile(json, JSON.stringify(r, null, 2) + '\n');
  await writeFile(md, benchMarkdown(r));
  return { json, md };
}

export const defaultReferenceName = (file: string) => basename(file).replace(/\.[^.]+$/, '');
