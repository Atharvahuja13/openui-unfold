import test from "node:test";
import assert from "node:assert/strict";
import { createTutorial, progressTutorial, tutorialPlans } from "../src/tutorial.js";

test("tutorial branches, cuts polish, and compares actual plans without altering its baseline", () => {
  const initial = createTutorial();
  const start = progressTutorial(initial, "create");
  const cut = progressTutorial(start, "cut", "visual-polish");
  const result = progressTutorial(cut, "compare");
  const { baseline, branch } = tutorialPlans(result);
  assert.equal(result.step, "result");
  assert.deepEqual([baseline.bufferHours, branch.bufferHours], [-1, 2]);
  assert.equal(branch.readiness, "Protected");
  assert.equal(branch.qualityGap, false);
  assert.deepEqual(baseline.cutIds, []);
  assert.notEqual(start.branch.cutTaskIds, initial.baseline.cutTaskIds);
  assert.deepEqual(start.branch.cutTaskIds, []);
});

test("accessibility cut shows a real quality gap; choosing a different cut doesn't accumulate", () => {
  let exercise = progressTutorial(createTutorial(), "create");
  exercise = progressTutorial(exercise, "cut", "accessibility-pass");
  const first = tutorialPlans(exercise).branch;
  assert.equal(first.bufferHours, 1);
  assert.equal(first.qualityGap, true);
  const alternate = progressTutorial(exercise, "cut", "visual-polish");
  assert.deepEqual(tutorialPlans(alternate).branch.cutIds, ["visual-polish"]);
  assert.equal(tutorialPlans(alternate).branch.qualityGap, false);
  assert.equal(tutorialPlans(exercise).branch.qualityGap, true);
});

test("steps cannot complete early or remove a required task", () => {
  const initial = createTutorial();
  assert.equal(progressTutorial(initial, "compare"), initial);
  const start = progressTutorial(initial, "create");
  assert.equal(progressTutorial(start, "cut", "scope-freeze"), start);
  assert.equal(progressTutorial(start, "compare"), start);
});
