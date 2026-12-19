# Project memory

## Product intent & audience

- **GradeVision**: Pokémon card pre-grading web app. Users upload card photos (front, optional back/close-up), get a graded report with sub-scores (centering, corners, edges, surface), estimated grade range, and a persistent history dashboard.
- Target users appear to be collectors wanting a pre-grading estimate before professional grading (e.g. PSA).
- Project is at "polished demo shell" stage: real product infrastructure, fully simulated grading core, honestly labeled "Demo Mode — Simulated Analysis" throughout the UI.

## Brand personality & voice

- Honest-about-limits: demo/simulated badges on analyzing page, report, upload, home, and footer.
- Confident, professional tone in report copy; grading-trading-card aesthetic.

## Visual design & UX direction

- React 18 + TypeScript + Vite, Tailwind CSS, lucide-react icons; no router (manual page switcher in `App.tsx`).
- Responsive done well: hamburger mobile menu, `grid-cols-1 → md:grid-cols-*` stacking, touch-friendly targets, click-to-browse fallback for drag-and-drop.
- Analyzing flow: ~4.4s multi-stage (4 × 1.1s timers) progress animation before showing results.
- 3-slot upload UI (front required, back/close-up optional) with previews and validation; report pages show sub-grade grids (4-col) and stats (3-col) that compress acceptably on mobile.
- Preferred pattern: keep demo labeling visible wherever simulated data is shown.

## Decisions, constraints & rationale

- **Backend**: Supabase — auth (email/password), Postgres `grading_reports` (RLS enabled, owner-scoped policies on all four ops, indexes on `user_id`/`created_at`), private `card-images` storage bucket (10 MB/MIME server limits, folder-ownership policies, 1-hour signed URLs).
- **Grading engine is simulated**: `src/lib/gradingEngine.ts` is a seeded pseudo-random generator; all scores, centering percentages (always sum to 100 by construction), and estimated grade ranges are random. Confidence is hardcoded to "Moderate"; defect arrays always empty. No CV, ML, model files, or inference calls exist.
- **No backend compute**: zero Edge Functions, no server-side processing; images are never pixel-analyzed.
- Persistence works (insert/list/delete/search); `.txt` report download is real but content simulated.
- Client-side image validation: type + 10 MB size limit; previews via object URLs (revoked on remove).
- Known technical issues: no URL routing (state lost on refresh); saved reports not openable from dashboard (write-only rows); orphaned uploads when report save fails; partial multi-image upload failures leave no cleanup/retry; no error boundary (missing Supabase env throws raw at module load); 2 trivial lint errors + 1 hook-deps warning; typecheck clean; minor defense-in-depth: anon grants on `grading_reports` could be revoked.
- User runs strict read-only audits before changes and requires explicit approval gates — maintain that workflow for future turns.

## Open questions & assumptions

- Assumption: real grading should ship incrementally — priority order agreed implicitly: (1) real CV centering measurement, (2) report detail view from dashboard, (3) URL routing/permalinks, (4) image quality gate (blur/glare/resolution), (5) vision-model corner/surface defect analysis. Roadmap phases: complete existing shell → first real intelligence (centering + overlay) → expand CV analysis (per-metric `is_demo` flags) → product depth (trends, comps, PDF export, Stripe tiers).
- Open: choice of vision approach (LLM vision API vs client-side model) undecided; monetization tier desired?; whether back/close-up images should feed analysis (currently unused).