# Doc Distiller

A Windows app for people who maintain technical documents. It reads a long manual, runbook, specification or guide, turns each section into notes you can check against the original page, tells you what has gone out of date, shows what changed between two versions, and publishes the result as PDF, Word, Markdown or HTML.

Use it on documents you own or are licensed to use. The pages of a document are sent to Anthropic under your own API key and are kept nowhere else. The product notes are in [`docs/prd.md`](docs/prd.md).

## What you can do

**Open a document.** Drop a file or choose one: PDF, Word (`.docx`), Markdown, HTML or plain text. Anything that is not a PDF is converted to one on your computer first, so every later step can cite a page. A scan with no text layer, a password-protected PDF and a file that cannot be read are refused with a short reason before anything is sent.

**Set up once.** In Settings, paste an Anthropic API key. The key is saved only after Anthropic accepts it and returns the models it can use. It is encrypted with Windows data protection for your Windows account and is never shown to the window again. Pick a model and, where the model supports it, an effort level. Choose the folder where projects are kept. Light, dark or system theme is under Appearance.

**Choose the sections.** Start lists the sections before any model call. Each section is at most six pages and follows the document's own outline; a document with no outline is cut into four-page windows. Front matter, legal notices and revision histories start unticked. The line under the list says how many sections and pages will be sent.

**Distill.** Up to six sections are written at once. Each call sends that section's page images and text, not the whole document. A section's notes keep every technical rule, number, warning and mechanism, the document's own examples, and its code and figures. Every point carries a page number that opens the original page beside it. A reply that cites a page outside the section, or has the wrong shape, is asked for once more and then fails with a reason. Each accepted section is saved at once, so closing the app loses nothing. Continue runs what is still missing or failed, and Redo rewrites the open section.

**Review.** Review reads each finished section and lists what is likely out of date: outdated statements, deprecated practices, risks, and claims to verify. Each finding quotes what the document says, gives the page, says why it changed and suggests the update. Findings appear above the section and are written to `update-review.md`. A section whose notes have not changed is not reviewed again. Findings are the model's judgement from its own knowledge; they are leads for the document's owner to confirm, not verified facts.

**Compare.** Compare takes another version of the same document and pairs its sections with the open one. Sections whose text is identical cost nothing. For the others, the model lists what was changed, added or removed, with before, after and impact. The report is saved under `comparisons/`.

**Compose and export.** Compose rewrites the finished sections into chapters and publishes `composed.pdf`. Export writes the same content as Markdown, Word or HTML, with the review findings attached to their sections.

A project folder looks like this:

```text
<document name>/book-manifest.json
<document name>/source.pdf
<document name>/boards/<section id>.board.json
<document name>/notes/<section id>.md
<document name>/figures/<section id>-<n>.jpg
<document name>/reviews/<section id>.review.json
<document name>/update-review.md
<document name>/comparisons/<other version>.md
<document name>/composed/<section id>.chapter.json
<document name>/composed.pdf
<document name>/<document name>.md | .docx | .html
```

## Requirements

64-bit Windows 10 or 11, an internet connection, and an Anthropic API key. Model usage is billed by Anthropic to the key's account; the top bar shows the tokens used in the session.

## Run from source

On Windows: `npm install`, then `npm start`. `npm test` rebuilds the app and runs the checks. `npm run typecheck` checks the types.

## Build the installer

`npm run pack:release` writes two files under `release/`: `Doc Distiller Setup <version>.exe`, an installer with an uninstaller and Start menu shortcut, and `Doc Distiller <version> Portable.exe`, which runs without installing. Pushing a `vX.Y.Z` tag runs the checks on Windows and publishes both files on the repository's Releases page.

The files are not code-signed. Until they are signed with a code-signing certificate, Windows SmartScreen warns on first run; More info, then Run anyway, opens the app.

## License

MIT. See [`LICENSE`](LICENSE).
