import test from "node:test";
import assert from "node:assert/strict";
import { TASKS, cloneScenario, computePlan, createInitialState } from "../src/engine.js";

test("seeded sprint is one hour over its available window", () => {
  const scenario = createInitialState().scenarios[0];
  const plan = computePlan(scenario);
  assert.equal(plan.plannedHours, 25);
  assert.equal(plan.availableHours, 24);
  assert.equal(plan.bufferHours, -1);
  assert.equal(plan.readiness, "At risk");
  assert.equal(plan.qualityGap, false);
});

test("cutting visual polish creates two hours of buffer and keeps quality checks", () => {
  const scenario = { id: "branch-a", availableHours: 24, cutTaskIds: ["visual-polish"] };
  const plan = computePlan(scenario);
  assert.equal(plan.plannedHours, 22);
  assert.equal(plan.bufferHours, 2);
  assert.equal(plan.readiness, "Protected");
  assert.equal(plan.qualityGap, false);
  assert.ok(!plan.includedTasks.some((task) => task.id === "visual-polish"));
});

test("cutting the accessibility pass exposes downstream quality impact", () => {
  const scenario = { id: "branch-b", availableHours: 24, cutTaskIds: ["accessibility-pass"] };
  const plan = computePlan(scenario);
  assert.equal(plan.plannedHours, 23);
  assert.equal(plan.bufferHours, 1);
  assert.equal(plan.readiness, "Tight");
  assert.equal(plan.qualityGap, true);
  assert.ok(plan.affectedDownstreamIds.includes("qa-sweep"));
  assert.ok(plan.affectedDownstreamIds.includes("demo-handoff"));
});

test("unknown and non-optional cuts are ignored by the deterministic engine", () => {
  const scenario = { id: "bad", availableHours: 24, cutTaskIds: ["does-not-exist", "core-flow"] };
  const plan = computePlan(scenario);
  assert.equal(plan.plannedHours, 25);
  assert.deepEqual(plan.cutIds, []);
  assert.ok(TASKS.some((task) => task.id === "core-flow" && !task.cuttable));
});

test("branches copy the selected scenario without sharing their cut list", () => {
  const source = { id: "baseline", name: "Baseline", availableHours: 27, cutTaskIds: ["visual-polish"] };
  const branch = cloneScenario(source, "branch-1", "Branch 1");
  branch.cutTaskIds.push("accessibility-pass");
  branch.availableHours = 22;
  assert.deepEqual(source.cutTaskIds, ["visual-polish"]);
  assert.equal(source.availableHours, 27);
});
