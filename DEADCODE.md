# Dead Code Cleanup Record

This record documents the cleanup performed for roadmap item 0.1. It is not a current, exhaustive dead-code inventory; files and responsibilities have been added since this cleanup.

## Summary

Cleanup status after roadmap item 0.1:
- Removed the unused `ConnectionDetails` and `TableItem` interfaces.
- Removed unused Gemini SDK wiring and the unused `GEMINI_API_KEY` / `APP_URL` configuration references.
- Removed the unused Express, Express types, and dotenv dependencies from the Vite-only scaffold; Express and dotenv are now intentional runtime dependencies for the standalone backend.
- Replaced the generic application title and removed hard-coded local database credentials from the initial UI state.

## Audit Finding at the Time

No additional source files or runtime functions were conclusively safe to remove within the scope of that audit.

## Verification Notes

The UI entry remains `src/main.tsx` -> `src/App.tsx`. The shared API remains active through `backend/api.ts`, hosted by the standalone server or mounted by the Vite adapter. Migration persistence is implemented in `migrationJobStore.ts`. `metadata.json` is retained because external tooling may consume it.

## Estimated Impact

Roadmap item 0.1 cleanup is implemented; see the dependency manifest and environment documentation for the removed scaffolding.
