import test from "node:test";
import assert from "node:assert/strict";
import { TASKS, cloneScenario, computePlan, createInitialState } from "../src/engine.js";
import { makeSeededOpenUIProgram } from "../src/replay.js";
import { validateOpenUI } from "../src/openui.js";

test("seeded OpenUI replay is valid for baseline and changed scenarios", () => {
  const cases = [
    createInitialState().scenarios[0],
    { id: "visual-cut", name: "Visual cut", availableHours: 24, cutTaskIds: ["visual-polish"] },
    { id: "access-cut", name: "Access cut", availableHours: 24, cutTaskIds: ["accessibility-pass"] },
    { id: "short-window", name: "Short window", availableHours: 16, cutTaskIds: ["visual-polish", "accessibility-pass"] }
  ];
  for (const scenario of cases) {
    const plan = computePlan(scenario);
    const program = makeSeededOpenUIProgram(scenario, plan);
    const tree = validateOpenUI(program, {
      tasks: TASKS,
      cutTaskIds: plan.cutIds,
      expected: {
        availableHours: plan.availableHours,
        plannedHours: plan.plannedHours,
        bufferHours: plan.bufferHours
      }
    });
    assert.equal(tree.name, "DecisionBrief");
  }
});

test("branching and cutting visual polish creates 2h buffer while preserving accessibility and baseline", () => {
  const state = createInitialState();
  const baseline = state.scenarios[0];
  const baselinePlan = computePlan(baseline);
  const branch = cloneScenario(baseline, "branch-1", "Branch 1");
  branch.cutTaskIds = [...branch.cutTaskIds, "visual-polish"];
  const branchPlan = computePlan(branch);

  assert.equal(baselinePlan.bufferHours, -1);
  assert.equal(branchPlan.plannedHours, 22);
  assert.equal(branchPlan.bufferHours, 2);
  assert.equal(branchPlan.readiness, "Protected");
  assert.equal(branchPlan.qualityGap, false);
  assert.ok(branchPlan.includedTasks.some((task) => task.id === "accessibility-pass"));
  assert.deepEqual(baseline.cutTaskIds, []);
  assert.equal(computePlan(baseline).plannedHours, 25);
  assert.equal(computePlan(baseline).bufferHours, -1);

  const program = makeSeededOpenUIProgram(branch, branchPlan);
  const tree = validateOpenUI(program, {
    tasks: TASKS,
    cutTaskIds: branchPlan.cutIds,
    expected: {
      availableHours: branchPlan.availableHours,
      plannedHours: branchPlan.plannedHours,
      bufferHours: branchPlan.bufferHours
    },
    scenario: branch
  });
  assert.equal(tree.name, "DecisionBrief");
  assert.match(program, /2h remain after included work/);
  assert.ok(!branchPlan.cutIds.includes("accessibility-pass"));
});
