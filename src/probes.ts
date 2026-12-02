import type { Page } from 'playwright';
import type { ImageInfo, KeyboardProbe } from './types.ts';

export const MAX_TABS = 80;

/**
 * Heuristic keyboard probe (assisted, not scored): tabs through the page and flags
 * elements whose focused style is identical to their unfocused style, plus focus traps.
 * Shadow DOM aware: web components (e.g. design-system headers) are traversed, and the
 * focused element is resolved through nested shadowRoot.activeElement.
 *
 * NB: no named functions in page-evaluated code: tsx/esbuild would inject a `__name`
 * helper that does not exist in the browser. Hence the explicit loops below.
 */
export async function keyboardProbe(page: Page): Promise<KeyboardProbe> {
  const tabbableElements = await page.evaluate(() => {
    const sel =
      'a[href], button, input:not([type=hidden]), select, textarea, summary, iframe, [tabindex]:not([tabindex="-1"]), [contenteditable=""], [contenteditable=true]';
    const w = window as unknown as { __dd: { styles: WeakMap<Element, string>; seen: WeakSet<Element>; last: Element | null } };
    w.__dd = { styles: new WeakMap(), seen: new WeakSet(), last: null };
    // Collect tabbable elements in the document and in every open shadow root.
    const roots: (Document | ShadowRoot)[] = [document];
    const els: Element[] = [];
    while (roots.length) {
      const root = roots.pop()!;
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) roots.push(el.shadowRoot);
        if (!el.matches(sel)) continue;
        const r = (el as HTMLElement).getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && !(el as HTMLButtonElement).disabled) els.push(el);
      }
    }
    for (const el of els) {
      const s = getComputedStyle(el);
      w.__dd.styles.set(el, [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.borderColor, s.backgroundColor, s.color, s.textDecorationLine].join('|'));
    }
    (document.activeElement as HTMLElement | null)?.blur();
    return els.length;
  });

  const noVisibleFocus: KeyboardProbe['noVisibleFocus'] = [];
  const hiddenFocus: NonNullable<KeyboardProbe['hiddenFocus']> = [];
  const weakFocus: NonNullable<KeyboardProbe['weakFocus']> = [];
  let tabStops = 0;
  let firstStop: string | undefined;
  let hasSkipLink = false;
  let possibleTrap: string | undefined;
  let repeats = 0;
  let completed = false;
  const limit = Math.min(MAX_TABS, tabbableElements + 5);

  for (let i = 0; i < limit; i++) {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(30); // let focus transitions settle
    const info = await page.evaluate(() => {
      let el: Element | null = document.activeElement;
      const hosts: string[] = [];
      while (el && el.shadowRoot && el.shadowRoot.activeElement) {
        hosts.push(el.tagName.toLowerCase() + (el.id ? `#${el.id}` : ''));
        el = el.shadowRoot.activeElement;
      }
      if (!el || el === document.body || el === document.documentElement) return null;
      const w = window as unknown as { __dd: { styles: WeakMap<Element, string>; seen: WeakSet<Element>; last: Element | null } };
      const same = w.__dd.last === el;
      const wrapped = !same && w.__dd.seen.has(el);
      w.__dd.last = el;
      w.__dd.seen.add(el);
      const s = getComputedStyle(el);
      const now = [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.borderColor, s.backgroundColor, s.color, s.textDecorationLine].join('|');
      const before = w.__dd.styles.get(el);
      const path: string[] = [];
      for (let n: Element | null = el; n && n !== document.body && path.length < 4; n = n.parentElement) {
        let p = n.tagName.toLowerCase();
        if (n.id) p += `#${n.id}`;
        else if (n.classList.length) p += '.' + [...n.classList].slice(0, 2).join('.');
        path.unshift(p);
      }
      const visibleOutline = s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0;

      // Can the user see the focused element at all? (WCAG 2.4.7 / 2.4.11)
      let hidden = '';
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || s.opacity === '0' || s.visibility === 'hidden') hidden = 'has no visible size';
      else if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) hidden = 'stays outside the visible area';
      if (!hidden) {
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
          const as = getComputedStyle(a);
          if (as.opacity === '0') {
            hidden = 'is inside a transparent container (opacity: 0)';
            break;
          }
          if (as.overflowX === 'visible' && as.overflowY === 'visible') continue;
          const ar = a.getBoundingClientRect();
          if (r.right <= ar.left || r.left >= ar.right || r.bottom <= ar.top || r.top >= ar.bottom) {
            hidden = 'is clipped away by a container (overflow: hidden)';
            break;
          }
        }
      }
      if (!hidden) {
        const root = el.getRootNode() as Document | ShadowRoot;
        const pts = [[0.5, 0.5], [0.15, 0.15], [0.85, 0.15], [0.15, 0.85], [0.85, 0.85]];
        let covered = 0;
        let by = '';
        let tested = 0;
        for (const [fx, fy] of pts) {
          const x = r.left + r.width * fx;
          const y = r.top + r.height * fy;
          if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
          tested++;
          const hit = root.elementFromPoint(x, y);
          if (!hit || hit === el || el.contains(hit) || hit.contains(el)) continue;
          covered++;
          if (!by) by = hit.tagName.toLowerCase() + (hit.id ? `#${hit.id}` : hit.classList.length ? '.' + [...hit.classList].slice(0, 2).join('.') : '');
        }
        if (tested > 0 && covered === tested) hidden = `is covered by \`${by}\``;
      }

      // Is the indicator easy to see? Outline contrast against the background (3:1), or colour change only.
      let weak = '';
      const prev = (before ?? '').split('|');
      const cur = now.split('|');
      if (before !== undefined && before !== now) {
        if (visibleOutline && s.outlineStyle !== 'auto') {
          const cols: number[][] = [];
          let bg = 'rgb(255, 255, 255)';
          for (let a: Element | null = el.parentElement; a; a = a.parentElement) {
            const b = getComputedStyle(a).backgroundColor;
            const m = /rgba?\(([^)]+)\)/.exec(b);
            if (m && (m[1].split(',').length < 4 || parseFloat(m[1].split(',')[3]) > 0.5)) {
              bg = b;
              break;
            }
          }
          for (const c of [s.outlineColor, bg]) {
            const m = /rgba?\(([^)]+)\)/.exec(c);
            if (m) cols.push(m[1].split(',').slice(0, 3).map((v) => parseFloat(v)));
          }
          if (cols.length === 2) {
            const lum: number[] = [];
            for (const c of cols) {
              const lin = c.map((v) => {
                const x = v / 255;
                return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
              });
              lum.push(0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]);
            }
            const ratio = (Math.max(lum[0], lum[1]) + 0.05) / (Math.min(lum[0], lum[1]) + 0.05);
            if (ratio < 3) weak = `outline contrast ${ratio.toFixed(1)}:1 against the background (needs 3:1)`;
          }
        } else if (!visibleOutline) {
          // Indices: 0-2 outline, 3 box-shadow, 4 border colour, 5 background, 6 text colour, 7 text decoration.
          const changed: number[] = [];
          for (let i = 0; i < cur.length; i++) if (cur[i] !== prev[i]) changed.push(i);
          if (changed.length === 1 && changed[0] === 6) weak = 'only the text colour changes';
        }
      }
      return {
        selector: (hosts.length ? hosts.join(' >>> ') + ' >>> ' : '') + path.join(' > '),
        html: el.outerHTML.slice(0, 200),
        href: el.getAttribute('href') ?? '',
        same,
        wrapped,
        unchanged: before !== undefined && before === now && !visibleOutline,
        hidden,
        weak,
      };
    });
    if (!info) {
      if (tabStops > 0) {
        completed = true; // focus left the document: full cycle done
        break;
      }
      continue;
    }
    if (info.wrapped) {
      completed = true; // back to an element already visited: full cycle done
      break;
    }
    if (info.same) {
      if (++repeats >= 3) {
        possibleTrap = info.selector;
        completed = true;
        break;
      }
      continue;
    }
    repeats = 0;
    tabStops++;
    if (!firstStop) {
      firstStop = info.selector;
      hasSkipLink = info.href.startsWith('#') && info.href.length > 1;
    }
    if (info.unchanged && noVisibleFocus.length < 15) noVisibleFocus.push({ selector: info.selector, html: info.html });
    if (info.hidden && hiddenFocus.length < 15) hiddenFocus.push({ selector: info.selector, html: info.html, reason: info.hidden });
    else if (info.weak && weakFocus.length < 15) weakFocus.push({ selector: info.selector, html: info.html, reason: info.weak });
  }
  const capped = !completed && limit === MAX_TABS;
  return { tabStops, capped, tabbableElements, firstStop, hasSkipLink, noVisibleFocus, possibleTrap, hiddenFocus, weakFocus };
}

/**
 * Inventory of images with alt text, so an AI can judge alt quality. With `screenshots`,
 * each image also gets an element screenshot; without (logged-in audits by default, since
 * account pages show personal data), only selector, src and alt are kept.
 */
export async function imageInventory(
  page: Page,
  screenshots?: { assetDir: string; assetPrefix: string },
  max = 6,
): Promise<ImageInfo[]> {
  const handles = await page.$$('img[alt]:not([alt=""]), [role=img][aria-label]');
  const out: ImageInfo[] = [];
  for (const h of handles) {
    if (out.length >= max) break;
    const box = await h.boundingBox().catch(() => null);
    if (!box || box.width < 24 || box.height < 24) continue;
    const meta = await h.evaluate((el) => ({
      src: (el as HTMLImageElement).currentSrc || el.getAttribute('src') || '',
      alt: el.getAttribute('alt') ?? el.getAttribute('aria-label') ?? '',
      selector: el.tagName.toLowerCase() + (el.id ? `#${el.id}` : el.classList.length ? '.' + [...el.classList].slice(0, 2).join('.') : ''),
    }));
    let screenshot: string | undefined;
    if (screenshots) {
      const file = `${screenshots.assetPrefix}-img${out.length + 1}.png`;
      try {
        await h.screenshot({ path: `${screenshots.assetDir}/${file}`, timeout: 5000 });
        screenshot = `assets/${file}`;
      } catch {
        /* off-screen or detached: keep metadata only */
      }
    }
    out.push({ ...meta, screenshot });
  }
  return out;
}
