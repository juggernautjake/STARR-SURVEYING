# Admin UI kit — `@/app/admin/components/ui`

The shared primitives for the admin. Import from here instead of re-rolling the same shapes inline
on each screen — that duplication is why an 84-route admin reads as 84 separately authored pages.

```tsx
import { LoadingState, EmptyState, ErrorState, SectionHeader, StatPill, SegmentedTabs, Toggle, Accordion, ModalFrame } from '@/app/admin/components/ui';
```

## What's in it

| Component | Use it for |
|---|---|
| `LoadingState` | A pending fetch. Spinner + label; `aria-live="polite"`. |
| `EmptyState` | A query that **worked and returned nothing**. Says what would put something there. Renders the shared `.admin-empty` (the one blessed empty state), so it matches the ~42 screens that use that markup raw — adopting it on one of those is a zero-visual-change swap. |
| `ErrorState` | A fetch that **failed** — `role="alert"`, shows the server message verbatim, offers retry. Not the same as empty. |
| `SectionHeader` | A titled section with optional count + action. |
| `StatPill` | A small status/metric pill (`tone`: neutral/…). |
| `SegmentedTabs` | Keyboard-accessible tab strip. |
| `Toggle` | Labeled on/off switch. |
| `Accordion` | A disclosure section (real `<button>`, `aria-expanded`). |
| `ModalFrame` | The shared dialog shell. |

Empty / failed / pending are three different answers to "where is my data" — keep them distinct
(see the notes in `primitives.tsx`). An error dressed as an empty state tells someone the list is
genuinely empty when we don't actually know.

## History & conventions

- Promoted from `app/admin/research/components/ui/` on 2026-12-24; that path is now a re-export shim,
  so existing research imports keep working. Repoint them to `@/app/admin/components/ui` when touched.
- Styles live in `primitives.css` and are imported by `primitives.tsx`, so a consumer **cannot forget
  to bring the styles** (a route-scoped sheet that a different route didn't import has bitten this repo
  three times). Class prefix is still `rui-`; a neutral rename is a cosmetic follow-up.
- Add a new shared primitive to `primitives.tsx` and it's exported automatically via `index.tsx`.
- All colours come from the design tokens (`--theme-*` / `--color-*`), so the kit follows the tenant theme.
