---
name: learning-activator
description: Inspect evaluated project learning candidates and verify manual approval, PR CI, merge and rollback. Never approve or merge on behalf of the operator.
---

# Learning Approval & Activation

This pilot is a local audit gate, not a GitHub enforcement mechanism. Read the package Self-Improvement README
and the actual immutable proposal, review and evaluation. Use the retained clean baseline checkout
and authenticated read-only GitHub CLI access. Do not copy private task reports or review evidence to GitHub.

1. Run `npx --no-install ai-context activation preview --proposal=ID`. Require PASS_FOR_APPROVAL and
   exact remote configured base branch equal to the evaluation baseline. Explain the exact diff, measured improvement,
   risks and limits, including every new evidence artifact in the candidate. With shared storage,
   require the exact two-commit structure (one reviewed target change, then bound preparation report
   and optional prior-task feedback). If prerequisites fail, stop; do not generate substitute evidence.
2. The human operator alone runs approve, reject or cancel interactively in their local terminal,
   typing the corresponding verb and full candidate SHA. Do not perform this action for them,
   simulate TTY input, write a receipt or claim their identity. Rejection and cancellation are final
   for that evaluated candidate. Close an open linked PR manually before cancellation.
3. After approval, the human operator creates the PR from the exact evaluated candidate commit to
   configured base branch. No rebases, extra commits, automated pushes or merges. Link the actual PR with
   `link --proposal=ID --pr=N`; require successful `ready --proposal=ID` before manual merge.
   If configured base branch changes, re-review and re-evaluate. If CI or GitHub metadata is missing, abstain.
4. The human operator merges in GitHub. Fetch configured base branch locally; from the retained clean baseline checkout,
   use `activate --proposal=ID` to verify the merged tree, ancestry, PR and CI receipt.
   A recorded activation is historical evidence, not proof the rule is still unchanged today.
5. For rollback, use `prepare-rollback --proposal=ID` from the retained baseline. On a separate
   branch from the returned current main SHA, restore only the original target. In shared storage,
   start a preparation task first; commit the restoration and then its bound report in a second commit.
   Use `preview-rollback --proposal=ID --head=SHA`. The human alone runs `approve-rollback` with
   the same options and types APPROVE ROLLBACK plus the full final SHA at a local TTY. The operator
   creates the PR after approval. Require `ready-rollback --proposal=ID --pr=N --head=SHA` before
   human merge. Fetch configured base and record with `rollback --proposal=ID --pr=N --head=SHA`.
   Never overwrite later changes or delete evidence. Use `history` for receipts.

All commands above are subcommands of ai-context activation. Workflow and local learning
infrastructure proposals are out of scope for this pilot. The local confirmation is procedural,
not authenticated human identity. GitHub user-type actor does not exclude service accounts.
The CLI reads GitHub and writes immutable local events only; it cannot prevent out-of-band merges.
Never make an activation or rollback claim without verified receipts.
