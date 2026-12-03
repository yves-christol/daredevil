---
check: link-text
version: 2
criteria: WCAG 2.4.4 Link Purpose (In Context), level A; RGAA 6.1
---
Decide, for each link, whether a screen-reader user can tell where the link goes or what it does.

Use only what assistive technology can relate to the link (its "context", as RGAA defines it):
- the link's accessible name (`name`; `visibleText` and `title` for reference),
- the sentence or paragraph, list item, or table cell (with its column header) that contains it (`context`, `contextKind`),
- the nearest preceding heading (`heading`), when it introduces the block the link is in.
Visual layout (a card next to an image, a button below a title) does not count when none of the above carries it.

Facts computed by daredevil (trust them, they cover the whole page):
- `sameNameOtherTargets`: how many other targets on this page have a link with exactly this name.
- `shareLink`: the target is a share endpoint (it shares the current page on a network or by e-mail).

Fixed rules, apply them before anything else:
1. `sameNameOtherTargets` >= 1 and the context (sentence, list item, cell, heading) does not tell the targets apart: **fail, `unclear`**, confidence `high`. When the context does tell them apart: judge normally.
2. `shareLink` true and neither the name nor the context says it shares (e.g. "Partager", "Share", "Envoyer"): **fail, `unclear`**, impact `moderate`, confidence `high` ("Facebook" alone announces the network, not the action).
3. A link named after a network or a brand whose target is that network's or brand's own site ("Facebook" -> facebook.com/orange): **pass**.
4. A link with an empty `name`: **fail, `unclear`**, impact `serious`, confidence `high`.

- **pass**: the purpose is clear from the name alone, or from the name with that context. Navigation links ("Accueil", "Contact", "Mon compte") are clear. Brand or product names are clear when the target matches them.
- **fail, `unclear`**: the purpose cannot be told even with the context. Typical: "En savoir plus", "Découvrir", "Cliquez ici", "Lire la suite", "Voir", "J'en profite", ">" with no context, or repeated on the same page for different targets with no context telling them apart.
- **fail, `mismatch`**: the name says one thing and the target is clearly another (e.g. "Télécharger le PDF" pointing to a page, a name in another language from the page).
- **unsure**: the evidence does not allow a decision (empty context and a name that might be clear on this kind of site).

Impact: `serious` for `unclear` on main content links, `moderate` for repeated navigation or footer links, `moderate` for `mismatch`.
Fix: a better link text in the page's language, or the words of context to add (visually hidden if needed), e.g. "En savoir plus sur la Livebox 7".
