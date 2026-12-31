# Content plan — 110 articles

Research artefact for the article-writing agents. Compiled 2026-12-24.

**Read sections D and F before you write a single word.** Section D is the only
place a number may come from. Section F lists the things nobody has verified yet,
including capabilities of our own tools.

---

## 0. How to use this document

Every row in section A becomes one `.mdx` file in `src/content/blog/`. The
frontmatter schema is enforced by `src/lib/content.ts` and will fail the build if
you get it wrong. The constraints that bite:

| Field | Rule |
| --- | --- |
| `slug` | lower-case words joined by single hyphens; the file **must** be `<slug>.mdx` |
| `description` | 50–200 characters, enforced |
| `category` | one of `Photo guides`, `Video guides`, `File formats`, `Privacy` — this plan uses only the first two, see the note below |
| `tags` | non-empty array, lower-case in frontmatter; a tag with fewer than 3 posts is noindexed (`MIN_INDEXABLE_TAG_POSTS`) |
| `cover` | object with `path`, `alt`, `width`, `height` — all four required |
| `draft`, `featured` | booleans, required |
| `faq` | optional list of `{ q, a }` |
| `howTo` | optional `{ name, steps: [{ name, text }] }` |
| `relatedTools` | paths from `TOOLS` in `src/lib/site.ts` |

From `src/lib/seo-check.ts`, the checker also wants: title ≤ 60 characters, the
body starting at `h2` (the frontmatter title is the only `h1`), **at least three
internal links**, no more than eight external links, and a slug of ≤ 8 words with
≤ 2 stop words.

House style, from the four existing articles: 1,200–2,000 words, second person,
no hype, a named trade-off stated honestly in every piece, `##` headings written
as sentences rather than keyword strings, and the tool link dropped mid-sentence
where the reader actually needs it rather than bolted on at the end.

**A note on `category`.** The brief restricts this plan to `Photo guides` and
`Video guides`, and every row below obeys that. But the schema already has
`File formats` and `Privacy`, and this plan puts 16 format articles and 9 privacy
articles under `Photo guides`. That leaves ~90 posts on one category route — ten
pages of pagination at `POSTS_PER_PAGE = 9`, and two category pages that never
fill up. Recommendation for the site owner, not a change I have made: move
cluster 4 to `File formats` and cluster 7 to `Privacy` before publishing. The
tables mark which rows those are.

Legend for the `cat` column: **P** = `Photo guides`, **V** = `Video guides`.
Legend for `fm`: **F** = needs `faq`, **H** = needs `howTo`, **F+H** = both.

---

## A. Topic map — 110 articles

### Cluster 1 — Hitting an exact file size (10 articles)

Hub: the existing `how-to-compress-a-photo-to-100-kb`.
Every row here: `cat` = **P**.

| # | slug | title | cat | primary query | secondary queries | intent / reader goal | tags | relatedTools | angle — what makes this row different | tier | fm |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `image-file-size-vs-dimensions` | Image File Size vs Dimensions: What Forms Mean | P | image size vs dimensions | what does 200 kb mean photo; file size vs resolution; kb vs pixels | Informational. Reader has been told two different numbers by one form and does not know which is which. | file size, dimensions, pixels, upload forms | `/photo/compress/`, `/photo/resize/` | **PILLAR.** The only article that defines the vocabulary; every other size article links back here instead of re-explaining. Teaches nothing procedural. | 1 | F |
| 2 | `why-is-my-photo-too-big-to-upload` | Why Is My Photo Too Big to Upload? | P | why is my photo too big to upload | photo too large error; upload failed file size; photo won't upload | Transactional-diagnostic. Reader hit an error bar and wants the cause, then the fix. | file size, upload forms, troubleshooting, compression | `/photo/compress/`, `/photo/resize/` | Organised as a decision tree by error message, not as a how-to. Diagnoses first (dimensions? metadata? format?) and only then compresses. | 1 | F+H |
| 3 | `compress-a-photo-without-losing-quality` | How to Compress a Photo Without Losing Quality | P | compress photo without losing quality | lossless image compression; reduce file size keep quality | Informational with transactional tail. Reader has no size target; they want the file smaller and are afraid of damage. | compression, quality, jpeg, lossless | `/photo/compress/`, `/photo/convert/` | Quality-first, not size-first — the inverse of the 100 KB article. Leads with what lossless optimisation can actually save (5–15%) and says plainly that the phrase is mostly a lie. | 1 | F |
| 4 | `reduce-photo-file-size-on-iphone` | How to Reduce Photo File Size on an iPhone | P | reduce photo size on iphone | make iphone photo smaller; iphone photo too big; shrink photo iphone | Transactional. Device-specific; reader is on the phone and the answer involves iOS settings as much as a tool. | iphone, file size, heic, compression | `/photo/compress/`, `/photo/heic-to-jpg/` | The only row where the answer includes changing a camera setting rather than editing a file. Covers the HEIC-vs-JPEG size trap specific to iOS. | 1 | F+H |
| 5 | `reduce-photo-file-size-on-android` | How to Reduce Photo File Size on Android | P | reduce photo size on android | compress photo android; android photo too big | Transactional. Same shape as row 4, different OS, different menus, different defaults. | android, file size, compression, mobile | `/photo/compress/`, `/photo/resize/` | Android-specific: fragmented gallery apps, no single Settings path, so the browser tool is a stronger answer here than on iOS. Says so. | 2 | F+H |
| 6 | `compress-a-png-without-losing-transparency` | How to Compress a PNG Without Losing Transparency | P | compress png | reduce png file size; png too big; shrink png keep transparent | Transactional. Reader tried a JPEG workflow on a PNG and lost the alpha channel. | png, transparency, compression, file size | `/photo/compress/`, `/photo/convert/` | PNG compression is a different mechanism entirely — palette reduction, not quality slider. The answer is often "convert to JPEG unless you need alpha", stated up front. | 2 | F |
| 7 | `compress-a-photo-for-email` | How to Compress a Photo to Email It | P | compress photo for email | email attachment too large photo; send large photos email | Transactional. The constraint is a mail provider's cap, not a form field. | email, file size, compression, attachments | `/photo/compress/`, `/photo/pdf/` | Framed around the total-attachment cap rather than a per-file target, so the real answer is often "resize all ten, not crush one". Different arithmetic from row 2. | 2 | F |
| 8 | `kb-vs-kib-why-forms-reject-your-file` | KB or KiB: Why a 100 KB File Gets Rejected | P | kb vs kib file size | why is my file rejected when it is under the limit; 1 kb 1024 bytes | Informational. A narrow technical puzzle with one correct answer. | file size, kb, upload forms, troubleshooting | `/photo/compress/` | Pure explainer, no tool workflow. The only article on the site that answers "I am under the limit and it still says too large". Short by design — 900 words. | 2 | F |
| 9 | `compress-a-scanned-document` | How to Compress a Scanned Document Under 1 MB | P | compress scanned document | reduce scanned pdf size; scan file too big to upload | Transactional. Content type changes the right answer. | scanning, documents, compression, pdf | `/photo/compress/`, `/photo/pdf/` | Scans are text on white, so greyscale and DPI reduction beat quality reduction — the opposite advice from a photo. Nothing else in the table says that. | 2 | F+H |
| 10 | `fix-a-blurry-photo` | How to Fix a Blurry Photo (and When You Cannot) | P | how to fix a blurry photo | unblur photo free; make photo clearer; sharpen blurry image | Informational. Reader wants a miracle; the honest answer is mostly no. | sharpening, enhance, upscale, troubleshooting | `/photo/enhance/`, `/photo/upscale/` | Leads with the refusal: motion blur and defocus destroy information that cannot be recovered. Then covers what *does* help. Differentiated from every AI-unblur page by being true. | 1 | F |

### Cluster 2 — Indian exam and government application forms (16 articles)

Hub: row 11. Every row here: `cat` = **P**.
**Hard rule for this cluster:** see §D.7. You may not state a KB limit or a pixel
dimension for any Indian exam as fact. Not one of them is verified.

| # | slug | title | cat | primary query | secondary queries | intent / reader goal | tags | relatedTools | angle — what makes this row different | tier | fm |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 11 | `photo-and-signature-size-for-online-forms` | Photo and Signature Size for Online Exam Forms | P | photo and signature size for exam form | exam form photo resizer; application form photo size | Informational-transactional. Reader has a form open and a notice PDF they have not read. | exam forms, file size, signature, upload forms | `/photo/compress/`, `/photo/resize/`, `/photo/crop/` | **PILLAR.** Teaches the method that survives every spec change: find the limit in the notice, hit it exactly, check before submitting. Names no exam-specific number at all. Every exam row links up to it. | 1 | F+H |
| 12 | `ssc-exam-photo-and-signature-upload` | SSC Form Photo and Signature: Getting It Right | P | ssc photo and signature size | ssc cgl photo size; ssc chsl signature upload; ssc photo rejected | Transactional. Reader is mid-application and the upload is failing. | ssc, exam forms, signature, file size | `/photo/compress/`, `/photo/crop/` | The distinctive fact is the **live photo capture** in recent SSC modules — you cannot upload a stored photo at all, only the signature. No other exam row has this. Must be re-verified against the current notice before writing. | 1 | F+H |
| 13 | `upsc-photo-and-signature-upload` | UPSC Photo and Signature Upload, Step by Step | P | upsc photo size | upsc signature size; upsc photo guidelines; upsc photo rejected | Transactional. | upsc, exam forms, signature, file size | `/photo/compress/`, `/photo/resize/` | UPSC's distinctive constraint is the face-coverage fraction and the filename convention, not the KB number. Build the article on framing the shot, which is stable across cycles. | 1 | F+H |
| 14 | `neet-photo-signature-thumb-upload` | NEET Form: Photo, Signature and Thumb Impression | P | neet photo size | neet signature size; neet thumb impression upload; neet postcard photo | Transactional. | neet, exam forms, signature, file size | `/photo/compress/`, `/photo/crop/` | NEET is the only major form wanting **four** different images including a postcard-size photo and a thumb impression. The article is about preparing a set, not one file. | 1 | F+H |
| 15 | `jee-main-photo-and-signature-upload` | JEE Main Photo and Signature Upload Without Errors | P | jee main photo size | jee photo and signature guidelines; jee main photo invalid | Transactional. | jee, exam forms, signature, file size | `/photo/compress/`, `/photo/resize/` | Built around the "photo and signature showing as not valid" failure, which is the actual query behind most JEE photo searches — an aspect-ratio and naming problem, not a size problem. | 1 | F+H |
| 16 | `ibps-photo-signature-thumb-declaration` | IBPS Form: Photo, Signature, Thumb, Declaration | P | ibps photo and signature size | ibps po photo size; ibps clerk signature; handwritten declaration ibps | Transactional. | ibps, exam forms, signature, declaration | `/photo/compress/`, `/photo/crop/` | IBPS asks for a **handwritten declaration image**, which nothing else does, and which is the part people get wrong. Lead with it. | 1 | F+H |
| 17 | `gate-cat-cuet-photo-upload` | GATE, CAT and CUET Photo Upload Requirements | P | gate photo size | cat exam photo size; cuet photo upload; cuet signature size | Transactional. | gate, cat, cuet, exam forms | `/photo/compress/`, `/photo/resize/` | Deliberately one article for three exams because their requirements are near-identical; splitting them would be three thin duplicates. Says so in the intro, which is also why it ranks for all three. | 2 | F |
| 18 | `rrb-railway-exam-photo-upload` | RRB Railway Exam Photo and Signature Upload | P | rrb photo size | railway exam photo size; rrb ntpc photo upload | Transactional. | rrb, exam forms, signature, file size | `/photo/compress/`, `/photo/crop/` | RRB's distinctive rule is the printed-name-and-date band some notices require under the photo. Treat that as the hook. Verify it still applies. | 2 | F+H |
| 19 | `scan-a-signature-for-an-online-form` | How to Scan a Signature for an Online Form | P | how to scan signature for online form | signature scan size; upload signature jpg; signature image for application | Transactional. Different *subject* from every photo row — ink on paper, not a face. | signature, scanning, upload forms, contrast | `/photo/crop/`, `/photo/compress/`, `/photo/enhance/` | Entirely about contrast and crop, not compression — a phone photo of a signature fails because of grey paper and shadow, not file size. No other row covers this. | 1 | F+H |
| 20 | `thumb-impression-for-an-exam-form` | How to Take a Thumb Impression for an Exam Form | P | thumb impression for exam form | left thumb impression size; thumb impression upload neet | Transactional. | thumb impression, exam forms, scanning, upload forms | `/photo/crop/`, `/photo/compress/` | A physical-technique article: ink amount, roll not press, white paper. The image handling is the last 20%. Genuinely nothing else like it in the table. | 2 | H |
| 21 | `handwritten-declaration-for-a-form` | How to Photograph a Handwritten Declaration | P | handwritten declaration photo size | how to write handwritten declaration; declaration image upload | Transactional. | declaration, exam forms, scanning, upload forms | `/photo/crop/`, `/photo/compress/`, `/photo/enhance/` | Covers the text-legibility constraint: a declaration must stay readable at a small file size, which pushes you to greyscale and a tight crop rather than a quality slider. | 2 | H |
| 22 | `your-photo-was-rejected-by-a-form` | Your Photo Was Rejected by a Form: How to Fix It | P | photo rejected by application form | application photo rejected reasons; form says photo invalid | Informational-diagnostic. Reader has already failed once. | upload forms, troubleshooting, exam forms, rejection | `/photo/crop/`, `/photo/compress/`, `/photo/background/` | Ordered by rejection *message*, across all forms, not by exam. The only row in the cluster that someone reaches after a failure rather than before an attempt. | 1 | F |
| 23 | `pan-card-photo-and-signature` | PAN Card Photo and Signature: What to Prepare | P | pan card photo size | pan card signature size; pan card photo specification | Transactional. | pan card, documents, signature, file size | `/photo/resize/`, `/photo/compress/`, `/photo/crop/` | PAN is a *document* application, not an exam: the photo is pasted in physical space on a printed form in some routes and uploaded in others. The article splits on that fork. Specs unverified — see §D.7. | 2 | F |
| 24 | `driving-licence-photo-and-signature-india` | Driving Licence Photo and Signature (Parivahan) | P | driving licence photo size india | parivahan photo upload; dl application photo signature | Transactional. | driving licence, documents, signature, upload forms | `/photo/resize/`, `/photo/compress/` | The Parivahan portal's upload behaviour (and its silent failures) is the subject, not a KB figure. Specs unverified. | 2 | F |
| 25 | `photo-for-a-cv-or-resume` | Should Your CV Have a Photo? And What Size | P | cv photo size | resume photo size; should i put a photo on my cv | Informational. Genuinely split audience: half want the size, half want permission. | cv, resume, headshot, documents | `/photo/crop/`, `/photo/resize/`, `/photo/background/` | Answers the *should* before the *how*, and the answer is regional — expected in much of Europe and India, a liability in the US and UK. No other row is advice-shaped like this. | 2 | F |
| 26 | `exam-form-photo-on-a-phone` | How to Take an Exam Form Photo With a Phone | P | how to take passport size photo at home with phone for exam | exam photo at home; selfie for application form | Transactional. | exam forms, phone photography, lighting, background | `/photo/passport/`, `/photo/background/`, `/photo/crop/` | A photography article, not a file article: wall, window light, arm's length, second person holding the phone. Pairs with rows 12–18 rather than repeating them. | 1 | H |

### Cluster 3 — Passport, visa and ID photos (15 articles)

Hub: the existing `how-to-make-a-passport-photo-at-home`.
Every row here: `cat` = **P**. Numbers come **only** from §D.1–D.6.

| # | slug | title | cat | primary query | secondary queries | intent / reader goal | tags | relatedTools | angle — what makes this row different | tier | fm |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 27 | `us-passport-photo-requirements` | US Passport Photo Requirements, Measured Properly | P | us passport photo size | 2x2 passport photo; us passport photo head size | Transactional. | passport photo, usa, printing, head height | `/photo/passport/`, `/photo/crop/` | The 25–35 mm head range inside a 51 mm square is the tightest geometry constraint of any country here, and the article is about measuring it. Verified numbers only (§D.3). | 1 | F+H |
| 28 | `us-visa-photo-600x600-under-240kb` | US Visa Photo: 600×600 Pixels Under 240 KB | P | us visa photo size | ds-160 photo requirements; dv lottery photo size; green card photo | Transactional. | visa photo, usa, dv lottery, file size | `/photo/passport/`, `/photo/compress/`, `/photo/resize/` | Purely digital — no print at all, and the 240 KB cap on a 600×600 JPEG is a real compression problem, which no other passport row has. This is where the passport cluster meets the compress cluster. | 1 | F+H |
| 29 | `uk-passport-photo-requirements` | UK Passport Photo Rules: 35×45 mm, 29–34 mm Head | P | uk passport photo size | uk passport photo rules; passport photo head size uk | Transactional. | passport photo, uk, printing, head height | `/photo/passport/`, `/photo/crop/` | The UK publishes **two** separate specs — printed and digital — and they do not match. Explaining that split is the article. Verified (§D.1). | 1 | F+H |
| 30 | `uk-digital-passport-photo-rules` | UK Digital Passport Photo: 600×750 and 50 KB Up | P | uk digital passport photo requirements | passport photo online uk; gov uk photo checker | Transactional. | passport photo, uk, digital upload, file size | `/photo/resize/`, `/photo/compress/`, `/photo/passport/` | Different query, different answer, different failure mode from row 29: the online service crops for you, so cropping it yourself is the commonest mistake. Verified (§D.1). | 2 | F |
| 31 | `schengen-visa-photo-requirements` | Schengen Visa Photo: 35×45 mm, and the Catch | P | schengen visa photo size | europe visa photo requirements; eu visa photo 35x45 | Transactional. | visa photo, schengen, europe, head height | `/photo/passport/`, `/photo/crop/` | The honest angle nobody else takes: member states publish *different* face measurements for the same 35×45 mm frame. Shows the two official ones verified (§D.2) and says the 32–36 mm figure every commercial site quotes is not in them. | 1 | F |
| 32 | `canada-passport-photo-requirements` | Canada Passport Photo: 50×70 mm, 31–36 mm Head | P | canada passport photo size | canadian passport photo requirements; passport photo canada online renewal | Transactional. | passport photo, canada, printing, digital upload | `/photo/passport/`, `/photo/crop/` | Canada's 50×70 mm is unlike anything else on this list, and the online-renewal spec is a percentage (45–50% of height) rather than a measurement. Both verified (§D.4). | 1 | F+H |
| 33 | `australia-passport-photo-requirements` | Australian Passport Photo Size and Head Height | P | australian passport photo size | australia passport photo requirements; passport photo 35x45 australia | Transactional. | passport photo, australia, printing, head height | `/photo/passport/`, `/photo/crop/` | Australia publishes a *range* for the frame (35–40 × 45–50 mm) rather than a fixed size — the only country here that does. Also the only passport office that explicitly advises against online photo services, which we should quote and address head-on. | 2 | F |
| 34 | `india-passport-photo-icao-rules` | Indian Passport Photo: ICAO Rules Since Sept 2025 | P | indian passport photo size | passport seva photo requirements; passport photo 630x810 | Transactional. | passport photo, india, icao, digital upload | `/photo/passport/`, `/photo/resize/`, `/photo/background/` | The ICAO-only cutoff and the 630×810 / 80–85% face figures are recent and specific, and most Indian guides still publish the pre-2025 advice. Being right here is the whole differentiator. Verified (§D.5). | 1 | F+H |
| 35 | `china-visa-photo-requirements` | China Visa Photo: 33×48 mm and the Head Rules | P | china visa photo size | chinese visa photo requirements; china visa photo 33x48 | Transactional. | visa photo, china, head height, printing | `/photo/passport/`, `/photo/crop/` | 33×48 mm is the oddest frame on the list and a US 2×2 will not crop down to it — that incompatibility is the hook. Head *width* is specified too, which is rare. Partially verified (§D.6). | 2 | F |
| 36 | `baby-passport-photo` | How to Take a Baby's Passport Photo That Passes | P | baby passport photo | infant passport photo rules; newborn passport photo at home | Transactional. Highest-frustration query in the cluster. | passport photo, baby, background, rejection | `/photo/passport/`, `/photo/background/`, `/photo/crop/` | Technique, not specification: white sheet on the floor, shoot from above, eyes-open rules relaxed by age. The measurement rules barely feature. | 1 | F+H |
| 37 | `passport-photo-with-glasses` | Passport Photos With Glasses: What Is Allowed | P | passport photo with glasses | can you wear glasses in a passport photo; glasses reflection passport photo | Informational. A yes/no question with a country-dependent answer. | passport photo, glasses, rules, rejection | `/photo/passport/` | Pure rules article, no workflow. Several countries now say take them off; India's ICAO guidance says so explicitly. Short and definitive. | 2 | F |
| 38 | `passport-photo-white-background` | How to Get a Plain Passport Photo Background | P | passport photo white background | change passport photo background to white; passport photo background colour | Transactional. | passport photo, background, lighting, rejection | `/photo/background/`, `/photo/remove-background/`, `/photo/passport/` | The only passport row that is really a background-tool article, and the only one that has to warn that some countries want light **grey**, not white — the UK does. Bridges to cluster 6. | 1 | F+H |
| 39 | `print-passport-photos-at-home` | How to Print Passport Photos at Home on 4×6 | P | print passport photos at home | passport photo 4x6 template; how many passport photos on 4x6 | Transactional. | passport photo, printing, collage, dpi | `/photo/collage/`, `/photo/passport/`, `/photo/pdf/` | Pure print-geometry: how many 35×45 mm frames fit a 4×6 and an A4, and why printer scaling silently ruins the size. The arithmetic is shown so the reader can check it. | 1 | F+H |
| 40 | `why-passport-photos-get-rejected` | Why Passport Photos Get Rejected, and the Fixes | P | passport photo rejected | why was my passport photo rejected; passport photo rules common mistakes | Informational-diagnostic. Post-failure. | passport photo, rejection, troubleshooting, background | `/photo/passport/`, `/photo/background/`, `/photo/crop/` | Organised by rejection reason across all countries. The cluster's catch-all, deliberately country-agnostic so it does not compete with rows 27–35. | 1 | F |
| 41 | `head-height-in-a-passport-photo` | Head Height in a Passport Photo: How to Measure | P | passport photo head size | how to measure head height passport photo; chin to crown measurement | Informational. | passport photo, head height, measurement, crop | `/photo/passport/`, `/photo/crop/` | One concept — crown is the top of the skull, not the top of the hair — explained once, properly, with the published ranges side by side. Every country row links here instead of re-explaining. | 2 | F |

### Cluster 4 — Formats and conversion (16 articles)

Hub: row 42. Every row here: `cat` = **P** as specified, but this is the cluster
to move to `File formats` if the owner agrees.

| # | slug | title | cat | primary query | secondary queries | intent / reader goal | tags | relatedTools | angle — what makes this row different | tier | fm |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 42 | `image-file-formats-explained` | Image File Formats Explained: JPG, PNG, WebP | P | image file formats explained | difference between jpg and png and webp; which image format to use | Informational. | file formats, jpg, png, webp | `/photo/convert/`, `/photo/compress/` | **PILLAR.** One table of what each format can and cannot carry (alpha, animation, lossless, metadata) and one rule for choosing. Every conversion row links up. | 1 | F |
| 43 | `iphone-heic-wont-open-on-windows` | iPhone HEIC Photos Won't Open on Windows: Fix It | P | heic won't open on windows | iphone photos not opening on pc; heic file windows 11 | Transactional-diagnostic. Reader has files they cannot see. | heic, windows, iphone, troubleshooting | `/photo/heic-to-jpg/`, `/photo/convert/` | The codec story is the differentiator: the HEIF extension is free, the HEVC one is not, and most guides get which-is-which wrong. Offers conversion as the route that costs nothing. | 1 | F+H |
| 44 | `what-is-a-heic-file` | What Is a HEIC File, and Why Your PC Hates It | P | what is a heic file | heic format explained; heic vs jpg quality | Informational. Reader is curious, not blocked. | heic, file formats, iphone, compression | `/photo/heic-to-jpg/`, `/photo/convert/` | Explains *why* the format exists (roughly half the size of JPEG) and why that upside is what makes it unopenable — the licensing and codec chain. Zero procedure; row 43 owns the procedure. | 2 | F |
| 45 | `heic-to-jpg-in-bulk` | How to Convert a Folder of HEIC Files to JPG | P | convert heic to jpg bulk | batch convert heic; convert all iphone photos to jpg | Transactional. | heic, batch, conversion, jpg | `/photo/heic-to-jpg/`, `/photo/convert/` | Volume changes the answer: the right workflow for 800 holiday photos is not the one for three. **Blocked on §F.1** — confirm the tool handles multiple files before writing. | 2 | H |
| 46 | `stop-your-iphone-shooting-heic` | How to Stop Your iPhone Shooting HEIC Photos | P | stop iphone saving as heic | iphone most compatible setting; change iphone photo format to jpeg | Transactional. | iphone, heic, jpg, settings | `/photo/heic-to-jpg/` | Prevention rather than cure — the answer is two taps in Settings and a file-size trade-off, not a tool. Honest about the cost: JPEGs are roughly twice the size. | 2 | F+H |
| 47 | `png-to-jpg-what-you-lose` | PNG to JPG: What You Lose, and When to Care | P | png to jpg | convert png to jpg; png to jpeg free | Transactional. | png, jpg, conversion, transparency | `/photo/convert/`, `/photo/compress/` | The one thing that matters is what happens to transparency — it becomes black or white, usually at the worst moment. Leads with that, not with "click convert". | 1 | F+H |
| 48 | `jpg-to-png-when-it-helps` | JPG to PNG: When It Helps, When It's Pointless | P | jpg to png | convert jpg to png; jpeg to png free | Transactional, but the honest answer is often "don't". | jpg, png, conversion, quality | `/photo/convert/` | Says the quiet part: converting a JPEG to PNG recovers no quality and usually triples the file size. The two cases where it is right are named. Inverse answer to row 47 — no overlap. | 2 | F |
| 49 | `webp-to-jpg` | How to Convert WebP to JPG (and Why You Must) | P | webp to jpg | convert webp to jpeg; webp won't open | Transactional-diagnostic. Reader downloaded an image that nothing local will accept. | webp, jpg, conversion, troubleshooting | `/photo/convert/` | The query is really "a site gave me a file my software rejects". Frames it as a compatibility problem with downstream apps, not browsers — browsers handle WebP fine, which is the confusing part. | 1 | F+H |
| 50 | `jpg-to-webp` | How to Convert JPG to WebP and Save 25–30% | P | jpg to webp | convert images to webp for website; webp for wordpress | Transactional, different audience — site owners, not frustrated downloaders. | webp, jpg, conversion, web performance | `/photo/convert/`, `/photo/compress/` | Audience is someone optimising a site, so the article talks about fallbacks and `<picture>`, which row 49's reader does not care about at all. | 2 | F |
| 51 | `avif-to-jpg` | How to Convert AVIF to JPG When Nothing Opens It | P | avif to jpg | what is an avif file; convert avif | Transactional-diagnostic. | avif, jpg, conversion, troubleshooting | `/photo/convert/` | Same shape as row 49 but AVIF's support story is a year or two behind WebP's, so the list of software that chokes on it is different and longer. Low volume, tier 3 for that reason. | 3 | F |
| 52 | `what-is-a-webp-file` | What Is a WebP File and Why You Downloaded One | P | what is a webp file | webp format explained; why are images webp now | Informational. | webp, file formats, web performance | `/photo/convert/` | Explainer counterpart to row 49, exactly as row 44 is to row 43. Covers why sites serve it and why your phone saved it that way. | 2 | F |
| 53 | `jpeg-or-png-which-to-use` | JPEG or PNG: How to Choose in Ten Seconds | P | jpeg or png | jpg vs png difference; when to use png | Informational. The most-asked format question there is. | jpg, png, file formats, compression | `/photo/convert/`, `/photo/compress/` | A decision rule, not a comparison table: photographs JPEG, anything with flat colour or text or transparency PNG. One screenshot of what JPEG does to text proves it. | 2 | F |
| 54 | `webp-vs-avif-vs-jpeg` | WebP vs AVIF vs JPEG: Which One to Save In | P | webp vs avif | avif vs webp vs jpeg; best image format for web | Informational, technical audience. | webp, avif, jpg, web performance | `/photo/convert/` | For people choosing a site-wide default, where the answer is "serve both with a fallback" rather than picking one. Different reader from row 53 entirely. | 2 | F |
| 55 | `transparent-png-why-white-box` | Transparent PNGs: Why Yours Has a White Box | P | png transparent background not working | why does my png have a white background; transparent png shows white | Transactional-diagnostic. | png, transparency, troubleshooting, conversion | `/photo/remove-background/`, `/photo/convert/` | Diagnoses four separate causes (saved as JPEG, flattened on export, viewer shows white, the app does not support alpha) that all look identical to the reader. | 2 | F |
| 56 | `photos-to-one-pdf` | How to Turn Photos Into One PDF, in Order | P | jpg to pdf | combine images into pdf; photos to pdf free | Transactional. | pdf, conversion, documents, scanning | `/photo/pdf/`, `/photo/compress/` | Ordering and page size are the hard parts, not the conversion. Covers A4 vs Letter and why the order comes out wrong on phones. | 1 | F+H |
| 57 | `scan-documents-with-a-phone-to-pdf` | Scan Documents With a Phone Camera Into One PDF | P | scan document with phone | phone scanner to pdf; scan and upload document | Transactional, different starting point from row 56 — nothing exists yet. | scanning, pdf, documents, phone photography | `/photo/pdf/`, `/photo/enhance/`, `/photo/crop/` | Starts before the files exist: lighting, flatness, keystone, then contrast, then PDF. Row 56 starts from a folder of images. | 1 | F+H |

### Cluster 5 — Resize, crop and platform dimensions (16 articles)

Hub: row 1. Every row here: `cat` = **P**.

| # | slug | title | cat | primary query | secondary queries | intent / reader goal | tags | relatedTools | angle — what makes this row different | tier | fm |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 58 | `resize-an-image-to-exact-pixels` | How to Resize an Image to Exact Pixel Dimensions | P | resize image to exact pixels | resize image to specific size; change image dimensions free | Transactional. | resize, pixels, dimensions, upload forms | `/photo/resize/`, `/photo/crop/` | The head term for the resize tool. Covers the aspect-ratio collision — you usually cannot hit two exact numbers without cropping — which is the thing that defeats people. | 1 | F+H |
| 59 | `resize-without-losing-quality` | How to Resize a Photo Without Making It Mushy | P | resize image without losing quality | enlarge image without losing quality; resize photo quality | Informational. | resize, quality, upscale, sharpening | `/photo/resize/`, `/photo/upscale/` | Splits on direction: shrinking is nearly free, enlarging is not, and the two have nothing in common. Most pages conflate them. | 1 | F |
| 60 | `crop-a-photo-to-a-square` | How to Crop a Photo to a Perfect Square | P | crop photo to square | make image square; 1:1 crop photo | Transactional. | crop, square, aspect ratio, instagram | `/photo/crop/`, `/photo/resize/` | Deals with the composition problem a square crop creates, not just the mechanics — what to sacrifice when a portrait has to become 1:1. | 2 | H |
| 61 | `crop-to-an-exact-aspect-ratio` | How to Crop to an Exact Aspect Ratio, Reliably | P | crop to aspect ratio | 16:9 crop; 4:5 crop photo; fixed ratio crop | Transactional. | crop, aspect ratio, dimensions, platforms | `/photo/crop/`, `/photo/resize/` | Ratio-first rather than pixel-first, and explains why a ratio crop followed by a resize beats one resize — order matters and nobody says so. | 2 | H |
| 62 | `instagram-image-sizes` | Instagram Image Sizes That Don't Get Cropped | P | instagram image size | instagram post dimensions; instagram carousel size; 1080x1350 | Transactional. | instagram, dimensions, crop, social media | `/photo/resize/`, `/photo/crop/` | The carousel rule — the first slide locks the ratio for every other slide — is the single most useful fact and is buried in every competing page. Lead with it. Figures unverified: see §F.2. | 1 | F+H |
| 63 | `youtube-thumbnail-size` | YouTube Thumbnail Size and What Actually Fits | P | youtube thumbnail size | youtube thumbnail dimensions; thumbnail 1280x720 | Transactional. | youtube, thumbnail, dimensions, file size | `/photo/resize/`, `/photo/add-text/`, `/photo/compress/` | Covers the part that matters more than the dimensions: the thumbnail is displayed at about 210 px wide in a sidebar, so text sized for 1280 px is unreadable. **Verify the file-size cap first — §F.2.** | 1 | F+H |
| 64 | `linkedin-banner-size` | LinkedIn Banner Size and the Safe Area | P | linkedin banner size | linkedin cover photo size; linkedin background image dimensions | Transactional. | linkedin, banner, dimensions, social media | `/photo/resize/`, `/photo/crop/` | The avatar and the name block cover a predictable chunk of the banner, so the usable area is much smaller than the canvas. That map is the article. Figures unverified: §F.2. | 1 | F+H |
| 65 | `linkedin-profile-photo-size` | LinkedIn Profile Photo Size and Circle Crop | P | linkedin profile photo size | linkedin headshot dimensions; linkedin photo circle crop | Transactional. | linkedin, headshot, crop, social media | `/photo/crop/`, `/photo/resize/`, `/photo/background/` | The circular mask is what breaks square headshots — corners get eaten. Different query and different fix from row 64; do not merge them. | 2 | F+H |
| 66 | `whatsapp-dp-size` | WhatsApp DP Size: Why Yours Looks Cropped | P | whatsapp dp size | whatsapp profile photo dimensions; whatsapp dp full size | Transactional. | whatsapp, profile photo, crop, dimensions | `/photo/crop/`, `/photo/resize/` | WhatsApp crops to a circle from a square and re-compresses hard, so a full-body photo becomes a blur of a shoulder. Distinct from row 65 by platform behaviour, not just numbers. | 2 | F |
| 67 | `why-whatsapp-ruins-photo-quality` | Why WhatsApp Ruins Your Photo Quality | P | whatsapp photo quality loss | send photo without losing quality whatsapp; whatsapp compression | Informational-transactional. | whatsapp, compression, quality, file size | `/photo/compress/`, `/photo/convert/` | The workaround — send as a Document — is well known but badly explained, and the HD option still recompresses. Also covers what happens to HEIC. Nothing else in the table is about someone else's compression. | 1 | F+H |
| 68 | `what-300-dpi-actually-means` | What 300 DPI Actually Means (and When It Doesn't) | P | what is 300 dpi | 300 dpi image size; does dpi matter for screens | Informational. | dpi, printing, resolution, dimensions | `/photo/resize/`, `/photo/upscale/` | States the thing that resolves most confusion: DPI is a metadata tag with no effect on screen, and only means anything once you name a physical size. | 2 | F |
| 69 | `print-sizes-in-pixels` | Print Sizes in Pixels: 4×6, A4 and A5 at 300 DPI | P | how many pixels for 4x6 print | a4 size in pixels; print size pixel calculator | Informational-transactional. | printing, dpi, dimensions, resize | `/photo/resize/`, `/photo/collage/`, `/photo/pdf/` | A reference table plus the arithmetic to derive it, so the reader can compute a size that is not in the table. Row 68 explains the concept; this one is the lookup. | 2 | F |
| 70 | `upscale-a-small-photo` | How to Upscale a Small Photo Without the Mush | P | upscale image | enlarge image free; increase image resolution | Transactional. | upscale, resolution, enlarge, quality | `/photo/upscale/`, `/photo/resize/` | Honest about the ceiling: upscaling invents plausible detail, it does not recover real detail, and past about 2× it shows. Names what it is good for (small logos, old scans) and what it is not. | 1 | F+H |
| 71 | `why-your-photo-turns-sideways` | Why Your Photo Turns Sideways After You Upload It | P | photo sideways after upload | image rotated wrong when uploaded; photo upside down upload | Transactional-diagnostic. | rotation, exif, orientation, troubleshooting | `/photo/rotate/`, `/photo/metadata/` | A genuinely interesting technical cause — the EXIF orientation flag that some software honours and some ignores — and the fix is to bake the rotation in, which our rotate tool does. Bridges to the metadata cluster. | 1 | F+H |
| 72 | `make-a-photo-collage` | How to Make a Photo Collage at a Size You Choose | P | make a photo collage free | photo grid maker; combine photos into one image | Transactional. | collage, grid, layout, printing | `/photo/collage/`, `/photo/resize/` | Output-size-first: most collage makers decide the canvas for you, which is useless if you are printing or posting to a fixed slot. | 2 | H |
| 73 | `combine-two-photos-side-by-side` | How to Put Two Photos Side by Side | P | put two photos side by side | combine two images into one; before and after photo | Transactional. | collage, layout, before and after, comparison | `/photo/collage/`, `/photo/crop/` | The before-and-after use case specifically: matching the two crops and scales so the comparison is honest. Row 72 is about many photos; this is about exactly two, which is a different problem. | 3 | H |

### Cluster 6 — Backgrounds (7 articles)

Hub: the existing `how-to-remove-a-background-from-a-photo-free`.
Every row here: `cat` = **P**.

| # | slug | title | cat | primary query | secondary queries | intent / reader goal | tags | relatedTools | angle — what makes this row different | tier | fm |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 74 | `remove-bg-alternatives-after-shutdown` | remove.bg Shut Down: What to Use Instead | P | remove.bg alternative | remove bg shut down; remove.bg replacement free | Navigational-transactional. Reader typed a URL that no longer works. | remove.bg alternative, background removal, comparison | `/photo/remove-background/`, `/photo/background/` | The only row built on a dated, verified event (§D.8). Must be factual and fair about Canva being the official successor, and must not overclaim about our own tool. High intent, short shelf-life — write it early. | 1 | F |
| 75 | `white-background-product-photo` | How to Put a Product on a Pure White Background | P | white background product photo | product photo white background free; remove background product image | Transactional, commercial reader. | product photography, background, ecommerce, white | `/photo/background/`, `/photo/remove-background/` | Pure white means exactly 255,255,255 and "nearly white" fails automated marketplace checks — that precision is the article. **Check §F.3 before naming any marketplace's rule.** | 1 | F+H |
| 76 | `key-out-a-green-screen-photo` | How to Key Out a Green Screen in a Photo | P | green screen photo background remove | chroma key photo; remove green screen from image | Transactional. | green screen, chroma key, background, keying | `/photo/background/`, `/photo/remove-background/` | Colour keying is a different algorithm from matting and is *better* when it applies — sharper edges, no model download. Explains when to choose which, which is why we have two background tools. | 2 | F+H |
| 77 | `make-a-logo-a-transparent-png` | How to Make a Logo Into a Transparent PNG | P | make logo transparent png | remove white background from logo; transparent logo free | Transactional. | logo, transparency, png, background | `/photo/remove-background/`, `/photo/convert/` | Logos are flat-colour art, so the right tool is the colour keyer, not the matting model — the opposite of the advice for photos of people. Also covers edge fringing on dark backgrounds. | 2 | F+H |
| 78 | `make-a-scanned-signature-transparent` | How to Make a Scanned Signature Transparent | P | remove background from signature | transparent signature png; signature for pdf transparent | Transactional. | signature, transparency, png, scanning | `/photo/remove-background/`, `/photo/enhance/`, `/photo/convert/` | Signatures defeat matting models (thin strokes, low contrast) and need threshold-and-key instead. Pairs with row 19 but answers a different question — that one is about size, this is about alpha. | 1 | F+H |
| 79 | `why-background-removal-ruins-hair` | Why Background Removal Ruins Hair, and the Fix | P | background removal hair edges | cut out hair from photo; background remover bad edges | Informational-diagnostic. | background removal, hair, matting, edges | `/photo/remove-background/`, `/photo/background/` | Explains alpha matting and why a hard mask cannot represent a strand of hair. Then the practical fix: shoot against contrast, or key a flat colour instead. Technical depth no competitor offers. | 2 | F |
| 80 | `change-a-background-to-a-flat-colour` | How to Change a Photo Background to a Flat Colour | P | change photo background colour | replace background with white; blue background photo | Transactional. | background, colour, passport photo, replacement | `/photo/background/`, `/photo/remove-background/`, `/photo/passport/` | Replacement rather than removal — the output is a JPEG with a new backdrop, not a transparent PNG. Serves the ID-photo reader who needs white or light blue specifically. | 2 | F+H |

### Cluster 7 — Privacy and redaction (9 articles)

Hub: row 81. Every row here: `cat` = **P** as specified; this is the cluster to
move to `Privacy` if the owner agrees.

| # | slug | title | cat | primary query | secondary queries | intent / reader goal | tags | relatedTools | angle — what makes this row different | tier | fm |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 81 | `what-your-photos-reveal-about-you` | What Your Photos Reveal About You | P | what information is in a photo | exif data explained; what metadata do photos contain | Informational. | exif, metadata, privacy, gps | `/photo/metadata/`, `/photo/blur-face/` | **PILLAR.** Walks one real photo's metadata field by field — camera serial, GPS, timestamp, software — and says what each enables. Sets up every other privacy row. | 1 | F |
| 82 | `remove-gps-location-from-a-photo` | How to Remove GPS Location Data From a Photo | P | remove gps data from photo | strip exif location; remove location from picture | Transactional. | gps, exif, metadata, privacy | `/photo/metadata/`, `/photo/compress/` | The head term for the metadata tool. Covers the copy-vs-original decision that every OS-level method forces on you, and verifying afterwards rather than trusting. | 1 | F+H |
| 83 | `check-if-a-photo-has-your-location` | How to Check Whether a Photo Has Your Location | P | does my photo have location data | check exif data; see photo metadata | Informational-transactional. Checking, not removing. | exif, metadata, gps, privacy | `/photo/metadata/` | Audit before action — a reader who does not yet know whether there is a problem. Different search, different page, feeds row 82 as the next step. | 2 | F+H |
| 84 | `blur-a-face-in-a-photo` | How to Blur a Face in a Photo, Permanently | P | blur a face in a photo | hide face in picture; blur someone out of photo | Transactional. | blur, face, privacy, redaction | `/photo/blur-face/`, `/photo/metadata/` | The word "permanently" is load-bearing: a blur applied in a viewer or a layer is not a blur in the file. Ours is destructive, and that is the selling point. | 1 | F+H |
| 85 | `blur-a-number-plate-before-selling-a-car` | Blur a Number Plate Before You List Your Car | P | blur number plate | hide license plate in photo; blur registration before selling car | Transactional, very specific situation. | number plate, blur, privacy, car listing | `/photo/blur-face/` | A named real-world moment with a counter-point worth including: some marketplaces require a visible plate for verification, so check before you blur. Nobody else mentions that. | 1 | F+H |
| 86 | `pixelation-is-not-redaction` | Pixelation Is Not Redaction: Use a Black Box | P | is pixelation secure | can blurred text be recovered; unredact pixelated image | Informational, mild alarm. | redaction, pixelation, privacy, security | `/photo/blur-face/`, `/photo/annotate/` | A genuine security point: pixelation and blur of *known-format* text (card numbers, postcodes) is reversible, a solid box is not. The most linkable article in the cluster. | 1 | F |
| 87 | `redact-a-screenshot-safely` | How to Redact a Screenshot So It Stays Redacted | P | redact a screenshot | black out information in screenshot; hide sensitive info screenshot | Transactional. | redaction, screenshot, privacy, annotation | `/photo/annotate/`, `/photo/blur-face/`, `/photo/metadata/` | Workflow article to row 86's principle, and adds the step everyone forgets: flatten and re-save, because a drawing layer travels with the file in some formats. | 1 | F+H |
| 88 | `strip-metadata-before-sending-a-document` | Strip Metadata Before You Send a Document Photo | P | remove metadata before sending photo | clean metadata from image; anonymise photo before sharing | Transactional, professional context. | metadata, privacy, documents, exif | `/photo/metadata/`, `/photo/pdf/` | Aimed at someone sending ID or paperwork to a stranger — a landlord, an employer, a marketplace buyer. Different stakes and different threat model from row 82's social-media reader. | 2 | F |
| 89 | `photos-of-children-online` | Photos of Children Online: What to Strip First | P | sharing photos of children online safely | blur child face photo; posting kids photos privacy | Informational. | privacy, children, blur, metadata | `/photo/blur-face/`, `/photo/metadata/` | Advice-shaped, not tool-shaped, and the combination matters here in a way it does not elsewhere: location plus face plus a school uniform is the risk, not any one of them. Must be written carefully and without scaremongering. | 3 | F |

### Cluster 8 — Text, annotation and watermarks (5 articles)

Every row here: `cat` = **P**.

| # | slug | title | cat | primary query | secondary queries | intent / reader goal | tags | relatedTools | angle — what makes this row different | tier | fm |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 90 | `annotate-a-screenshot-with-arrows` | How to Annotate a Screenshot With Arrows and Boxes | P | annotate a screenshot | add arrow to screenshot; markup image free | Transactional. | annotation, screenshot, arrows, markup | `/photo/annotate/`, `/photo/add-text/` | Head term for the annotate tool. Covers the thing that makes annotations unreadable — drawing in a colour that exists in the screenshot. | 1 | F+H |
| 91 | `numbered-steps-on-a-screenshot` | How to Put Numbered Steps on a Screenshot | P | numbered steps on screenshot | number callouts image; step by step screenshot documentation | Transactional, documentation author. | annotation, documentation, screenshot, callouts | `/photo/annotate/` | Written for someone producing a help article or SOP: consistency across a set of images, numbering that survives a re-crop. Different reader and different output from row 90. | 2 | H |
| 92 | `add-text-to-a-photo` | How to Add Text to a Photo That Stays Readable | P | add text to a photo | write on a picture; text on image free | Transactional. | add text, typography, legibility, overlay | `/photo/add-text/`, `/photo/filters/` | Legibility over a busy photograph is the actual problem — outline, shadow, scrim — and it is a typography article disguised as a tool guide. | 1 | F+H |
| 93 | `watermark-your-photos` | How to Watermark Photos Without Ruining Them | P | add watermark to photo | watermark images free; photographer watermark | Transactional. | watermark, branding, photography, copyright | `/photo/watermark/`, `/photo/add-text/` | Honest about effectiveness: a corner watermark is trivially cropped and a centre watermark ruins the image, so it is a deterrent, not protection. Says what it is actually for. | 1 | F |
| 94 | `make-a-meme-caption` | How to Add Meme Text to an Image | P | add meme text to image | impact font meme maker; caption a picture | Transactional, casual reader. | meme, add text, caption, typography | `/photo/add-text/` | Specific conventions (top/bottom Impact with a black outline, or the white box above) that row 92 deliberately does not cover because they would be bad advice there. | 3 | H |

### Cluster 9 — Colour, light and finishing (4 articles)

Every row here: `cat` = **P**.

| # | slug | title | cat | primary query | secondary queries | intent / reader goal | tags | relatedTools | angle — what makes this row different | tier | fm |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 95 | `fix-a-dark-photo` | How to Fix a Photo That Came Out Too Dark | P | fix a dark photo | brighten photo free; underexposed photo fix | Transactional. | exposure, brightness, enhance, noise | `/photo/enhance/`, `/photo/filters/` | Brightening reveals noise that was always there — the trade-off nobody mentions. Covers when to stop. | 2 | F+H |
| 96 | `fix-a-colour-cast` | How to Fix a Photo With the Wrong Colour Cast | P | fix colour cast photo | photo looks orange indoors; white balance correction free | Transactional-diagnostic. | white balance, colour cast, enhance, lighting | `/photo/enhance/` | Diagnosis by light source — tungsten orange, fluorescent green, shade blue — which tells you which direction to correct in. Row 95 is about brightness, this is about hue; no overlap. | 2 | F+H |
| 97 | `extract-a-colour-palette-from-a-photo` | How to Pull a Colour Palette Out of a Photo | P | get colour palette from image | extract colours from photo; hex codes from image | Transactional, design reader. | palette, colour, hex, design | `/photo/palette/`, `/photo/filters/` | Dominant-colour extraction is not the same as a usable palette — the output needs pruning for contrast. Covers that step, which the tool cannot do for you. | 2 | F |
| 98 | `apply-a-film-look-to-a-photo` | How to Apply a Film Look Without Overdoing It | P | film filter for photos | film look preset free; vintage photo filter | Transactional. | filters, lut, film, grade | `/photo/filters/`, `/photo/enhance/` | Restraint as the subject: a LUT at 100% is almost always wrong, and the dial-back is the skill. Gives starting percentages. | 3 | F |

### Cluster 10 — Video (11 articles)

Hub: the existing `best-free-video-editor-no-watermark`.
Every row here: `cat` = **V**.
**Every row in this cluster is blocked on §F.4** — confirm `/video/edit/`
actually does the thing before writing the article that promises it.

| # | slug | title | cat | primary query | secondary queries | intent / reader goal | tags | relatedTools | angle — what makes this row different | tier | fm |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 99 | `trim-a-video-online` | How to Trim a Video in Your Browser, No Upload | V | trim video online free | cut video online; shorten a video free | Transactional. | video editing, trim, browser, privacy | `/video/edit/` | Head term for the video tool. The differentiator is that the file never leaves the machine, which for video — where uploads are slow and large — is a practical speed argument, not only a privacy one. | 1 | F+H |
| 100 | `compress-a-video-for-whatsapp` | How to Compress a Video for WhatsApp or Email | V | compress video for whatsapp | reduce video file size; video too large to send | Transactional. | video, compression, file size, whatsapp | `/video/edit/`, `/photo/compress/` | Bitrate and resolution, not a quality slider — the video equivalent of cluster 1, and the arithmetic (size ≈ bitrate × duration) is simple enough to show. | 1 | F+H |
| 101 | `convert-mov-to-mp4` | How to Convert MOV to MP4 Without Uploading It | V | mov to mp4 | convert iphone video to mp4; mov won't play on windows | Transactional-diagnostic. | video, conversion, mov, mp4 | `/video/edit/` | The video twin of the HEIC problem: an Apple container that Windows software rejects. Often a remux rather than a re-encode, which is fast and lossless — a real technical distinction worth making. | 1 | F+H |
| 102 | `add-subtitles-to-a-video` | How to Add Subtitles to a Video for Free | V | add subtitles to video free | burn in captions; srt to video | Transactional. | video, subtitles, captions, srt | `/video/edit/` | Burned-in versus sidecar `.srt` is the fork, and which one you need depends entirely on where the video is going. Nobody explains the fork before making you choose. | 1 | F+H |
| 103 | `crop-a-video-for-reels-or-tiktok` | How to Crop a Video to 9:16 for Reels or TikTok | V | crop video to 9:16 | vertical video crop; resize video for tiktok | Transactional. | video, crop, vertical, social media | `/video/edit/` | Where to crop is the hard part when the subject moves. Covers choosing a crop window that works for the whole clip. | 1 | H |
| 104 | `horizontal-video-to-vertical` | Turn a Horizontal Video Vertical Without Bars | V | horizontal video to vertical | remove black bars from video; landscape to portrait video | Transactional. | video, vertical, crop, blur background | `/video/edit/` | Three strategies — crop, blurred-fill, letterbox — with honest trade-offs. Row 103 assumes you accept the crop; this one is for people who cannot. | 2 | F |
| 105 | `remove-audio-from-a-video` | How to Remove or Mute the Audio in a Video | V | remove audio from video | mute a video; silence video online | Transactional. | video, audio, mute, export | `/video/edit/` | Stripping the track beats muting it: smaller file, and no risk that a platform's copyright scanner still hears it. That second point is the whole reason people search this. | 2 | H |
| 106 | `join-two-video-clips` | How to Join Two Video Clips Without Re-encoding | V | join two videos | merge video clips online; combine videos free | Transactional. | video, merge, concatenate, export | `/video/edit/` | Concatenation is lossless when the clips share a codec and resolution, and a re-encode when they do not. Explaining that saves people a quality generation. | 2 | F+H |
| 107 | `save-a-frame-from-a-video` | How to Save a Single Frame From a Video | V | extract frame from video | screenshot from video; save video frame as image | Transactional. | video, frame, screenshot, export | `/video/edit/`, `/photo/enhance/` | A frame grab is softer than a photo because of interframe compression and motion blur; says so and suggests what helps. Bridges the video cluster to the photo tools. | 2 | H |
| 108 | `why-browser-video-editing-is-slow` | Why Browser Video Editing Is Slow, and When It Isn't | V | why is online video editor slow | browser video editing performance; webassembly video editing | Informational, technical. | video, performance, webassembly, browser | `/video/edit/` | Honest engineering piece about our own constraints: WebAssembly decode, memory ceilings, where the line sits between fine and painful. Builds trust and manages expectations before someone drops a 4K hour-long file in. | 2 | F |
| 109 | `video-formats-explained` | Video Formats Explained: MP4, MOV, WebM, Codecs | V | mp4 vs mov | what video format should i use; h264 vs h265 | Informational. | video, file formats, codecs, mp4 | `/video/edit/`, `/photo/convert/` | Separates container from codec, which is the confusion underneath nearly every video format question. The video counterpart to row 42. | 2 | F |

### Cluster 11 — Trust, privacy of tools, and comparisons (5 articles)

Hub: row 110. Every row here: `cat` = **P**.

| # | slug | title | cat | primary query | secondary queries | intent / reader goal | tags | relatedTools | angle — what makes this row different | tier | fm |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 110 | `do-online-photo-tools-upload-your-files` | Do Online Photo Tools Upload Your Files? | P | are online photo editors safe | do image compressors upload my photos; is it safe to upload photos online | Informational. | privacy, uploads, browser tools, security | `/photo/compress/`, `/photo/metadata/` | **PILLAR.** The category question, answered with a method rather than a claim: most do, here is how to tell, here is what "we delete after 48 hours" actually means. Our strongest differentiator argued honestly. | 1 | F |
| 111 | `check-in-devtools-whether-a-site-uploads` | How to Check in DevTools Whether a Site Uploads | P | how to tell if a website uploads my file | check network requests browser; devtools network tab image upload | Informational, technical-curious. | devtools, network, privacy, verification | `/photo/compress/`, `/photo/metadata/` | A procedure anyone can run against *us* and get the right answer. Row 110 states the problem; this one hands over the test. Invites verification rather than asking for trust. | 1 | H |
| 112 | `free-photoshop-alternatives-in-the-browser` | Free Photoshop Alternatives in Your Browser | P | free photoshop alternative online | photoshop alternative no download; free online photo editor | Informational-commercial. | comparison, photoshop alternative, browser tools | `/photo/edit/`, `/photo/filters/` | Must be genuinely fair — Photopea is a better Photoshop replacement than we are and the article should say so, then explain what we are for instead. Facts verified in §D.9. | 2 | F |
| 113 | `why-free-editors-add-watermarks` | Why Free Editors Add a Watermark at Export | P | why do free video editors add watermarks | remove watermark from free editor; free editor no watermark | Informational. | watermark, free tools, business model, export | `/video/edit/`, `/photo/watermark/` | Explains the business model honestly — the watermark is the paywall — and then explains ours, which has no paywall and therefore different limits. Pairs with the existing video article without repeating it. | 2 | F |
| 114 | `edit-photos-offline-in-a-browser` | How to Edit Photos Offline, in a Browser Tab | P | edit photos offline | photo editor that works without internet; offline image editor | Transactional, unusual need. | offline, browser tools, privacy, pwa | `/photo/edit/`, `/photo/compress/` | A capability almost nothing else in the category has, for a reader who has a real reason — a flight, a locked-down network, a field site. Explains the mechanism so the claim is checkable. | 2 | F+H |

**Total: 114 rows.** See section B for the four I am cutting, which brings the
publishable count to **110**.

---

## B. Cannibalisation audit

The test applied to every pair in a cluster: *would Google show these two pages
for the same query, and if a reader landed on the wrong one, would they get the
answer anyway?* If yes to both, one of them is dead weight.

### B.1 Rows I cut, and why

These were in my working list and are **not** in section A. I am recording them
so nobody adds them back later.

| Cut topic | Why |
| --- | --- |
| `compress-a-photo-to-20-kb`, `-to-50-kb`, `-to-200-kb`, `-to-500-kb`, `-to-1-mb` | The existing `how-to-compress-a-photo-to-100-kb` already targets 100 KB, 20 KB and 1 MB in its title and body. Five more pages differing only in a number is the textbook thin-duplicate pattern, and the answer is identical in every one. The *tool* should rank for the long tail of specific numbers, not five articles. **Five topics cut.** |
| `ssc-cgl-photo-size`, `ssc-chsl-photo-size`, `ssc-gd-photo-size` split | Same notice family, same upload module, same answer. Merged into row 12. |
| `ibps-po-photo-size` / `ibps-clerk-photo-size` split | Identical requirements across the two. Merged into row 16. |
| `state-psc-photo-upload` | No single specification exists across 28 state commissions, so the article could only restate row 11's method with a different title. Pure cannibalisation of the pillar. |
| `government-job-portal-photo-upload` | Same problem. It *is* row 11. |
| `aadhaar-photo-update` | Cut on honesty grounds, not SEO. An Aadhaar photo update is done in person at an enrolment centre with their camera; there is no photo for the user to prepare. The article would have nothing true to say and no tool to recommend. |
| `pdf-to-jpg` | **We do not have this tool.** `/photo/pdf/` converts photos *to* PDF, not the reverse. Writing it would send high-intent traffic to a page that cannot help. |
| `x-twitter-header-size` | Could not verify current dimensions from any official source, and the row would have been three paragraphs of unverified numbers. |
| `japan-visa-photo-requirements` | Could not verify any specification. Searches returned nothing official. Holding until someone can source it. |
| `id-card-and-work-badge-photo` | No published specification anywhere — every employer differs. Would be generic filler overlapping rows 36–41. |
| `profile-picture-that-works-everywhere` | Overlaps rows 62, 64, 65 and 66 on every query any of them targets, and its answer is just "1:1, 400 px, centre the face", which belongs as a paragraph in row 65. |
| `enlarge-a-photo-for-printing` | Rows 69 and 70 between them cover print dimensions and upscaling. A third page on the same two ideas competes with both. |
| `straighten-a-crooked-photo` | Thin on its own. Folded into row 71 as a section. |
| `remove-your-own-watermark` | Overlaps row 93, and the query is dominated by people wanting to strip *other people's* watermarks. Not a fight worth picking. |
| `brand-colours-from-a-reference-image` | Row 97 answers it. |
| `video-file-size-explained` | Row 100 answers it, in the context where someone actually needs it. |
| `no-signup-photo-editing` | Overlaps rows 110 and 113 completely; it is a feature claim, not a search intent. |
| `heic-to-png` | Real query but tiny, and row 43 plus row 47 cover both halves of the answer. |

**Four further cuts, made from section A itself,** to bring 114 down to a count
I will actually defend. Writers: do not write these four. They are numbered in
section A because removing rows would renumber everything, which is worse.

- **Row 51 `avif-to-jpg`** — row 49 (`webp-to-jpg`) is the same article with a
  different three-letter string, and AVIF's volume is a fraction of WebP's.
  Fold a short AVIF section into row 49 instead.
- **Row 73 `combine-two-photos-side-by-side`** — row 72 covers it. The
  before-and-after angle is a section, not a page.
- **Row 89 `photos-of-children-online`** — the only row in the plan whose
  primary query I could not pin down, and the risk of it reading as
  engagement-bait on a sensitive subject outweighs the traffic. Revisit later
  with a clearer query.
- **Row 94 `make-a-meme-caption`** — the meme-generator SERP is owned by
  dedicated meme sites with template libraries we do not have. We would rank
  nowhere and the page would sit thin.

**Final count: 110 articles.**

### B.2 Cluster-by-cluster: why the survivors do not compete

**Cluster 1 (file size, 10 rows).** Separated by *what the reader already
knows*. Row 1 knows nothing (vocabulary). Row 2 has an error message
(diagnosis). Row 3 has no number (quality-led). Rows 4 and 5 are on a phone and
need OS menus. Rows 6, 7, 9 differ by file type and destination, and crucially
the *correct answer differs*: palette reduction for PNG, total-attachment
arithmetic for email, greyscale and DPI for scans. Row 8 is a single technical
puzzle. Row 10 is about perceived sharpness, not bytes. The one risk pair is
3 and 10 — mitigate by keeping row 3 strictly about file size and row 10
strictly about focus; neither may discuss the other's topic beyond one
cross-link.

**Cluster 2 (Indian forms, 16 rows).** The exam rows (12–18) are the highest
cannibalisation risk in the entire plan, because if the specs turn out
identical the pages differ only in a noun. They survive only because each is
pinned to a workflow quirk that is genuinely that exam's: SSC's live capture,
NEET's four-image set, IBPS's handwritten declaration, JEE's validity-check
failure, UPSC's face-coverage framing, RRB's name band. **If a writer finds
their assigned exam has no distinct quirk, stop and report it rather than
padding the article out.** Rows 19–21 are separated by subject matter
(signature, thumb, declaration) and have no overlap with each other or with the
exam rows, which link *down* to them rather than duplicating them. Row 22 is
post-failure and country-agnostic. Rows 23–25 are documents, not exams. Row 26
is a photography article.

**Cluster 3 (passport/visa, 15 rows).** Country rows are separated by published
numbers that genuinely differ — 51×51 mm, 35×45 mm, 50×70 mm, 33×48 mm, head
ranges of 25–35, 29–34, 31–36, 28–33 mm. A reader on the wrong page gets the
wrong answer, which is the cleanest possible proof of distinct intent. Rows 29
and 30 are the one pair that needs care: the UK genuinely publishes two
different specifications for print and digital, and the articles must each
state which they cover in the first sentence. Rows 36–41 are cross-country
problem articles and must not restate any country's numbers — they link to the
country rows for those.

**Cluster 4 (formats, 16 rows).** Each conversion pair is a distinct query
string with a distinct gotcha: PNG→JPG loses alpha, JPG→PNG gains nothing,
WebP→JPG is a downstream-software problem, JPG→WebP is a web-performance
choice. The explainer rows (44, 52) sit at informational intent against the
transactional rows (43, 49) — different SERP shape, different page. Rows 53 and
54 are the risk pair: both compare formats. They are separated by audience —
53 is someone saving a file right now, 54 is someone choosing a site-wide
default — and each must stay out of the other's territory. Rows 56 and 57
differ by starting state: a folder of images versus a piece of paper.

**Cluster 5 (dimensions, 16 rows).** Platform rows (62–67) are separated by
platform, which is the query. Rows 64 and 65 are the pair to watch — LinkedIn
banner versus LinkedIn profile photo — but they are different objects with
different crops and different queries. Rows 68 and 69 are concept versus
lookup table. Rows 58, 59, 60, 61 are separated by what is being specified:
exact pixels, quality concern, square, arbitrary ratio. Row 71 is a bug report,
not a dimension question.

**Cluster 6 (backgrounds, 7 rows).** Split primarily by *which of our two
background tools is correct*, which is a real technical distinction: matting
for people and hair (rows 79, and the existing pillar), colour keying for flat
backdrops, logos and signatures (rows 76, 77, 78). Row 74 is navigational and
time-sensitive. Row 75 is commercial and about an exact RGB value. Row 80 is
replacement rather than removal.

**Cluster 7 (privacy, 9 rows → 8 after cutting row 89).** Separated by
object and action: metadata you cannot see (81, 82, 83, 88) versus pixels you
can (84, 85, 86, 87). Within metadata: concept, removal, inspection, and a
professional context. Within pixels: faces, plates, the security principle, and
the screenshot workflow. Rows 86 and 87 are the risk pair; 86 is "why" and must
contain no procedure, 87 is "how" and must not re-argue the why beyond a
sentence and a link.

**Cluster 8 (annotation, 5 rows → 4 after cutting row 94).** Rows 90 and 91
differ by output: one image versus a consistent set for documentation. Rows 92
and 93 differ by purpose: communication versus ownership.

**Cluster 9 (colour, 4 rows).** Brightness, hue, extraction, stylisation. No
two share a query.

**Cluster 10 (video, 11 rows).** One tool, eleven articles, which looks
dangerous but each maps to a distinct verb a reader types: trim, compress,
convert, subtitle, crop, reframe, mute, join, frame-grab. Rows 103 and 104 are
the risk pair — both are about getting to vertical — and are separated by
whether the reader will accept losing the sides. Rows 108 and 109 are
informational and sit behind the transactional ones.

**Cluster 11 (trust, 5 rows).** Row 110 is the claim, row 111 is the test,
row 112 is the competitive landscape, row 113 is the business model, row 114 is
a capability. Row 110 and row 111 are the risk pair and are deliberately split
so that 111 can be a pure procedure with a `howTo` block.

### B.3 Standing rules to keep it from degrading

1. One article per row. If a writer wants to split a row in two, that is a
   proposal to the plan, not a decision to make while writing.
2. No article may be the best answer to another article's primary query. If
   while drafting you find yourself answering a neighbour's query properly,
   stop and link instead.
3. Any row whose unique angle evaporates during research gets reported and
   dropped, not padded. A 70-article site that ranks beats a 110-article site
   that does not.
4. Tier 3 rows are conditional. Write tiers 1 and 2, wait for Search Console
   to show which clusters are indexing cleanly, and only then decide whether
   tier 3 adds anything.

---

## C. Internal-linking plan

### C.1 The eight pillars

| Pillar | Row | Cluster it hubs | Feeds tool |
| --- | --- | --- | --- |
| `how-to-compress-a-photo-to-100-kb` *(exists)* | — | 1 — file size | `/photo/compress/` |
| `photo-and-signature-size-for-online-forms` | 11 | 2 — Indian forms | `/photo/compress/`, `/photo/resize/` |
| `how-to-make-a-passport-photo-at-home` *(exists)* | — | 3 — passport/visa | `/photo/passport/` |
| `image-file-formats-explained` | 42 | 4 — formats | `/photo/convert/` |
| `image-file-size-vs-dimensions` | 1 | 5 — dimensions | `/photo/resize/` |
| `how-to-remove-a-background-from-a-photo-free` *(exists)* | — | 6 — backgrounds | `/photo/remove-background/` |
| `what-your-photos-reveal-about-you` | 81 | 7 — privacy | `/photo/metadata/` |
| `best-free-video-editor-no-watermark` *(exists)* | — | 10 — video | `/video/edit/` |

Cluster 8, 9 and 11 have no pillar of their own: 8 and 9 hang off the
`/photo/edit/` tool page, and cluster 11 is hubbed by row 110, which functions
as a ninth pillar for trust but does not feed a single tool — it feeds all of
them. Treat row 110 as a pillar for linking purposes.

### C.2 The link shape

**Hub and spoke, not a mesh.** Every spoke links up to its pillar once, in
context, in the first third of the article. Every pillar links down to each of
its spokes, from a section where that spoke is the obvious next step. Spokes
link sideways only where a reader genuinely moves between them.

Concretely, per article:

- **1 up-link** to the cluster pillar. Mandatory.
- **1–3 sideways links** to siblings, only where the next question is real.
- **1–2 tool links** via `relatedTools` plus at least one inline link in prose
  where the tool is the answer to the sentence.
- **0–2 cross-cluster links** where a cluster boundary is genuinely crossed.

That lands every article at 3–6 internal links, which clears the
`seo-check.ts` threshold of three with margin.

### C.3 The sideways links that are actually worth making

Within cluster 1: 2 → 1 (vocabulary), 2 → 6 (if it is a PNG), 2 → 71 (if the
form complains about orientation), 3 ↔ 10 (quality versus sharpness, one link
each way), 4 ↔ 46 (iPhone size and iPhone format are the same conversation).

Within cluster 2: every exam row (12–18) → 11 up, → 19 (signature), → 22
(rejection), → 26 (taking the photo). Rows 19, 20, 21 link to each other as a
set, because a reader preparing one usually needs all three. No exam row links
to another exam row — that is the cannibalisation vector.

Within cluster 3: every country row (27–35) → the existing passport pillar up,
→ 41 (head height), → 40 (rejection), → 39 (printing). Rows 36, 37, 38 link to
the country rows as "check your country's numbers". Row 38 → cluster 6 (rows 74,
80) because the background work happens there.

Within cluster 4: every conversion row → 42 up. 43 ↔ 44, 49 ↔ 52, 47 ↔ 48 as
transactional/informational pairs. 55 → 47 and → the background pillar. 56 ↔ 57.

Within cluster 5: every row → 1 up. 62, 64, 65, 66 → 61 (ratio crop) and → 58
(exact pixels) as the mechanics. 68 ↔ 69. 70 → 59. 71 → 82 (both are EXIF).

Within cluster 6: every row → the background pillar up. 76 ↔ 77 ↔ 78 as the
colour-keying set. 79 → 76 as the "try keying instead" escape. 75 → 80.

Within cluster 7: every row → 81 up. 82 ↔ 83. 86 → 87 (principle to practice),
87 → 86 back. 84 ↔ 85. 88 → 82.

Within cluster 10: every row → the video pillar up. 99 → 100 and → 106. 103 ↔
104. 101 → 109. 108 is linked *from* 99, 100 and 101 as the expectations-setter.

Within cluster 11: 110 → 111 → 110. 112 and 113 → 110 up. 114 → 110.

### C.4 Cross-cluster bridges (the only ones permitted)

These eight are deliberate and should be the only links that cross a cluster
boundary, so the graph stays legible:

1. Row 28 (US visa 600×600 under 240 KB) → cluster 1 pillar. The passport
   cluster's one genuine compression problem.
2. Row 38 (passport background) → cluster 6. Passport meets background.
3. Row 19 (scan a signature) → row 78 (transparent signature). Forms meets
   background.
4. Row 71 (sideways photos) → row 82 (remove GPS). Dimensions meets privacy,
   via EXIF.
5. Row 67 (WhatsApp quality) → cluster 1 pillar. Platform meets compression.
6. Row 100 (compress video) → cluster 1 pillar. Video meets compression.
7. Row 107 (save a frame) → row 70 (upscale). Video meets photo tools.
8. Row 110 (do tools upload?) → cluster 7 pillar. Trust meets privacy.

### C.5 Tool-page feeds

Each cluster drives traffic to a primary tool. The `relatedTools` field already
builds this automatically from `src/lib/site.ts`, but writers should also place
one inline link to the primary tool in prose, in the sentence where it is the
answer — the existing compress article does this well and is the model.

| Tool | Fed primarily by | Article count |
| --- | --- | --- |
| `/photo/compress/` | clusters 1, 2 | ~22 |
| `/photo/passport/` | cluster 3 | 15 |
| `/photo/convert/`, `/photo/heic-to-jpg/` | cluster 4 | 15 |
| `/photo/resize/`, `/photo/crop/` | cluster 5 | 16 |
| `/photo/remove-background/`, `/photo/background/` | cluster 6 | 7 |
| `/photo/metadata/`, `/photo/blur-face/` | cluster 7 | 8 |
| `/photo/annotate/`, `/photo/add-text/`, `/photo/watermark/` | cluster 8 | 4 |
| `/photo/enhance/`, `/photo/filters/`, `/photo/palette/` | cluster 9 | 4 |
| `/video/edit/` | cluster 10 | 11 |
| `/photo/edit/`, site-wide | cluster 11 | 5 |

Three tools are under-served by this plan and should be watched:
`/photo/rotate/` (row 71 only), `/photo/collage/` (rows 39, 72) and
`/photo/pdf/` (rows 9, 56, 57, 88). That is acceptable — those tools have
genuinely less search demand behind them — but do not invent articles to even
the numbers out.

---

## D. Verified-facts appendix

**Rule for writers: a number may appear in an article only if it appears in this
appendix, or in a source you have fetched yourself and added here.** Everything
below was checked on **2026-12-24**. Where a government site refused an
automated fetch (HTTP 403), that is recorded, and the figure is marked
*quoted via search index* — treat those as strong but re-check the live page
before publishing the article that uses them.

### D.1 United Kingdom — passport photo

**Printed photos.** Source: GOV.UK, *Passport photos: guidance for
photographers* — https://www.gov.uk/government/publications/passport-photos-guide-for-photographers/guidance-for-photographers
(fetched directly, 2026-12-24).

- Printed size: "measure 45mm by 35mm"
- Head height: the face must be "between 29mm and 34mm from the bottom of the
  chin to the crown" — and the page defines the crown as the top of the head,
  **not** the top of the hair
- Background: "plain, uniform, light grey or cream background", with "5% to 10%
  grey" recommended
- Lighting: "uniform lighting", no shadows on background, face or head, no flash
  reflection
- Two identical photos required; "high quality, medium / low gloss or matt
  photographic paper"; home-printed photos "not usually clear enough"
- Digital enhancement is "not acceptable"
- The page specifies **no** digital resolution or file size

**Digital photos.** Source: GOV.UK, *Get a passport photo: digital photo rules*
— https://www.gov.uk/photos-for-passports/digital-photo-rules (fetched
directly, 2026-12-24).

- Minimum dimensions: "at least 600 pixels wide and 750 pixels tall"
- File size: "at least 50KB and no more than 10MB"
- "Your photo must have been taken in the last month"
- Must be in colour and "unaltered by computer software"
- "Do not crop your photo - it will be done for you" — include head, shoulders
  and upper body
- The page does not specify a file format

> Note for row 29/30: the print spec and the digital spec are published
> separately and are not equivalent. Do not merge them into one set of numbers.

### D.2 Schengen area — visa and ID photo

Two official sources, which do **not** agree on how to measure the face. This
disagreement is itself the content of row 31.

**Czech Republic, Ministry of Foreign Affairs** —
https://mzv.gov.cz/jnp/en/information_for_aliens/supporting_documents_overview/photo.html
(fetched directly, 2026-12-24):

- "size 35 x 45 mm"
- "height from the eyes to the bottom of the chin at least 13 mm"
- Full-face view, current appearance, civil attire
- No sunglasses (except blind applicants); no head coverings except religious
  or health reasons that do not prevent identification
- The page publishes **no** background colour, no maximum age beyond "current
  appearance", no number of copies, and **no** chin-to-crown measurement

**Netherlands, government.nl** —
https://www.government.nl/topics/identification-documents/requirements-for-photos
(fetched directly, 2026-12-24):

- "The size must be 35 mm x 45 mm (width x height)"
- Face width: "Between 16 mm and 20 mm (excluding ears)"
- Face length, chin to crown: "11 years and over: between 26 mm and 30 mm";
  under 11, 19 mm to 30 mm
- Minimum resolution: "400 dpi"
- Colour, no more than 6 months old
- Background: "light grey, light blue or white", plain, one even shade
- Glasses optional; eyes fully visible, clear lenses, no reflection
- Neutral expression, mouth closed, head not tilted

> **The widely quoted "32–36 mm head height" for Schengen is NOT in either
> official source.** It appears only on commercial passport-photo sites. Do not
> state it. Row 31's angle is precisely that the official measurements differ
> from the figure everyone repeats.

### D.3 United States — passport and visa photos

travel.state.gov returns HTTP 403 to automated fetches. The following are
*quoted via search index* from travel.state.gov pages on 2026-12-24 and must be
re-checked on the live page before publishing rows 27 and 28.

**Passport (printed):**

- "The correct printed size of a passport photo is 2 x 2 inches (51 x 51 mm)"
- "The size of your head in the printed photo must be between 1 -1 3/8 inches
  (25 - 35 mm) from the bottom of the chin to the top of the head"
- Hair may extend past the photo's edges provided the entire head is shown at
  the correct size
- No pixel count for passport digital uploads was found on the State Department
  pages. **Do not invent one.**

**Visa and Diversity Visa (digital upload)** — travel.state.gov
`/us-visas/visa-information-resources/photos.html`, quoted via search index:

- Image file format: JPEG
- Maximum file size: **240 KB**
- Dimensions: **600 × 600 pixels**, square aspect ratio (height must equal width)
- Colour depth: 24-bit colour
- If scanned: scanner resolution at least 150 dpi

The same figures appear in an archived 2013 US Embassy Dhaka *DV Image
Requirements* sheet
(https://webarchive.library.unt.edu/web/20130213220753/http://dhaka.usembassy.gov/uploads/images/TLA3y_YE9LTAACB3aTOlng/DV__Image_Requirements.pdf),
which corroborates them but is thirteen years old.

> Several commercial sites claim a 600×600 **to** 1200×1200 range for DV
> entries. No official source I found says that. **Do not publish the 1200×1200
> figure.**

An archived 2013 State Department composition template also gives an eye-height
check — "eye height is between 1 1/8 inches to 1 3/8 inches (28 mm – 35 mm) from
the bottom of the photo" — but it is archived and may be superseded. Mark it as
historical if you use it at all.

### D.4 Canada — passport photo

Source: Government of Canada —
https://www.canada.ca/en/immigration-refugees-citizenship/services/canadian-passports/photos.html
(fetched directly, 2026-12-24). Fully verified.

**Printed:**

- "50 mm wide by 70 mm high (2 inches wide by 2¾ inches high)"
- Chin to crown "between 31 mm (1¼ inches) and 36 mm (1⁷⁄₁₆ inches)"
- "plain white or light-coloured background"
- Two identical, unaltered photos; taken no more than 6 months before submission
- Professionally printed on plain, high-quality photographic paper

**Digital (online renewals only):**

- Format: .jpeg or .jpg
- "have a 3:2 aspect ratio with the camera oriented in portrait mode"
- "be at least 1,800 pixels high by 1,200 pixels wide"
- "be no larger than 4,500 pixels high by 3,000 pixels wide"
- File size between 200 KB and 5 MB
- "have a chin-to-crown (top of head) measurement that's between 45% and 50% of
  the photo's height"

### D.5 India — passport photo (ICAO guidance)

Source: Embassy of India, Manila — *Guidelines for ICAO Compliant Photographs
for Passport Applications* (PDF, a gov.in domain) —
https://eoimanila.gov.in//docs/Guidelines_for_ICAO_Compliant_Photographs_for_Passport_Applications.pdf
(fetched directly and text extracted locally, 2026-12-24). PDF metadata gives a
creation date of 26 August 2025.

- "the face takes up 80-85% of the photograph"
- "The photograph should be in color and dimensions should be 630*810 Pixels"
- "Background of the photograph should be White"
- "Photos should be unaltered by computer software"
- "Be taken from distance of 1.5 meters from a camera (not too close)"
- Full head from top of hair to bottom of chin; head centred and not tilted
- "glasses to be taken off to avoid reflections"
- Head coverings not permitted except for religious reasons, and facial features
  from chin to forehead and both edges of the face must be clearly shown
- Mouth closed, eyes open and clearly visible, no hair across the eyes, no red
  eye, no shadows or flash reflections
- **"From September 1, 2025, only ICAO compliant photographs will be accepted
  for submission of passport applications."**

> I could **not** reach passportindia.gov.in itself. Third-party sources give
> 4.5 × 3.5 cm for applications filed in India and 2 × 2 inches at Indian
> missions abroad; neither is verified here. State the 630×810 digital figure
> and the ICAO rules, which are sourced, and link the reader to Passport Seva
> for the print size rather than asserting one.

### D.6 China — visa photo

Partially verified. The official visaforchina notice could not be fetched
(redirect to the site root, then 404), so the following is *quoted via search
index* from visaforchina.cn notices, 2026-12-24.

- "48mm x 33mm"
- "width of head: 15mm to 22mm"
- "head height of head: 28mm to 33mm"
- "Color: a color (RGB 24bit true color) photo, any black and white photo is not
  accepted"
- "taken recently within the last 6 months"
- One visa-centre page gives a conflicting head height of 20–33 mm. The 28–33 mm
  figure appears more often.
- Digital submission figures of 354–420 px wide, 472–560 px high, JPEG, 40–120 KB
  come from a commercial guide only — **not verified, do not publish.**

Useful and safe to state: a US 2 × 2 inch photo (51 × 51 mm) is the wrong shape
for a 33 × 48 mm frame and cannot simply be trimmed to fit.

### D.7 Indian exam and government form specifications — NOT VERIFIED

**This is the most important entry in this appendix.**

I attempted to verify photo and signature specifications for SSC, UPSC, NEET,
JEE Main, IBPS, PAN and the driving-licence portal. **I could not verify a
single KB limit or pixel dimension from an official source.** The official
domains (ssc.gov.in, upsconline.nic.in, the NTA portals, ibps.in) did not return
fetchable content, and the third-party coaching sites that dominate these SERPs
**contradict each other**, including contradicting themselves between their own
2025 and 2026 pages. Documented conflicts found on 2026-12-24:

| Exam | Conflict |
| --- | --- |
| SSC | Signature 10–20 KB is common; main notice reportedly says ~6.0 × 2.0 cm while Annexure IV says ~4.0 × 2.0 cm. One guide explicitly warns that the widely repeated 140 × 60 px is *not* an officially prescribed SSC 2026 requirement. |
| UPSC | Photo 20–200 KB (most sources) vs 20–300 KB (Testbook). Signature 20–100 KB vs 20–300 KB. Pixel ranges 350×350–1000×1000 appear in one source only. |
| NEET | Signature given as 4–30 KB, 10–100 KB and 10–200 KB by different 2026 guides. Photo format changed between cycles (2025 allowed PDF, 2024 required JPG). |
| JEE Main | Photo 10–200 KB vs 10–300 KB. Signature 10–100 KB vs 10–50 KB. No pixel dimensions found in any source. |
| IBPS | Signature 10–20 KB (PO 2026 and Clerk 2025 guides) vs 20–50 KB (Clerk 2026 guide, same publisher). |
| PAN | 3.5 × 2.5 cm given as ~132 × 94 px, ~413 × 295 px and 213 × 213 px by different sources. File size 20 KB max vs 20–200 KB. DPI 200 vs 300. |

**Instruction to writers for rows 11–24:**

1. State **no** KB limit, pixel dimension or centimetre size as a fact.
2. Where you want to give the reader a figure, write it as *"the 2026 bulletin
   published X — check the current notice, because this changes between
   cycles"*, and link the official notice page.
3. Build the article on the workflow, the framing and the failure modes, which
   do not change. That is also the thing fifty coaching sites are not doing.
4. Make the pillar's method — read the limit off your own notice, then hit it
   exactly — the spine of every article in the cluster.

This is a feature, not a limitation. Every competitor in this SERP publishes
confident numbers that are wrong for somebody. A page that teaches the method
and tells the truth about volatility is the one that keeps ranking.

### D.8 remove.bg shutdown

Verified as an event; the Canva help page itself returns HTTP 403 to automated
fetches, so the wording below is *quoted via search index* from
https://www.canva.com/help/removebg-migrated-to-canva/ on 2026-12-24,
corroborated by https://alternativeto.net/news/2026/9/end-of-an-era-remove-bg-shuts-down-standalone-service-and-moves-to-the-canva-ecosystem/

- As of **1 December 2026**, remove.bg's background-removal functionality has
  migrated to Canva, and the standalone website is no longer available. Cutoff
  time reported as 09:00 CET.
- Announced in September 2026.
- Canva's Background Remover is the official replacement; cost is set by Canva's
  pricing.
- The API moved to the Leonardo.Ai API (also Canva-owned).
- Unused pay-as-you-go credits expire.
- Images exported before the shutdown remain usable under the previous terms.

> Write row 74 factually. Do not claim Canva's replacement is bad; claim only
> what is true — that it is inside a product with a paid tier and an account,
> which is a different proposition from a single-purpose free page. Re-check the
> Canva help page on the day you publish.

### D.9 Competitor facts

| Claim | Status | Source, checked 2026-12-24 |
| --- | --- | --- |
| Photopea runs entirely client-side | **Verified** (their own claim, fetched directly) | https://www.photopea.com/ — "There are no uploads. Photopea runs on your device, using your CPU and your GPU." and "All files open instantly, and never leave your device." |
| Photopea is free | **Verified as a claim** | Same page: "Enjoy all the premium features without spending a dime." The page says nothing about ads or accounts; do not claim it is ad-free or ad-supported. |
| TinyPNG free tier: 20 images, 5 MB each | **Verified** (fetched directly) | https://tinypng.com/ — "Up to 20 images, max 5 MB each"; conversions limited to 3 images |
| TinyPNG stores uploaded files | **Verified** | Same page: "We retain them for a maximum of 48 hours, after which they are permanently deleted" — which means the files are on their servers |
| TinyPNG cannot target an exact KB | **Verified by absence** | No target-size control on the page. Phrase carefully: "does not offer", not "cannot". |
| Squoosh is client-side | **Verified** | GoogleChromeLabs/squoosh README — "Squoosh does not send your image to a server. All image compression processes locally." Also notes it uses Google Analytics for basic visitor data and before/after file sizes. |
| MODNet is Apache-2.0 | Given as verified in the brief; **re-check the repo licence file before citing** | — |
| Microsoft HEIF Image Extensions is free | **Verified as reported**, with a caveat | Microsoft's Store listing states HEIC files "require the HEVC Video Extensions package to be installed as well"; the HEVC package is widely reported at **$0.99**. Sources genuinely disagree on whether the free HEIF extension alone suffices. Row 43 should say exactly that: install the free one first, and the paid one is the usual fallback. |
| AVIF is supported in all major browsers | **Verified as reported** | Baseline since January 2024 (Edge 121 completing Chrome 85, Firefox 93, Safari 16.4). Global-coverage percentages conflict between sources (93–95%) — **cite caniuse.com and do not publish a specific percentage.** |
| WebP supported since Safari 14 (2020) | **Verified as reported** | Multiple developer sources agree; MDN's image format guide is the citation to use. |

### D.10 Platform dimensions

| Figure | Status |
| --- | --- |
| LinkedIn **Page** cover 4200 × 700 px; **Page** logo 400 × 400 px | **Official**, from LinkedIn Help article 70781. These are *company Pages*, not personal profiles. |
| LinkedIn **personal** banner 1584 × 396 px (4:1) | **Not verified.** Third-party guides only; no official LinkedIn help page found. Row 64 must either source it properly or describe the safe area without asserting the pixel count. |
| LinkedIn personal profile photo 400 × 400 px | **Not verified.** Third-party only, though consistent. |
| Instagram portrait post 1080 × 1350 (4:5); Reels 1080 × 1920 (9:16) | **Not verified.** Third-party guides only, and they conflict on the Reels cover crop. Row 62 should lead with the carousel-ratio-locking behaviour, which is consistently reported, and treat pixel figures carefully. |
| YouTube thumbnail resolution and maximum file size | **NOT USABLE.** My fetch of support.google.com/youtube/answer/72431 returned figures (3840 × 2160, 50 MB) that conflate *video* specifications with *thumbnail* specifications. **Row 63 is blocked until someone re-reads that page carefully.** Do not publish 2 MB from memory either. |
| Facebook cover photo size | **Not researched.** Row was cut. |
| Passport photos per 4 × 6 print | **Reasoned, not sourced.** A 4 × 6 is ~152 × 102 mm; four 35 mm frames across (140 mm) by two 45 mm down (90 mm) fits **8** in landscape, and 2 × 3 = **6** in portrait. Published sources give both 6 and 8 depending on orientation and gap. Row 39 should show the arithmetic rather than assert a number, which is also better content. |
| Passport photos per A4 | **Reasoned, not sourced.** Sources give 25 and 30. With 10 mm margins and 1 mm gaps, 5 across × 6 down = 30 fits. Show the arithmetic. |

### D.11 WhatsApp image handling

Reported consistently across multiple sources on 2026-12-24, none of them
WhatsApp's own documentation — mark as reported, not official:

- The standard photo picker recompresses images.
- The HD option reduces loss but still recompresses; it is not lossless.
- Sending via **Document** (attachment menu → Document → choose photo/video)
  preserves the original file. Documents show no inline preview in chat.
- File limit for documents reported as 2 GB.
- HEIC files sent as documents stay HEIC and are not converted to JPEG.
- The "original quality" media setting added in late 2023 still reduces quality
  for particularly large files, per reporting at the time.

### D.12 EXIF and metadata

- EXIF can include capture date and time, camera settings, and exact GPS
  coordinates. (Widely sourced; Norton's guide is a usable citation.)
- Windows: Properties → Details → "Remove Properties and Personal Information"
  offers a choice between creating a cleaned copy and editing the original.
- macOS: Preview → Tools → Show Inspector → GPS tab removes location only; other
  metadata needs a separate tool.
- iOS and macOS Photos can share a copy without location while keeping it on the
  original.
- **"Social networks strip EXIF" is reported but not verified**, and the
  behaviour differs per network and changes without notice. If you mention it,
  frame it as "do not rely on it" and tell the reader to strip it themselves.

### D.13 Things I could not verify at all

Writers must omit these rather than guess. If you need one, verify it yourself
and add it to this appendix with a source and a date.

- Any Indian exam or government form KB limit or pixel dimension (see §D.7)
- Japan visa and passport photo specifications — searches returned nothing
  official. Row cut.
- X / Twitter header dimensions. Row cut.
- Facebook cover photo dimensions.
- Amazon, Etsy or any other marketplace's product-image background rule. Row 75
  must not name a marketplace requirement until this is checked.
- YouTube thumbnail maximum file size (see §D.10).
- Aadhaar photo update specifications. Row cut; the update appears to be an
  in-person process with no user-supplied photo.
- Schengen 32–36 mm head height (see §D.2 — it is not in the official sources).
- Current search volumes for any query in this plan. **I have no volume data.**
  Every priority tier in section A is reasoned judgement based on query
  specificity, commercial intent, observed SERP competition and how precisely
  our tools answer the query — not measured volume. Treat the tiers as a
  sequencing opinion, not a forecast.

---

## E. Publishing cadence

The site has no live domain, no backlinks, no crawl history and no Search
Console data. The domain arrives in roughly a month. That shapes everything.

### E.1 Write now, publish later — but stagger the dates

Writing 110 articles before the domain exists is the right call: nothing about
drafting depends on a live site, and `draft: true` keeps them out of the build.

The failure mode to avoid is publishing all 110 on day one of a brand-new
domain. That is the single clearest machine-detectable signature of scaled
content production: a site with no history, no links and no traffic suddenly
holding a hundred pages that all appeared in one commit, all dated the same day,
all structurally identical. Even if every article is good, that pattern invites
exactly the classification you are trying to avoid.

So: **write them all now, commit them all now with `draft: true`, and set each
article's `date` to its intended publication date, not the date it was
written.** The `date` field drives the sitemap and the blog ordering. A hundred
articles dated 2026-12-24 is a signal; the same hundred spread across seven
months is a publishing schedule.

### E.2 The schedule

**Phase 0 — now until the domain (about four weeks).** Write everything.
Target order: the four new pillars first (rows 1, 11, 42, 81, plus row 110),
because every other article links up to one of them and you want the link
targets settled before the spokes are written. Then tier 1, then tier 2. Leave
tier 3 unwritten for now.

**Phase 1 — launch week.** Publish **12–15 articles**: the four existing ones,
the five pillars, and the six highest-intent tier 1 rows. Pick rows that are
genuinely different from each other — one per cluster — so the first crawl sees
a site with range rather than a hundred variations on compression. Submit the
sitemap. Nothing else happens for a fortnight; this is the baseline.

**Phase 2 — weeks 3 to 12.** **Three to four articles a week**, roughly 40
articles. Complete the tier 1 set, then start tier 2. Publish one cluster's
spokes at a time rather than scattering, so each pillar's internal links go live
near each other and the cluster reads as a deliberate section rather than
accumulating debris.

**Phase 3 — months 4 to 7.** **Two to three a week**, the remaining tier 2 and
the tier 3 rows that survive the review below. By month seven you are at 110.

That is a seven-month ramp for 110 articles — an average of under four a week,
which is an ordinary rate for a site with a content plan and is not
distinguishable from a small team working steadily.

**On the tier split.** The table has 57 tier 1, 52 tier 2 and 5 tier 3. Half
the plan being "write first" looks undisciplined until you line it up with the
phases: tier 1 is phases 1 and 2 together (launch week plus ten weeks at three
to four a week ≈ 55 articles), tier 2 is phase 3, and tier 3 is the conditional
tail that only gets written if the month-3 review is clean. The tiers are a
phase assignment, not a ranking of 110 items.

### E.3 Two decision points

**At the end of phase 1 (about week 4 of the live domain).** Check Search
Console: are the launch articles indexed? If a brand-new domain has not indexed
twelve articles within a month, publishing forty more will not help. Fix
indexing before you add volume.

**At the end of phase 2 (about month 3).** This is the real test, and the point
of writing the cannibalisation audit. For each cluster, look at the Performance
report filtered to that cluster's queries. If two articles in one cluster are
trading impressions for the same query, or if one article is picking up
impressions for a sibling's primary query, that pair has cannibalised and one of
them should be merged into the other and redirected. **Do this before writing
tier 3.** Tier 3 is explicitly conditional on the earlier tiers not
self-competing.

### E.4 Some things that matter more than the cadence

- **Vary the shape.** 110 articles with identical H2 structures, identical FAQ
  counts and identical word counts read as templated regardless of cadence.
  Section A gives different article *shapes* on purpose — diagnostic trees,
  reference tables, pure explainers, technique pieces, one 900-word answer. Keep
  them different.
- **`faq` and `howTo` are not decoration.** The column in section A marks which
  rows get them. A `howTo` block on an article with no procedure, or a `faq`
  block of invented questions, is structured-data spam. As the table currently
  stands the split is 100 rows with `faq` and 68 with `howTo`, and **no row has
  neither** — which is too uniform, and my fault. Treat the `fm` column as a
  ceiling, not a quota: if you reach the end of a draft and the FAQ questions
  are ones no reader would ask, drop the block. Rows 8, 86, 108 and 113 are
  explainers that will probably read better with no structured data at all.
- **Covers.** Every article needs a `cover` with real `width` and `height`.
  110 variations of the same stock gradient is its own signal. The existing
  articles use simple SVGs; a small set of distinct, genuinely illustrative
  diagrams beats 110 decorative ones.
- **The tool pages matter more than the articles.** 110 articles exist to send
  people to 22 tools. If a tool page converts badly, more articles pointing at
  it just wastes the traffic. Worth checking after phase 1.
- **Do not backdate.** Setting `date` to a publication date in the future is
  scheduling. Setting it to a past date the article did not exist on is lying to
  the sitemap, and `updated` exists for genuine revisions.

---

## F. Blockers — verify before writing

These are open questions about our own product. A writer who guesses here
publishes a promise the tool does not keep, which is worse than not publishing.

**F.1 — Batch processing.** Does any tool accept multiple files at once? Row 45
(bulk HEIC conversion) depends on it entirely, and rows 9, 56, 57 and 72 assume
it. `src/lib/site.ts` does not say. **Check before writing row 45.** If there is
no batch support, cut row 45 and say so.

**F.2 — Platform figures.** Rows 62, 63, 64, 65 need dimensions that §D.10 marks
unverified or unusable. Row 63 (YouTube) is hard-blocked. Verify each against
the platform's own help page on the day you write.

**F.3 — Marketplace background rules.** Row 75 wants to cite a marketplace's
pure-white requirement. Not researched. Either verify it or write the article
about the colour value alone, which stands on its own.

**F.4 — Video tool capabilities.** Eleven articles (rows 99–109) promise: trim,
compress with bitrate control, MOV→MP4, subtitles both burned-in and sidecar,
crop, reframe, audio removal, concatenation, frame export. `src/lib/site.ts`
describes `/video/edit/` as "Trim, join, caption and export video in the browser
with no watermark" — which covers trim, join and caption, and leaves compress,
convert, crop, mute and frame export unconfirmed. **Audit the video editor
against this list before writing any of cluster 10.** Cut every row whose
feature does not exist. A video cluster of five true articles beats eleven that
oversell.

**F.5 — Converter format coverage.** Rows 47–54 assume `/photo/convert/` handles
JPEG, PNG, WebP, AVIF and HEIC both ways. The tool blurb lists exactly those, so
this is probably fine — but RAW and SVG are *not* listed, and no row in this
plan assumes them. Keep it that way unless someone confirms support.

**F.6 — Upscaler method.** Row 70 describes upscaling as inventing plausible
detail, which is true of a model-based upscaler and not of bicubic
interpolation. Check which one `/photo/upscale/` uses and write accordingly;
the honest framing differs a lot between the two.

**F.7 — Offline capability.** Row 114 claims the site works offline after first
load. The brief states this as verified. Confirm it genuinely does — a service
worker that caches the shell but not the model weights would make the claim
false for the background tools specifically.

---

## G. Blocker resolutions — audited against the code, 2026-12-24

Section F listed seven open questions about our own product. They are resolved
below by reading the source, not by assumption. **Writers: these override any
assumption in section A. Where this section says a feature does not exist, the
row is cut — do not write around it.**

**F.1 Batch processing — EXISTS, in specific tools only.**
`multiple` file input confirmed in: Convert, Collage, Heic, Metadata, ToPdf,
Rotate, Resize, Watermark. Row 45 (bulk HEIC) is cleared. Do NOT assume batch
in any tool not on that list.

**F.2 Platform figures — UNCHANGED. Row 63 (YouTube thumbnail) stays cut.**
The research agent's own fetch conflated video specs with thumbnail specs and it
flagged the result unusable. Do not reinstate it from memory. Rows 62, 64, 65:
verify against the platform's own help page on the day you write, or omit the
figure and write the method.

**F.3 Marketplace background rules — NOT verified. Write row 75 about the
colour value alone.** Do not cite a named marketplace's policy.

**F.4 Video editor — MOST of cluster 10 is cleared. Confirmed in `src/video/`:**
- trim — `setInAt` / `setOutAt` in `timeline.core.ts`
- join / concatenate — `overwrite`, `replaceClips`, multi-track in `track.ts`
- crop / reframe — timeline + `overlay.ts`
- captions — SRT and VTT **import and burn-in** (`captions.ts`)
- frame export — `exportStill` (`export-extras.ts`)
- audio removal / audio-only — `exportAudioOnly`
- GIF export — `exportGif` + `export-gif.ts` (median-cut palette, dithering)
- MP4 / H.264 export with real level selection — `encode.ts`, `mp4/`
**NOT confirmed, do not claim: sidecar caption export (.srt/.vtt download).**
`captions.ts` contains parsers, not writers. If a row promises "download the
subtitle file separately", cut that promise and write burn-in only.

**F.5 Converter formats — NARROWER than the plan assumed.**
`/photo/convert/` encodes: **JPEG, PNG, WebP, AVIF, BMP.** HEIC is *input only*
and lives in its own tool at `/photo/heic-to-jpg/`. **No RAW, no SVG, no TIFF,
no GIF output.** Any row implying those is cut. Rows 47–54: check your format
pair is on that list before writing a word.

**F.6 Upscaler — CLASSICAL RESAMPLING, NOT A MODEL. This changes the article.**
`src/editor/upscale.ts` is Lanczos3 separable resampling. Its own header says:
"There is no neural network in this file and nothing is downloaded… it cannot
invent detail that the sensor never recorded."
Row 70 must NOT describe upscaling as inventing or hallucinating detail, and
must not imply AI. The honest angle is better anyway: no model download, instant,
no upload, and a correct reconstruction filter genuinely beats the naive
browser resize most sites use. Say what it cannot do — recover detail that was
never captured — because every competitor implies it can.

**F.7 Offline — FALSE. ROW 114 IS CUT.**
There is **no service worker** anywhere in the repo, and `public/_headers` sets
no HTML cache rule. The site cannot be loaded with the network off. The PWA
manifest's `display: standalone` does not provide offline capability.
**No article may claim the site works offline, or keeps working offline, or
works without an internet connection.**
What IS true and should be said instead: *processing* happens on the device and
sends no network requests, so your file never travels. That is the claim the
measurements support. "Runs offline" was also present in the WebApplication
JSON-LD `featureList` in `src/app/layout.tsx` and has been corrected to "Runs on
your device, with no file uploads".

### Standing rule for every writer

If a claim about our own product is not confirmed in this section or section D,
you do not make it. Open the tool's source under `src/components/tools/`,
`src/editor/` or `src/video/` and confirm, or leave it out. A guide that
promises a button the user cannot find is worse than no guide, and on a site
whose entire pitch is that its claims are checkable, it is worse still.

---

## H. Category assignment — decided

Section 0 flagged that ~90 of the 110 rows land on `Photo guides`, giving ten
pages of pagination on one category route while two category pages sit nearly
empty. That is a worse experience and a weaker topical signal than the schema
allows for. `src/lib/site.ts` defines four categories; use all four.

Reassign as follows, overriding the `category` column in section A:

- **File formats** — cluster 4 (the ~16 format-conversion rows: HEIC, PNG,
  JPG, WebP, AVIF, BMP, photos-to-PDF). Anything whose primary query is
  "convert X to Y" or "what is format X" belongs here.
- **Privacy** — cluster 7 (the ~9 privacy rows: EXIF and GPS stripping, face
  and number-plate blur, metadata before posting, what a photo reveals).
- **Video guides** — all of cluster 10 that survives F.4.
- **Photo guides** — everything else.

This leaves roughly 60 / 16 / 9 / 8 across the four, which paginates sensibly
and gives each category route a coherent topic rather than one catch-all.

Note the existing four published articles keep their current categories; only
the new rows are affected.

---

## G.5 — CORRECTION, verified in source 2026-12-24

Section G.5 above understated the converter. Both corrections confirmed by
reading the code, not reported:

**1. `/photo/convert/` also writes ICO.** `src/editor/encode.ts` defines
`image/x-icon` in `FORMATS` with selectable entry sizes
`ICO_SIZES = [16, 32, 48, 64, 128, 256]`, and the file's own header notes that
BMP and ICO have no browser encoder at all — "we write the bytes ourselves".
So the full output list is **JPEG, PNG, WebP, AVIF, BMP, ICO**, not five.
A favicon-generation article is therefore possible if anyone wants one; no
current row needs it.

**2. `/photo/convert/` will accept a HEIC input.** `ToolShell.tsx` calls
`isHeic()` and falls through to `decodeHeic()` (libheif, served from our own
`/vendor/libheif/`), so the converter does not reject a HEIC the way G.5
implied. G.5 was right that the *dedicated* tool is `/photo/heic-to-jpg/`, and
that remains where HEIC readers should be sent — but do not write that the
converter refuses HEIC, because it does not.

Everything else in G.5 stands: **no RAW, no SVG, no TIFF, no GIF output**, and
`/photo/pdf/` is photos→PDF only with no reverse.

---

## D.10 — CORRECTIONS, verified 2026-12-24

**Row 63 (YouTube thumbnail): UNBLOCKED. §D.10's "NOT USABLE" was wrong, and
so was my instruction to keep the row cut.**

The research agent suspected its own fetch had conflated video specs with
thumbnail specs, and flagged the row rather than risk a wrong number. That was
the right instinct on the evidence it had, and I turned it into a hard block.
A second, independent fetch shows the suspicion was unfounded:

- The page is titled "Add custom thumbnails on YouTube". Its subject is
  thumbnails; it contains **no video upload specs at all**.
- Under "Custom thumbnail best practices → Image size & resolution":
  "Have a resolution of 3840 x 2160 pixels for videos and 2160 x 3840 for
  Shorts, with a minimum width of 640 pixels for videos and a minimum height
  of 640 pixels for Shorts."
- "Remain under MB limits. Limits depend on the device you're using to upload
  your thumbnail" — Mobile 50 MB (10 MB podcasts), Desktop 50 MB. The phrase
  "your thumbnail" scopes it unambiguously.
- The older, widely republished **1280 x 720 and 2 MB figures do not appear on
  the page** and are superseded. Most sites still quote them.

Row 63 stands as written, quoting the page and dating the read.
Do NOT reinstate 1280x720 or 2 MB from memory in any article.

**LinkedIn: two entries changed, one stale in §D.10.**
- Personal cover image — now official (help article a568217): "JPG or PNG
  file / Lesser than 8MB / 1584 (w) x 396 (h) pixels (recommended)".
  §D.10 previously had this as third-party only.
- Profile photo (help article a549049): accepted range 400x400 to 7680x4320,
  8 MB max, PNG or JPG, no GIFs. Note **400x400 is the accepted MINIMUM, not a
  recommended size** — the opposite of what most third-party tables imply.
- **§D.10's Page cover figure of 4200 x 700 is STALE.** The live help article
  now gives Page Cover 1512 (w) x 256 (h), Page Logo 400 x 400, 3 MB ceiling.
  Verified by the cluster-5 writer, not re-verified by me — treat as
  single-sourced and re-check before publishing row 64.

**Still correctly omitted, do not reinstate:** Instagram in-app pixel figures
(help.instagram.com refuses automated fetches and cached copies of the same
article contradict each other on the ratio ceiling); WhatsApp profile-picture
dimensions (no official source exists); any LinkedIn banner safe-area rectangle
in pixels (LinkedIn's own page says it varies by window and screen).

### The lesson worth keeping

A writer was told a row was hard-blocked, met the stated condition for
unblocking it, did the work, and asked to be overruled if wrong. Verifying took
one fetch. Both the original block and its reversal came from actually reading
the page rather than from anyone's memory of it — which is the only method that
has worked on this project.

---

## G.4 — CORRECTIONS, verified in source 2026-12-24

My video audit in §G.4 was wrong in both directions. Both corrections were
found by a writer reading the code and proving the claim before making it, and
I have re-verified each myself.

**1. Sidecar caption export EXISTS. §G.4's "do not claim" was wrong.**
`src/video/captions.ts` has a `Writing` section with `toSrt()` (line 159) and
`toVtt()` (line 174), and `src/components/video/panels.captions.tsx` wires both
to real buttons — "Export .srt" (line 183) and "Export .vtt" (line 186), via
`exportAs()` at line 128. I had grepped for parsers, found them, and concluded
the writers did not exist without looking further down the file.
Row 102 keeps its full burned-in-vs-sidecar fork. Both halves are true.

**2. GIF export is NOT usable. §G.4 listed it as confirmed — that was the
dangerous error.**
`exportGif` exists in `src/video/export-extras.ts` with a real median-cut
palette implementation, but it is **not wired into any UI**: no component
references it, and `ExportDialog.tsx` offers only MP4/WebM containers plus
"Export a still" and "Audio only". A writer trusting my note could have sent
readers hunting for a GIF button that does not exist — the exact failure the
whole blocker section was written to prevent, introduced by the blocker
section itself.
**No article may promise GIF export from the video editor** until it is wired.

**3. Row 106 retitled, correctly.** The plan's title promised joining clips
"Without Re-encoding". There is no stream-copy path in the codebase —
`export.ts` decodes, composites and re-encodes every time. The row ships as
"How to Join Two Video Clips Into One File", and the body explains when a true
stream copy is possible, why ours is not one, and what re-encoding buys
instead (it joins mismatched clips, which is the common case). The same
correction applies to row 101: the plan called MOV→MP4 "often a remux"; we
re-encode, and the article says so and points readers at a stream-copy tool
when the codec already matches.

**4. Row 114 (`edit-photos-offline-in-a-browser`) CUT**, as §G.7 requires. Its
entire premise was the offline claim. Cluster 11 ships 4 of 5.

### Standing note on how these were found

Three of my own blocker resolutions have now been corrected by writers who
opened the source instead of trusting the note — converter formats, caption
export, and GIF. In every case the writer proved the claim before making it and
asked to be overruled if wrong. That is the behaviour that makes 100 articles
defensible; the audit above is not more authoritative than the code.

---

## G.7 — CLARIFICATION. My rule was too broad and produced two false positives.

§G.7 said "no article may claim the site works offline, **or keeps working
offline**". The second half was wrong, and two writers correctly flagged the
existing pillar article under it. I checked the wording and the pillar is
right; the rule was not.

There are two different claims and only one is false:

**FALSE — do not write.** That you can *load* the site with the network off.
There is no service worker. A cold visit with no connection fails. Nothing may
suggest the site is installable-and-usable offline, or that it "works without
internet" in the way a PWA does.

**TRUE — may be written, scoped exactly like this.** That once the page has
loaded, you can disconnect and keep working. Processing is local; we have
measured zero network requests during editing, and for the background remover
the weights are already on the device after the first download.

The published pillar gets this exactly right and is the model to copy:

> "Everything after that download happens on your own CPU and GPU. Turn your
> connection off **once the page has loaded** and the tool keeps working, which
> is the shortest proof of the point."

The qualifier "once the page has loaded" is what makes it true, and it is also
the better sentence — it is a falsifiable instruction a sceptic can run, which
is the whole strategy. Do not strip it out in the name of §G.7.

**Rule as it should have been stated:** any offline claim must be scoped to
after page load. Unscoped offline claims are false. `src/components/tools/
Cutout.tsx` carries one looser instance ("the tool keeps working offline",
without the qualifier) — that file belongs to another session and has been
raised with them.

### Why this is in the record

Two independent agents read my rule, found a true sentence that violated it,
and reported it. Neither was careless — they applied the rule as written. A
rule stated more absolutely than the truth makes correct work look like a
defect, and if I had acted on the consensus I would have deleted an accurate,
verifiable claim from the best-performing article on the site. Agreement
between agents is not evidence; the measurement is.

---

## G.4 item 3 — CORRECTION, verified in source 2026-12-31

**"There is no stream-copy path in the codebase" is no longer true, and the
articles written under it need their claims scoped, not reversed.**

`src/video/mp4/remux.ts` exists. It converts between MP4 and MOV by reading the
compressed samples out of one container and writing the same bytes into the
other — no decoder, no encoder, bit-identical picture and sound, no generational
loss. Its header documents the two details that carry its correctness: edit
lists (the demuxer folds `elst` into every `cts`, so a remuxer must undo that or
the correction lands twice) and AAC priming (Apple primes 2112 samples, Chrome's
encoder 1024, so taking the local answer for a foreign file shifts the audio by
about 22 ms).

It is imported by `src/components/videotools/RebuildVideo.tsx` and by nothing
else, so it is reachable only at `/video/rebuild/` — the unlisted, `noindex`
workbench that is not in the nav and not in `sitemap.ts`.

**So both of these are true at once:**

- `/video/trim/`, `/video/convert/` and `/video/edit/` re-encode. `export.ts`
  decodes, composites and re-encodes every time. Every article that says so
  about those tools is correct and stays as written.
- The codebase as a whole *can* stream-copy. An article that says "nothing here
  can do this" is falsifiable by anyone who finds `/video/rebuild/`.

**Rule:** scope every re-encoding claim to the tool being discussed. Never
generalise it to the site. Do not link `/video/rebuild/` from an article — it is
unlisted on purpose, and pointing search engines at a workbench is not what that
page is for.

This was found by the agent doing the structural SEO fixes, which read the
module while relinking the video articles, and re-verified by the session that
had already handed two writers the wrong version of the fact. It is the fourth
blocker resolution in this document to be corrected by someone opening the file.
