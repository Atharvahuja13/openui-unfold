import test from "node:test";
import assert from "node:assert/strict";
import { parseOpenUI, validateOpenUI } from "../src/openui.js";

const program = [
  "root = DecisionBrief(",
  '  "Protect the Friday demo",',
  '  "One hour over the available window.",',
  '  CapacityControl("Available work hours", 24, 16, 32),',
  '  Metric("Planned load", 25, "h"),',
  '  Balance("1h over capacity", "risk"),',
  "  [",
  '    Option("Cut visual polish", "Free 3h", "Keeps QA and accessibility.", @CutTask("visual-polish")),',
  '    Option("Add 2h", "More time", "Move the deadline assumption.", @SetCapacity(26))',
  "  ],",
  '  "Seeded estimates and one shared workstream."',
  ")"
].join("\n");

const context = {
  tasks: [
    { id: "visual-polish", cuttable: true },
    { id: "accessibility-pass", cuttable: true }
  ],
  cutTaskIds: [],
  expected: { availableHours: 24, plannedHours: 25, bufferHours: -1 }
};

test("OpenUI subset parses and validates the supported interactive brief", () => {
  const tree = validateOpenUI(program, context);
  assert.equal(tree.name, "DecisionBrief");
  assert.equal(tree.args[5][0].args[3].name, "CutTask");
  assert.deepEqual(tree.args[5][1].args[3].args, [26]);
});

test("OpenUI content markers and code fences are accepted", () => {
  const wrapped = "intro text\n\`\`\`openui\n" + program + "\n\`\`\`\n]]>openui:context\n{}\n]]>openui:end";
  const tree = validateOpenUI(wrapped, context);
  assert.equal(tree.name, "DecisionBrief");
});

test("unsupported action target is rejected before rendering", () => {
  const unsafe = program.replace('visual-polish', 'core-flow');
  assert.throws(() => validateOpenUI(unsafe, context), /not allowed/);
});

test("fabricated capacity or workload is rejected", () => {
  const fabricated = program.replace('Metric("Planned load", 25', 'Metric("Planned load", 99');
  assert.throws(() => validateOpenUI(fabricated, context), /does not match/);
});

test("invalid syntax and missing root fail closed", () => {
  assert.throws(() => parseOpenUI("root = DecisionBrief("), /Unclosed/);
  assert.throws(() => parseOpenUI('title = Metric("x", 1, "h")'), /define root/);
});

test("state variables and forward references resolve in supported subset", () => {
  const source = [
    'root = Metric(label, $hours, "h")',
    'label = "Available time"',
    "$hours = 24"
  ].join("\n");
  const tree = parseOpenUI(source);
  assert.equal(tree.args[0], "Available time");
  assert.equal(tree.args[1], 24);
});
