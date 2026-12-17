export const MIN_HOURS = 16;
export const MAX_HOURS = 32;
export const BASELINE_HOURS = 24;

export const TASKS = Object.freeze([
  Object.freeze({ id: "scope-freeze", title: "Scope freeze", hours: 2, cuttable: false, kind: "must", owner: "Product", dependsOn: [] }),
  Object.freeze({ id: "api-contract", title: "API contract", hours: 3, cuttable: false, kind: "must", owner: "Backend", dependsOn: ["scope-freeze"] }),
  Object.freeze({ id: "core-flow", title: "Core interaction flow", hours: 6, cuttable: false, kind: "must", owner: "Product", dependsOn: ["api-contract"] }),
  Object.freeze({ id: "integration", title: "Integration pass", hours: 4, cuttable: false, kind: "must", owner: "Full stack", dependsOn: ["core-flow"] }),
  Object.freeze({ id: "accessibility-pass", title: "Accessibility pass", hours: 2, cuttable: true, kind: "quality", owner: "Review", dependsOn: ["core-flow"] }),
  Object.freeze({ id: "qa-sweep", title: "QA sweep", hours: 3, cuttable: false, kind: "must", owner: "Review", dependsOn: ["integration", "accessibility-pass"] }),
  Object.freeze({ id: "visual-polish", title: "Visual polish", hours: 3, cuttable: true, kind: "optional", owner: "Design", dependsOn: ["core-flow"] }),
  Object.freeze({ id: "demo-handoff", title: "Demo handoff", hours: 2, cuttable: false, kind: "must", owner: "Product", dependsOn: ["qa-sweep"] })
]);

export function createInitialState() {
  return {
    activeId: "baseline",
    compareOpen: false,
    generatedProgram: null,
    generationKind: "seeded",
    nextBranch: 1,
    scenarios: [
      { id: "baseline", name: "Baseline", availableHours: BASELINE_HOURS, cutTaskIds: [] }
    ]
  };
}

export function cloneScenario(scenario, id, name) {
  return {
    id,
    name,
    availableHours: scenario.availableHours,
    cutTaskIds: [...scenario.cutTaskIds]
  };
}

export function setTaskCut(scenario, id, cut) {
  if (!TASKS.some((task) => task.id === id && task.cuttable)) {
    throw new Error("Only a listed optional task can be changed.");
  }
  const current = scenario.cutTaskIds || [];
  return {
    ...scenario,
    cutTaskIds: cut ? [...new Set([...current, id])] : current.filter((item) => item !== id)
  };
}

export function computePlan(scenario, tasks = TASKS) {
  const allIds = new Set(tasks.map((task) => task.id));
  const cuts = new Set((scenario.cutTaskIds || []).filter((id) => {
    const task = tasks.find((candidate) => candidate.id === id);
    return task && task.cuttable;
  }));
  const included = tasks.filter((task) => !cuts.has(task.id));
  const plannedHours = included.reduce((sum, task) => sum + task.hours, 0);
  const availableHours = Math.max(MIN_HOURS, Math.min(MAX_HOURS, Number(scenario.availableHours) || MIN_HOURS));
  const bufferHours = availableHours - plannedHours;
  const readiness = bufferHours < 0 ? "At risk" : bufferHours < 2 ? "Tight" : "Protected";

  const affected = new Set();
  const visitDependents = (removedId) => {
    for (const task of tasks) {
      if (task.dependsOn.includes(removedId) && !affected.has(task.id)) {
        affected.add(task.id);
        visitDependents(task.id);
      }
    }
  };
  for (const id of cuts) visitDependents(id);

  let cursor = 0;
  const sequence = tasks.map((task, index) => {
    const cut = cuts.has(task.id);
    const startHour = cursor;
    if (!cut) cursor += task.hours;
    return {
      ...task,
      order: index + 1,
      cut,
      startHour,
      endHour: cut ? startHour : cursor,
      affectedByCut: affected.has(task.id),
      missingDependencies: task.dependsOn.filter((id) => cuts.has(id) && allIds.has(id))
    };
  });

  const qualityGap = cuts.has("accessibility-pass");
  const readinessNote = bufferHours < 0
    ? (Math.abs(bufferHours) + "h beyond the available window")
    : bufferHours < 2
      ? (bufferHours + "h buffer; little room for variance")
      : (bufferHours + "h buffer after included work");

  return {
    scenarioId: scenario.id,
    availableHours,
    plannedHours,
    bufferHours,
    readiness,
    readinessNote,
    qualityGap,
    includedCount: included.length,
    cutIds: [...cuts],
    includedTasks: included,
    sequence,
    affectedDownstreamIds: [...affected]
  };
}

export function formatSignedHours(value) {
  if (value > 0) return "+" + value + "h";
  if (value < 0) return "−" + Math.abs(value) + "h";
  return "0h";
}
