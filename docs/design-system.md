# Sourcebound Design System (v2)

Calm, precise, document-first research workspace. Neutral paper/slate surfaces, one restrained teal accent, generous whitespace, and first-class trust signals (status, version, citations, honest refusals).

## 1. Design Tokens (CSS Variables)

| Token | Light | Dark | Purpose |
|---|---|---|---|
| `--bg-canvas` | `#F8F7F4` | `#0E1113` | App background |
| `--bg-surface` | `#FFFFFF` | `#161B1F` | Cards, panels, sidebar |
| `--bg-subtle` | `#F1EFEA` | `#1E252B` | Secondary fills, hover, refusal card |
| `--border-subtle` | `#E4E1DA` | `#2A323A` | Hairline dividers |
| `--border-strong` | `#C9C4B9` | `#3B4652` | Inputs, focusable borders |
| `--text-primary` | `#18181B` | `#F4F4F5` | Headings, body copy |
| `--text-secondary` | `#52525B` | `#A1A1AA` | Metadata, helper text |
| `--text-muted` | `#71717A` | `#71717A` | Placeholders, timestamps |
| `--accent` | `#0F766E` | `#2DD4BF` | Primary CTA, active focus, citation link |
| `--accent-hover` | `#115E59` | `#14B8A6` | Hover state |
| `--accent-fg` | `#FFFFFF` | `#082F2C` | Text on accent |
| `--accent-soft` | `#CCFBF1` | `#134E4A` | Selected citation / active chip tint |
| `--status-ready` | `#15803D` | `#4ADE80` | Ready badge |
| `--status-warn` | `#B45309` | `#FBBF24` | Processing / Updating badge |
| `--status-danger` | `#B91C1C` | `#F87171` | Failed / Delete destructive |

### Typography, Spacing, Radii, Shadows, Motion
- **Fonts (self-hosted via `next/font/google`):** `Inter` (`--font-sans`), `JetBrains Mono` (`--font-mono`).
- **Type scale:** `12px` (meta/badges), `14px` (body/controls), `16px` (section headings), `20px` (workspace title), `28px` (auth hero).
- **Spacing (4/8px grid):** `4px`, `8px`, `12px`, `16px`, `24px`, `32px`.
- **Radii:** `6px` (`--radius-sm`), `10px` (`--radius-md`), `14px` (`--radius-lg`), `9999px` (pills).
- **Shadows:** `--shadow-sm: 0 1px 2px rgb(0 0 0 / 0.05)`, `--shadow-md: 0 8px 24px rgb(0 0 0 / 0.10)`.
- **Motion:** `--duration-fast: 150ms`, `--duration-base: 200ms`, `--ease-out: cubic-bezier(0.16, 1, 0.3, 1)` (disabled under `prefers-reduced-motion: reduce`).

## 2. Components

- `ThemeProvider` / `ThemeToggle`: `light | dark | system` persisted in `localStorage` with inline `<head>` script preventing FOUC.
- `ToastRegion`: Non-blocking `aria-live="polite"` feedback stack.
- `AuthSplitLayout`: 2-column split for `/login` and `/signup` with trust points and password visibility toggle.
- `AppShell`: 3-pane desktop layout (sidebar, chat, collapsible source panel) + 390px mobile drawers/sheets.
- `DocumentLibrary`: Upload dropzone with limits, per-file progress, skeleton loader, status/version badges, kebab menu.
- `ChatWorkspace`: Auto-scrolling message list, `SafeMarkdown`, streaming caret + stop button, autosizing composer (`Enter` sends, `Shift+Enter` newline), inline citation chips with hover preview, calm refusal card.
- `CitationPanel`: Source inspector showing document name, version, page, and highlighted snippet.
- `ConfirmDialog`: Focus-trapped modal for delete/account-delete/duplicate-name choices (`Escape` closes).

## 3. ASCII Wireframes

### Auth (`/login`, `/signup`)
```text
+-----------------------------------+-----------------------------------+
|  Sourcebound                      |  Sourcebound                      |
|  "A careful research tool."       |  Sign in                          |
|                                   |  Email    [_____________________] |
|  [✓] Every answer cites its source|  Password [_______________][eye]  |
|  [✓] Your documents stay private  |  [         Sign in             ]  |
|  [✓] Delete means gone            |  [ Sign in as test user        ]  |
+-----------------------------------+-----------------------------------+
```

### Desktop App Shell (1360px)
```text
+----------------------+--------------------------------+----------------------+
| Sourcebound  [Theme] | Conversation [v]  [New chat]   | Source [x]           |
+----------------------+--------------------------------+----------------------+
| [ Upload PDF ]       |  User: Who leads North America?| sample-tables.pdf    |
| Drop PDF (25MB/300p) |                                | v1 · Page 2          |
|                      |  Assistant:                    | +------------------+ |
| * sample-tables.pdf  |  Elena Vance leads North       | | | Region | ... | | |
|   v1 · 10p [Ready][⋮]|  America... [1 sample.. v1 p.2]| | | North America  | | |
|                      |                                | +------------------+ |
|                      |  +--------------------------+  |                      |
| alice@... [Sign out] |  | Ask a question... [Send] |  |                      |
+----------------------+--------------------------------+----------------------+
```

### Mobile (390px)
```text
+--------------------------------------+
| [≡ Docs]  Sourcebound       [Theme]  |
+--------------------------------------+
|  User: Who leads North America?      |
|  Assistant: ... [1 sample.. v1 p.2]  |
|  (Tap chip -> Citation Bottom Sheet) |
+--------------------------------------+
| [ Ask a question...         ] [Send] |
+--------------------------------------+
```

