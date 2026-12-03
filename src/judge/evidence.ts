import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright';
import type { Report } from '../types.ts';
import { dismissConsent } from '../consent.ts';

/**
 * Judge evidence (judged review, phase J0): what the judge needs to answer the questions a human
 * auditor answers by looking at the page. Deterministic: collected by code, one item per thing to
 * judge, with a stable id (same check + same content = same id, on any page and in any run), so
 * verdicts can be cached and shared links (header, footer) are judged once.
 *
 *   link-text   every visible link: its accessible name and its programmatic context
 *               (sentence / paragraph, list item, table cell, nearest preceding heading)
 *   alt-text    every visible image of at least 24 px: alt (or none), file name, the link it is
 *               in, nearby text, caption; and a crop of the image when screenshots are allowed
 *   page-title  the <title> with what it should describe: h1, URL, description, start of the main
 *               text, and the other titles of the same audit (duplicates)
 *
 * NB: page-evaluated code here uses small named helpers. tsx/esbuild wraps them in a `__name`
 * helper that does not exist in the browser, so `collect` first defines a no-op `__name` in the
 * page, from a plain string that esbuild leaves alone (see NAME_SHIM).
 */

/** Defines esbuild's keepNames helper in the page, so named functions in evaluated code work. */
export const NAME_SHIM = 'globalThis.__name ??= (fn) => fn; undefined';

export type JudgeCheck = 'link-text' | 'alt-text' | 'page-title';
export const JUDGE_CHECKS: JudgeCheck[] = ['link-text', 'alt-text', 'page-title'];

export interface JudgeItem {
  id: string;
  check: JudgeCheck;
  /** Page path, as in report.json. */
  page: string;
  selector: string;
  evidence: Record<string, string | string[] | boolean | number | null>;
  /** Image crop, relative to the evidence folder (alt-text only, when screenshots are allowed). */
  image?: string;
}

export interface PageEvidence {
  url: string;
  path: string;
  items: JudgeItem[];
  error?: string;
}

export const MAX_LINKS = 100;
export const MAX_IMAGES = 15;

const itemId = (check: JudgeCheck, evidence: unknown) =>
  `${check.split('-')[0]}-${createHash('sha256').update(check + '\n' + JSON.stringify(evidence)).digest('hex').slice(0, 12)}`;

interface RawLink {
  selector: string;
  name: string;
  visibleText: string;
  title: string | null;
  href: string;
  context: string;
  contextKind: string;
  heading: string;
}
interface RawImage {
  selector: string;
  alt: string | null;
  role: string | null;
  ariaHidden: boolean;
  file: string;
  link: string | null;
  linkText: string;
  nearbyText: string;
  caption: string;
  width: number;
  height: number;
  index: number;
}

async function collect(page: Page): Promise<{ links: RawLink[]; images: RawImage[]; title: Record<string, string> }> {
  await page.evaluate(NAME_SHIM);
  return page.evaluate(
    ({ maxLinks, maxImages }) => {
      const clean = (s: string | null | undefined, n: number) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
      const out = { links: [] as RawLink[], images: [] as RawImage[], title: {} as Record<string, string> };
      const pathOf = (el: Element) => {
        const path: string[] = [];
        for (let n: Element | null = el; n && n !== document.body && path.length < 4; n = n.parentElement) {
          let p = n.tagName.toLowerCase();
          if (n.id) p += `#${n.id}`;
          else if (n.classList.length) p += '.' + [...n.classList].slice(0, 2).join('.');
          path.unshift(p);
        }
        return path.join(' > ');
      };
      const visible = (el: Element) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      const headings = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role=heading]')];
      const headingBefore = (el: Element) => {
        let best = '';
        for (const h of headings) {
          if (h.contains(el)) continue;
          if (h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) best = clean((h as HTMLElement).innerText, 120);
          else break;
        }
        return best;
      };

      for (const a of document.querySelectorAll('a[href]')) {
        if (out.links.length >= maxLinks) break;
        if (!visible(a)) continue;
        const h = a as HTMLAnchorElement;
        let name = clean(h.getAttribute('aria-label'), 200);
        const labelledby = h.getAttribute('aria-labelledby');
        if (!name && labelledby) name = clean(labelledby.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' '), 200);
        const visibleText = clean(h.innerText, 200);
        if (!name) name = visibleText;
        if (!name) name = clean([...h.querySelectorAll('img[alt], [role=img][aria-label]')].map((i) => i.getAttribute('alt') ?? i.getAttribute('aria-label') ?? '').join(' '), 200);
        const block = h.closest('p, li, td, th, dd, dt, figcaption, blockquote');
        let contextKind = block ? block.tagName.toLowerCase() : 'none';
        let context = block ? clean((block as HTMLElement).innerText, 300) : '';
        if (block && block.tagName === 'TD') {
          const cell = block as HTMLTableCellElement;
          const table = cell.closest('table');
          const th = table?.querySelectorAll('tr')[0]?.children[cell.cellIndex] as HTMLElement | undefined;
          if (th && th.tagName === 'TH') context = clean(`${th.innerText}: ${context}`, 300);
        }
        if (context === visibleText) {
          context = '';
          contextKind = 'none';
        }
        out.links.push({ selector: pathOf(h), name, visibleText, title: h.getAttribute('title'), href: h.href, context, contextKind, heading: headingBefore(h) });
      }

      let index = 0;
      for (const img of document.querySelectorAll('img, input[type=image]')) {
        if (out.images.length >= maxImages) break;
        const r = img.getBoundingClientRect();
        if (r.width < 24 || r.height < 24 || !visible(img)) continue;
        const link = img.closest('a[href]') as HTMLAnchorElement | null;
        const fig = img.closest('figure');
        const near = img.closest('p, li, figure, td, article, section') as HTMLElement | null;
        const src = (img as HTMLImageElement).currentSrc || img.getAttribute('src') || '';
        let file = src;
        try {
          file = new URL(src, location.href).pathname.split('/').pop() || src;
        } catch {
          /* keep src */
        }
        img.setAttribute('data-dd-judge', String(index));
        out.images.push({
          selector: pathOf(img),
          alt: img.getAttribute('alt'),
          role: img.getAttribute('role'),
          ariaHidden: img.closest('[aria-hidden=true]') !== null,
          file: clean(file, 120),
          link: link ? link.href : null,
          linkText: link ? clean(link.innerText, 150) : '',
          nearbyText: near ? clean(near.innerText, 250) : '',
          caption: fig ? clean(fig.querySelector('figcaption')?.textContent, 200) : '',
          width: Math.round(r.width),
          height: Math.round(r.height),
          index: index++,
        });
      }

      const main = document.querySelector('main, [role=main]') as HTMLElement | null;
      out.title = {
        title: clean(document.title, 200),
        h1: clean([...document.querySelectorAll('h1')].map((h) => (h as HTMLElement).innerText).join(' | '), 200),
        description: clean(document.querySelector('meta[name=description]')?.getAttribute('content'), 300),
        excerpt: clean((main ?? document.body).innerText, 500),
      };
      return out;
    },
    { maxLinks: MAX_LINKS, maxImages: MAX_IMAGES },
  );
}

const norm = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').trim();
/** A link target without tracking query, fragment or trailing slash: what "the same target" means. */
export function targetKey(href: string): string {
  try {
    const u = new URL(href);
    return (u.origin + u.pathname).replace(/\/$/, '');
  } catch {
    return href;
  }
}
/** Share endpoints of social networks (a link that shares the page, not one that opens the network). */
export const SHARE_URL = /facebook\.com\/(sharer|share\.php|dialog\/share)|(twitter|x)\.com\/(intent|share)|linkedin\.com\/(sharing|shareArticle)|pinterest\.[a-z.]+\/pin\/create|api\.whatsapp\.com\/send|^whatsapp:|reddit\.com\/submit|^mailto:\?/i;

/**
 * Facts computed by code (rubric v2), so the judge does not have to infer them from a partial view:
 * how many other links on the page share this link's name with another target, whether a link is a
 * share link, and whether an image's alt repeats the text next to it.
 */
export function linkFacts(links: { name: string; href: string }[]): { sameNameOtherTargets: number; shareLink: boolean }[] {
  const byName = new Map<string, Set<string>>();
  for (const l of links) {
    const k = norm(l.name);
    if (!k) continue;
    if (!byName.has(k)) byName.set(k, new Set());
    byName.get(k)!.add(targetKey(l.href));
  }
  return links.map((l) => {
    const targets = byName.get(norm(l.name));
    return { sameNameOtherTargets: targets ? targets.size - 1 : 0, shareLink: SHARE_URL.test(l.href) };
  });
}

export function altRepeatsText(alt: string | null, ...texts: string[]): boolean {
  const a = norm(alt ?? '');
  return a.length >= 3 && texts.some((t) => norm(t).includes(a));
}

/** Evidence of one loaded page. `crops`: folder for image crops (only when screenshots are allowed). */
export async function pageEvidence(page: Page, path: string, otherTitles: string[], crops?: { dir: string; prefix: string }): Promise<JudgeItem[]> {
  const raw = await collect(page);
  const items: JudgeItem[] = [];
  const facts = linkFacts(raw.links);
  for (const [i, l] of raw.links.entries()) {
    const evidence = { name: l.name, visibleText: l.visibleText, title: l.title, href: l.href, context: l.context, contextKind: l.contextKind, heading: l.heading, ...facts[i] };
    items.push({ id: itemId('link-text', evidence), check: 'link-text', page: path, selector: l.selector, evidence });
  }
  for (const im of raw.images) {
    const evidence = {
      alt: im.alt, role: im.role, ariaHidden: im.ariaHidden, file: im.file, link: im.link, linkText: im.linkText,
      nearbyText: im.nearbyText, caption: im.caption, size: `${im.width}x${im.height}`,
      altRepeatsNearbyText: altRepeatsText(im.alt, im.nearbyText, im.linkText, im.caption),
    };
    const item: JudgeItem = { id: itemId('alt-text', evidence), check: 'alt-text', page: path, selector: im.selector, evidence };
    if (crops) {
      const file = `${crops.prefix}-${item.id}.png`;
      try {
        await page.locator(`[data-dd-judge="${im.index}"]`).first().screenshot({ path: join(crops.dir, file), timeout: 5000 });
        item.image = file;
      } catch {
        /* off-screen or detached: judged from text only */
      }
    }
    items.push(item);
  }
  const t = { ...raw.title, url: page.url(), otherTitles: otherTitles.filter((x) => x !== raw.title.title).slice(0, 10) };
  // The id covers the title and what it should describe, not the list of other titles (which changes with the crawl).
  items.push({ id: itemId('page-title', { ...raw.title, url: t.url }), check: 'page-title', page: path, selector: 'head > title', evidence: t });
  return items;
}

/**
 * Load the scanned pages of a report and collect their evidence, the way the audit loads them
 * (same viewport, user agent, reduced motion, consent dismissal). Logged-in reports are refused:
 * judging them sends account content to the model, which needs the user's explicit yes (later phase).
 */
export async function collectReportEvidence(
  browser: Browser,
  report: Report,
  evidenceDir: string,
  opts: { screenshots: boolean; log: (m: string) => void },
): Promise<PageEvidence[]> {
  if (report.config.auth) throw new Error('logged-in report: the judge does not handle logged-in pages yet');
  const pages = report.pages.filter((p) => p.status === 'ok');
  const titles = pages.map((p) => p.title ?? '').filter(Boolean);
  const cropDir = join(evidenceDir, 'crops');
  if (opts.screenshots) await mkdir(cropDir, { recursive: true });
  const out: PageEvidence[] = [];
  for (const [i, p] of pages.entries()) {
    const context = await browser.newContext({ viewport: report.config.viewport, reducedMotion: 'reduce', userAgent: report.config.userAgent });
    const page = await context.newPage();
    try {
      await page.goto(p.url, { waitUntil: 'load', timeout: report.config.timeoutMs });
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
      if (report.config.waitMs > 0) await page.waitForTimeout(report.config.waitMs);
      if (report.config.dismissConsent) await dismissConsent(page, report.config.consentSelector, 4000);
      const items = await pageEvidence(page, p.path, titles, opts.screenshots ? { dir: cropDir, prefix: `p${String(i + 1).padStart(3, '0')}` } : undefined);
      out.push({ url: p.url, path: p.path, items });
      opts.log(`evidence ${p.path}: ${items.length} items`);
    } catch (e) {
      out.push({ url: p.url, path: p.path, items: [], error: (e as Error).message.split('\n')[0] });
      opts.log(`evidence ${p.path}: failed (${(e as Error).message.split('\n')[0]})`);
    } finally {
      await context.close();
    }
  }
  return out;
}
