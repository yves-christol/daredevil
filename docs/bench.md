# Bench: daredevil vs. the manual Orange audits

*Source: `docs/Accessibilite-Suivi-Audits.xlsx` (non-conformity tracking sheet). Note written 2026-12-02.*

[English](#english) · [Français](#français) · [Appendix: per-family table / Annexe : tableau par famille](#appendix--annexe)

---

## English

### The question

The workbook tracks **839 non-conformities** found by manual audits of Orange properties between 2024 Q4 and 2026 Q2 (7 audit campaigns, about 115 pages, 25 services). Would daredevil have detected and reported the same anomalies, and how big would the gap be?

This is an **estimate, not a replay**. The pages have changed since the audits, many findings are on pages in the middle of a journey that no longer exist in the same state, and the sheet records a finding per page, not per element. Every finding was classified, and two probabilities were assigned to each family (see [Method](#method)). The totals are therefore ranges, but the order of magnitude is reliable.

### Short answer

| | Findings daredevil would have reported | Share |
|---|--:|--:|
| **Engine only** (axe-core, scored) | ~75 of 835 | **~9 %** (range 7-12 %) |
| **Engine + agent review** (keyboard probe, alt text, wording, needs-review) | ~155 of 835 | **~18 %** (range 15-24 %) |
| Same thing, if every audited page had been reachable | ~200 of 835 | ~24 % |
| **Gap: findings only a human would have reported** | ~680 of 835 | **~82 %** |

By priority (engine / engine + agent): **P0** 12 % / 32 % (alt text dominates P0, and the agent reviews alt text), **P1** 14 % / 23 %, **P2** 5 % / 10 %, **P3** 8 % / 17 %.

By campaign (engine + agent): orange.fr 2024 Q4 22 %, Assistance 2026 Q1 18 %, Espace client 2025 (3 audits) 13 %, Online shop 2026 13 %. The last two are lower because most of their findings are on checkout steps, forms or logged-in states.

This is in line with what is generally known about automated testing: automated rules catch about a third of WCAG failures **by element count**, but much less **by distinct finding**, because a manual audit lists a judgement-based issue once per page, while one broken header component counts as one row.

### Why the gap: three causes

**1. What the rules and the agent cannot see (~75 % of the gap).** The biggest families in the sheet require judgement or interaction:

- *Text without semantics* (74: `<div>`/`<br>` instead of `<p>`), *missing list semantics* (38), *visual titles not marked up as headings* (35), *button/link inversion* (34). axe only checks markup that exists. It cannot tell that something looks like a list or a heading.
- *Component state not announced* (39: `aria-expanded`, selected tab, etc.), *status messages* (21: `aria-live`), *error identification and suggestions* (27), *focus management in modals* (13): only visible when the user interacts.
- *Non-text contrast* of icons and hover/focus states (23), *focus visible but weak* (23): axe measures only text contrast in the resting state.

**2. What daredevil does not test yet but could (~20 % of the gap, about 130 findings).** These checks can be automated with Playwright:

- *Text at 200 %* (35), *text spacing* (17), *reflow at 320 px* (22): resize, inject CSS, detect overflow or clipping. Together, **9 % of all findings**, and today daredevil reports none of them.
- *Page title not relevant* (38), *new window not announced* (5), *missing `autocomplete`* (10), *focus on hidden or covered elements* (9).

**3. Pages daredevil only partly reaches (35 % of the findings are on them, but alone they cost only ~45 detections, ~7 % of the gap, since most findings there need a human anyway).** Findings were sorted by where they sit:

| Where the finding is | Findings | Reachable by daredevil |
|---|--:|---|
| Public page with its own URL | 440 | yes (crawl, URL list or batch) |
| Logged-in page | 101 | yes, with `login` + `--auth` |
| Journey state: checkout steps, popups, Djingo chatbot, login and captcha steps, cancellation flows, cookie dialog | 291 | only the first screen |
| PDF | 3 | no |

One specific case: daredevil **clicks "reject" on the cookie dialog** and never audits it, while the manual audit lists 12 findings on "Gestion des cookies".

### What daredevil sees that the manual audit did not

The latest daredevil runs on Orange (12 audits, November 2026) give the opposite view:

- **ARIA structure errors in the shared header/footer** (`aria-required-parent`, `aria-required-children`, `listitem`, `presentation-role-conflict`) on 10 of the 12 Orange audits. The 839 manual rows never mention them ("menuitem", "listitem", "role parent": 0 occurrences). The manual audits tested the header once, by hand, as "Elements communs".
- **Accessible name ≠ visible label** (`label-content-name-mismatch`) on almost every site; 10 manual rows.
- **Duplicate / non-unique landmarks** on every site; 1 manual row ("two headers").
- **Coverage**: 25 to 56 pages per site, compared with 1 to 3 pages per service manually, and the same shared defect is grouped into one root cause across pages and sites.
- **Repeatable verification**: `--same-pages` re-runs the same pages and diffs them. The sheet has 147 findings marked "Corrigé - vérifié" and 29 "Corrigé - à revoir": the engine-detectable subset of these re-tests could have been automated.

### How to read this

daredevil does **not** replace a manual audit for compliance work. It is a fast, cheap first pass that is repeatable over time. The two are complementary:

- **Before the audit**: run daredevil to clear the mechanical layer, so that auditor days go to judgement-based findings (tiers C and D below).
- **After the audit**: use it as a regression gate and to verify fixes for tier A findings.
- **Between audits**: run it on many pages, which a manual sample cannot cover.

### Recommendations, in order of value for effort

1. **Viewport and CSS probes** (zoom 200 %, text spacing, 320 px reflow): about 74 findings in scope, probably half detectable. Deterministic, so they can be scored.
2. **Extend the agent's assisted review**: page title relevance, headings vs. visual titles, `<a>` used as a button (`href="#"`, `role=button`), link lists without `<ul>`, `target=_blank` without a warning, identity fields without `autocomplete`.
3. **Audit the consent dialog before rejecting it**, and **scripted journeys** for funnels (see the crawl memory note: never in logged-in areas).
4. With 1 and 2, the estimated ceiling rises to about **25-30 %** of the manual findings (journeys and the consent dialog add a few more points). The rest (state announcements, error handling, focus management, reading order, alt text relevance in context) stays human work.

### Method

- **Input**: 839 rows of the "Suivi Non-conformités" sheet; 4 rows without a usable test were excluded, leaving 835. Each row is one finding (test × page), with a priority from P0 to P3.
- **Classification**: each row was mapped to one of 57 families, using the test question (Orange checklist, close to RGAA/WCAG) and the summary column.
- **Two probabilities per family**: *engine*, the chance that axe-core 4.14.1 with WCAG A/AA and best-practice tags reports it; *engine + agent*, adding the keyboard probe, the image inventory, the needs-review results and the agent's review, as defined in `.claude/agents/daredevil.md` today. Examples: missing `alt` 0.90 / 0.90; decorative image with a non-empty alt 0.05 / 0.45; text contrast 0.65 / 0.75 (misses hover states and text over images); unclear link text 0.03 / 0.50; zoom 200 % 0 / 0.
- **Reachability factor per page**: public 1.0, logged-in 0.9, journey state 0.3, PDF 0.
- **Expected detections** = Σ probability × reachability. The ranges reflect ±30 % on the probabilities.
- **Sanity check**: the families daredevil does report match what it actually found on the same Orange sites in November 2026 (headings, landmarks, contrast, accessible names, alt).
- **Limits**: assumptions, not measurements. A real bench would re-audit a sample of the manual pages with daredevil and match the findings one by one. That is cheap to do for public pages with a batch file.

---

## Français

### La question

Le classeur suit **839 non-conformités** relevées par des audits manuels de sites Orange entre le T4 2024 et le T2 2026 (7 campagnes, environ 115 pages, 25 services). daredevil aurait-il détecté et remonté les mêmes anomalies, et quel aurait été l'écart ?

Il s'agit d'une **estimation, pas d'un rejeu**. Les pages ont changé depuis les audits, beaucoup d'anomalies portent sur des étapes de parcours qui n'existent plus dans le même état, et le tableau compte une anomalie par page, pas par élément. Chaque anomalie a été classée, et deux probabilités ont été attribuées à chaque famille (voir [Méthode](#méthode)). Les totaux sont donc des fourchettes, mais l'ordre de grandeur est fiable.

### Réponse courte

| | Anomalies que daredevil aurait remontées | Part |
|---|--:|--:|
| **Moteur seul** (axe-core, noté) | ~75 sur 835 | **~9 %** (fourchette 7-12 %) |
| **Moteur + revue de l'agent** (sonde clavier, alt, libellés, points à vérifier) | ~155 sur 835 | **~18 %** (fourchette 15-24 %) |
| Idem, si toutes les pages auditées avaient été accessibles | ~200 sur 835 | ~24 % |
| **Écart : anomalies qu'un humain seul aurait remontées** | ~680 sur 835 | **~82 %** |

Par priorité (moteur / moteur + agent) : **P0** 12 % / 32 % (les textes alternatifs dominent les P0, et l'agent revoit les alt), **P1** 14 % / 23 %, **P2** 5 % / 10 %, **P3** 8 % / 17 %.

Par campagne (moteur + agent) : orange.fr T4 2024 22 %, Assistance T1 2026 18 %, Espace client 2025 (3 audits) 13 %, Boutique en ligne 2026 13 %. Les deux dernières sont plus basses parce que la plupart de leurs anomalies portent sur des étapes du tunnel d'achat, des formulaires ou des états connectés.

C'est conforme à ce que l'on sait des tests automatiques : les règles automatiques détectent environ un tiers des défauts WCAG **en nombre d'éléments**, mais beaucoup moins **en anomalies distinctes**, car un audit manuel liste une fois par page une anomalie qui demande du jugement, tandis qu'un composant d'en-tête défectueux compte pour une seule ligne.

### Pourquoi cet écart : trois causes

**1. Ce que ni les règles ni l'agent ne voient (~75 % de l'écart).** Les plus grosses familles du tableau demandent du jugement ou une interaction :

- *Texte sans sémantique* (74 : `<div>`/`<br>` au lieu de `<p>`), *sémantique de liste absente* (38), *titres visuels non balisés* (35), *inversion bouton/lien* (34). axe ne contrôle que le balisage présent. Il ne peut pas savoir qu'un bloc ressemble à une liste ou à un titre.
- *État de composant non restitué* (39 : `aria-expanded`, onglet sélectionné…), *messages de statut* (21 : `aria-live`), *identification des erreurs et suggestions* (27), *gestion du focus dans les modales* (13) : ces anomalies n'apparaissent qu'à l'interaction.
- *Contraste non textuel* des icônes et des états survol/focus (23), *focus visible mais faible* (23) : axe ne mesure que le contraste du texte, au repos.

**2. Ce que daredevil ne teste pas encore mais pourrait tester (~20 % de l'écart, environ 130 anomalies).** Ces contrôles sont automatisables avec Playwright :

- *Texte agrandi à 200 %* (35), *espacement du texte* (17), *reflow à 320 px* (22) : redimensionner, injecter du CSS, détecter les débordements ou les troncatures. Ensemble, **9 % de toutes les anomalies**, et daredevil n'en remonte aucune aujourd'hui.
- *Titre de page non pertinent* (38), *nouvelle fenêtre non signalée* (5), *`autocomplete` absent* (10), *focus sur un élément masqué ou recouvert* (9).

**3. Les pages que daredevil n'atteint qu'en partie (35 % des anomalies s'y trouvent, mais à elles seules elles ne coûtent qu'environ 45 détections, ~7 % de l'écart, car la plupart de ces anomalies demandent de toute façon un humain).** Les anomalies ont été classées selon l'endroit où elles se trouvent :

| Emplacement de l'anomalie | Anomalies | Accessible à daredevil |
|---|--:|---|
| Page publique avec sa propre URL | 440 | oui (crawl, liste d'URL ou batch) |
| Page connectée | 101 | oui, avec `login` + `--auth` |
| État de parcours : étapes du tunnel, popups, chatbot Djingo, étapes d'authentification et captcha, résiliations, bandeau cookies | 291 | seulement le premier écran |
| PDF | 3 | non |

Un cas particulier : daredevil **clique sur « refuser » dans le bandeau cookies** et ne l'audite donc jamais, alors que l'audit manuel liste 12 anomalies sur « Gestion des cookies ».

### Ce que daredevil voit et que l'audit manuel n'a pas vu

Les derniers passages de daredevil sur Orange (12 audits, novembre 2026) donnent la vue inverse :

- **Erreurs de structure ARIA dans l'en-tête et le pied de page communs** (`aria-required-parent`, `aria-required-children`, `listitem`, `presentation-role-conflict`) sur 10 des 12 audits Orange. Les 839 lignes manuelles ne les mentionnent jamais (« menuitem », « listitem », « role parent » : 0 occurrence). Les audits manuels ont testé l'en-tête une fois, à la main, sous « Eléments communs ».
- **Nom accessible ≠ libellé visible** (`label-content-name-mismatch`) sur presque tous les sites ; 10 lignes manuelles.
- **Landmarks dupliqués ou non uniques** sur tous les sites ; 1 ligne manuelle (« deux headers »).
- **Couverture** : 25 à 56 pages par site, contre 1 à 3 pages par service en manuel, et un même défaut partagé est regroupé en une seule cause racine sur toutes les pages et tous les sites.
- **Vérification reproductible** : `--same-pages` repasse sur les mêmes pages et compare. Le tableau compte 147 anomalies « Corrigé - vérifié » et 29 « Corrigé - à revoir » : la part de ces re-tests détectable par le moteur aurait pu être automatisée.

### Comment lire ce résultat

daredevil ne **remplace pas** un audit manuel pour la conformité. C'est un premier passage rapide, peu coûteux et reproductible dans le temps. Les deux sont complémentaires :

- **Avant l'audit** : lancer daredevil pour traiter la couche mécanique, afin que les jours d'auditeur aillent aux anomalies qui demandent du jugement (niveaux C et D ci-dessous).
- **Après l'audit** : l'utiliser comme garde-fou contre les régressions et pour vérifier les corrections des anomalies de niveau A.
- **Entre deux audits** : le lancer sur beaucoup de pages, ce qu'un échantillon manuel ne peut pas couvrir.

### Recommandations, par rapport valeur/effort

1. **Sondes viewport et CSS** (zoom 200 %, espacement du texte, reflow 320 px) : environ 74 anomalies concernées, probablement la moitié détectable. Déterministes, donc intégrables à la note.
2. **Étendre la revue assistée de l'agent** : pertinence du titre de page, titres balisés vs titres visuels, `<a>` utilisé comme bouton (`href="#"`, `role=button`), listes de liens sans `<ul>`, `target=_blank` non signalé, champs d'identité sans `autocomplete`.
3. **Auditer le bandeau cookies avant de le refuser**, et des **parcours scriptés** pour les tunnels (voir la note mémoire sur le crawl : jamais dans les espaces connectés).
4. Avec 1 et 2, le plafond estimé monte à environ **25-30 %** des anomalies manuelles (les parcours scriptés et le bandeau cookies ajoutent quelques points). Le reste (restitution des états, gestion des erreurs, gestion du focus, ordre de lecture, pertinence des alt en contexte) reste un travail humain.

### Méthode

- **Entrée** : 839 lignes de l'onglet « Suivi Non-conformités » ; 4 lignes sans test exploitable ont été exclues, soit 835. Chaque ligne est une anomalie (test × page), avec une priorité de P0 à P3.
- **Classement** : chaque ligne a été rattachée à l'une de 57 familles, d'après la question du test (référentiel Orange, proche du RGAA/WCAG) et la colonne « résumé ».
- **Deux probabilités par famille** : *moteur*, la probabilité qu'axe-core 4.14.1 avec les tags WCAG A/AA et best-practice la remonte ; *moteur + agent*, en ajoutant la sonde clavier, l'inventaire des images, les points à vérifier et la revue de l'agent, telle que définie aujourd'hui dans `.claude/agents/daredevil.md`. Exemples : `alt` absent 0,90 / 0,90 ; image décorative avec alt non vide 0,05 / 0,45 ; contraste du texte 0,65 / 0,75 (ne voit ni les états survol ni le texte sur image) ; lien peu explicite 0,03 / 0,50 ; zoom 200 % 0 / 0.
- **Facteur d'accessibilité par page** : publique 1,0, connectée 0,9, état de parcours 0,3, PDF 0.
- **Détections attendues** = Σ probabilité × accessibilité. Les fourchettes correspondent à ±30 % sur les probabilités.
- **Contrôle de cohérence** : les familles que daredevil remonte correspondent à ce qu'il a réellement trouvé sur les mêmes sites Orange en novembre 2026 (titres, landmarks, contraste, noms accessibles, alt).
- **Limites** : des hypothèses, pas des mesures. Un vrai banc d'essai consisterait à ré-auditer avec daredevil un échantillon des pages manuelles et à rapprocher les anomalies une par une. C'est peu coûteux pour les pages publiques avec un fichier batch.

---

## Appendix / Annexe

Tiers / Niveaux:
**A** = reported by the engine (scored) / remonté par le moteur (noté) ·
**B** = reported through the agent's assisted review / remonté par la revue assistée de l'agent ·
**C** = not covered today, automatable / non couvert aujourd'hui, automatisable ·
**D** = human judgement or interaction / jugement humain ou interaction.

Percentages include page reachability / Les pourcentages tiennent compte de l'accessibilité des pages.

| Tier / Niveau | Findings / Anomalies | Engine / Moteur | + Agent |
|:-:|--:|--:|--:|
| A | 108 | 55 % | 57 % |
| B | 248 | 3 % | 28 % |
| C | 288 | 2 % | 6 % |
| D | 191 | 1 % | 3 % |
| **Total** | **835** | **9 %** | **18 %** |

### Per family / Par famille

| Family | Famille | Tier | n | Engine / Moteur | + Agent |
|---|---|:-:|--:|--:|--:|
| Text without semantics (div/br instead of p) | Texte sans sémantique (div/br au lieu de p) | C | 74 | 0 % | 4 % |
| Component state / SR operability | État de composant / usage lecteur d’écran | D | 39 | 4 % | 7 % |
| Missing list semantics | Sémantique de liste absente | C | 38 | 8 % | 12 % |
| Page title not relevant | Titre de page non pertinent | B | 38 | 0 % | 18 % |
| Link text unclear in context | Libellé de lien peu explicite | B | 37 | 3 % | 44 % |
| Headings: visual titles not marked up | Titres visuels non balisés | C | 35 | 4 % | 11 % |
| Button/link role inversion | Inversion bouton/lien | D | 35 | 0 % | 7 % |
| Text resize 200% (truncation) | Texte agrandi à 200 % (troncature) | C | 35 | 0 % | 0 % |
| Informative alt not relevant | Alt d’image informative non pertinent | B | 28 | 8 % | 44 % |
| Button label unclear | Libellé de bouton peu explicite | B | 27 | 2 % | 23 % |
| Error identification / suggestions | Erreurs : identification / suggestion | D | 27 | 0 % | 0 % |
| Focus indicator weak | Focus peu visible | B | 23 | 4 % | 16 % |
| Not keyboard operable / trap | Non utilisable au clavier / piège | B | 23 | 4 % | 25 % |
| Non-text contrast (icons, states) | Contraste non textuel (icônes, états) | C | 23 | 0 % | 3 % |
| Decorative image with non-empty alt | Image décorative avec alt non vide | B | 22 | 4 % | 38 % |
| Reflow 320px / orientation | Reflow 320 px / orientation | C | 22 | 0 % | 0 % |
| Field grouping (fieldset) | Regroupement de champs (fieldset) | D | 22 | 0 % | 3 % |
| Status messages (aria-live) | Messages de statut (aria-live) | D | 21 | 0 % | 0 % |
| Text contrast | Contraste du texte | A | 20 | 58 % | 66 % |
| Headings: illogical levels | Niveaux de titres illogiques | A | 19 | 52 % | 55 % |
| Text spacing override | Espacement du texte redéfini | C | 17 | 0 % | 0 % |
| Focus order / focus management | Ordre / gestion du focus | D | 13 | 0 % | 3 % |
| Landmarks / page regions | Régions / landmarks | A | 12 | 53 % | 57 % |
| Image without alternative | Image sans alternative | A | 12 | 69 % | 69 % |
| Expected data format not indicated | Format de saisie non indiqué | D | 11 | 0 % | 3 % |
| Video captions / audio description | Vidéo : sous-titres / audiodescription | B | 11 | 0 % | 19 % |
| Field label not relevant | Étiquette de champ non pertinente | B | 10 | 0 % | 16 % |
| Missing autocomplete | autocomplete absent | C | 10 | 6 % | 9 % |
| Label in name | Nom accessible ⊇ libellé visible | A | 10 | 60 % | 60 % |
| Frame title not relevant / title+aria-label | Titre de cadre non pertinent / title + aria-label | B | 9 | 0 % | 14 % |
| Focus on hidden / obscured element | Focus sur élément masqué | C | 9 | 4 % | 13 % |
| Page language | Langue de la page | A | 9 | 18 % | 20 % |
| Required fields not identified | Champs obligatoires non signalés | C | 9 | 3 % | 5 % |
| Language changes not marked | Changements de langue non indiqués | B | 8 | 0 % | 7 % |
| Information by colour only | Information par la couleur seule | C | 7 | 10 % | 14 % |
| Component without accessible name | Composant sans nom accessible | A | 6 | 84 % | 84 % |
| Moving / auto-playing content | Contenu en mouvement / son automatique | D | 5 | 0 % | 0 % |
| New window not announced | Nouvelle fenêtre non signalée | C | 5 | 0 % | 9 % |
| Focus indicator removed | Focus supprimé (outline:none) | B | 5 | 6 % | 46 % |
| Hover/focus content not dismissible | Contenu au survol/focus non fermable | D | 4 | 0 % | 0 % |
| Field without accessible name | Champ sans nom accessible | A | 4 | 40 % | 40 % |
| Decorative SVG not hidden | SVG décoratif non masqué | B | 4 | 0 % | 6 % |
| Page title not updated after submit | Titre de page non mis à jour après soumission | C | 4 | 0 % | 0 % |
| Context change / pointer cancellation | Changement de contexte / annulation du clic | D | 4 | 0 % | 0 % |
| Field without visible label | Champ sans étiquette visible | A | 4 | 30 % | 40 % |
| Frame without title | Cadre sans titre | A | 3 | 92 % | 92 % |
| Skip links / navigation mechanisms | Liens d’évitement / mécanismes de navigation | B | 3 | 10 % | 40 % |
| Color without background-color | color sans background-color | D | 3 | 0 % | 0 % |
| Content without CSS | Contenu sans CSS | D | 3 | 0 % | 0 % |
| PDF documents | Documents PDF | D | 3 | 0 % | 0 % |
| Data tables headers | Tableaux de données (en-têtes) | A | 2 | 30 % | 35 % |
| Target size | Taille des cibles | A | 2 | 60 % | 60 % |
| Positive tabindex | tabindex positif | A | 2 | 28 % | 28 % |
| Headings: empty heading | Titre vide | A | 2 | 95 % | 95 % |
| Other (cryptic content, QR code) | Autres (contenu cryptique, QR code) | D | 1 | 0 % | 5 % |
| Page title missing | Titre de page absent | A | 1 | 30 % | 30 % |
