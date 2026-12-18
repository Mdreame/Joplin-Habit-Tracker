# Joplin Habit Tracker

[中文文档](README.zh-cn.md)

Track your habits in Joplin notes with GitHub-style heatmaps. Embed a `habitmap` code block in any note to visualize your progress.

![Habit Tracker Screenshot](assets/habit-tracker-demo.webp)

## Features

- Embed heatmaps directly inside notes using fenced code blocks
- Three view types: full-year heatmap, monthly calendar grid, weekly row
- Click any cell to toggle a check-in; click again to remove it
- Supports multiple habits tracked independently
- Language setting: English / 中文
- Week start setting: Sunday / Monday
- Auto-created **Habit Tracker** notebook with one note per habit (`userData`), so the same habit is shared across all notes and syncs via Joplin Sync; each habit note shows a full-year overview at the top
- Light and dark theme support

## Installation

### Option 1 — Install from .jpl file (recommended)

1. Download the latest `.jpl` file from the [Releases page](https://github.com/Mdreame/Joplin-Habit-Tracker/releases)
2. In Joplin: **Preferences → Plugins → Install from file** (on mobile Joplin 3.1+: enable *Show advanced settings* in the Plugins screen first)
3. Select the `.jpl` file and restart Joplin

### Option 2 — Build from source

```bash
git clone https://github.com/Mdreame/Joplin-Habit-Tracker.git
cd Joplin-Habit-Tracker
pnpm install   # installs dependencies and builds automatically
```

The built artifact is in `publish/`. Install it via Option 1.

## Usage

### Basic syntax

Insert a fenced code block with the `habitmap` language identifier:

````markdown
```habitmap
habit: exercise
year: 2026
```
````

Switch to preview mode (or split view). The block renders as a heatmap. **Click any cell** to toggle that date's check-in status.

### Configuration fields

| Field   | Required | Description                                                 | Example            |
| ------- | -------- | ----------------------------------------------------------- | ------------------ |
| `habit` | Yes      | Habit name — used as the unique data key                    | `habit: exercise`  |
| `view`  | No       | View type: `year` / `month` / `week`. Default: `year`       | `view: month`      |
| `year`  | No       | Year to display. Default: current year                      | `year: 2026`       |
| `month` | No       | Month (1–12), used by `month` view. Default: current month  | `month: 5`         |
| `week`  | No       | ISO week number, used by `week` view. Default: current week | `week: 19`         |
| `title` | No       | Display title. Defaults to the value of `habit`             | `title: Daily run` |

### Year view (default)

Full-year heatmap with 53 week columns. Day-of-week labels (rows 1, 3, 5, 7) are shown on the left.

````markdown
```habitmap
habit: exercise
view: year
year: 2026
```
````

### Month view

Traditional calendar grid showing one month. Columns are labeled Sun–Sat (or Mon–Sun depending on the week-start setting).

````markdown
```habitmap
habit: exercise
view: month
year: 2026
month: 5
```
````

### Week view

A single week displayed as a horizontal row of 7 cells, each labeled with the day name and date.

````markdown
```habitmap
habit: exercise
view: week
year: 2026
week: 19
```
````

### Multiple habits and views in one note

Any number of `habitmap` blocks can be placed in the same note:

````markdown
```habitmap
habit: exercise
title: Daily exercise
```

```habitmap
habit: reading
view: month
title: Daily reading
```

```habitmap
habit: meditation
view: week
```
````

### Browsing history

Change `year`, `month`, or `week` to navigate historical data. All views share the same underlying dataset:

````markdown
```habitmap
habit: exercise
view: month
year: 2025
month: 12
```
````

## Settings

Open **Tools → Options → Habit Tracker** to configure:

| Setting        | Options         | Description                                                           |
| -------------- | --------------- | --------------------------------------------------------------------- |
| Week starts on | Sunday / Monday | Controls the first column of year view and first column of month view |
| Language       | English / 中文  | Switches month names, day labels, and subtitle format                 |

## Data storage

The plugin keeps a dedicated notebook named **Habit Tracker**, created automatically on first use. Each habit gets its own dedicated data note inside that notebook, created on the **first check-in** for that habit. Check-in data is stored in that note's **metadata (`userData`)** using Joplin's `joplin.data.userDataSet` / `userDataGet` / `userDataDelete` API; the note body only holds the annual overview and a short explanation.

- `habit: exercise` anywhere in any note, any notebook, resolves to the same `Habit Tracker / exercise` data note — so check-ins are shared across all references to the same habit.
- Different habit names (`exercise` vs `reading`) have separate data notes and are independent. Renaming `habit` in a block creates/uses a different habit note; keep the name consistent.
- One note can contain multiple `habitmap` blocks for different habits; each block resolves its own habit data note.
- Each habit data note starts with a `habitmap` block showing a full-year heatmap overview of that habit, followed by a short explanation, so opening the note gives you an at-a-glance yearly view (and you can also click cells there to check in).
- Data notes are looked up by an internal marker stored in their `userData`, not by title, so renaming them is fine. Do not delete them or move them out of the Habit Tracker notebook — deleting a data note deletes that habit's check-ins.
- Data is stored in the habit note's `userData` as one key per habit+date (`check.<YYYY-MM-DD>.<habit>`):

```text
Habit Tracker/                (notebook, auto-created on first use)
├── exercise                  (note, created on first check-in)
│   └── userData → check.2026-05-01.exercise: { v: "exercise", t: ... }
└── reading                   (note, created on first check-in)
    └── userData → check.2026-05-03.reading: { v: "reading", t: ... }
```

Logically this is equivalent to the old format:

```json
{
  "exercise": {
    "2026-05-01": 1,
    "2026-05-08": 1
  },
  "reading": {
    "2026-05-03": 1
  }
}
```

### Upgrading from older versions

Older versions stored all data globally in a separate note titled `__habit-tracker-data__` (as JSON in the body in 1.0.x, or in its `userData` in 1.1.x). On startup, 1.4.0+ reads the old data (including duplicate/conflict copies), creates the per-habit data notes under **Habit Tracker**, and copies the history into them. After all habits have been migrated successfully, the old `__habit-tracker-data__` note(s) are moved to the Joplin **Trash automatically** (soft delete — they can be restored from the trash if needed).

Upgrade the plugin on **all** devices before making new check-ins on any device that still runs an older version.

### Sync behavior

Joplin plugin settings are stored per device and are **not** synchronized. Each habit note's `userData` syncs with that note via Joplin Sync.

- Each habit+date has its own `userData` key, so concurrent edits on different dates do not overwrite each other.
- Before every write the latest habit note is re-read, so check-ins made on another device are not overwritten by stale data.
- Each device keeps a small local journal of unconfirmed check-ins per habit; if a sync conflict overwrites local `userData`, those check-ins are re-applied after sync.
- If duplicate habit notes or duplicate Habit Tracker notebooks appear (for example from two devices creating them before their first sync), the plugin merges their data by timestamp and cleans up the duplicates.
- Changes synced from other devices are picked up when the window regains focus, when the app returns to the foreground, and periodically while it is open.

**Requirements:** Joplin desktop 2.14+ / mobile 3.1+ (for the plugin `userData` API).

## Development

**Requirements:** Node.js ≥ 18, pnpm ≥ 9

```bash
pnpm install        # install dependencies
pnpm dist           # build the plugin
pnpm updateVersion  # bump version in package.json and manifest.json
```

To develop without reinstalling the `.jpl` each time: **Tools → Plugins → Developer options → Load development plugin**, then select the `dist/` directory.

## Project structure

````text
Joplin-Habit-Tracker/
├── api/                          # Joplin Plugin API type declarations
│   ├── index.ts                  # Re-exports the typed `joplin` global
│   ├── types.ts                  # Enums: ContentScriptType, SettingItemType, etc.
│   └── Joplin.d.ts               # Interface definitions for all joplin.* APIs used
├── src/
│   ├── manifest.json             # Plugin metadata (id, name, version, categories)
│   ├── index.ts                  # Plugin entry point:
│   │                             #   - settings, MarkdownIt script registration, messages
│   │                             #   - Habit Tracker notebook + per-habit data notes
│   │                             #   - userData storage, legacy migration, sync journal
│   └── contentScript/
│       ├── habitmap.ts           # Markdown-it plugin (server-side renderer):
│       │                         #   - intercepts ```habitmap fenced blocks
│       │                         #   - parses config (habit, view, year, month, week, title)
│       │                         #   - outputs the container HTML with data-* attributes
│       ├── habitmap-runtime.js   # Browser-side runtime (loaded as a renderer asset):
│       │                         #   - fetches data and settings via webviewApi.postMessage
│       │                         #   - builds year / month / week grid DOM
│       │                         #   - handles cell click → toggle → re-render
│       │                         #   - watches for new containers via MutationObserver
│       └── habitmap.css          # Styles for all three views + dark mode support
├── plugin.config.json            # Lists habitmap.ts as an extra script to compile
├── webpack.config.js             # Official Joplin plugin build script
├── tsconfig.json                 # TypeScript compiler options
└── package.json                  # Dependencies and build scripts
````

## License

MIT
