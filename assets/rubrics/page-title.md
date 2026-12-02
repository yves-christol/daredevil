---
check: page-title
version: 1
criteria: WCAG 2.4.2 Page Titled, level A; RGAA 8.6
---
Decide whether the page title (`title`) tells users which page they are on, compared with what the page is (`h1`, `url`, `description`, `excerpt`) and with the other pages of the same site (`otherTitles`).

- **pass**: the title names this page's subject (and usually the site), specific enough to tell it apart from the other pages, e.g. "Choisir son téléphone fixe - Accessibilité et handicap - Orange".
- **fail, `generic`**: the title is only the site or brand name ("Orange", "Accueil"), or the same as other pages with different content, or a placeholder.
- **fail, `not-matching`**: the title describes something else than the page (another section, a previous state, an error page titled like a normal page, a search result page without the search).
- **unsure**: the page content is too thin to judge.

Impact: `serious` for `generic` and `not-matching`.
Fix: the title to use, in the page's language, most specific part first.
