"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluateText, runLoop } = require("../bin/nightly-loop-runner");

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
