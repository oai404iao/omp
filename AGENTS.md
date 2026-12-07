# OMP Pi Extensions

Private pnpm release workspace for TypeScript/ESM Pi extensions. Run `pnpm run ci` before a PR (or `pnpm --filter @oai404iao/<pkg> run check` during development).

- Do not run live model or notification endpoints, publish packages, dispatch release workflows, or modify `release-locks/` without explicit authorization.
- Never add real credentials, provider secrets, or private endpoints, and do not install extensions or modify host Pi/tmux settings.
- Preserve upstream provenance and license/adaptation notices when editing adapted code.
