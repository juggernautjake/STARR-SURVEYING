// app/admin/research/components/ui/index.tsx — SHIM.
//
// This kit was promoted to the shared admin location (app/admin/components/ui) on 2026-12-24 so the
// whole admin can use it, not just the research portal. The research tabs import these from
// `../components/ui`; this re-export keeps those imports working from their original path.
//
// New code should import from `@/app/admin/components/ui` directly. When the research tabs are next
// touched, repoint them and this shim can go.

export * from '@/app/admin/components/ui/primitives';
