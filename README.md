# nightly-loop — Autonomous Experiment Loop Runner for OpenClaw

> Karpathy's autoresearch paradigm, packaged as an OpenClaw skill plus a runnable local runner.

## What It Does

This repo contains both:

- an OpenClaw skill that explains the nightly-loop workflow
- a CLI runner that actually executes isolated experiment loops

The runner can be called manually or by an OpenClaw cron job. It:

1. **Measures a baseline** against the original target
2. **Generates candidate variants** in an isolated folder
3. **Scores each candidate** against the same metric
4. **Records keep/discard results** to JSONL
5. **Writes a morning briefing** with the best candidate

The original target file is never modified automatically. A human reviews and applies the kept candidate.

By default the runner uses deterministic built-in variant generation and scoring so it can run anywhere.
For real OpenClaw/LLM-backed experiments, connect external commands with `NIGHTLY_LOOP_VARIANT_CMD` and `NIGHTLY_LOOP_EVALUATOR_CMD`.

## Quick Start

```bash
# Verify the runner
npm test

# Run a small smoke test
npm run smoke

# Or call the runner directly
node bin/nightly-loop-runner.js run \
  --workspace "$(pwd)" \
  --target skills/nightly-loop/SKILL.md \
  --metric "clarity and safety" \
  --max-iterations 3 \
  --budget-tokens 30000 \
  --command-timeout-ms 120000
```

## OpenClaw Automation

Skill installation makes the workflow invocable, but it does not schedule runs by itself.
For automatic overnight execution, schedule the runner with OpenClaw cron.

```bash
# Manual skill install
cp -r skills/nightly-loop ~/.openclaw/workspace/skills/

# Verify skill discovery
openclaw skills check
```

Cron should call:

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

See `docs/openclaw-cron.md` for the cron contract.

You can also keep the scheduled settings in JSON:

```bash
node bin/nightly-loop-runner.js run --workspace "$(pwd)" --config examples/nightly-loop.config.json
```

## LLM Adapter Hooks

The runner sends JSON on stdin to adapter commands.

Variant command input:

```json
{"original":"...","iteration":1,"metric":"clarity","target":"skills/demo/SKILL.md","mode":"skill"}
```

Variant command output:

```json
{"slug":"short-name","description":"what changed","content":"full candidate file content"}
```

Evaluator command input:

```json
{"text":"...","metric":"clarity","target":"skills/demo/SKILL.md","experiment":"variant-1"}
```

Evaluator command output:

```json
{"score":8.7,"notes":"optional"}
```

Adapter command names below are placeholders; replace them with scripts that exist in your deployment.

Example:

```bash
NIGHTLY_LOOP_VARIANT_CMD="./scripts/generate-variant-with-openclaw" \
NIGHTLY_LOOP_EVALUATOR_CMD="./scripts/evaluate-variant-with-openclaw" \
node bin/nightly-loop-runner.js run \
  --workspace "$(pwd)" \
  --target skills/nightly-loop/SKILL.md \
  --metric "clarity and safety" \
  --command-timeout-ms 120000
```

When adapter commands are configured, the runner defaults to strict mode: adapter failures, invalid output, and timeouts fail the run instead of producing a successful-looking fallback result. Use `--allow-adapter-fallback` only for local prototyping.

## Commands

| Command | Purpose |
|---|---|
| `run` | Execute an isolated experiment loop |
| `status` | Print latest run state |
| `report` | Print latest briefing |

Key `run` options:

| Option | Purpose |
|---|---|
| `--config <path>` | Load JSON config; CLI flags override config values |
| `--command-timeout-ms <ms>` | Limit each variant/evaluator adapter command |
| `--allow-adapter-fallback` | Prototype mode: fall back if configured adapters fail |

## Artifacts

| Artifact | Purpose |
|---|---|
| `memory/nightly-results.jsonl` | Append-only result records |
| `_nightly-loop/variants/<run-id>/` | Candidate variants |
| `_nightly-loop/briefings/<run-id>.md` | Morning briefing |
| `_nightly-loop/state/latest.json` | Latest health/status |

## Results Format

Results are recorded as JSONL:

```jsonl
{"v":1,"ts":"2026-06-12T02:00:00.000Z","runId":"20260612T020000Z-abcd1234","experiment":"variant-1","target":"skills/nightly-loop/SKILL.md","metric":"clarity and safety","before":7.2,"after":7.8,"delta":0.6,"status":"keep","description":"Add execution contract","artifact":"_nightly-loop/variants/.../01-execution-contract.md","estimatedTokens":2400}
```

## Safety Contract

- Original files are **never modified** by the runner.
- Variants are written under `_nightly-loop/variants/`.
- Results are append-only JSONL records.
- The local content budget is estimated from target/variant text and checked before writing each variant. It is not provider-side token accounting.
- Configured adapter commands run in strict mode by default and have a timeout.
- Manual stop file: `.nightly-loop-stop`.
- Final application requires human approval.

## Experiment Types

| Type | Target | Metric |
|------|--------|--------|
| Prompt/skill optimization | `SKILL.md` files | Clarity, safety, completeness |
| Rule A/B testing | Rule documents | Compliance rate or rubric score |
| Code/config optimization | Scripts, configs | Performance, accuracy, reliability |

## Token Budget Guide

| Experiment scope | Recommended budget | Reasoning |
|-----------------|-------------------|----------|
| Single skill prompt | 20K | 3 variants x 3 tests x about 2K |
| 3 rules A/B test | 30K | 3 rules x 3 models x about 3K |
| 3 skills + 5 rules | 80K | Full scan |
| Unknown | 50K | Safe default |

## License

MIT

## Credits

Inspired by [karpathy/autoresearch](https://github.com/karpathy/autoresearch).
