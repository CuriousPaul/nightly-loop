# OpenClaw Cron Setup

This repository includes a real runner. OpenClaw automation should call the runner, not only load the skill text.

## Minimal Scheduled Command

```bash
node bin/nightly-loop-runner.js run \
  --target skills/nightly-loop/SKILL.md \
  --metric "clarity and safety" \
  --max-iterations 3 \
  --budget-tokens 30000
```

## Completion Artifacts

Every run creates:

- `memory/nightly-results.jsonl` - append-only result records
- `_nightly-loop/variants/<run-id>/` - isolated candidate files
- `_nightly-loop/briefings/<run-id>.md` - morning briefing
- `_nightly-loop/state/latest.json` - latest status for cron health checks

## Kill Switch

Create this file in the repo root before or during a run:

```bash
touch .nightly-loop-stop
```

The runner checks it before each iteration and stops cleanly.

## OpenClaw Cron Contract

Use the local OpenClaw cron UI or CLI to schedule a shell command equivalent to the minimal scheduled command above. The important contract is:

1. The cron invokes `node bin/nightly-loop-runner.js run`.
2. The target file is inside the workspace or repo.
3. The runner writes artifacts and never edits the source target.
4. A separate human approval step applies the kept variant if desired.

Do not mark a scheduled run recovered until the next actual scheduled execution writes a fresh `_nightly-loop/state/latest.json`.

## LLM-backed Runs

For real model-backed experiments, set adapter commands in the cron environment:

```bash
NIGHTLY_LOOP_VARIANT_CMD="./scripts/generate-variant-with-openclaw" \
NIGHTLY_LOOP_EVALUATOR_CMD="./scripts/evaluate-variant-with-openclaw" \
node bin/nightly-loop-runner.js run \
  --target skills/nightly-loop/SKILL.md \
  --metric "clarity and safety" \
  --max-iterations 3 \
  --budget-tokens 30000
```

The runner falls back to deterministic built-in generation/scoring if an adapter is not configured or returns invalid output.
