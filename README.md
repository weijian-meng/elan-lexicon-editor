# ELAN Lexicon Editor

Desktop editor for creating, reviewing, and saving XML lexicon files that follow the ELAN lexicon schema. It lets you work directly with lexicon files without opening ELAN itself or an associated transcription file.

The app is built with Tauri 2, a Rust backend, and a lightweight vanilla TypeScript/DOM front end, so it should remain practical on older machines.

![ELAN Lexicon Editor main window](docs/assets/main-window.png)

## Why this app?

This app is designed to reduce the friction in the lexicon-editing and interlinearization workflow with ELAN, especially in collaborative projects. Instead of creating/maintaining a separate document in another program (e.g. SIL Toolbox or FLEx) and importing it back and forth, you can edit the lexicon XML directly. While ELAN has a built-in lexicon editor, it is not a standalone app, and does not fare well with version-controlled, collaborative workflows. This app interacts with the native XML format following ELAN's lexicon schema.

Here are the main quality-of-life improvements:

- Lightweight, standalone desktop app that can run on old hardware, with a modern and clean UI;
- Highly consistent cross-platform behavior and UI, and potential for quick iterative development without having to build separately for each platform;
- Built-in semantic diff for human-friendly version control and change tracking, especially if the file is stored in a git repo.

ELAN is designed to work with a "managed" lexicon file. It stores the lexicon file in a hidden directory in the file system. This is in principle not designed for collaborative editing, since edits to the copy managed by ELAN will not automatically propagate to the original file.

To mimic a "referenced" lexicon, you need to store the lexicon file elsewhere (e.g. in a shared git repo) and create a symbolic link to it in the hidden directory, which tricks ELAN into thinking that it is managed. This is undocumented in the ELAN manual, but works fine in the maintainer's tests.

## Features

- Split-pane UI: sortable lexicon table + entry editor with multi-sense support
- Custom lexical sort order (header `sort-order` tokens)
- Custom fields at entry/sense level (`custom-fields.field-spec`)
- Semantic change tracking against disk or git `HEAD`, useful when lexicon files live in a git repository
- XML round-trip with stable child ordering and forced array fields

Optional field grouping and variant metadata displays are configured by
`.lexicon-view.json` in the same folder as the lexicon XML file. The app loads
this file when opening the lexicon; reopen the lexicon after changing it.
Applying Display Options saves the visible columns and expanded-cell setting in
the same file under `table`. Lexicons in the same folder share these preferences.

Under **Display Options → Table**, expand Entry or Sense to choose individual
columns. Checking a parent selects its children. Clear individual children to
keep just the columns you need. A dash marks a partially selected group.
**General** controls text size across the app.

In **Display Options → Entry Editor**, choose **Cards (legacy)** for the original
layout, **Tree** for a continuous outline, or **Cards with tree lines** for
separate entry and sense cards with connectors for nested fields. The editor
layout and lexicon text size are saved locally and apply across lexicons.
New installations use Cards (legacy).

## Saving and recovering work

**Save** checks the generated XML, entry and sense IDs, and sense order before
writing. Duplicate or missing IDs block saving. **Save Anyway** lets you keep a
work in progress with missing lexical units, senses, grammatical categories or
glosses. These checks cover common structural errors and incomplete entries.
They do not perform full XML Schema validation.

The editor writes a temporary file alongside the destination and replaces the
destination in one step. Saving through a symbolic link preserves the link.
If another program changes the original file, the editor detects the conflict
when you save. **Review Changes** compares against the file on disk when it is
available. **Save a Copy** switches the editor to a new filename and leaves
the original alone. Avoid simultaneous writes from multiple programs.

New, Open and Close offer to save, review or discard pending changes.
Canceling the file picker keeps the current document open.

While editing, the desktop app periodically writes a recovery copy to the
`recovery` folder in its local application data directory. It contains the
working lexicon and pending spelling metadata in unencrypted JSON. The most
recent edits may be missing if the app stops before the next snapshot.
After an interruption, choose **Recover** to reopen the edits, **Later** to
keep the copy for another launch, or **Discard** to remove it. Recovery leaves
the original XML untouched until you save. Undo history is session-only.
A successful save with no pending changes or an intentional discard clears
the recovery copy.

## Prerequisites

- Node.js 18+ (tested with Node 20)
- Rust stable toolchain with Cargo

## Getting Started

```bash
npm install

# Front-end only (Vite):
npm run dev

# Full app with Tauri backend:
npm run tauri dev
```

- The front-end entry point is `ui/src/main.ts`; backend command wiring starts in `src-tauri/src/main.rs`.

## Build and Package

```bash
# Type-check and build UI assets to dist/
npm run build

# Build native bundles (outputs under src-tauri/target/release/bundle)
npm run tauri build
```

Release packaging is currently focused on macOS and Windows desktop bundles.

## Testing

```bash
node --test         # Frontend behavior, including Windows sidecar paths
cargo test -p app   # Runs Rust tests (XML utilities, etc.)
```

## Project Structure (key paths)

- `ui/src/main.ts` — wires modules, tracks `currentLexicon/currentFilePath/isModified`, invokes backend commands
- `ui/src/LexiconTable.ts` — table rendering, sorting, display options
- `ui/src/EntryEditor.ts` — entry/sense editing, custom fields, autocomplete
- `ui/src/DiffViewer.ts` — diff UI + restore/delete actions
- `ui/src/ConfigDialog.ts` — header metadata and custom field specs
- `src-tauri/src/lexicon/` — internal lexicon core boundary for XML parse/build, normalization, diffing, and lightweight validation
- `src-tauri/src/source.rs` — app-local disk/git/working-object lexicon source resolution

## Change notes

Run these commands from the repository root. They read committed Git history and
print Markdown. No separate changelog file needs updating.

```sh
# All unreleased work since the latest version tag, including development changes
npm run notes

# Changes between any two commits or tags, excluding the first and including the second
npm run notes -- v0.3.0-beta.10 v0.3.0-beta.11

# Preview the release body for HEAD, even when HEAD is already tagged
npm run notes -- --release
```

Write a short [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/)
subject describing the effect on users. Use `feat:` for additions, `fix:` for
fixes, and `!` or a `BREAKING CHANGE:` footer for incompatible changes. An
optional scope identifies the affected area. For example, a single commit
with two user-visible changes could read

```text
feat(editor): restore deleted entries from the table

Release-note: fix: Clear the unsaved marker when edits cancel out.
```

The subject is included automatically. Each optional `Release-note:` line adds
one more item. Keep these lines in the final commit message when squash merging.
Older plain-language subjects still appear. Merge commits are skipped.
Development commits (`build`, `chore`, `ci`, `docs`, `refactor`, `style`, `test`)
appear in previews but are omitted from releases unless marked as breaking.

GitHub Actions shows a **Change notes** run summary for each branch push and
pull request. Pushes cover all unreleased commits, while pull requests cover
only commits unique to that PR. Pushing a version tag matching the package version includes the generated
notes in the GitHub release. Tags with a prerelease suffix such as
`v0.4.0-beta.1` or `v0.4.0-rc.1` produce prereleases. A plain version tag
such as `v0.4.0` produces a regular release. The baseline is the closest
`v<number>...` tag on the first-parent history, including beta tags.

## CI

- Workflow: `.github/workflows/build-binaries.yml`
  - Trigger: manual or tags `v*`
  - Builds Tauri bundles for macOS Apple Silicon, macOS Intel, and Windows
  - Uploads artifacts from the platform-specific `src-tauri/target/<target>/release/bundle` directories

## Data Notice

This repository intentionally does not include real lexicon data. The app can
create a blank ELAN-compatible lexicon directly, and you can open your own
ELAN-compatible lexicon XML files.

## AI Assistance

The maintainer designed the app behavior and UI direction, reviewed the code, tested the app, and is responsible for the final design decisions and releases. Coding assistance was provided by AI tools including Cursor, Claude, Antigravity, and OpenAI Codex at various stages.

The app comes with no warranty. Back up your data and use it at your own risk.

## License

MIT. See `LICENSE`.
