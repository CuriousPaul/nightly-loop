# nightly-loop — Autonomous Experiment Loop for OpenClaw

> Karpathy's autoresearch paradigm, packaged as an OpenClaw skill.

## What it does

An AI agent autonomously runs experiment loops overnight (or for any duration):
1. **Generate hypothesis** → modify prompts, rules, or code
2. **Run experiment** → measure against baseline
3. **Record results** → structured TSV log
4. **Keep or Discard** → keep improvements, rollback failures
5. **LOOP FOREVER** → repeat until stopped or budget exhausted

Wake up to a briefing with validated improvements.

## Quick start

```bash
# Install
openclaw skills install nightly-loop

# Or manual
cp -r skills/nightly-loop ~/.openclaw/workspace/skills/

# Verify
openclaw skills list | grep nightly-loop
```

## Usage

**Minimal (just target, rest auto):**
```
"nightly-loop 시작. 대상: council 스킬 프롬프트."
```

**Full specification:**
```
"nightly-loop 시작. 대상: [experiment target]. 메트릭: [success criteria]. 예산: [token/time budget]."
```

### Examples

**Prompt optimization (minimal):**
> "nightly-loop 시작. 대상: council 스킬 프롬프트."

**A/B test rules (full spec):**
> "nightly-loop 시작. 대상: AGENTS.md eval-first 규칙. 메트릭: 준수율 80%↑. 예산: 토큰 30K."

**Kill switch:**
> "nightly-loop 중단."

## Experiment types

| Type | Target | Metric |
|------|--------|--------|
| Prompt/_skill optimization | SKILL.md files | Response quality (1-10) |
| Rule A/B testing | AGENTS.md rules | Compliance rate (%) |
| Code/config optimization | Scripts, configs | Performance, accuracy |

## Key principles (stolen from Karpathy)

- **LOOP FOREVER** — agent runs until human stops it
- **Keep/Discard** — only keep improvements, rollback everything else
- **Experiment memory** — all results recorded in `results.tsv`, injected as context for next loop
- **Kill Switch** — budget cap + consecutive failure limit + manual stop
- **Evaluator separation** — generation model ≠ evaluation model (prevents self-bias)

## Safety

- Original files are **never modified** — variants stored in `_variants/` folder
- Token budget enforced — stops when exceeded
- Failed experiments archived (not deleted) for learning
- 5 consecutive no-improvement → auto escalation

## Results format

Results are recorded in tab-separated format:

```
timestamp	experiment	target	metric_before	metric_after	delta	status	description
2026-06-12T02:00	prompt-v1	council	7.2	7.8	+0.6	keep	시스템 프롬프트 간결화
```

## Token budget guide

| Experiment scope | Recommended budget | Reasoning |
|-----------------|-------------------|----------|
| Single skill prompt | 20K | 3 variants × 3 tests × ~2K |
| 3 rules A/B test | 30K | 3 rules × 3 models × ~3K |
| 3 skills + 5 rules | 80K | Full scan |
| Unknown | 50K | Safe default |

From the first experiment run (2026-06-12):

| Finding | Detail |
|---------|--------|
| eval-first rule is essential | +100% effect when present, 0% without |
| Pre-flight Gate was WEAK | 33% compliance → redesigned with explicit format |
| Evaluator separation is critical | Same model generating + evaluating = self-bias |
| LLM-generated variants need diff check | High score ≠ quality variant |
| MiniMax best at rule compliance | GLM worst. Qwen3 best for evaluation |

## License

MIT

## Credits

Inspired by [karpathy/autoresearch](https://github.com/karpathy/autoresearch) (⭐86K+).
