# Design system

The palette is built on four anchors (charcoal, sand, the accent and crimson),
with every surface, semantic token and chart colour derived from them. Only the
accent changes from one plugin to the next.

Tokens live in `packages/ui/src/styles/tokens.css`. That file is the source of
truth for every value; this document explains the roles. The upstream shaped
primitives live in `packages/ui/src/ui/`, the design system layer in
`packages/ui/src/ds/`, and the app's own shared components in
`packages/ui/src/app/components/`. Feature code consumes tokens through
Tailwind utilities and never hardcodes a palette colour.

The token file also carries a block of `@custom-variant` declarations at the
top (`data-open`, `data-closed`, `data-checked` and so on). The shadcn
primitives are generated against them, and they normally arrive with the
shadcn CLI's own stylesheet, which this app does not take as a dependency.
Without them a class such as `data-horizontal:flex-col` silently does nothing.

## Palette anchors

| Name | Value | Role |
| --- | --- | --- |
| Charcoal | `oklch(0.2892 0.0056 271.22)` | Ink in light, page in dark. The dark neutral ramp derives from it. |
| Sand | `oklch(0.8469 0.0720 69.35)` | Warm paper. The light neutral ramp and soft cautions derive from it. |
| Accent | oklch hue `250` | Brand. Primary actions, the app mark, the focus ring, links that carry weight. The one value a plugin changes. |
| Crimson | `oklch(0.4930 0.1867 20.88)` | Destructive only, so an action that destroys never looks like an ordinary one. |

Positive is a sage teal at hue 175, picked away from crimson so good and bad
never read alike.

Neutrals are not pure grey. Light neutrals carry sand's warm hue (70), dark
neutrals carry charcoal's cool hue (271), so each theme sits on one axis.

## Changing the accent

A plugin picks one oklch hue and replaces `250` wherever the token file uses
it: `--primary`, `--ring`, `--thread`, `--chart-1` and the three
`--sidebar-*` tokens that follow them, in both `:root` and `.dark`. Keep the
lightness and chroma of each token and change the hue alone, then check the
primary button and a text link in both themes. A very light hue (yellow, lime)
needs a darker `--primary` in light theme to carry white text.

## Semantic tokens

Each pair is defined per theme in `:root` and `.dark`, then exposed as a
Tailwind colour through the `@theme inline` block. Availability follows the
usual utilities: `bg-*`, `text-*`, `border-*`, `ring-*`, plus opacity
modifiers such as `bg-positive/10`.

| Token | Utility | Use for |
| --- | --- | --- |
| `--thread` | `thread` | The brand colour as text or a small mark. Lifted in dark so it stays legible on charcoal. `--primary` holds the accent as a fill. |
| `--positive` | `positive` | Good outcomes, a passed check, high confidence. Sage teal. |
| `--negative` | `negative` | Bad outcomes, a failed check, low confidence. Crimson in light, toward coral in dark. |
| `--warning` | `warning` | Medium confidence and other soft cautions. A deepened sand in light, sand itself in dark. |
| `--destructive` | `destructive` | Destructive controls. Crimson in light, coral in dark. |

Every token above has a `-foreground` companion for text placed on top of it,
for example `bg-positive text-positive-foreground`.

The shadcn names are all present: `background`, `foreground`, `card`,
`popover`, `primary`, `secondary`, `muted`, `accent`, `destructive`, `border`,
`input`, `ring` and the `sidebar-*` set. Charts run `--chart-1` through
`--chart-5`: the accent, coral, sand, sage and charcoal. Dark theme lifts each
one so it reads on the charcoal page.

`--radius` is `0.625rem`, and the `--radius-sm` to `--radius-4xl` steps are
multiples of it.

## Type

`--font-sans` names the system sans stack outright
(`ui-sans-serif, system-ui, -apple-system, ...`). There is no web font: the
app makes no network request for one. Never write
`--font-sans: var(--font-sans)`. A self reference is invalid and drops the
whole app to the browser's default serif.

## Light theme

- The page is warm paper. Cards and popovers are near white, so they lift off
  the page without a shadow.
- Foreground is charcoal. Muted text is a warm mid grey.
- `secondary`, `muted` and `accent` are sand to charcoal mixes.
- Borders and inputs are warm tinted rather than grey. The ring is a soft
  version of the accent.
- `--primary` is the accent, dark enough to carry near white text.
- The sidebar is brighter than the page.

## Dark theme

- The page is a step under charcoal, cards a step over, popovers a step over
  that. The sidebar sits between page and cards.
- Foreground is warm paper. Borders and inputs are translucent white, so they
  follow whatever surface they sit on.
- `--primary` is the accent lifted a touch so it reads on charcoal, with near
  white text on top.
- Semantic colours are lifted versions of their light counterparts.

The theme is the `.dark` class on `<html>`, set by `app/theme.tsx`, stored
under the localStorage key `seedling.theme`, with the system preference as the
fallback.

## Primitives

`packages/ui/src/ui/` holds the upstream shaped primitives: alert, button,
card, checkbox, dialog, input, label, popover, scroll-area, select, separator,
skeleton, table, tabs, textarea and tooltip.

`packages/ui/src/ds/` composes them:

| Primitive | Usage |
| --- | --- |
| `SectionCard` | `<SectionCard title="Notes" description="..." action={<Button />} footer={<Button />}>{children}</SectionCard>`, the card with a titled header and an optional footer for actions. |
| `StatCard` | `<StatCard label="Notes" value={42} hint="All time" />`, the count card for an overview. |
| `StatRow` | `<StatRow label="Added this month" value={7} hint="Since the 1st." />`, the label left, value right row for stacked figures in a rail or card. |
| `EmptyState` | `<EmptyState icon={<Inbox className="size-6" />} title="Nothing here yet" description="..." action={<Button />} />`; `size="sm"` fits narrow cards. |
| `KbdChip` | `<KbdChip>Cmd</KbdChip>` for keyboard hints. |

`packages/ui/src/app/components/` holds what the shell and every screen share:

| Component | Usage |
| --- | --- |
| `page-header` | The title, description and actions at the top of a screen. |
| `states` | `Loading`, `Spinner`, `Failure` and `Thin`. `Failure` says what happened. `Thin` reads "not enough yet" where there is too little data for a figure. |
| `confirm` | `ConfirmDialog`, in front of every destructive action. |
| `updates` | The update line in the rail foot and the Updates section in Settings. |
| `logo` | The mark, inline SVG. |
| `palette` | The optional Cmd+K palette. |

## Conventions

- Positive is sage teal (hue 175), not green. Do not reach for `emerald-*`,
  `green-*`, `red-500` or `amber-*` classes. Use `positive`, `negative` and
  `warning`.
- `ui/*` stays upstream shaped. The `ds/` layer composes those primitives or
  plain elements, it does not edit them.
- No status pills or badges. A count is a plain number.
- Plain full sentences in every label, error and empty state. No em-dashes and
  no en-dashes.
- Say what goes over the network at the place where it happens.
- The UI imports no workspace package. It talks to the host over HTTP only.

## Optional plugin hooks

This is not about the look of the app, but it is a design decision every
plugin makes, so it is recorded here. `hooks/hooks.json` ships one hook,
`SessionStart`. `scripts/plugin-bootstrap.mjs` already accepts two more
events, and a plugin that needs them adds an entry for each beside
`SessionStart`:

| Hook | Event argument | Timeout | A use for it |
| --- | --- | --- | --- |
| `SessionStart` (shipped) | `session-start` | 10 | Build a fresh install in the background, add context for the session, offer an update when the owner turned the check on. |
| `PreCompact` | `pre-compact` | 5 | Ask the compaction summary to carry something forward, such as a reminder to save what the session decided. |
| `SessionEnd` | `session-end` | 5 | Mark a finished session, for work a later session picks up. |

The entry for either has the same shape as the shipped one, without a
`matcher`:

```json
"PreCompact": [
  {
    "hooks": [
      {
        "type": "command",
        "command": "node \"${CLAUDE_PLUGIN_ROOT}/scripts/plugin-bootstrap.mjs\" hook pre-compact 2>/dev/null || true",
        "timeout": 5
      }
    ]
  }
]
```

Rules for all three:

- The bootstrap passes the event to `seedling hook <event>` and gives it 9
  seconds at session start and 4.5 seconds otherwise. Past that the hook says
  nothing.
- A hook always exits 0 and never fails the session. Its stdout is the hook
  payload or nothing.
- A hook only reads, or writes what the owner already agreed to. It never
  reaches the network by itself.
- The CLI has to handle the event too: `seedling hook pre-compact` and
  `seedling hook session-end` answer nothing until a plugin writes them.
