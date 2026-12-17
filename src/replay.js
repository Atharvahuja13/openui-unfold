import { MAX_HOURS, MIN_HOURS, TASKS } from "./engine.js";

const taskById = new Map(TASKS.map((task) => [task.id, task]));

function option(title, delta, consequence, actionName, actionValue) {
  const value = typeof actionValue === "number" ? String(actionValue) : JSON.stringify(actionValue);
  return "Option(" + [
    JSON.stringify(title),
    JSON.stringify(delta),
    JSON.stringify(consequence),
    "@" + actionName + "(" + value + ")"
  ].join(", ") + ")";
}

export function makeSeededOpenUIProgram(scenario, plan) {
  const title = "Protect the Friday demo";
  const summary = plan.bufferHours < 0
    ? "The listed work is " + Math.abs(plan.bufferHours) + "h beyond the available window. Change scope or time, then check the quality gates."
    : plan.qualityGap
      ? "Capacity fits, but the accessibility pass is removed. Review that quality gap before calling the plan protected."
      : plan.bufferHours < 2
        ? plan.bufferHours + "h remain after included work. There is little room for estimates to move."
        : plan.bufferHours + "h remain after included work. Protect that margin from new scope.";
  const options = [];
  const visual = taskById.get("visual-polish");
  if (plan.cutIds.includes(visual.id)) {
    options.push(option("Restore visual polish", "Add " + visual.hours + "h", "More finish; the capacity margin gets smaller.", "RestoreTask", visual.id));
  } else {
    options.push(option("Cut visual polish", "Free " + visual.hours + "h", "Keeps the integration, accessibility and QA checks.", "CutTask", visual.id));
  }
  if (plan.qualityGap) {
    const access = taskById.get("accessibility-pass");
    options.push(option("Restore the access pass", "Add " + access.hours + "h", "Brings the accessibility check back before QA.", "RestoreTask", access.id));
  } else if (!plan.cutIds.includes("accessibility-pass")) {
    options.push(option("Remove the access pass", "Free 2h", "This creates time but removes an explicit quality check.", "CutTask", "accessibility-pass"));
  }
  if (plan.availableHours + 2 <= MAX_HOURS) {
    options.push(option("Add 2h to the window", "More capacity", "Moves the cutoff assumption; task estimates stay fixed.", "SetCapacity", plan.availableHours + 2));
  } else if (plan.availableHours - 2 >= MIN_HOURS) {
    options.push(option("Test a 2h shorter window", "Less capacity", "Shows how much headroom remains if time shrinks.", "SetCapacity", plan.availableHours - 2));
  }
  const severity = plan.bufferHours < 0 ? "risk" : plan.bufferHours < 2 ? "watch" : "clear";
  const balance = plan.bufferHours < 0
    ? Math.abs(plan.bufferHours) + "h over capacity"
    : plan.bufferHours + "h buffer";
  const assumption = "Seeded estimates; one shared workstream; fixed task order; no parallel capacity. The app calculates workload and buffer locally.";
  return [
    "root = DecisionBrief(",
    "  " + JSON.stringify(title) + ",",
    "  " + JSON.stringify(summary) + ",",
    "  CapacityControl(" + JSON.stringify("Available work hours") + ", " + plan.availableHours + ", " + MIN_HOURS + ", " + MAX_HOURS + "),",
    "  Metric(" + JSON.stringify("Planned load") + ", " + plan.plannedHours + ', "h"),',
    "  Balance(" + JSON.stringify(balance) + ", " + JSON.stringify(severity) + "),",
    "  [",
    "    " + options.join(",\n    "),
    "  ],",
    "  " + JSON.stringify(assumption),
    ")"
  ].join("\n");
}
