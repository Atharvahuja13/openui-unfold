import { BASELINE_HOURS, MAX_HOURS, MIN_HOURS, TASKS, cloneScenario, computePlan, createInitialState, formatSignedHours, setTaskCut } from "./engine.js";
import { renderDecisionBrief, validateOpenUI } from "./openui.js";
import { makeSeededOpenUIProgram } from "./replay.js";
import { createTutorial, progressTutorial, tutorialPlans } from "./tutorial.js";

const STORAGE_KEY = "unfold-sprint-room-v1";
const ONBOARDING_KEY = "unfold-onboarding-seen-v1";
const MAX_SCENARIOS = 5;
const byId = (id) => document.getElementById(id);
const taskById = new Map(TASKS.map((task) => [task.id, task]));
const elements = {
  tabs: byId("scenario-tabs"),
  hint: byId("scenario-hint"),
  tabsParent: byId("scenario-tabs"),
  planned: byId("planned-hours"),
  available: byId("available-hours"),
  included: byId("included-count"),
  balanceMetric: byId("balance-metric"),
  balanceValue: byId("balance-value"),
  balanceUnit: byId("balance-unit"),
  balanceFoot: byId("balance-foot"),
  readinessMetric: byId("readiness-metric"),
  readiness: byId("readiness-value"),
  qualityFoot: byId("quality-foot"),
  planMeta: byId("plan-meta"),
  rulerLabel: byId("ruler-label"),
  rulerFill: byId("ruler-fill"),
  rulerMarker: byId("ruler-marker"),
  rulerEnd: byId("ruler-end"),
  tasks: byId("task-list"),
  generated: byId("generated-ui"),
  source: byId("openui-source"),
  sourceKind: byId("source-kind"),
  generationMode: byId("generation-mode"),
  liveStatus: byId("live-status"),
  generateButton: byId("generate-button"),
  generationPrompt: byId("generation-prompt"),
  deltaList: byId("delta-list"),
  comparisonContent: byId("comparison-content"),
  comparisonSummary: byId("comparison-summary"),
  comparisonCount: byId("comparison-count"),
  compareEmpty: byId("compare-empty"),
  sourceContext: byId("source-context"),
  saveLabel: byId("save-label"),
  toast: byId("toast")
};

function boundedHours(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return BASELINE_HOURS;
  return Math.max(MIN_HOURS, Math.min(MAX_HOURS, Math.round(number)));
}

function restoreState() {
  const fallback = createInitialState();
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (!saved || !Array.isArray(saved.scenarios)) return fallback;
    const scenarios = saved.scenarios.slice(0, MAX_SCENARIOS).map((scenario, index) => {
      const id = typeof scenario.id === "string" ? scenario.id : "branch-" + index;
      const allowedCuts = TASKS.filter((task) => task.cuttable).map((task) => task.id);
      return {
        id,
        name: typeof scenario.name === "string" && scenario.name.length ? scenario.name.slice(0, 32) : "Branch " + index,
        availableHours: boundedHours(scenario.availableHours),
        cutTaskIds: Array.isArray(scenario.cutTaskIds) ? scenario.cutTaskIds.filter((id) => allowedCuts.includes(id)) : []
      };
    });
    if (!scenarios.some((item) => item.id === "baseline")) scenarios.unshift(fallback.scenarios[0]);
    const activeId = scenarios.some((item) => item.id === saved.activeId) ? saved.activeId : "baseline";
    return {
      activeId,
      generatedProgram: null,
      generationKind: "seeded",
      nextBranch: Number.isInteger(saved.nextBranch) ? Math.max(1, saved.nextBranch) : scenarios.length,
      scenarios
    };
  } catch {
    return fallback;
  }
}

let state = restoreState();
let liveEnabled = false;
let generationBusy = false;
let toastTimer = null;
let tutorial = createTutorial();

const viewMeta = {
  workspace: { element: "main", title: "page-title", label: "Sprint room", pageTitle: "Decision workspace" },
  compare: { element: "compare-view", title: "comparison-title", label: "Compare", pageTitle: "Compare scenarios" },
  source: { element: "source-view", title: "source-page-title", label: "Source", pageTitle: "OpenUI source and assumptions" },
  tutorial: { element: "tutorial-view", title: "tutorial-title", label: "Tutorial", pageTitle: "Quick-start tutorial" }
};
let currentView = "workspace";
let returningToWorkspace = false;
let returnTarget = "";
let workspaceScroll = 0;

function viewFromLocation() {
  const value = new URLSearchParams(window.location.search).get("view");
  return typeof value === "string" && Object.hasOwn(viewMeta, value) ? value : "workspace";
}

function syncView(view, { moveFocus = false, focusId = "", scrollTop = 0 } = {}) {
  currentView = view;
  for (const [key, meta] of Object.entries(viewMeta)) byId(meta.element).hidden = key !== view;
  const meta = viewMeta[view];
  document.title = "Unfold — " + meta.pageTitle;
  byId("view-crumb").textContent = meta.label;
  byId("skip-link").setAttribute("href", "#" + meta.element);
  byId("reset-button").hidden = view !== "workspace";
  byId("tutorial-link").hidden = view === "tutorial";
  if (view === "tutorial") renderTutorial();
  if (moveFocus) {
    let target = focusId && byId(focusId);
    if (target && target.closest("[hidden]")) target = byId("tutorial-link");
    target ||= byId(meta.title);
    target.focus({ preventScroll: true });
    window.scrollTo(0, scrollTop);
  }
}

function navigateView(view, link) {
  if (returningToWorkspace) return;
  if (view === "workspace") {
    if (currentView === "workspace") {
      syncView(view, { moveFocus: true });
    } else if (window.history.state?.unfoldFromWorkspace === true) {
      returningToWorkspace = true;
      window.history.back();
    } else {
      window.history.replaceState(null, "", "/");
      syncView(view, { moveFocus: true });
    }
    return;
  }
  if (view === currentView) return;
  if (view === "tutorial") tutorial = createTutorial();
  const fromWorkspace = currentView === "workspace";
  if (fromWorkspace) {
    returnTarget = link.id;
    workspaceScroll = window.scrollY;
  }
  const historyEntry = { unfoldFromWorkspace: fromWorkspace, unfoldReturnId: returnTarget, unfoldReturnScroll: workspaceScroll };
  window.history.pushState(historyEntry, "", "/?view=" + view);
  syncView(view, { moveFocus: true });
}

for (const link of document.querySelectorAll("[data-view-link]")) {
  link.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    navigateView(link.dataset.viewLink, link);
  });
}
window.history.scrollRestoration = "manual";
window.addEventListener("popstate", () => {
  const view = viewFromLocation();
  returningToWorkspace = false;
  if (view === currentView) return; // Skip-link fragment navigation is not a view change.
  const historyEntry = window.history.state;
  if (view !== "workspace" && historyEntry?.unfoldFromWorkspace) {
    returnTarget = historyEntry.unfoldReturnId || "";
    workspaceScroll = historyEntry.unfoldReturnScroll || 0;
  }
  syncView(view, { moveFocus: true, focusId: view === "workspace" ? returnTarget : "", scrollTop: view === "workspace" ? workspaceScroll : 0 });
});

function activeScenario() {
  return state.scenarios.find((scenario) => scenario.id === state.activeId) || state.scenarios[0];
}

function baselineScenario() {
  return state.scenarios.find((scenario) => scenario.id === "baseline") || state.scenarios[0];
}

function saveState() {
  const snapshot = {
    activeId: state.activeId,
    nextBranch: state.nextBranch,
    scenarios: state.scenarios
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    elements.saveLabel.textContent = "Saved locally";
  } catch {
    elements.saveLabel.textContent = "Local save unavailable";
  }
}

function notify(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => elements.toast.classList.remove("is-visible"), 2800);
}

function createNode(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function dismissOnboarding() {
  byId("onboarding-card").hidden = true;
  try { localStorage.setItem(ONBOARDING_KEY, "yes"); } catch { /* In-session dismissal still works. */ }
}

function showOnboardingIfNeeded() {
  let seen = false;
  try { seen = localStorage.getItem(ONBOARDING_KEY) === "yes"; } catch { /* Show once in this page. */ }
  byId("onboarding-card").hidden = seen;
}

function tutorialButton(label, isPrimary, action) {
  const button = createNode("button", isPrimary ? "branch-button tutorial-action" : "route-back tutorial-action", label);
  button.type = "button";
  button.addEventListener("click", action);
  return button;
}

function tutorialDecision(action, taskId) {
  const next = progressTutorial(tutorial, action, taskId);
  if (next === tutorial) return;
  tutorial = next;
  if (tutorial.step === "result") dismissOnboarding();
  renderTutorial({ moveFocus: true });
}

function tutorialMetric(label, plan) {
  const metric = createNode("article", "tutorial-value" + (plan.bufferHours < 0 ? " is-over" : ""));
  const quality = plan.qualityGap ? "Accessibility pass missing" : "Accessibility pass included";
  metric.append(
    createNode("span", "section-kicker", label),
    createNode("strong", "tutorial-hours", formatSignedHours(plan.bufferHours)),
    createNode("span", "tutorial-readiness", plan.readiness + " · " + quality),
    createNode("span", "tutorial-budget", plan.plannedHours + "h planned / " + plan.availableHours + "h available")
  );
  return metric;
}

function renderTutorial({ moveFocus = false } = {}) {
  const panel = byId("tutorial-panel");
  const { baseline, branch } = tutorialPlans(tutorial);
  const step = tutorial.step;
  const position = { branch: 0, cut: 1, compare: 2, result: 2 }[step];
  document.querySelectorAll(".tutorial-steps li").forEach((node, index) => {
    if (index === position) node.setAttribute("aria-current", "step");
    else node.removeAttribute("aria-current");
    node.classList.toggle("is-done", index < position || step === "result");
  });
  const status = createNode("span", "section-kicker tutorial-status", step === "result" ? "PRACTICE COMPLETE" : "STEP " + (position + 1) + " OF 3");
  const title = createNode("h2", "tutorial-step-title");
  title.id = "tutorial-step-title";
  title.tabIndex = -1;
  const description = createNode("p", "tutorial-body");
  const figures = createNode("div", "tutorial-values");
  const actions = createNode("div", "tutorial-actions");
  if (step === "branch") {
    title.textContent = "Make a copy of the plan";
    description.textContent = "The team has 24 hours left and 25 hours of work. Branch before you try a cut.";
    figures.append(tutorialMetric("BASELINE", baseline));
    actions.append(tutorialButton("Make a practice branch", true, () => tutorialDecision("create")));
  } else if (step === "cut") {
    title.textContent = "Pick one task to remove";
    description.textContent = "Both cuts free time. Only one keeps the accessibility pass in the plan.";
    figures.append(tutorialMetric("PRACTICE BRANCH", branch));
    actions.append(
      tutorialButton("Cut visual polish (3h)", true, () => tutorialDecision("cut", "visual-polish")),
      tutorialButton("Cut accessibility pass (2h)", false, () => tutorialDecision("cut", "accessibility-pass"))
    );
  } else if (step === "compare") {
    title.textContent = "Check what your cut changed";
    description.textContent = branch.qualityGap
      ? "The branch now fits, but the accessibility check is gone. Compare it with the original to see the cost."
      : "The branch now has two hours to spare without removing the accessibility check.";
    figures.append(tutorialMetric("PRACTICE BRANCH", branch));
    actions.append(tutorialButton("Compare plans", true, () => tutorialDecision("compare")));
    const other = branch.qualityGap ? "visual-polish" : "accessibility-pass";
    actions.append(tutorialButton(branch.qualityGap ? "Try cutting visual polish instead" : "Try cutting accessibility instead", false, () => tutorialDecision("cut", other)));
  } else {
    title.textContent = branch.qualityGap ? "On time, with a quality gap" : "Friday is protected";
    description.textContent = branch.qualityGap
      ? "You gained time, but QA no longer includes the accessibility check. Try a different cut to see the trade-off."
      : "You freed three hours. The original still runs an hour over; your branch has a two-hour buffer and keeps accessibility.";
    figures.append(tutorialMetric("BASELINE · UNCHANGED", baseline), tutorialMetric("PRACTICE BRANCH", branch));
    actions.append(tutorialButton("Open sprint room", true, () => navigateView("workspace", byId("tutorial-exit"))));
    actions.append(tutorialButton("Try again", false, () => {
      tutorial = createTutorial();
      renderTutorial({ moveFocus: true });
    }));
  }
  panel.replaceChildren(status, title, description, figures, actions);
  if (moveFocus) title.focus({ preventScroll: false });
}

function actionContext(scenario, plan) {
  return {
    tasks: TASKS,
    cutTaskIds: plan.cutIds,
    expected: {
      availableHours: plan.availableHours,
      plannedHours: plan.plannedHours,
      bufferHours: plan.bufferHours
    },
    scenario
  };
}

function renderTabs() {
  elements.tabs.replaceChildren();
  for (const scenario of state.scenarios) {
    const tab = createNode("button", "scenario-tab");
    tab.type = "button";
    tab.id = "tab-" + scenario.id;
    tab.setAttribute("aria-pressed", String(scenario.id === state.activeId));
    tab.setAttribute("aria-controls", "main");
    tab.disabled = generationBusy;
    tab.append(createNode("span", "tab-dot", ""));
    tab.append(document.createTextNode(scenario.name));
    tab.addEventListener("click", () => {
      state.activeId = scenario.id;
      state.generatedProgram = null;
      state.generationKind = "seeded";
      render();
      byId(tab.id)?.focus({ preventScroll: true });
    });
    elements.tabs.append(tab);
  }
  const active = activeScenario();
  elements.hint.textContent = active.id === "baseline" ? "Baseline plan" : "Branch copied from current plan";
  byId("workspace-guidance").textContent = active.id === "baseline"
    ? "Make a copy before changing the plan."
    : active.cutTaskIds.includes("visual-polish")
      ? "Compare with the baseline to see what changed."
      : "Try cutting visual polish, then compare with the baseline.";
}

function renderMetrics(scenario, plan) {
  elements.planned.textContent = String(plan.plannedHours);
  elements.available.textContent = String(plan.availableHours);
  elements.included.textContent = plan.includedCount + (plan.includedCount === 1 ? " task in scope" : " tasks in scope");
  elements.balanceMetric.classList.toggle("is-risk", plan.bufferHours < 0);
  elements.balanceMetric.classList.toggle("is-clear", plan.bufferHours >= 0);
  elements.balanceValue.textContent = plan.bufferHours < 0 ? "−" + Math.abs(plan.bufferHours) : "+" + plan.bufferHours;
  elements.balanceUnit.textContent = plan.bufferHours < 0 ? "h over" : "h buffer";
  elements.balanceFoot.textContent = plan.bufferHours < 0 ? "Scope or time must change" : plan.bufferHours < 2 ? "Little room for variance" : "Room for a small change";
  elements.readiness.textContent = plan.readiness;
  elements.readinessMetric.classList.toggle("is-risk", plan.readiness === "At risk");
  elements.readinessMetric.classList.toggle("is-protected", plan.readiness === "Protected");
  elements.qualityFoot.textContent = plan.qualityGap ? "Accessibility check removed" : "Accessibility pass included";
  elements.planMeta.replaceChildren();
  elements.planMeta.append(document.createTextNode(plan.includedCount + " steps "));
  const separator = createNode("span", "", "·");
  elements.planMeta.append(separator, document.createTextNode(plan.plannedHours + "h"));

  const scale = Math.max(30, Math.ceil(Math.max(plan.plannedHours, plan.availableHours) / 5) * 5);
  elements.rulerLabel.textContent = plan.plannedHours + "h of " + plan.availableHours + "h available";
  elements.rulerEnd.textContent = scale + "h scale";
  elements.rulerFill.style.width = Math.min(100, (plan.plannedHours / scale) * 100) + "%";
  elements.rulerFill.classList.toggle("is-over", plan.bufferHours < 0);
  elements.rulerMarker.style.left = Math.min(100, (plan.availableHours / scale) * 100) + "%";
}

function renderTasks(plan, scenario) {
  elements.tasks.replaceChildren();
  for (const task of plan.sequence) {
    const row = createNode("li", "task-row" + (task.cut ? " is-cut" : ""));
    const number = createNode("span", "task-index", String(task.order).padStart(2, "0"));
    const content = createNode("div", "task-content");
    const title = createNode("div", "task-title");
    const text = createNode("span", "task-title-text", task.title);
    const stateLabel = task.cut ? "CUT" : task.kind === "must" ? "MUST" : task.kind === "quality" ? "QUALITY" : "OPTIONAL";
    const tag = createNode("span", "task-state" + (task.cut ? " removed" : task.cuttable ? " optional" : ""), stateLabel);
    title.append(text, tag);
    content.append(title);
    const subtitle = createNode("div", "task-subtitle");
    subtitle.append(document.createTextNode(task.owner));
    if (task.dependsOn.length) {
      subtitle.append(document.createTextNode(" · waits on "));
      task.dependsOn.forEach((id, index) => {
        const dependency = taskById.get(id);
        if (index) subtitle.append(document.createTextNode(", "));
        const link = createNode("span", task.missingDependencies.includes(id) ? "dep-link missing" : "dep-link", dependency ? dependency.title : id);
        subtitle.append(link);
      });
    } else {
      subtitle.append(document.createTextNode(" · first step"));
    }
    if (task.affectedByCut) {
      subtitle.append(document.createTextNode(" · upstream check removed"));
    }
    content.append(subtitle);
    const hours = createNode("span", "task-hours", task.cut ? "—" : task.hours + "h");
    const control = createNode("button", "cut-control", task.cut ? "+" : "−");
    control.type = "button";
    control.disabled = !task.cuttable || generationBusy;
    control.setAttribute("aria-label", (task.cut ? "Restore " : "Remove ") + task.title + (task.cut ? " to " : " from ") + scenario.name);
    control.dataset.focusKey = "task-toggle:" + task.id;
    control.title = task.cut ? "Restore optional task" : "Remove optional task";
    if (task.cuttable) {
      control.addEventListener("click", () => {
        applyAction({
          kind: "action",
          name: task.cut ? "RestoreTask" : "CutTask",
          args: [task.id]
        }, control.dataset.focusKey);
      });
    }
    row.append(number, content, hours, control);
    elements.tasks.append(row);
  }
}

function renderDeltas(plan, scenario) {
  const baseline = baselineScenario();
  const baselinePlan = computePlan(baseline);
  const list = [];
  const workloadDelta = plan.plannedHours - baselinePlan.plannedHours;
  const capacityDelta = plan.availableHours - baselinePlan.availableHours;
  const bufferDelta = plan.bufferHours - baselinePlan.bufferHours;
  if (scenario.id === "baseline" && workloadDelta === 0 && capacityDelta === 0) {
    list.push({ symbol: "·", text: "No edits yet. The seeded plan begins " + Math.abs(plan.bufferHours) + "h over the window.", value: "BASELINE" });
  } else {
    if (workloadDelta !== 0) list.push({ symbol: "↘", text: "Planned workload changed by " + formatSignedHours(workloadDelta) + ".", value: formatSignedHours(workloadDelta) });
    if (capacityDelta !== 0) list.push({ symbol: "↗", text: "Available time changed by " + formatSignedHours(capacityDelta) + ".", value: formatSignedHours(capacityDelta) });
    if (bufferDelta !== 0) list.push({ symbol: "→", text: "Capacity balance improved by " + formatSignedHours(bufferDelta) + ".", value: formatSignedHours(bufferDelta) });
    if (!list.length) list.push({ symbol: "·", text: "This branch matches the baseline so far.", value: "UNCHANGED" });
  }
  if (plan.qualityGap) list.push({ symbol: "!", text: "The accessibility pass is out of scope; QA no longer has that check.", value: "QUALITY GAP" });
  for (const change of list) {
    const item = createNode("li", "delta-item");
    item.append(createNode("span", "delta-symbol", change.symbol));
    item.append(createNode("span", "", change.text));
    item.append(createNode("span", "delta-value", change.value));
    elements.deltaList.append(item);
  }
}

function renderComparison() {
  const active = activeScenario();
  const baseline = computePlan(baselineScenario());
  const activePlan = computePlan(active);
  const count = state.scenarios.length;
  elements.comparisonCount.textContent = count + (count === 1 ? " plan" : " plans");
  elements.compareEmpty.hidden = count > 1;
  elements.comparisonSummary.replaceChildren();
  for (const [label, value] of [
    ["Baseline buffer", baseline.bufferHours],
    [active.id === "baseline" ? "Current buffer" : active.name + " buffer", activePlan.bufferHours],
    ["Change vs. baseline", activePlan.bufferHours - baseline.bufferHours]
  ]) {
    const metric = createNode("div", "compare-overview-metric");
    metric.append(createNode("dt", "", label), createNode("dd", value < 0 ? "is-negative" : "", formatSignedHours(value)));
    elements.comparisonSummary.append(metric);
  }
  elements.comparisonContent.replaceChildren();
  for (const scenario of state.scenarios) {
    const plan = computePlan(scenario);
    const card = createNode("article", "compare-card" + (scenario.id === state.activeId ? " is-active" : ""));
    const head = createNode("div", "compare-card-head");
    head.append(createNode("h3", "compare-card-title", scenario.name));
    head.append(createNode("span", "compare-card-tag", scenario.id === "baseline" ? "REFERENCE" : scenario.id === state.activeId ? "ACTIVE" : "BRANCH"));
    card.append(head);
    const stats = createNode("div", "compare-stats");
    const cells = [
      ["PLANNED", plan.plannedHours + "h", false],
      ["AVAILABLE", plan.availableHours + "h", false],
      ["BUFFER", formatSignedHours(plan.bufferHours), plan.bufferHours < 0],
      ["READINESS", plan.qualityGap ? plan.readiness + " · GAP" : plan.readiness, false]
    ];
    for (const cell of cells) {
      const cellNode = createNode("div", "compare-stat");
      cellNode.append(createNode("span", "compare-stat-label", cell[0]));
      const value = createNode("strong", "compare-stat-value" + (cell[2] ? " is-negative" : ""), cell[1]);
      cellNode.append(value);
      stats.append(cellNode);
    }
    card.append(stats);
    const cuts = plan.cutIds.length ? plan.cutIds.map((id) => taskById.get(id).title).join(", ") : "No optional tasks cut";
    card.append(createNode("p", "compare-foot", cuts));
    elements.comparisonContent.append(card);
  }
}

function getProgram(scenario, plan) {
  if (state.generatedProgram && state.generationKind === "live") return state.generatedProgram;
  return makeSeededOpenUIProgram(scenario, plan);
}

function renderBrief(scenario, plan) {
  const program = getProgram(scenario, plan);
  const context = actionContext(scenario, plan);
  try {
    renderDecisionBrief(program, elements.generated, { onAction: applyAction, disabled: generationBusy }, context);
    elements.source.textContent = program;
    elements.sourceKind.textContent = state.generationKind === "live" ? "LIVE GENERATED" : "SEEDED REPLAY";
    elements.generationMode.textContent = state.generationKind === "live" ? "OpenUI Gateway response · live" : "Seeded replay · local, deterministic";
    byId("replay-banner").querySelector(".replay-label").textContent = state.generationKind === "live" ? "LIVE RESPONSE" : "NO AI CALL";
  } catch (error) {
    elements.generated.replaceChildren(createNode("div", "openui-error", "This OpenUI response could not be rendered safely. The deterministic planner is still available. " + error.message));
    elements.source.textContent = program;
    elements.sourceKind.textContent = "INVALID RESPONSE";
  }
}

function render() {
  const scenario = activeScenario();
  const plan = computePlan(scenario);
  elements.deltaList.replaceChildren();
  renderTabs();
  renderMetrics(scenario, plan);
  renderTasks(plan, scenario);
  renderBrief(scenario, plan);
  elements.sourceContext.textContent = scenario.name;
  renderDeltas(plan, scenario);
  renderComparison();
  saveState();
}

function applyAction(action, focusKey = "") {
  if (generationBusy) return;
  const scenario = activeScenario();
  const plan = computePlan(scenario);
  try {
    let message = "";
    if (action.name === "SetCapacity") {
      const hours = Number(action.args[0]);
      if (!Number.isFinite(hours) || hours < MIN_HOURS || hours > MAX_HOURS) throw new Error("That capacity is outside the supported range.");
      scenario.availableHours = Math.round(hours);
      message = "Available time set to " + scenario.availableHours + "h.";
    } else if (action.name === "CutTask" || action.name === "RestoreTask") {
      const id = action.args[0];
      const task = taskById.get(id);
      if (!task || !task.cuttable) throw new Error("Only a listed optional task can be changed.");
      const wasCut = plan.cutIds.includes(id);
      if (action.name === "CutTask" && !wasCut) {
        scenario.cutTaskIds = setTaskCut(scenario, id, true).cutTaskIds;
        message = task.title + " removed. Downstream checks recalculated.";
      } else if (action.name === "RestoreTask" && wasCut) {
        scenario.cutTaskIds = setTaskCut(scenario, id, false).cutTaskIds;
        message = task.title + " restored. Workload recalculated.";
      } else {
        return;
      }
    } else {
      throw new Error("This OpenUI action is not supported.");
    }
    state.generatedProgram = null;
    state.generationKind = "seeded";
    render();
    if (focusKey) {
      const replacement = [...document.querySelectorAll("[data-focus-key]")]
        .find((node) => node.dataset.focusKey === focusKey);
      if (replacement instanceof HTMLElement) replacement.focus();
    }
    notify(message);
  } catch (error) {
    notify(error.message);
  }
}

function makeLiveRequest(scenario, plan, prompt) {
  return {
    prompt,
    scenario: {
      name: scenario.name,
      availableHours: plan.availableHours,
      plannedHours: plan.plannedHours,
      bufferHours: plan.bufferHours,
      readiness: plan.readiness,
      qualityGap: plan.qualityGap,
      cutTaskIds: plan.cutIds,
      tasks: TASKS.map((task) => ({
        id: task.id,
        title: task.title,
        hours: task.hours,
        cuttable: task.cuttable,
        kind: task.kind,
        dependsOn: task.dependsOn
      }))
    }
  };
}

async function generateLiveBrief() {
  if (!liveEnabled) return;
  const prompt = elements.generationPrompt.value.trim();
  if (!prompt) {
    elements.generationPrompt.focus();
    setLiveStatus("Enter a question for the live OpenUI generation.", "is-error");
    return;
  }
  const scenario = activeScenario();
  const plan = computePlan(scenario);
  const context = actionContext(scenario, plan);
  generationBusy = true;
  render();
  byId("main").setAttribute("aria-busy", "true");
  byId("branch-button").disabled = true;
  byId("reset-button").disabled = true;
  elements.generateButton.disabled = true;
  elements.generateButton.textContent = "Generating…";
  setLiveStatus("Streaming an OpenUI response. The key stays on the server.", "");
  elements.generationMode.textContent = "OpenUI Gateway · streaming…";
  byId("replay-banner").querySelector(".replay-label").textContent = "STREAMING";
  try {
    const response = await fetch("/api/decision-ui", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makeLiveRequest(scenario, plan, prompt))
    });
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error || "Live generation failed.");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let program = "";
    let completed = false;
    let streamError = null;
    const consumeLine = (line) => {
      if (!line.startsWith("data:")) return;
      const payload = line.slice(5).trim();
      if (!payload) return;
      const event = JSON.parse(payload);
      if (event.error) {
        streamError = event.error;
        return;
      }
      if (event.delta) {
        program += event.delta;
        elements.source.textContent = program;
        elements.sourceKind.textContent = "LIVE STREAMING";
        try {
          validateOpenUI(program, context);
          renderDecisionBrief(program, elements.generated, { onAction: applyAction, disabled: true }, context);
        } catch {
          // An incomplete or invalid prefix stays in the source inspector until it parses safely.
        }
      }
      if (event.done) completed = true;
    };
    while (true) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value || new Uint8Array(), { stream: !chunk.done });
      let lineBreak = buffer.indexOf("\n");
      while (lineBreak >= 0) {
        const line = buffer.slice(0, lineBreak).replace(/\r$/, "");
        buffer = buffer.slice(lineBreak + 1);
        consumeLine(line);
        lineBreak = buffer.indexOf("\n");
      }
      if (chunk.done) break;
    }
    if (buffer.trim()) consumeLine(buffer.trim());
    if (streamError) throw new Error(streamError);
    if (!completed) throw new Error("The OpenUI stream ended before validation completed.");
    validateOpenUI(program, context);
    state.generatedProgram = program;
    state.generationKind = "live";
    generationBusy = false;
    byId("main").removeAttribute("aria-busy");
    byId("branch-button").disabled = false;
    byId("reset-button").disabled = false;
    render();
    setLiveStatus("Complete OpenUI response parsed and validated.", "is-ready");
  } catch (error) {
    generationBusy = false;
    byId("main").removeAttribute("aria-busy");
    byId("branch-button").disabled = false;
    byId("reset-button").disabled = false;
    state.generatedProgram = null;
    state.generationKind = "seeded";
    render();
    setLiveStatus(error.message || "Live generation failed.", "is-error");
  } finally {
    elements.generateButton.disabled = !liveEnabled;
    const arrow = createNode("span", "", "↗");
    arrow.setAttribute("aria-hidden", "true");
    elements.generateButton.replaceChildren(document.createTextNode("Generate with OpenUI "), arrow);
  }
}

function setLiveStatus(text, className) {
  elements.liveStatus.textContent = text;
  elements.liveStatus.className = "live-status" + (className ? " " + className : "");
}

function createBranch() {
  if (generationBusy) return;
  if (state.scenarios.length >= MAX_SCENARIOS) {
    notify("This sample supports up to " + MAX_SCENARIOS + " scenarios.");
    return;
  }
  const sourceName = activeScenario().name;
  const branchId = "branch-" + state.nextBranch;
  const branch = cloneScenario(activeScenario(), branchId, "Branch " + state.nextBranch);
  state.nextBranch += 1;
  state.scenarios.push(branch);
  state.activeId = branch.id;
  state.generatedProgram = null;
  state.generationKind = "seeded";
  render();
  notify(branch.name + " created from " + sourceName + ". Edits stay separate.");
}

function resetSample() {
  if (generationBusy) return;
  state = createInitialState();
  render();
  readLiveStatus();
  notify("Sample restored to its original state.");
}

async function readLiveStatus() {
  try {
    const response = await fetch("/api/status", { headers: { Accept: "application/json" } });
    const status = await response.json();
    liveEnabled = Boolean(status.liveGenerationEnabled);
    elements.generateButton.disabled = !liveEnabled;
    if (liveEnabled) {
      setLiveStatus("Live generation is ready · " + status.model + ". A request may incur model charges.", "is-ready");
    } else {
      const missing = Array.isArray(status.missing) ? status.missing : [];
      const requirement = missing.length ? missing.join(" and ") : "the server configuration";
      setLiveStatus("Live generation unavailable: configure " + requirement + ". The seeded replay needs no key.", "");
    }
  } catch {
    liveEnabled = false;
    elements.generateButton.disabled = true;
    setLiveStatus("Local server status is unavailable. Seeded replay still works.", "is-error");
  }
}

byId("onboarding-skip").addEventListener("click", () => {
  dismissOnboarding();
  byId("branch-button").focus();
});
byId("branch-button").addEventListener("click", createBranch);
byId("reset-button").addEventListener("click", resetSample);
elements.generateButton.addEventListener("click", generateLiveBrief);
elements.generationPrompt.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && liveEnabled) generateLiveBrief();
});

render();
showOnboardingIfNeeded();
const route = viewFromLocation();
returnTarget = window.history.state?.unfoldReturnId || "";
workspaceScroll = window.history.state?.unfoldReturnScroll || 0;
syncView(route, { moveFocus: route !== "workspace" && !window.location.hash });
readLiveStatus();
