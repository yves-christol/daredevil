---
check: alt-text
version: 1
criteria: WCAG 1.1.1 Non-text Content, level A; RGAA 1.2, 1.3
---
Decide, for each image, whether its text alternative is right for what the image does on this page.
Open the image file given for the item (Read tool) when there is one; otherwise judge from the file name, the alt and the context, at lower confidence.

`alt` is the attribute value: `null` means no alt attribute, `""` means an empty alt (the image is ignored by screen readers).

First decide what the image is:
- **decorative**: adds nothing a user needs (background, ornament, illustration that repeats the adjacent text, icon next to a text that says the same). Needs `alt=""` (or `aria-hidden`).
- **informative**: carries information that is not in the adjacent text (a product, a chart, a person who matters, a logo that identifies the site or a partner, text inside the image).
- **functional**: the only content of a link or a button. The alt must say where the link goes or what the button does, not describe the picture.

Then:
- **pass**: decorative with `alt=""` or hidden; informative or functional with an alt that conveys the information or the function, including all the text visible in the image when that text matters.
- **fail, `decorative-with-alt`**: decorative but has a non-empty alt (file names, "image", "photo", a description nobody needs).
- **fail, `redundant`**: the alt repeats text that is right next to the image; the image should be `alt=""`.
- **fail, `informative-empty`**: informative or functional but `alt=""`, hidden, or no alt at all.
- **fail, `missing-information`**: the alt exists but leaves out what matters (the offer and price written in a banner, the destination of an image link, the data of a chart).
- **fail, `wrong`**: the alt describes something else, or is a file name or placeholder.
- **unsure**: the image could not be seen and the text evidence does not settle it.

Impact: `critical` for `informative-empty` on a functional image (a link or button with no name), `serious` for `informative-empty` and `missing-information` on content, `moderate` for `wrong`, `minor` for `decorative-with-alt` and `redundant`.
Fix: the alt to use, in the page's language, or `alt=""`.
