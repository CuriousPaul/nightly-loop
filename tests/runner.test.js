"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluateText, loadConfigArgs, makeRunId, runLoop } = require("../bin/nightly-loop-runner");

test("evaluateText rewards execution and safety signals", () => {
  const weak = "Improve the prompt.";
  const strong = "Baseline metric budget kill switch results JSONL briefing variant original approval.";
  assert.ok(evaluateText(strong, "metric") > evaluateText(weak, "metric"));
});

test("runLoop writes variants, results, state, and briefing without modifying target", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "nightly-loop-test-"));
  const targetDir = path.join(workspace, "skills", "demo");
  fs.mkdirSync(targetDir, { recursive: true });
  const targetPath = path.join(targetDir, "SKILL.md");
  const original = "# Demo Skill\n\nImprove this skill.";
  fs.writeFileSync(targetPath, original, "utf8");

  const summary = runLoop({
    workspace,
    target: "skills/demo/SKILL.md",
    metric: "clarity and safety",
    "max-iterations": "2",
    "budget-tokens": "12000",
  });

  assert.equal(summary.exitCode, 0);
  assert.equal(fs.readFileSync(targetPath, "utf8"), original);
  assert.ok(fs.existsSync(path.join(workspace, summary.state.results)));
  assert.ok(fs.existsSync(path.join(workspace, summary.state.briefing)));
  assert.ok(summary.state.bestScore >= summary.state.baselineScore);

  const lines = fs.readFileSync(path.join(workspace, summary.state.results), "utf8").trim().split("\n");
  assert.ok(lines.length >= 3);
  for (const line of lines) assert.doesNotThrow(() => JSON.parse(line));
});

test("runLoop can use external variant and evaluator commands", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "nightly-loop-hook-test-"));
  const targetDir = path.join(workspace, "rules");
  fs.mkdirSync(targetDir, { recursive: true });
  const targetPath = path.join(targetDir, "prompt.md");
  fs.writeFileSync(targetPath, "# Prompt\n\nBaseline only.", "utf8");

  const variantCommand = [
    "node",
    "-e",
    JSON.stringify("let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',()=>{const p=JSON.parse(input);console.log(JSON.stringify({slug:'hooked',description:'hook variant',content:p.original+'\\n\\nmetric budget JSONL briefing variant original approval'}));});"),
  ].join(" ");
  const evaluatorCommand = [
    "node",
    "-e",
    JSON.stringify("let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',()=>{const p=JSON.parse(input);console.log(JSON.stringify({score:p.text.includes('JSONL')?9:2}));});"),
  ].join(" ");

  const summary = runLoop({
    workspace,
    target: "rules/prompt.md",
    metric: "quality",
    "max-iterations": "1",
    "variant-command": variantCommand,
    "evaluator-command": evaluatorCommand,
  });

  assert.equal(summary.state.baselineScore, 2);
  assert.equal(summary.state.bestScore, 9);
  assert.match(summary.state.bestArtifact, /hooked\.md$/);
  assert.equal(fs.readFileSync(targetPath, "utf8"), "# Prompt\n\nBaseline only.");
});

test("runLoop fails fast when configured adapters fail in strict mode", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "nightly-loop-adapter-fail-"));
  const targetPath = path.join(workspace, "target.md");
  fs.writeFileSync(targetPath, "# Prompt\n", "utf8");

  assert.throws(
    () => runLoop({
      workspace,
      target: "target.md",
      metric: "quality",
      "max-iterations": "1",
      "variant-command": "node -e \"process.exit(2)\"",
    }),
    /Variant command failed/,
  );
});

test("runLoop times out hung adapter commands", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "nightly-loop-timeout-"));
  const targetPath = path.join(workspace, "target.md");
  fs.writeFileSync(targetPath, "# Prompt\n", "utf8");

  assert.throws(
    () => runLoop({
      workspace,
      target: "target.md",
      metric: "quality",
      "max-iterations": "1",
      "variant-command": "node -e \"setTimeout(()=>{}, 1000)\"",
      "command-timeout-ms": "25",
    }),
    /timeout after 25ms/,
  );
});

test("runLoop stops before writing a variant that would exceed local content budget", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "nightly-loop-budget-"));
  const targetPath = path.join(workspace, "target.md");
  fs.writeFileSync(targetPath, "short", "utf8");

  const summary = runLoop({
    workspace,
    target: "target.md",
    metric: "quality",
    "max-iterations": "2",
    "budget-tokens": "2",
  });

  assert.equal(summary.state.spentTokens, 2);
  assert.equal(summary.state.records, 2);
  const lines = fs.readFileSync(path.join(workspace, summary.state.results), "utf8").trim().split("\n");
  const last = JSON.parse(lines.at(-1));
  assert.equal(last.experiment, "budget-1");
  assert.equal(last.status, "stopped");
});

test("loadConfigArgs maps camelCase config and lets CLI flags override it", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "nightly-loop-config-"));
  const configPath = path.join(workspace, "nightly-loop.config.json");
  fs.writeFileSync(configPath, JSON.stringify({
    target: "from-config.md",
    metric: "clarity",
    maxIterations: 4,
    budgetTokens: 1000,
    commandTimeoutMs: 500,
  }), "utf8");

  const args = loadConfigArgs({
    workspace,
    config: "nightly-loop.config.json",
    target: "from-cli.md",
  });

  assert.equal(args.target, "from-cli.md");
  assert.equal(args.metric, "clarity");
  assert.equal(args["max-iterations"], 4);
  assert.equal(args["budget-tokens"], 1000);
  assert.equal(args["command-timeout-ms"], 500);
});

test("CLI can run with --config", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "nightly-loop-cli-config-"));
  fs.writeFileSync(path.join(workspace, "target.md"), "# Prompt\n\nmetric budget JSONL briefing variant original approval", "utf8");
  fs.writeFileSync(path.join(workspace, "nightly-loop.config.json"), JSON.stringify({
    target: "target.md",
    metric: "quality",
    maxIterations: 1,
    budgetTokens: 12000,
  }), "utf8");

  const result = spawnSync(process.execPath, [
    path.join(__dirname, "..", "bin", "nightly-loop-runner.js"),
    "run",
    "--workspace",
    workspace,
    "--config",
    "nightly-loop.config.json",
  ], { encoding: "utf8" });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /nightly-loop run complete/);
  assert.ok(fs.existsSync(path.join(workspace, "memory", "nightly-results.jsonl")));
  assert.equal(fs.existsSync(path.join(workspace, "memory", "memory")), false);
});

test("makeRunId avoids same-second collisions for the same target", () => {
  const ids = new Set(Array.from({ length: 20 }, () => makeRunId("target.md")));
  assert.equal(ids.size, 20);
});
