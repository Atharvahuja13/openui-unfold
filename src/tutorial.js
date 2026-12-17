import { cloneScenario, computePlan, createInitialState, setTaskCut } from "./engine.js";

export function createTutorial() {
  return { step: "branch", baseline: createInitialState().scenarios[0], branch: null };
}

export function progressTutorial(tutorial, action, taskId) {
  if (tutorial.step === "branch" && action === "create") {
    return {
      ...tutorial,
      step: "cut",
      branch: cloneScenario(tutorial.baseline, "practice", "Practice branch")
    };
  }
  if ((tutorial.step === "cut" || tutorial.step === "compare") && action === "cut") {
    if (taskId !== "visual-polish" && taskId !== "accessibility-pass") return tutorial;
    // Each choice starts from the same practice branch; alternate choices do not accumulate.
    return {
      ...tutorial,
      step: "compare",
      branch: setTaskCut({ ...tutorial.branch, cutTaskIds: [] }, taskId, true)
    };
  }
  if (tutorial.step === "compare" && action === "compare") {
    return { ...tutorial, step: "result" };
  }
  return tutorial;
}

export function tutorialPlans(tutorial) {
  return {
    baseline: computePlan(tutorial.baseline),
    branch: tutorial.branch ? computePlan(tutorial.branch) : null
  };
}
