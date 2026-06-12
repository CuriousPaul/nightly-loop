# OpenClaw Cron Setup

This repository includes a real runner. OpenClaw automation should call the runner, not only load the skill text.

## Minimal Scheduled Command

```bash
cd /path/to/nightly-loop && \
node bin/nightly-loop-runner.js run \
  --workspace /path/to/nightly-loop \
  --target skills/nightly-loop/SKILL.md \
  --metric "clarity and safety" \
  --max-iterations 3 \
  --budget-tokens 30000 \
  --command-timeout-ms 120000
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
5. The job sets `--workspace` or changes directory into the repo before running.
6. The job sets `--command-timeout-ms` so adapter processes cannot hang forever.

Do not mark a scheduled run recovered until the next actual scheduled execution writes a fresh `_nightly-loop/state/latest.json`.

## LLM-backed Runs

For real model-backed experiments, set adapter commands in the cron environment. The script names below are placeholders; replace them with scripts that exist in your deployment:

```bash
NIGHTLY_LOOP_VARIANT_CMD="./scripts/generate-variant-with-openclaw" \
NIGHTLY_LOOP_EVALUATOR_CMD="./scripts/evaluate-variant-with-openclaw" \
node bin/nightly-loop-runner.js run \
  --workspace /path/to/nightly-loop \
  --target skills/nightly-loop/SKILL.md \
  --metric "clarity and safety" \
  --max-iterations 3 \
  --budget-tokens 30000 \
  --command-timeout-ms 120000
```

If no adapter is configured, the runner uses deterministic built-in generation/scoring. If adapters are configured, the runner defaults to strict mode: adapter failures, invalid output, and timeouts fail the run instead of producing a successful-looking fallback. Use `--allow-adapter-fallback` only for local prototyping.
