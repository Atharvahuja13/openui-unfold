import { MAX_HOURS, MIN_HOURS } from "./engine.js";

const COMPONENT_ARG_COUNTS = Object.freeze({
  DecisionBrief: 7,
  CapacityControl: 4,
  Metric: 3,
  Balance: 2,
  Option: 4
});

const ACTION_NAMES = new Set(["CutTask", "RestoreTask", "SetCapacity"]);

function fail(message) {
  throw new Error(message);
}

function extractProgram(input) {
  let source = String(input || "").replace(/\r\n?/g, "\n");
  const lines = source.split("\n");
  let lastContentMarker = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const marker = lines[i].trim().match(/^\]\]>openui:([a-z]+)/);
    if (marker && marker[1] === "content") lastContentMarker = i;
  }
  if (lastContentMarker >= 0) {
    const content = [];
    for (let i = lastContentMarker + 1; i < lines.length; i += 1) {
      if (/^\s*\]\]>openui:(context|end)(?:\s|$)/.test(lines[i])) break;
      content.push(lines[i]);
    }
    source = content.join("\n");
  }
  const fenceLines = source.split("\n");
  const fenced = [];
  let inFence = false;
  let scriptFence = false;
  for (const line of fenceLines) {
    const fence = line.trim().match(/^\x60{3}([^\s\x60]*)?.*$/);
    if (fence) {
      if (!inFence) {
        inFence = true;
        scriptFence = fence[1] === "openui-js";
        if (scriptFence) fenced.length = 0;
      } else {
        inFence = false;
        if (scriptFence) scriptFence = false;
      }
      continue;
    }
    if (inFence && !scriptFence) fenced.push(line);
  }
  if (fenced.length) source = fenced.join("\n");
  return source;
}

function tokenize(source) {
  const tokens = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === "\n") {
      tokens.push({ type: "newline" });
      index += 1;
      continue;
    }
    if (char === " " || char === "\t" || char === "\r") {
      index += 1;
      continue;
    }
    if (char === "#" || source.slice(index, index + 2) === "//") {
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      const quote = char;
      const start = index;
      index += 1;
      let raw = "";
      let closed = false;
      while (index < source.length) {
        const current = source[index];
        if (current === quote) {
          index += 1;
          closed = true;
          break;
        }
        if (current === "\\" && index + 1 < source.length) {
          raw += current + source[index + 1];
          index += 2;
          continue;
        }
        raw += current;
        index += 1;
      }
      if (!closed) fail("Unclosed string at character " + start + ".");
      let value;
      if (quote === '"') {
        try {
          value = JSON.parse('"' + raw + '"');
        } catch {
          fail("Invalid string escape at character " + start + ".");
        }
      } else {
        value = raw.replace(/\\(['\\nt])/g, (_match, escaped) => {
          if (escaped === "n") return "\n";
          if (escaped === "t") return "\t";
          return escaped;
        });
      }
      tokens.push({ type: "string", value });
      continue;
    }
    if (char === "$" || char === "@") {
      const prefix = char;
      index += 1;
      const match = source.slice(index).match(/^[A-Za-z_][A-Za-z0-9_]*/);
      if (!match) fail("Expected a name after " + prefix + ".");
      index += match[0].length;
      tokens.push({ type: prefix === "$" ? "state" : "action", value: match[0] });
      continue;
    }
    if (/[0-9-]/.test(char)) {
      const match = source.slice(index).match(/^-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/);
      if (!match) fail("Invalid number at character " + index + ".");
      index += match[0].length;
      tokens.push({ type: "number", value: Number(match[0]) });
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      const match = source.slice(index).match(/^[A-Za-z_][A-Za-z0-9_]*/);
      index += match[0].length;
      if (match[0] === "true") tokens.push({ type: "literal", value: true });
      else if (match[0] === "false") tokens.push({ type: "literal", value: false });
      else if (match[0] === "null") tokens.push({ type: "literal", value: null });
      else tokens.push({ type: "identifier", value: match[0] });
      continue;
    }
    const punctuation = { "=": "equals", "(": "openParen", ")": "closeParen", "[": "openBracket", "]": "closeBracket", ",": "comma" };
    if (punctuation[char]) {
      tokens.push({ type: punctuation[char] });
      index += 1;
      continue;
    }
    fail("Unsupported OpenUI token at character " + index + ".");
  }
  return tokens;
}

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.index = 0;
  }

  peek() {
    return this.tokens[this.index] || { type: "eof" };
  }

  take(type) {
    const token = this.peek();
    if (token.type !== type) fail("Expected " + type + " but found " + token.type + ".");
    this.index += 1;
    return token;
  }

  skipNewlines() {
    while (this.peek().type === "newline") this.index += 1;
  }

  parse() {
    const statements = new Map();
    while (this.peek().type !== "eof") {
      this.skipNewlines();
      if (this.peek().type === "eof") break;
      const nameToken = this.peek();
      if (nameToken.type !== "identifier" && nameToken.type !== "state") fail("Expected a statement name.");
      this.index += 1;
      this.take("equals");
      const expression = this.parseExpression();
      if (this.peek().type !== "newline" && this.peek().type !== "eof") fail("Expected the end of a statement.");
      if (statements.has(nameToken.value)) statements.delete(nameToken.value);
      statements.set(nameToken.value, { expression, state: nameToken.type === "state" });
      if (this.peek().type === "newline") this.index += 1;
    }
    if (!statements.has("root")) fail("The OpenUI program must define root.");
    return statements;
  }

  parseExpression() {
    this.skipNewlines();
    const token = this.peek();
    if (token.type === "string" || token.type === "number" || token.type === "literal") {
      this.index += 1;
      return { kind: "literal", value: token.value };
    }
    if (token.type === "openBracket") {
      this.index += 1;
      const items = [];
      this.skipNewlines();
      while (this.peek().type !== "closeBracket") {
        if (this.peek().type === "eof") fail("Unclosed array.");
        if (this.peek().type === "comma") {
          this.index += 1;
          continue;
        }
        items.push(this.parseExpression());
        if (this.peek().type === "comma") this.index += 1;
        this.skipNewlines();
      }
      this.take("closeBracket");
      return { kind: "array", items };
    }
    if (token.type === "action") {
      this.index += 1;
      this.take("openParen");
      const args = this.parseArguments("closeParen");
      return { kind: "action", name: token.value, args };
    }
    if (token.type === "identifier") {
      this.index += 1;
      if (this.peek().type !== "openParen") return { kind: "reference", name: token.value };
      this.index += 1;
      const args = this.parseArguments("closeParen");
      return { kind: "component", name: token.value, args };
    }
    if (token.type === "state") {
      this.index += 1;
      return { kind: "state", name: token.value };
    }
    fail("Expected a value, found " + token.type + ".");
  }

  parseArguments(endType) {
    const args = [];
    this.skipNewlines();
    while (this.peek().type !== endType) {
      if (this.peek().type === "eof") fail("Unclosed component or action call.");
      if (this.peek().type === "comma") {
        this.index += 1;
        continue;
      }
      args.push(this.parseExpression());
      if (this.peek().type === "comma") this.index += 1;
      this.skipNewlines();
    }
    this.take(endType);
    return args;
  }
}

function evaluate(node, statements, state, stack) {
  if (node.kind === "literal") return node.value;
  if (node.kind === "array") return node.items.map((item) => evaluate(item, statements, state, stack));
  if (node.kind === "component") {
    return { kind: "component", name: node.name, args: node.args.map((arg) => evaluate(arg, statements, state, stack)) };
  }
  if (node.kind === "action") {
    return { kind: "action", name: node.name, args: node.args.map((arg) => evaluate(arg, statements, state, stack)) };
  }
  if (node.kind === "reference" || node.kind === "state") {
    const name = node.name;
    if (node.kind === "state" && Object.hasOwn(state, name)) return state[name];
    if (!statements.has(name)) fail("Unresolved reference: " + name + ".");
    if (stack.includes(name)) fail("Circular reference: " + name + ".");
    return evaluate(statements.get(name).expression, statements, state, [...stack, name]);
  }
  fail("Unknown expression.");
}

export function parseOpenUI(program, options = {}) {
  const source = extractProgram(program);
  const statements = new Parser(tokenize(source)).parse();
  const state = options.state || {};
  return evaluate(statements.get("root").expression, statements, state, ["root"]);
}

function component(node, name, argCount) {
  if (!node || node.kind !== "component" || node.name !== name) fail("Expected " + name + ".");
  if (node.args.length !== argCount) fail(name + " needs " + argCount + " arguments.");
  return node.args;
}

function finiteNumber(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(label + " must be a finite number.");
  return value;
}

function textValue(value, label) {
  if (typeof value !== "string" || value.length > 500) fail(label + " must be a short string.");
  return value;
}

function validateAction(action, context) {
  if (!action || action.kind !== "action" || !ACTION_NAMES.has(action.name)) fail("Unsupported OpenUI action.");
  if (action.name === "CutTask" || action.name === "RestoreTask") {
    if (action.args.length !== 1 || typeof action.args[0] !== "string") fail(action.name + " needs one task id.");
    const task = (context.tasks || []).find((item) => item.id === action.args[0]);
    if (!task || !task.cuttable) fail("The suggested task action is not allowed.");
    const alreadyCut = (context.cutTaskIds || []).includes(task.id);
    if (action.name === "CutTask" && alreadyCut) fail("That task is already removed.");
    if (action.name === "RestoreTask" && !alreadyCut) fail("That task is not currently removed.");
    return;
  }
  if (action.args.length !== 1) fail("SetCapacity needs one number.");
  const hours = finiteNumber(action.args[0], "Capacity");
  if (hours < MIN_HOURS || hours > MAX_HOURS) fail("Capacity is outside the supported range.");
}

export function validateDecisionBrief(tree, context = {}) {
  const rootArgs = component(tree, "DecisionBrief", COMPONENT_ARG_COUNTS.DecisionBrief);
  textValue(rootArgs[0], "Title");
  textValue(rootArgs[1], "Summary");
  const capacityArgs = component(rootArgs[2], "CapacityControl", COMPONENT_ARG_COUNTS.CapacityControl);
  textValue(capacityArgs[0], "Capacity label");
  const capacityValue = finiteNumber(capacityArgs[1], "Available hours");
  const min = finiteNumber(capacityArgs[2], "Minimum hours");
  const max = finiteNumber(capacityArgs[3], "Maximum hours");
  if (min !== MIN_HOURS || max !== MAX_HOURS) fail("Capacity range must match the supported limits.");
  if (capacityValue < min || capacityValue > max) fail("Available hours are outside the supported range.");
  const loadArgs = component(rootArgs[3], "Metric", COMPONENT_ARG_COUNTS.Metric);
  textValue(loadArgs[0], "Metric label");
  const loadValue = finiteNumber(loadArgs[1], "Planned load");
  textValue(loadArgs[2], "Metric unit");
  const balanceArgs = component(rootArgs[4], "Balance", COMPONENT_ARG_COUNTS.Balance);
  textValue(balanceArgs[0], "Balance label");
  if (!["risk", "watch", "clear"].includes(balanceArgs[1])) fail("Unsupported balance severity.");
  const options = rootArgs[5];
  if (!Array.isArray(options) || options.length > 4) fail("The brief must have no more than four options.");
  for (const option of options) {
    const args = component(option, "Option", COMPONENT_ARG_COUNTS.Option);
    textValue(args[0], "Option label");
    textValue(args[1], "Option delta");
    textValue(args[2], "Option consequence");
    validateAction(args[3], context);
  }
  textValue(rootArgs[6], "Assumption");

  if (context.expected) {
    if (capacityValue !== context.expected.availableHours) fail("Generated capacity does not match the active scenario.");
    if (loadValue !== context.expected.plannedHours) fail("Generated workload does not match the deterministic calculation.");
    const expectedSeverity = context.expected.bufferHours < 0 ? "risk" : context.expected.bufferHours < 2 ? "watch" : "clear";
    if (balanceArgs[1] !== expectedSeverity) fail("Generated readiness does not match the deterministic calculation.");
  }
  return tree;
}

export function validateOpenUI(program, context = {}) {
  return validateDecisionBrief(parseOpenUI(program), context);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

export function renderDecisionBrief(program, target, handlers, context = {}) {
  target.replaceChildren();
  const tree = validateOpenUI(program, context);
  const args = tree.args;
  const brief = element("section", "generated-brief");
  brief.setAttribute("aria-label", "OpenUI decision brief");
  brief.append(element("h3", "", args[0]));
  brief.append(element("p", "generated-summary", args[1]));

  const capacityArgs = args[2].args;
  const capacity = element("div", "openui-capacity");
  const label = element("label", "", capacityArgs[0]);
  label.htmlFor = "openui-capacity-slider";
  const output = element("output", "", capacityArgs[1] + "h");
  output.id = "openui-capacity-output";
  const slider = document.createElement("input");
  slider.type = "range";
  slider.id = "openui-capacity-slider";
  slider.min = String(capacityArgs[2]);
  slider.max = String(capacityArgs[3]);
  slider.step = "1";
  slider.value = String(capacityArgs[1]);
  slider.disabled = Boolean(handlers.disabled);
  slider.setAttribute("aria-label", capacityArgs[0]);
  slider.setAttribute("aria-describedby", "openui-capacity-output");
  slider.setAttribute("aria-valuetext", slider.value + " hours");
  slider.dataset.focusKey = "openui-capacity-slider";
  slider.addEventListener("input", () => {
    output.value = slider.value + "h";
    output.textContent = slider.value + "h";
    slider.setAttribute("aria-valuetext", slider.value + " hours");
  });
  slider.addEventListener("change", () => {
    handlers.onAction({ kind: "action", name: "SetCapacity", args: [Number(slider.value)] }, slider.dataset.focusKey);
  });
  capacity.append(label, output, slider);
  brief.append(capacity);

  const metricArgs = args[3].args;
  const metrics = element("div", "brief-metrics");
  const load = element("div", "brief-metric");
  load.append(element("span", "brief-metric-label", metricArgs[0].toUpperCase()));
  load.append(element("strong", "brief-metric-value", metricArgs[1] + metricArgs[2]));
  const currentCapacity = element("div", "brief-metric");
  currentCapacity.append(element("span", "brief-metric-label", capacityArgs[0].toUpperCase()));
  currentCapacity.append(element("strong", "brief-metric-value", capacityArgs[1] + "h"));
  metrics.append(load, currentCapacity);
  brief.append(metrics);

  const balanceArgs = args[4].args;
  const balance = element("div", "brief-balance");
  balance.dataset.severity = balanceArgs[1];
  balance.append(element("span", "balance-symbol", balanceArgs[1] === "clear" ? "✓" : balanceArgs[1] === "watch" ? "!" : "×"));
  balance.append(element("span", "", balanceArgs[0]));
  brief.append(balance);

  if (args[5].length) {
    const options = element("div", "option-list");
    options.append(element("span", "option-list-label", "WAYS TO CHANGE THIS PLAN"));
    for (const option of args[5]) {
      const optionArgs = option.args;
      const button = element("button", "openui-option");
      button.type = "button";
      button.disabled = Boolean(handlers.disabled);
      const action = optionArgs[3];
      const focusKey = action.name === "CutTask" || action.name === "RestoreTask"
        ? "openui-task-option:" + action.args[0]
        : "openui-capacity-option";
      button.dataset.focusKey = focusKey;
      const copy = element("span", "option-copy");
      copy.append(element("span", "option-title", optionArgs[0]));
      copy.append(element("span", "option-consequence", optionArgs[2]));
      button.append(copy, element("span", "option-delta", optionArgs[1]));
      button.addEventListener("click", () => handlers.onAction(action, focusKey));
      options.append(button);
    }
    brief.append(options);
  }

  const assumption = element("p", "openui-assumption");
  const labelStrong = element("strong", "", "Assumption · ");
  assumption.append(labelStrong, document.createTextNode(args[6]));
  brief.append(assumption);
  target.append(brief);
  return tree;
}
