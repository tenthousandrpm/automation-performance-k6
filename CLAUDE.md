## Git workflow

- Every issue gets its own branch, created from an up-to-date `main` and named `<issue-number>-<short-slug>` (e.g. `12-smoke-tests`).
- Never commit directly to `main`. Before committing (including from `/implement`), check the current branch and create the issue's branch if needed.
- Changes reach `main` through a pull request whose body includes `Closes #<issue-number>`.

## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues, using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
