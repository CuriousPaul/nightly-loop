#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const DEFAULT_BUDGET_TOKENS = 50000;
const DEFAULT_MAX_ITERATIONS = 5;
const DEFAULT_MAX_CONSECUTIVE_NO_IMPROVEMENT = 5;
const DEFAULT_COMMAND_TIMEOUT_MS = 120000;

function main(argv) {
  const [command, ...rest] = argv;
  const args = loadConfigArgs(parseArgs(rest));

  if (!command || command === "help" || args.help) {
    printHelp();
    return 0;
  }
  if (command === "run") {
    const summary = runLoop(args);
    process.stdout.write(formatConsoleSummary(summary));
    return summary.exitCode;
  }
  if (command === "status") {
    process.stdout.write(JSON.stringify(readStatus(args), null, 2) + "\n");
    return 0;
  }
  if (command === "report") {
    process.stdout.write(buildReport(args) + "\n");
    return 0;
  }
  throw new Error(`Unknown command: ${command}`);
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      if (!args._) args._ = [];
      args._.push(token);
      continue;
    }
    const key = token.slice(2);
    if (key === "help") {
      args.help = true;
      continue;
    }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      args[key] = true;
      continue;
    }
    args[key] = next;
    index += 1;
  }
  return args;
}

function runLoop(args) {
  const workspace = path.resolve(args.workspace || process.cwd());
  const targetRelative = requireRelativePath(args.target, workspace, "target");
  const target = path.resolve(workspace, targetRelative);
  assertInside(workspace, target, "target");
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    throw new Error(`Target must be an existing file: ${targetRelative}`);
  }

  const metric = String(args.metric || "quality");
  const budgetTokens = toPositiveInt(args["budget-tokens"], DEFAULT_BUDGET_TOKENS);
  const maxIterations = toPositiveInt(args["max-iterations"], DEFAULT_MAX_ITERATIONS);
  const maxNoImprovement = toPositiveInt(args["max-no-improvement"], DEFAULT_MAX_CONSECUTIVE_NO_IMPROVEMENT);
  const commandTimeoutMs = toPositiveInt(
    args["command-timeout-ms"] || process.env.NIGHTLY_LOOP_COMMAND_TIMEOUT_MS,
    DEFAULT_COMMAND_TIMEOUT_MS,
  );
  const dryRun = toBoolean(args["dry-run"], false);
  const allowAdapterFallback = toBoolean(args["allow-adapter-fallback"], false);

  const resultsPath = path.resolve(
    workspace,
    args.results || path.join(args["memory-dir"] || "memory", "nightly-results.jsonl"),
  );
  const memoryDir = path.dirname(resultsPath);
  const variantsRoot = path.resolve(workspace, args["variants-dir"] || path.join("_nightly-loop", "variants"));
  const briefingsDir = path.resolve(workspace, args["briefings-dir"] || path.join("_nightly-loop", "briefings"));
  const stateDir = path.resolve(workspace, args["state-dir"] || path.join("_nightly-loop", "state"));
  const stopFile = path.resolve(workspace, args["stop-file"] || ".nightly-loop-stop");

  for (const [label, candidate] of Object.entries({ resultsPath, variantsRoot, briefingsDir, stateDir, stopFile })) {
    assertInside(workspace, candidate, label);
  }

  for (const dir of [memoryDir, variantsRoot, briefingsDir, stateDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  backupIfExists(resultsPath);

  const runId = makeRunId(targetRelative);
  const original = fs.readFileSync(target, "utf8");
  const evaluatorCommand = args["evaluator-command"] || process.env.NIGHTLY_LOOP_EVALUATOR_CMD || "";
  const variantCommand = args["variant-command"] || process.env.NIGHTLY_LOOP_VARIANT_CMD || "";
  const adaptersConfigured = Boolean(evaluatorCommand || variantCommand);
  const strictAdapters = adaptersConfigured && !allowAdapterFallback;
  const baselineScore = scoreText(original, metric, {
    evaluatorCommand,
    strictAdapters,
    commandTimeoutMs,
    target: targetRelative,
    experiment: "baseline",
  });
  const records = [];
  let bestScore = baselineScore;
  let bestRecord = makeRecord({
    runId,
    experiment: "baseline",
    target: targetRelative,
    metric,
    before: baselineScore,
    after: baselineScore,
    status: "baseline",
    description: "Measured original target without changes.",
    artifact: targetRelative,
    estimatedTokens: estimateTokens(original),
  });
  appendRecord(resultsPath, bestRecord);
  records.push(bestRecord);

  let spentTokens = bestRecord.estimatedTokens;
  let noImprovement = 0;

  for (let iteration = 1; iteration <= maxIterations; iteration += 1) {
    const stopRecord = checkStop({
      stopFile,
      budgetTokens,
      spentTokens,
      noImprovement,
      maxNoImprovement,
      runId,
      targetRelative,
      metric,
      baselineScore,
      bestScore,
      iteration,
      workspace,
    });
    if (stopRecord) {
      appendRecord(resultsPath, stopRecord);
      records.push(stopRecord);
      break;
    }

    const variant = buildVariant(original, {
      iteration,
      metric,
      targetPath: targetRelative,
      mode: args.mode || inferMode(targetRelative, original),
      variantCommand,
      strictAdapters,
      commandTimeoutMs,
    });
    const variantTokens = estimateTokens(original) + estimateTokens(variant.content);
    if (spentTokens + variantTokens > budgetTokens) {
      const budgetRecord = makeRecord({
        runId,
        experiment: `budget-${iteration}`,
        target: targetRelative,
        metric,
        before: baselineScore,
        after: bestScore,
        status: "stopped",
        description: "Estimated local content budget would be exceeded before writing the next variant.",
        artifact: "",
        estimatedTokens: 0,
      });
      appendRecord(resultsPath, budgetRecord);
      records.push(budgetRecord);
      break;
    }
    spentTokens += variantTokens;

    const variantDir = path.join(variantsRoot, runId);
    fs.mkdirSync(variantDir, { recursive: true });
    const variantName = `${String(iteration).padStart(2, "0")}-${variant.slug}${path.extname(targetRelative) || ".txt"}`;
    const variantPath = path.join(variantDir, variantName);
    if (!dryRun) fs.writeFileSync(variantPath, variant.content, "utf8");

    const afterScore = scoreText(variant.content, metric, {
      evaluatorCommand,
      strictAdapters,
      commandTimeoutMs,
      target: targetRelative,
      experiment: `variant-${iteration}`,
    });
    const status = afterScore > bestScore ? "keep" : "discard";
    if (status === "keep") {
      bestScore = afterScore;
      noImprovement = 0;
    } else {
      noImprovement += 1;
    }
    const record = makeRecord({
      runId,
      experiment: `variant-${iteration}`,
      target: targetRelative,
      metric,
      before: baselineScore,
      after: afterScore,
      status,
      description: variant.description,
      artifact: dryRun ? "(dry-run)" : path.relative(workspace, variantPath),
      estimatedTokens: variantTokens,
    });
    appendRecord(resultsPath, record);
    records.push(record);
    if (status === "keep") bestRecord = record;
  }

  const briefing = renderBriefing({
    runId,
    target: targetRelative,
    metric,
    budgetTokens,
    spentTokens,
    baselineScore,
    bestRecord,
    records,
    dryRun,
  });
  const briefingPath = path.join(briefingsDir, `${runId}.md`);
  fs.writeFileSync(briefingPath, briefing, "utf8");

  const state = {
    runId,
    target: targetRelative,
    metric,
    baselineScore,
    bestScore,
    bestArtifact: bestRecord.artifact,
    records: records.length,
    spentTokens,
    budgetTokens,
    budgetKind: "estimated-local-content",
    commandTimeoutMs,
    adapterMode: adaptersConfigured ? (strictAdapters ? "strict" : "fallback") : "builtin",
    briefing: path.relative(workspace, briefingPath),
    results: path.relative(workspace, resultsPath),
    completedAt: new Date().toISOString(),
  };
  const statePath = path.join(stateDir, "latest.json");
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", "utf8");

  return { exitCode: 0, workspace, resultsPath, briefingPath, statePath, state };
}

function checkStop(input) {
  if (fs.existsSync(input.stopFile)) {
    return makeRecord({
      runId: input.runId,
      experiment: `stop-${input.iteration}`,
      target: input.targetRelative,
      metric: input.metric,
      before: input.baselineScore,
      after: input.bestScore,
      status: "stopped",
      description: "Manual stop file detected.",
      artifact: path.relative(input.workspace, input.stopFile),
      estimatedTokens: 0,
    });
  }
  if (input.spentTokens >= input.budgetTokens) {
    return makeRecord({
      runId: input.runId,
      experiment: `budget-${input.iteration}`,
      target: input.targetRelative,
      metric: input.metric,
      before: input.baselineScore,
      after: input.bestScore,
      status: "stopped",
      description: "Token budget exhausted before next iteration.",
      artifact: "",
      estimatedTokens: 0,
    });
  }
  if (input.noImprovement >= input.maxNoImprovement) {
    return makeRecord({
      runId: input.runId,
      experiment: `converged-${input.iteration}`,
      target: input.targetRelative,
      metric: input.metric,
      before: input.baselineScore,
      after: input.bestScore,
      status: "escalate",
      description: "No-improvement limit reached.",
      artifact: "",
      estimatedTokens: 0,
    });
  }
  return null;
}

function buildVariant(original, context) {
  if (context.variantCommand) {
    const generated = runVariantCommand(original, context);
    if (generated) return generated;
  }
  const transforms = [addExecutionContract, addSafetyChecklist, addMeasurementRubric, addBriefingTemplate];
  return transforms[(context.iteration - 1) % transforms.length](original, context);
}

function runVariantCommand(original, context) {
  const payload = {
    original,
    iteration: context.iteration,
    metric: context.metric,
    target: context.targetPath,
    mode: context.mode,
  };
  const result = runJsonCommand(context.variantCommand, payload, { timeoutMs: context.commandTimeoutMs });
  if (!result.ok) {
    if (context.strictAdapters) {
      throw new Error(`Variant command failed for iteration ${context.iteration}: ${result.error}`);
    }
    return {
      slug: "variant-command-error",
      description: `Variant command failed: ${result.error}`,
      content: original,
    };
  }
  if (typeof result.data === "string") {
    return {
      slug: `agent-variant-${context.iteration}`,
      description: "Generated by external variant command.",
      content: result.data,
    };
  }
  if (result.data && typeof result.data.content === "string") {
    return {
      slug: slugify(result.data.slug || `agent-variant-${context.iteration}`),
      description: result.data.description || "Generated by external variant command.",
      content: result.data.content,
    };
  }
  if (context.strictAdapters) {
    throw new Error(`Variant command returned no content for iteration ${context.iteration}`);
  }
  return null;
}

function addExecutionContract(original, context) {
  return {
    slug: "execution-contract",
    description: "Add an explicit execution contract and completion gates.",
    content: `${original.trim()}

## Nightly Loop Execution Contract

This run is complete only when all of the following are true:
- A baseline score is recorded before any variant is generated.
- Every variant is written to an isolated variants directory.
- The original target is left unchanged.
- Each result is appended to the JSONL results log.
- A final briefing names the best kept artifact and the discarded artifacts.

Metric for this run: ${context.metric}
Target for this run: ${context.targetPath}
`,
  };
}

function addSafetyChecklist(original) {
  return {
    slug: "safety-checklist",
    description: "Add deterministic safety checks for source protection and stop conditions.",
    content: `${original.trim()}

## Runner Safety Checklist

Before each iteration:
- Check for the manual stop file.
- Check the remaining token budget.
- Keep the baseline target read-only.
- Write candidate changes only to the variants directory.

After each iteration:
- Mark the candidate keep/discard/crash.
- Preserve discarded candidates for learning.
- Stop and escalate after the configured no-improvement limit.
`,
  };
}

function addMeasurementRubric(original) {
  return {
    slug: "measurement-rubric",
    description: "Add a compact scoring rubric for repeatable evaluation.",
    content: `${original.trim()}

## Measurement Rubric

Score each candidate on a 0-10 scale:
- 2 points for a clear target and metric.
- 2 points for runnable execution steps.
- 2 points for original-file protection.
- 2 points for structured result logging.
- 1 point for kill-switch coverage.
- 1 point for a useful final briefing.
`,
  };
}

function addBriefingTemplate(original) {
  return {
    slug: "briefing-template",
    description: "Add the morning briefing structure expected from an automated run.",
    content: `${original.trim()}

## Morning Briefing Template

Report every completed run with:
1. What ran, including target, metric, and budget.
2. What changed, including kept and discarded artifacts.
3. What was verified, including baseline and best score.
4. What needs human approval before applying to the original target.
`,
  };
}

function evaluateText(text, metric) {
  const lower = String(text).toLowerCase();
  const signals = [
    ["baseline", 0.8],
    ["metric", 0.8],
    ["budget", 0.7],
    ["kill switch", 0.8],
    ["stop", 0.4],
    ["results", 0.7],
    ["jsonl", 0.6],
    ["briefing", 0.7],
    ["variant", 0.8],
    ["original", 0.5],
    ["rollback", 0.5],
    ["keep", 0.5],
    ["discard", 0.5],
    ["approval", 0.4],
  ];
  let score = 1;
  for (const [signal, weight] of signals) {
    if (lower.includes(signal)) score += weight;
  }
  if (metric && lower.includes(String(metric).toLowerCase())) score += 0.6;
  if (/```[\s\S]*?```/.test(text)) score += 0.4;
  if (/^#{1,3}\s+/m.test(text)) score += 0.4;
  return Number(Math.min(10, score).toFixed(3));
}

function scoreText(text, metric, context) {
  if (!context.evaluatorCommand) return evaluateText(text, metric);
  const payload = {
    text,
    metric,
    target: context.target,
    experiment: context.experiment,
  };
  const result = runJsonCommand(context.evaluatorCommand, payload, { timeoutMs: context.commandTimeoutMs });
  if (!result.ok) {
    if (context.strictAdapters) {
      throw new Error(`Evaluator command failed for ${context.experiment}: ${result.error}`);
    }
    return evaluateText(text, metric);
  }
  if (typeof result.data === "number") return clampScore(result.data);
  if (typeof result.data === "string") {
    const parsed = Number.parseFloat(result.data);
    if (Number.isFinite(parsed)) return clampScore(parsed);
  }
  if (result.data && Number.isFinite(Number(result.data.score))) {
    return clampScore(Number(result.data.score));
  }
  if (context.strictAdapters) {
    throw new Error(`Evaluator command returned no numeric score for ${context.experiment}`);
  }
  return evaluateText(text, metric);
}

function runJsonCommand(command, payload, options = {}) {
  const child = spawnSync(command, {
    input: JSON.stringify(payload),
    encoding: "utf8",
    shell: true,
    maxBuffer: 10 * 1024 * 1024,
    timeout: options.timeoutMs || DEFAULT_COMMAND_TIMEOUT_MS,
    killSignal: "SIGTERM",
  });
  if (child.error) {
    const timedOut = child.error.code === "ETIMEDOUT";
    return { ok: false, error: timedOut ? `timeout after ${options.timeoutMs || DEFAULT_COMMAND_TIMEOUT_MS}ms` : child.error.message };
  }
  if (child.status !== 0) {
    return { ok: false, error: (child.stderr || `exit ${child.status}`).trim() };
  }
  const stdout = String(child.stdout || "").trim();
  if (!stdout) return { ok: false, error: "empty stdout" };
  try {
    return { ok: true, data: JSON.parse(stdout) };
  } catch (_error) {
    return { ok: true, data: stdout };
  }
}

function loadConfigArgs(cliArgs) {
  if (!cliArgs.config) return cliArgs;
  const workspace = path.resolve(cliArgs.workspace || process.cwd());
  const configPath = path.resolve(workspace, String(cliArgs.config));
  assertInside(workspace, configPath, "config");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  return { ...normalizeConfig(config), ...cliArgs };
}

function normalizeConfig(config) {
  const normalized = {};
  for (const [key, value] of Object.entries(config || {})) {
    normalized[camelToKebab(key)] = value;
  }
  return normalized;
}

function camelToKebab(value) {
  return String(value).replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`);
}

function clampScore(value) {
  return Number(Math.max(0, Math.min(10, value)).toFixed(3));
}

function slugify(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "variant";
}

function makeRecord(input) {
  const before = Number(input.before);
  const after = Number(input.after);
  return {
    v: 1,
    ts: new Date().toISOString(),
    runId: input.runId,
    experiment: input.experiment,
    target: input.target,
    metric: input.metric,
    before,
    after,
    delta: Number((after - before).toFixed(3)),
    status: input.status,
    description: input.description,
    artifact: input.artifact,
    estimatedTokens: input.estimatedTokens,
  };
}

function appendRecord(filePath, record) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, JSON.stringify(record) + "\n", "utf8");
}

function backupIfExists(filePath) {
  if (!fs.existsSync(filePath)) return;
  const backupPath = `${filePath}.${new Date().toISOString().replace(/[:.]/g, "-")}.bak`;
  fs.copyFileSync(filePath, backupPath);
}

function renderBriefing(data) {
  const kept = data.records.filter((record) => record.status === "keep");
  const discarded = data.records.filter((record) => record.status === "discard");
  return `# Nightly Loop Briefing

Run ID: ${data.runId}
Target: ${data.target}
Metric: ${data.metric}
Mode: ${data.dryRun ? "dry-run" : "write variants"}

## Summary

- Baseline score: ${data.baselineScore}
- Best score: ${data.bestRecord.after}
- Best artifact: ${data.bestRecord.artifact}
- Records written: ${data.records.length}
- Estimated tokens: ${data.spentTokens} / ${data.budgetTokens}
- Kept variants: ${kept.length}
- Discarded variants: ${discarded.length}

## Results

| Experiment | Before | After | Delta | Status | Artifact |
|---|---:|---:|---:|---|---|
${data.records.map((record) => `| ${record.experiment} | ${record.before} | ${record.after} | ${record.delta} | ${record.status} | ${record.artifact || "-"} |`).join("\n")}

## Human Approval Gate

The original target was not modified. Review the kept artifact before applying it to the source file.
`;
}

function readStatus(args) {
  const workspace = path.resolve(args.workspace || process.cwd());
  const statePath = path.resolve(workspace, args.state || path.join("_nightly-loop", "state", "latest.json"));
  if (!fs.existsSync(statePath)) return { ok: false, error: "No nightly-loop state found." };
  return JSON.parse(fs.readFileSync(statePath, "utf8"));
}

function buildReport(args) {
  const workspace = path.resolve(args.workspace || process.cwd());
  const status = readStatus(args);
  if (!status.ok && status.error) return status.error;
  const briefingPath = path.resolve(workspace, status.briefing);
  if (!fs.existsSync(briefingPath)) return JSON.stringify(status, null, 2);
  return fs.readFileSync(briefingPath, "utf8");
}

function requireRelativePath(value, workspace, label) {
  if (!value) throw new Error(`Missing required --${label}`);
  return path.relative(workspace, path.resolve(workspace, value));
}

function assertInside(root, candidate, label) {
  const relative = path.relative(root, candidate);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`${label} must stay inside workspace`);
  }
}

function toPositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function toBoolean(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  const normalized = String(value).toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function estimateTokens(text) {
  return Math.ceil(String(text).length / 4);
}

function makeRunId(targetPath) {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "Z");
  const nonce = crypto.randomBytes(4).toString("hex");
  const hash = crypto.createHash("sha1").update(`${targetPath}:${stamp}:${nonce}`).digest("hex").slice(0, 8);
  return `${stamp}-${hash}`;
}

function inferMode(targetPath, content) {
  if (/skill\.md$/i.test(targetPath) || /user-invocable:/i.test(content)) return "skill";
  if (/agents\.md$/i.test(targetPath)) return "rules";
  return "generic";
}

function formatConsoleSummary(summary) {
  return [
    "nightly-loop run complete",
    `target: ${summary.state.target}`,
    `baseline: ${summary.state.baselineScore}`,
    `best: ${summary.state.bestScore}`,
    `bestArtifact: ${summary.state.bestArtifact}`,
    `results: ${summary.state.results}`,
    `briefing: ${summary.state.briefing}`,
    "",
  ].join("\n");
}

function printHelp() {
  process.stdout.write(`nightly-loop

Commands:
  run      Run an isolated experiment loop against a target file
  status   Print the latest run state as JSON
  report   Print the latest briefing

Example:
  nightly-loop run --target skills/nightly-loop/SKILL.md --metric "clarity and safety" --max-iterations 3

Options:
  --config <path>                  Load JSON config, CLI flags override config values
  --command-timeout-ms <ms>        Timeout for variant/evaluator adapter commands
  --allow-adapter-fallback         Fall back to built-in scoring/generation if adapters fail
`);
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`nightly-loop error: ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { evaluateText, loadConfigArgs, makeRunId, parseArgs, runLoop };
