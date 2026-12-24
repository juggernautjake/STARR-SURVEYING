// app/admin/components/ui/index.tsx — the canonical admin UI kit.
//
// ONE import path for the shared admin primitives: `@/app/admin/components/ui`. New and restyled
// screens reach for these instead of re-rolling a loading spinner, an empty state or a status pill
// inline (the thing that made the admin read as dozens of separately authored pages).
//
// The primitives live in ./primitives (promoted from the research portal, 2026-12-24); ModalFrame
// is the existing shared dialog shell. Add new shared primitives to ./primitives and re-export here.

export * from './primitives';
export { default as ModalFrame } from './ModalFrame';
export type { ModalFrameProps } from './ModalFrame';
