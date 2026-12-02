import type { Page } from 'playwright';
import type { Impact, RuleResult } from './types.ts';
import { groupId, nodeSignature } from './group.ts';
import { levelOf, principleOf, successCriteria } from './wcag.ts';

/**
 * Layout checks (scored, coverage plan phase 1): daredevil's own rules, in the same shape as axe
 * results so grouping, scoring, diffs, explanations and the fix prompt treat them alike.
 *
 *   dd-text-spacing  WCAG 1.4.12: with the 1.4.12 spacing (line-height 1.5, letter 0.12em,
 *                    word 0.16em, paragraph 2em), text gets clipped by an overflow-hidden box
 *                    that did not clip it before.
 *   dd-resize-text   WCAG 1.4.4: with every font size doubled (px line heights too, like text-only
 *                    zoom), text gets clipped by a box that did not clip it before.
 *   dd-reflow        WCAG 1.4.10: at 320 x 256 CSS px the page scrolls horizontally; reported on
 *                    the elements that stick out of a parent that fits. Tables, pre/code, canvas,
 *                    svg, video and content inside a horizontally scrollable or clipped container
 *                    are exempt (two-dimensional content, or scrolling inside a component).
 *
 * Clipping is compared before/after on the same page, so boxes that clip by design (carousels,
 * line clamps, visually hidden text) are not reported. The checks run last: the reflow check
 * changes the viewport and the page is not reused afterwards.
 *
 * NB: no named functions in page-evaluated code (tsx/esbuild `__name` helper), hence plain loops.
 */

export const LAYOUT_RULES = {
  'dd-text-spacing': {
    sc: '1412',
    level: 'wcag21aa',
    impact: 'serious' as Impact,
    help: 'Text must stay readable when users increase line, letter, word and paragraph spacing',
    description: 'Ensures no text is clipped when the WCAG 1.4.12 text spacing is applied',
    helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/text-spacing.html',
  },
  'dd-resize-text': {
    sc: '144',
    level: 'wcag2aa',
    impact: 'serious' as Impact,
    help: 'Text must stay readable when it is enlarged to 200 %',
    description: 'Ensures no text is clipped when every font size is doubled',
    helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html',
  },
  'dd-reflow': {
    sc: '1410',
    level: 'wcag21aa',
    impact: 'serious' as Impact,
    help: 'Content must fit a 320 px wide screen without horizontal scrolling',
    description: 'Ensures the page does not scroll horizontally at 320 CSS pixels wide',
    helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/reflow.html',
  },
} as const;
export type LayoutRuleId = keyof typeof LAYOUT_RULES;

/** Elements reported per rule and page: the root causes, not every descendant. */
export const MAX_LAYOUT_NODES = 10;

export interface LayoutNode {
  selector: string;
  html: string;
  summary: string;
}

export function layoutRule(id: LayoutRuleId, nodes: LayoutNode[]): RuleResult {
  const d = LAYOUT_RULES[id];
  const tags = ['cat.daredevil', d.level, `wcag${d.sc}`];
  return {
    ruleId: id,
    impact: d.impact,
    description: d.description,
    help: d.help,
    helpUrl: d.helpUrl,
    tags,
    wcag: successCriteria(tags),
    level: levelOf(tags),
    principle: principleOf(tags),
    nodes: nodes.map((n) => {
      const signature = nodeSignature(id, n.selector, n.html);
      return { selector: n.selector, html: n.html, failureSummary: n.summary, signature, groupId: groupId(id, signature) };
    }),
  };
}

/** Record which text boxes clip their content now (the baseline for the before/after comparison). */
async function markClipped(page: Page, key: 'before'): Promise<void> {
  await page.evaluate((k) => {
    const w = window as unknown as { __ddl?: Record<string, WeakSet<Element>> };
    w.__ddl ??= {};
    const set = new WeakSet<Element>();
    for (const el of document.body.querySelectorAll('*')) {
      const s = getComputedStyle(el);
      const clips = s.overflowX === 'hidden' || s.overflowX === 'clip' || s.overflowY === 'hidden' || s.overflowY === 'clip';
      if (!clips) continue;
      const h = el as HTMLElement;
      if (h.scrollWidth > h.clientWidth + 1 || h.scrollHeight > h.clientHeight + 1) set.add(el);
    }
    w.__ddl[k] = set;
  }, key);
}

/** Text boxes clipping now that did not clip at the baseline, innermost first. */
async function newlyClipped(page: Page, what: string): Promise<LayoutNode[]> {
  return page.evaluate(
    ({ what, max }) => {
      const w = window as unknown as { __ddl?: Record<string, WeakSet<Element>> };
      const before = w.__ddl?.before ?? new WeakSet<Element>();
      const found: Element[] = [];
      for (const el of document.body.querySelectorAll('*')) {
        const s = getComputedStyle(el);
        const clips = s.overflowX === 'hidden' || s.overflowX === 'clip' || s.overflowY === 'hidden' || s.overflowY === 'clip';
        if (!clips || before.has(el) || s.visibility === 'hidden' || s.display === 'none') continue;
        const h = el as HTMLElement;
        // Visually hidden text (1px boxes) and empty decoration are not readable content anyway.
        if (h.clientWidth < 8 || h.clientHeight < 8) continue;
        const text = (h.innerText || '').trim();
        if (!text) continue;
        const dx = h.scrollWidth - h.clientWidth;
        const dy = h.scrollHeight - h.clientHeight;
        if (dx <= 1 && dy <= 1) continue;
        found.push(el);
      }
      // Keep the innermost boxes: an outer box clipping only because an inner one grew is the same cause.
      const inner = found.filter((el) => !found.some((o) => o !== el && el.contains(o)));
      const out: { selector: string; html: string; summary: string }[] = [];
      for (const el of inner.slice(0, max)) {
        const h = el as HTMLElement;
        const path: string[] = [];
        for (let n: Element | null = el; n && n !== document.body && path.length < 4; n = n.parentElement) {
          let p = n.tagName.toLowerCase();
          if (n.id) p += `#${n.id}`;
          else if (n.classList.length) p += '.' + [...n.classList].slice(0, 2).join('.');
          path.unshift(p);
        }
        const dx = h.scrollWidth - h.clientWidth;
        const dy = h.scrollHeight - h.clientHeight;
        const cut = [dy > 1 ? `${dy} px in height` : '', dx > 1 ? `${dx} px in width` : ''].filter(Boolean).join(' and ');
        out.push({
          selector: path.join(' > '),
          html: h.outerHTML.slice(0, 300),
          summary: `With ${what}, this box (overflow: hidden) cuts off its text by ${cut}: "${(h.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 80)}"`,
        });
      }
      return out;
    },
    { what, max: MAX_LAYOUT_NODES },
  );
}

/** A page whose scripts block the browser this long is reported as not responding. */
export const UNRESPONSIVE_MS = 5000;
/** Upper bound for all layout checks on one page: they must never stall an audit. */
export const LAYOUT_TIMEOUT_MS = 45000;

class Unresponsive extends Error {}

/** Run `p`, or throw Unresponsive when it takes longer than `ms` (page scripts blocking the main thread). */
function within<T>(p: Promise<T>, ms = UNRESPONSIVE_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Unresponsive()), ms)));
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

const settle = (page: Page) =>
  within(page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))).then(() => page.waitForTimeout(150));

async function textSpacing(page: Page): Promise<LayoutNode[]> {
  const style = await page.addStyleTag({
    content:
      '*:not(svg *){line-height:1.5 !important;letter-spacing:0.12em !important;word-spacing:0.16em !important}' +
      'p{margin-bottom:2em !important}',
  });
  await settle(page);
  const nodes = await newlyClipped(page, 'WCAG text spacing');
  await style.evaluate((el) => (el as Element).remove());
  return nodes;
}

async function resizeText(page: Page): Promise<LayoutNode[]> {
  await page.evaluate(() => {
    const els = [...document.body.querySelectorAll('*')] as HTMLElement[];
    const plan: [HTMLElement, number, number | null][] = [];
    for (const el of els) {
      const s = getComputedStyle(el);
      const fs = parseFloat(s.fontSize);
      const lh = s.lineHeight.endsWith('px') ? parseFloat(s.lineHeight) : null;
      if (fs > 0) plan.push([el, fs, lh]);
    }
    const w = window as unknown as { __ddlRestore?: [HTMLElement, string, string][] };
    w.__ddlRestore = [];
    for (const [el, fs, lh] of plan) {
      w.__ddlRestore.push([el, el.style.getPropertyValue('font-size'), el.style.getPropertyValue('line-height')]);
      el.style.setProperty('font-size', `${fs * 2}px`, 'important');
      if (lh !== null) el.style.setProperty('line-height', `${lh * 2}px`, 'important');
    }
  });
  await settle(page);
  const nodes = await newlyClipped(page, 'text at 200 %');
  await page.evaluate(() => {
    const w = window as unknown as { __ddlRestore?: [HTMLElement, string, string][] };
    for (const [el, fs, lh] of w.__ddlRestore ?? []) {
      el.style.removeProperty('font-size');
      el.style.removeProperty('line-height');
      if (fs) el.style.setProperty('font-size', fs);
      if (lh) el.style.setProperty('line-height', lh);
    }
  });
  return nodes;
}

async function reflow(page: Page): Promise<LayoutNode[]> {
  try {
    // The resize itself can hang when a resize listener blocks the page.
    await within(page.setViewportSize({ width: 320, height: 256 }));
    await page.waitForTimeout(300); // responsive scripts (resize listeners, media queries)
    await settle(page);
  } catch (e) {
    if (!(e instanceof Unresponsive)) throw e;
    // Seen on a real site: a script loops forever below a breakpoint. Users at that width get a frozen page.
    return [
      {
        selector: 'html',
        html: '<html>',
        summary: `At 320 px wide the page stops responding: its scripts block the browser for more than ${UNRESPONSIVE_MS / 1000} s, so nothing can be read or used at this width (a small phone, or a desktop browser zoomed to 400 %).`,
      },
    ];
  }
  return within(page.evaluate((max) => {
    const root = document.documentElement;
    const vw = root.clientWidth;
    const pageWidth = Math.max(root.scrollWidth, document.body.scrollWidth);
    if (pageWidth <= vw + 1) return [];
    const sx = window.scrollX;
    const exempt = 'table, pre, code, canvas, svg, video, [role=table], [role=grid], [role=application]';
    const out: { selector: string; html: string; summary: string }[] = [];
    let exempted = 0;
    for (const el of document.body.querySelectorAll('*')) {
      if (out.length >= max) break;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.right + sx <= vw + 1) continue;
      const s = getComputedStyle(el);
      if (s.visibility === 'hidden' || s.position === 'fixed') continue;
      if (el.closest(exempt)) {
        exempted++;
        continue;
      }
      // Inside a container that scrolls or clips horizontally, or a fixed layer: does not widen the page.
      let contained = false;
      for (let a = el.parentElement; a && a !== document.body && a !== root; a = a.parentElement) {
        const as = getComputedStyle(a);
        if (as.overflowX !== 'visible' || as.position === 'fixed') {
          contained = true;
          break;
        }
      }
      if (contained) continue;
      // Root cause: the parent still fits (or is the page itself).
      const parent = el.parentElement;
      const pr = parent && parent !== document.body ? parent.getBoundingClientRect() : null;
      if (pr && pr.right + sx > vw + 1) continue;
      const path: string[] = [];
      for (let n: Element | null = el; n && n !== document.body && path.length < 4; n = n.parentElement) {
        let p = n.tagName.toLowerCase();
        if (n.id) p += `#${n.id}`;
        else if (n.classList.length) p += '.' + [...n.classList].slice(0, 2).join('.');
        path.unshift(p);
      }
      out.push({
        selector: path.join(' > '),
        html: el.outerHTML.slice(0, 300),
        summary: `At 320 px wide, this element is ${Math.round(r.width)} px wide and ends ${Math.round(r.right + sx - vw)} px past the right edge; the page scrolls horizontally (${pageWidth} px wide).`,
      });
    }
    if (!out.length && !exempted) {
      out.push({ selector: 'html', html: '<html>', summary: `At 320 px wide the page scrolls horizontally (${pageWidth} px wide); no single element was identified as the cause.` });
    }
    return out;
  }, MAX_LAYOUT_NODES));
}

/**
 * Run the three layout checks; returns the failing rules only. Changes the viewport: run last.
 * Bounded by LAYOUT_TIMEOUT_MS; a page that blocks during the spacing or text-size steps throws
 * (recorded as a probe error, nothing scored).
 */
export function layoutChecks(page: Page): Promise<RuleResult[]> {
  return within(runLayoutChecks(page), LAYOUT_TIMEOUT_MS).catch((e) => {
    throw e instanceof Unresponsive ? new Error(`layout checks did not finish within ${LAYOUT_TIMEOUT_MS / 1000} s (page not responding)`) : e;
  });
}

async function runLayoutChecks(page: Page): Promise<RuleResult[]> {
  await page.evaluate(() => window.scrollTo(0, 0));
  await markClipped(page, 'before');
  const spacing = await textSpacing(page);
  await settle(page);
  const resize = await resizeText(page);
  await settle(page);
  const wide = await reflow(page);
  const out: RuleResult[] = [];
  if (spacing.length) out.push(layoutRule('dd-text-spacing', spacing));
  if (resize.length) out.push(layoutRule('dd-resize-text', resize));
  if (wide.length) out.push(layoutRule('dd-reflow', wide));
  return out;
}

/** Rule ids of the layout checks (passes are recorded for them too, like axe). */
export const LAYOUT_RULE_IDS = Object.keys(LAYOUT_RULES) as LayoutRuleId[];
