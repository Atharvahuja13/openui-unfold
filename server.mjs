import { createServer } from "node:http";
import { readFile, readFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_HOURS, MIN_HOURS, TASKS, computePlan } from "./src/engine.js";
import { validateOpenUI } from "./src/openui.js";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)));
const ROOT_PREFIX = ROOT.endsWith(sep) ? ROOT : ROOT + sep;
const GATEWAY_URL = "https://api.thesys.dev/v1/chat/completions";
const PUBLIC_FILES = new Set([
  "/index.html",
  "/styles.css",
  "/src/app.js",
  "/src/engine.js",
  "/src/openui.js",
  "/src/replay.js",
  "/src/tutorial.js"
]);

export function loadDotEnv(path = resolve(ROOT, ".env"), env = process.env) {
  let source = "";
  try {
    source = readFileSync(path, "utf8");
  } catch {
    return env;
  }
  for (const line of source.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match || line.trim().startsWith("#") || Object.hasOwn(env, match[1])) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    env[match[1]] = value;
  }
  return env;
}

function promptSdkAvailable() {
  try {
    import.meta.resolve("@openuidev/lang-core");
    return true;
  } catch {
    return false;
  }
}

export function liveStatus(env = process.env, options = {}) {
  const credentialsConfigured = Boolean(env.THESYS_API_KEY && env.THESYS_MODEL);
  const sdkAvailable = options.sdkAvailable === undefined ? promptSdkAvailable() : options.sdkAvailable;
  const configured = credentialsConfigured && sdkAvailable;
  return {
    liveGenerationEnabled: configured,
    model: credentialsConfigured ? env.THESYS_MODEL : null,
    missing: [
      ...(!env.THESYS_API_KEY ? ["THESYS_API_KEY"] : []),
      ...(!env.THESYS_MODEL ? ["THESYS_MODEL"] : []),
      ...(credentialsConfigured && !sdkAvailable ? ["@openuidev/lang-core"] : [])
    ]
  };
}

function normalizeScenario(input) {
  const availableHours = Number(input && input.availableHours);
  const bounded = Number.isFinite(availableHours) ? Math.round(Math.max(MIN_HOURS, Math.min(MAX_HOURS, availableHours))) : 24;
  const cuttable = new Set(TASKS.filter((task) => task.cuttable).map((task) => task.id));
  const cutTaskIds = Array.isArray(input && input.cutTaskIds) ? [...new Set(input.cutTaskIds.filter((id) => cuttable.has(id)))] : [];
  return {
    id: "live",
    name: typeof (input && input.name) === "string" ? input.name.slice(0, 32) : "Active scenario",
    availableHours: bounded,
    cutTaskIds
  };
}

function generationInstructions(scenario, plan) {
  const scenarioFacts = {
    availableHours: plan.availableHours,
    plannedHours: plan.plannedHours,
    bufferHours: plan.bufferHours,
    readiness: plan.readiness,
    qualityGap: plan.qualityGap,
    includedTasks: plan.includedTasks.map((task) => ({ id: task.id, title: task.title, hours: task.hours })),
    currentlyRemoved: plan.cutIds,
    allowedActions: {
      cutTaskIds: plan.includedTasks.filter((task) => task.cuttable).map((task) => task.id),
      restoreTaskIds: plan.cutIds,
      minCapacity: MIN_HOURS,
      maxCapacity: MAX_HOURS
    }
  };
  return [
    "Generate one complete OpenUI Lang 1.0 program for a sprint decision brief.",
    "Return only OpenUI Lang statements. Do not return Markdown, JavaScript, HTML, CSS, or prose outside the program.",
    "Use exactly the components and actions declared by the OpenUI Cloud config block. Define root first or use references that resolve to the root component.",
    "The deterministic scenario facts below are authoritative. Do not change or invent task hours, workload, capacity, buffer, readiness, or task identifiers.",
    "The root must be DecisionBrief(title, summary, capacity, load, balance, options, assumption).",
    "Use one to three Option components. Every Option must invoke one allowlisted action with the exact syntax @CutTask(taskId), @RestoreTask(taskId), or @SetCapacity(hours).",
    "Use CutTask only for an included optional task in allowedActions.cutTaskIds. Use RestoreTask only for a removed optional task in allowedActions.restoreTaskIds. SetCapacity must be between minCapacity and maxCapacity.",
    "CapacityControl must show availableHours. Metric must show plannedHours with unit h. Balance severity must be risk if buffer is negative, watch if buffer is 0 or 1, otherwise clear.",
    "Keep the recommendation specific to the stated sprint. Describe an accessibility omission as a quality gap; do not call a plan safe solely because removing that check creates buffer.",
    "Do not create unsupported components, names, actions, or references.",
    "Authoritative facts: " + JSON.stringify(scenarioFacts),
    "Active scenario name: " + scenario.name
  ].join("\n\n");
}

async function buildOfficialCloudPrompt(librarySpec, instructions) {
  let openuiCore;
  try {
    openuiCore = await import("@openuidev/lang-core");
  } catch {
    const error = new Error("Live generation needs the official @openuidev/lang-core prompt generator. Install it with npm install @openuidev/lang-core, then restart the server.");
    error.statusCode = 503;
    throw error;
  }
  if (typeof openuiCore.generateSystemPrompt !== "function") {
    const error = new Error("The installed @openuidev/lang-core package does not export generateSystemPrompt.");
    error.statusCode = 503;
    throw error;
  }
  return openuiCore.generateSystemPrompt({
    cloud: true,
    library: librarySpec,
    promptOptions: {
      preamble: "You create concise, actionable sprint decision interfaces for Unfold."
    },
    instructions
  });
}

async function* readCompletionDeltas(body, signal) {
  if (!body) throw new Error("OpenUI Gateway returned no response stream.");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let done = false;
  const cancelReader = () => {
    reader.cancel(signal && signal.reason).catch(() => {});
  };
  if (signal) signal.addEventListener("abort", cancelReader, { once: true });
  try {
    if (signal && signal.aborted) throw signal.reason || new Error("OpenUI generation was cancelled.");
    while (!done) {
      const chunk = await reader.read();
      done = chunk.done;
      if (signal && signal.aborted) throw signal.reason || new Error("OpenUI generation was cancelled.");
      buffer += decoder.decode(chunk.value || new Uint8Array(), { stream: !done });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (line.startsWith("data:")) {
          const payload = line.slice(5).trim();
          if (payload === "[DONE]") return;
          if (payload) {
            let event;
            try {
              event = JSON.parse(payload);
            } catch {
              throw new Error("OpenUI Gateway sent an invalid stream event.");
            }
            const delta = event.choices && event.choices[0] && event.choices[0].delta && event.choices[0].delta.content;
            if (typeof delta === "string" && delta) yield delta;
            const providerError = event.error && event.error.message;
            if (providerError) throw new Error("OpenUI Gateway stream failed.");
          }
        }
        newline = buffer.indexOf("\n");
      }
    }
    if (buffer.startsWith("data:")) {
      const payload = buffer.slice(5).trim();
      if (payload === "[DONE]") return;
      if (payload) {
        try {
          const event = JSON.parse(payload);
          const delta = event.choices && event.choices[0] && event.choices[0].delta && event.choices[0].delta.content;
          if (typeof delta === "string" && delta) yield delta;
          if (event.error) throw new Error("OpenUI Gateway stream failed.");
        } catch (error) {
          if (error.message === "OpenUI Gateway stream failed.") throw error;
          throw new Error("OpenUI Gateway sent an invalid final stream event.");
        }
      }
    }
    if (signal && signal.aborted) throw signal.reason || new Error("OpenUI generation was cancelled.");
    throw new Error("OpenUI Gateway stream ended before its completion marker.");
  } catch (error) {
    try {
      await reader.cancel(error);
    } catch {}
    throw error;
  } finally {
    if (signal) signal.removeEventListener("abort", cancelReader);
    try {
      reader.releaseLock();
    } catch {}
  }
}

export async function* streamDecisionUI({ env = process.env, input, fetchImpl = fetch, librarySpec = null, promptBuilder = null, signal = null }) {
  const status = liveStatus(env, { sdkAvailable: promptBuilder ? true : undefined });
  if (!status.liveGenerationEnabled) {
    const missing = status.missing.join(" and ");
    const error = new Error("Live generation is disabled. Set " + missing + " in the server environment.");
    error.statusCode = 503;
    throw error;
  }
  if (!librarySpec) librarySpec = JSON.parse(readFileSync(resolve(ROOT, "openui.library.json"), "utf8"));
  const prompt = typeof (input && input.prompt) === "string" ? input.prompt.trim().slice(0, 500) : "";
  if (!prompt) {
    const error = new Error("Enter a short decision question first.");
    error.statusCode = 400;
    throw error;
  }

  const scenario = normalizeScenario(input && input.scenario);
  const plan = computePlan(scenario);
  const buildPrompt = promptBuilder || buildOfficialCloudPrompt;
  const instructions = generationInstructions(scenario, plan);
  const system = await buildPrompt(librarySpec, instructions);
  if (signal && signal.aborted) throw signal.reason || new Error("OpenUI generation was cancelled.");
  const gatewayResponse = await fetchImpl(GATEWAY_URL, {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + env.THESYS_API_KEY,
      "Content-Type": "application/json",
      "Accept": "text/event-stream"
    },
    signal: signal || undefined,
    body: JSON.stringify({
      model: env.THESYS_MODEL,
      stream: true,
      temperature: 0.2,
      max_tokens: 900,
      messages: [
        { role: "system", content: system },
        { role: "user", content: prompt }
      ]
    })
  });
  if (!gatewayResponse.ok) {
    const error = new Error("OpenUI Gateway returned HTTP " + gatewayResponse.status + ". Check the server key, model and account access.");
    error.statusCode = 502;
    throw error;
  }
  let openuiLang = "";
  for await (const delta of readCompletionDeltas(gatewayResponse.body, signal)) {
    openuiLang += delta;
    yield delta;
  }
  if (!openuiLang.trim()) {
    const error = new Error("OpenUI Gateway returned an empty decision interface.");
    error.statusCode = 502;
    throw error;
  }
  try {
    validateOpenUI(openuiLang, {
      tasks: TASKS,
      cutTaskIds: plan.cutIds,
      expected: { availableHours: plan.availableHours, plannedHours: plan.plannedHours, bufferHours: plan.bufferHours }
    });
  } catch {
    const error = new Error("The live response did not match Unfold's supported OpenUI library. The local deterministic view is unchanged.");
    error.statusCode = 502;
    throw error;
  }
}

export async function generateDecisionUI(options) {
  let openuiLang = "";
  for await (const delta of streamDecisionUI(options)) openuiLang += delta;
  return {
    openuiLang,
    model: (options.env || process.env).THESYS_MODEL,
    scenario: normalizeScenario(options.input && options.input.scenario).name
  };
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(body);
}

function parseRequestBody(request, maxBytes = 16_384) {
  return new Promise((resolveBody, reject) => {
    let body = "";
    let bytes = 0;
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxBytes) {
        reject(Object.assign(new Error("Request is too large."), { statusCode: 413 }));
        request.destroy();
        return;
      }
      body += chunk;
    });
    request.on("end", () => {
      try {
        resolveBody(JSON.parse(body || "{}"));
      } catch {
        reject(Object.assign(new Error("Request body must be valid JSON."), { statusCode: 400 }));
      }
    });
    request.on("error", reject);
  });
}

function securityHeaders(response, type) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  if (type) response.setHeader("Content-Type", type);
}

export function resolvePublicFilePath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const requested = decoded === "/" ? "/index.html" : decoded;
  if (!PUBLIC_FILES.has(requested)) return null;
  return resolve(ROOT, "." + requested);
}

function staticFile(pathname, response) {
  const filePath = resolvePublicFilePath(pathname);
  if (!filePath) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }
  if (!filePath.startsWith(ROOT_PREFIX)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }
  const types = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml"
  };
  readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    securityHeaders(response, types[extname(filePath)] || "application/octet-stream");
    response.setHeader("Content-Length", data.length);
    response.setHeader("Cache-Control", "no-store");
    response.end(data);
  });
}

loadDotEnv();
export const server = createServer(async (request, response) => {
  let pathname = "/";
  try {
    pathname = new URL(request.url || "/", "http://localhost").pathname;
  } catch {
    response.writeHead(400);
    response.end("Bad request");
    return;
  }
  securityHeaders(response);
  if (request.method === "GET" && pathname === "/api/status") {
    sendJson(response, 200, liveStatus(process.env));
    return;
  }
  if (request.method === "POST" && pathname === "/api/decision-ui") {
    let input;
    try {
      input = await parseRequestBody(request);
    } catch (error) {
      sendJson(response, error.statusCode || 400, { error: error.message });
      return;
    }
    const status = liveStatus(process.env);
    if (!status.liveGenerationEnabled) {
      sendJson(response, 503, { error: "Live generation is disabled. Set " + status.missing.join(" and ") + " in the server environment." });
      return;
    }
    const controller = new AbortController();
    response.once("close", () => {
      if (!response.writableEnded) controller.abort(new Error("Browser connection closed."));
    });
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    });
    try {
      for await (const delta of streamDecisionUI({ env: process.env, input, signal: controller.signal })) {
        response.write("data: " + JSON.stringify({ delta }) + "\n\n");
      }
      if (!response.destroyed) response.write("data: " + JSON.stringify({ done: true, model: status.model }) + "\n\n");
    } catch (error) {
      if (!controller.signal.aborted && !response.destroyed) {
        response.write("data: " + JSON.stringify({ error: error.message || "Live generation failed." }) + "\n\n");
      }
    }
    if (!response.destroyed) response.end();
    return;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { "Allow": "GET, HEAD, POST" });
    response.end("Method not allowed");
    return;
  }
  if (request.method === "HEAD") {
    const filePath = resolvePublicFilePath(pathname);
    if (!filePath) {
      response.writeHead(404);
      response.end();
      return;
    }
    if (!filePath.startsWith(ROOT_PREFIX)) {
      response.writeHead(403);
      response.end();
      return;
    }
    readFile(filePath, (error, data) => {
      if (error) {
        response.writeHead(404);
        response.end();
        return;
      }
      const types = {
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml"
      };
      securityHeaders(response, types[extname(filePath)] || "application/octet-stream");
      response.setHeader("Content-Length", data.length);
      response.setHeader("Cache-Control", "no-store");
      response.end();
    });
    return;
  }
  staticFile(pathname, response);
});

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4173);
  const host = process.env.HOST || "127.0.0.1";
  server.listen(port, host, () => {
    process.stdout.write("Unfold running at http://" + host + ":" + port + "\n");
    if (!liveStatus().liveGenerationEnabled) {
      process.stdout.write("Live OpenUI generation is disabled; set THESYS_API_KEY and THESYS_MODEL to enable it.\n");
    }
  });
}
