# Notebook Navigator Companion Plugin

Notebook Navigator Companion Plugin is a local Obsidian companion plugin for Notebook Navigator.

It currently adds four behaviors:

1. Parent-tag rollup: when you select a parent tag in Notebook Navigator, the note list is forced to include notes tagged with that parent tag and notes tagged with descendant tags.
2. Optional visual relation lines for nested tags, configurable in the plugin Settings tab (and via command palette toggles) for solid or dotted lines.
3. Frontmatter tag click behavior: choose whether clicking a frontmatter `tags` value uses Obsidian search (default) or jumps directly to that tag in Notebook Navigator.
4. Optional Ctrl+N auto-tagging: when enabled, notes created with `Ctrl+N` inherit the currently selected Notebook Navigator tag into frontmatter `tags`.

Example:

| Selected tag | Included notes |
| --- | --- |
| `#process` | `#process`, `#process/benefits`, `#process/anything/deeper` |

## Why this exists

Notebook Navigator has an internal descendant-note preference, but that state can drift or the toolbar button can be hidden. This companion plugin watches Notebook Navigator tag selection and turns descendant notes on automatically.

The companion approach is update-safe because it does not edit Notebook Navigator's bundled files.

## Install from a release

1. Download `notebook-navigator-companion-plugin.zip` from the latest GitHub release.
2. Extract it into your vault at `.obsidian/plugins/notebook-navigator-companion-plugin`.
3. Restart Obsidian or reload community plugins.
4. Enable **Notebook Navigator Companion Plugin** in Settings, Community plugins.

## Development

This project follows the Obsidian plugin build model from the official sample plugin:

- TypeScript source is in `src/main.ts`.
- `esbuild.config.mjs` bundles the plugin to `main.js`.
- `manifest.json` describes the plugin to Obsidian.

Install dependencies:

```powershell
npm install
```

Build:

```powershell
npm run build
```

Watch during development:

```powershell
npm run dev
```

## Reapply or repair after Notebook Navigator updates

Notebook Navigator updates should not remove this plugin. If parent-tag rollup stops working after a Notebook Navigator update:

1. Confirm this plugin is still enabled in Obsidian.
2. Confirm Notebook Navigator is enabled.
3. Run `Notebook Navigator Companion Plugin: Enable tag descendant rollup now`.
4. Open **Settings → Community plugins → Notebook Navigator Companion Plugin** to manage all companion behavior:
   - Show subtag notes in parent tags (core rollup behavior)
   - Dim tags outside the focused tree (optional)
   - Frontmatter tag click behavior (search or Notebook Navigator navigation)
   - Auto-tag new Ctrl+N notes from selected tag
   - Add delete icon to quick actions (optional trash action on file rows)
   - Relation line controls (enable/disable, style, color contrast)
5. Use relation-line commands as needed:
   - `Notebook Navigator Companion Plugin: Set relation lines to solid`
   - `Notebook Navigator Companion Plugin: Set relation lines to dotted`
   - `Notebook Navigator Companion Plugin: Enable relation lines`
   - `Notebook Navigator Companion Plugin: Disable relation lines`
6. If the notice says Notebook Navigator no longer exposes descendant-note controls, update `src/main.ts` to match Notebook Navigator's new API or DOM selector.

Integration points to check:

| Integration point | Current value |
| --- | --- |
| Notebook Navigator plugin ID | `notebook-navigator` |
| Tag row selector | `.nn-tag` |
| Selected tag selector | `.nn-tag.nn-selected` |
| API methods | `getUXPreferences()` and `setIncludeDescendantNotes(true)` |
| Relation line classes | `body.nncp-relation-lines` and `body.nncp-relation-lines-dotted` |

## Release automation

The GitHub Action in `.github/workflows/release.yml` builds the plugin on every push and pull request.

On every push to `main`, it also publishes a prerelease named `continuous` with the compiled plugin zip. On version tags like `v1.0.0`, it publishes a normal release for that tag.
