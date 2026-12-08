# Product notes: Doc Distiller

Doc Distiller is a Windows app for the person who keeps a technical document correct: a manual, a runbook, a specification, an internal guide. It turns the document into section notes that can be checked against the original page, lists what has gone out of date, shows what changed between two versions, and publishes the result.

It is sold as a tool for documents the buyer owns or is licensed to use. Nothing in the app finds, downloads or unlocks documents. It refuses password-protected PDFs, and the launch screen states the terms of use.

## Problem

Long technical documents drift. The person responsible for one has to reread hundreds of pages to find the statements that are no longer true, and has to read two versions side by side to learn what a new revision changed. Asking a model to "summarize this" loses the numbers, listings and warnings that matter, and gives nothing that can be checked.

## Solution

A local Electron app. The buyer drops one document, pastes their own Anthropic API key, picks a model, and confirms which sections to run. The app slices the document on the computer and sends one section at a time to the model: that section's page images and its text, never the whole file. A reply is kept only when its shape is valid and every page it cites lies inside the section. Everything accepted is written at once into a project folder, so a closed or interrupted run costs nothing twice.

Four jobs run on the finished notes:

- **Review** reads each section and lists what is likely out of date.
- **Compare** pairs the sections of another version with the open one and describes the differences.
- **Compose** rewrites the notes into chapters and publishes a PDF.
- **Export** writes the same content as Markdown, Word or HTML.

## Terms

- **Document.** The file the buyer opens. PDF, Word (`.docx`), Markdown, HTML or plain text. Anything but a PDF is converted to a PDF on the computer, and that PDF is what every page number refers to.
- **Section.** A heading-bounded run of at most 6 pages, or a 4-page window when the document has no outline. One section becomes one board. The code and file formats call it a slice.
- **Board.** The kept technical content of one section: points, the document's own examples, its code and its figures, each with a page.
- **Point kinds.** `must-remember` is a load-bearing rule. `mechanics` is every other technical point. `useful-later` is a niche case.
- **Finding.** One thing Review believes should be updated. Its severity is `outdated`, `deprecated`, `risk` or `verify`. It quotes the claim, gives the page, the reason and a suggested update.
- **Project folder.** The folder named after one document, inside the projects folder. It is the record of everything accepted.
- **Page.** The PDF page index. A printed folio in a corner is ignored. The number on a claim and the page the drawer opens are the same number.

## What the buyer can do

1. Drop or choose one document and see its title and page count before spending anything.
2. Have a scan, a PDF with too little text, a password-protected PDF or an unreadable file refused with a short reason.
3. Paste an Anthropic API key. It is saved only after Anthropic returns the models that key can use. Replace key and Forget key change or remove it.
4. Pick one model for the run and, when the model supports it, an effort level. The last model and the last projects folder are remembered.
5. See the three things still missing (key, model, folder) on the launch screen, each opening Settings.
6. Open the list of sections before any model call, untick what is not needed, and read how many sections and pages will be sent. Front matter, legal notices, revision histories and pages outside the outline start unticked.
7. Watch up to six sections being written at once, read the first accepted one while the rest run, and cancel.
8. Open any cited page beside the notes, step through the pages of that section, and close the drawer.
9. Search the sections, including ones that were not run.
10. Close the app and open the project later without spending anything. Continue runs what is missing or failed. Redo rewrites the open section and keeps the old notes until the new ones validate.
11. Run Review and read the findings above each section, with a count in the section list and a report in `update-review.md`. A section whose board has not changed is not reviewed again.
12. Run Compare against another version and read what was changed, added and removed, with a report under `comparisons/`. Identical sections are not sent.
13. Run Compose and open the published PDF. A section whose board has not changed is not rewritten.
14. Export Markdown, Word or HTML and reveal the file in its folder.
15. Choose a light, dark or system theme.
16. See the tokens used in the session in the top bar.

## Decisions

- One Electron program in TypeScript. The main process reads documents, holds the key and calls the model. The window is a React page that receives model names, boards and findings, and never the key.
- The model caller is the Anthropic TypeScript SDK with the buyer's own API key. Replies are streamed. The model list and each model's effort levels come from the Models API for that key. A new install preselects Claude Opus 5.5.
- The key is encrypted with Electron `safeStorage`, which on Windows is the data-protection API tied to the Windows account, and written to the app's own data folder. Any program running as the same Windows user could ask Windows to decrypt it; that is how per-user protection works.
- The only network calls are to Anthropic: the model list on save, and the model during a run.
- Conversion of Word, Markdown, HTML and text happens in a hidden window with scripts off, an isolated session, and file access limited to the source's own folder. It prints a tagged PDF with an outline built from the headings.
- A page counts as text when it has at least 40 letters. When fewer than 80% of pages pass, the document is refused.
- Slicing follows the PDF outline. A section longer than 6 pages becomes consecutive 6-page chunks that keep its title. Without an outline the document becomes 4-page windows.
- Each model call for a section sends one JPEG per page, in order, and the extracted text stamped `--- PAGE N ---`. The image is the authority for meaning; the text layer is the authority for the spelling of code.
- A rejected reply (wrong shape, a page outside the section, a network error) is tried once more. A second rejection fails that section with a short reason and the run goes on.
- Distill adds nothing the document did not say. Compose may add a labeled gap, a current technique or an extra example. Review and Compare state the model's judgement and say so in the interface and in the reports.
- Review findings come from the model's own knowledge, with no web lookup. They are presented as leads to confirm.
- Compare re-slices both versions, pairs sections by title, and calls the model only for pairs whose text differs.
- The window opens no other windows and navigates nowhere. Its content security policy allows only its own files. Every request from the window is checked in the main process, and file reveals are limited to the project folder.
- A dialog traps focus, closes on Escape when it can be closed, and makes the page behind it inert.

The project folder:

```text
<document name>/book-manifest.json
<document name>/source.pdf
<document name>/boards/<section id>.board.json
<document name>/notes/<section id>.md
<document name>/figures/<section id>-<n>.jpg
<document name>/reviews/<section id>.review.json
<document name>/update-review.md
<document name>/comparisons/<other version>.json and .md
<document name>/composed/<section id>.chapter.json
<document name>/composed.pdf
<document name>/<document name>.md, .docx, .html
```

Board shape:

```json
{
  "schemaVersion": 1,
  "sectionId": "write-ahead-log",
  "sectionTitle": "Write-ahead log",
  "pageStart": 4,
  "pageEnd": 6,
  "points": [
    {
      "kind": "must-remember",
      "title": "Flush the log before memory",
      "explanation": "A write is durable only after the log is on disk.",
      "page": 4,
      "example": { "text": "The document's own outage example.", "page": 5 }
    }
  ],
  "code": [
    {
      "title": "put",
      "language": "rust",
      "page": 6,
      "source": "wal.append(key, val)?;",
      "notes": [{ "lines": "1", "why": "Disk is forced before memory changes." }]
    }
  ]
}
```

## Testing

Tests drive the real app through its window and check what the buyer can observe: accept or refuse, the section list, the files in the project folder, and what the viewer shows. Model calls use a stand-in that returns scripted replies, so the suite spends nothing and needs no key. The fixtures are a short booklet with an outline, a listing and a figure, a second version of it for Compare, a Markdown runbook for import, and small generated PDFs for refusals.

A real model call is checked by a person: one section of the booklet read against the booklet.

## Release

`npm run pack:release` builds an installer and a portable exe for 64-bit Windows. A pushed `vX.Y.Z` tag runs the checks on Windows and publishes both on the Releases page.

## Not in this version

Licence keys, payments and trials. Code signing. Automatic updates. macOS and Linux. OCR for scans. Web lookup to verify review findings. Editing notes in the app. Several documents in one run.
