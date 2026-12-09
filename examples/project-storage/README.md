# Project-owned CI and build configuration (manual integration)

Copy/adapt only after reviewing. In a GitHub repository, put the example workflow in
.github/workflows/ai-context-project-storage.yml on the protected base branch.
Replace REVIEWED_FULL_COMMIT_SHA with the actual reviewed ai-context release commit.
Enable a required check through a trusted workflow/ruleset; initial setup PR may need
an explicit exemption. This is intentionally not installed by npm or init.

The example uses pull_request_target only to run the base-branch workflow with
contents: read, no secrets, and checks out PR files as **data only**. Never execute
scripts, install project dependencies or load Actions from that untrusted checkout.
The validator runs from a separate trusted install, with no repository write token.
If you cannot enforce this boundary, use your own isolated CI instead.
Do not add write permissions or secrets to this workflow.

Build exclusions are project specific:
- Docker: add .ai-context/ to the existing .dockerignore, and prefer COPY allowlists.
- npm: set a package.json files allowlist, and verify npm pack --dry-run.
- Frontend/static/serverless: only deploy explicit build outputs, never the entire repo.
- Verify built/deployed archives and use independent secret scanning.
