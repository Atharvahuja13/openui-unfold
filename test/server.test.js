import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, unlinkSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { resolve } from "node:path";
import { generateDecisionUI, liveStatus, resolvePublicFilePath, server, streamDecisionUI } from "../server.mjs";

const validProgram = [
  "root = DecisionBrief(",
  '  "Protect the Friday demo",',
  '  "Cut visual polish to keep a small buffer.",',
  '  CapacityControl("Available work hours", 24, 16, 32),',
  '  Metric("Planned load", 25, "h"),',
  '  Balance("1h over capacity", "risk"),',
  '  [Option("Cut visual polish", "Free 3h", "Retain QA and access checks.", @CutTask("visual-polish"))],',
  '  "Estimates are fixed; one task runs at a time."',
  ")"
].join("\n");

const librarySpec = JSON.parse(readFileSync(resolve("openui.library.json"), "utf8"));

function sseResponse(program, includeDone = true) {
  const events = [];
  for (let i = 0; i < program.length; i += 23) {
    events.push("data: " + JSON.stringify({ choices: [{ delta: { content: program.slice(i, i + 23) } }] }) + "\n\n");
  }
  if (includeDone) events.push("data: [DONE]\n\n");
  const bytes = new TextEncoder().encode(events.join(""));
  const body = new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 13) controller.enqueue(bytes.slice(i, i + 13));
      controller.close();
    }
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

const testPromptBuilder = async (spec, instructions) => {
  assert.equal(spec.id, "unfold-decision");
  assert.match(instructions, /Authoritative facts/);
  return "test prompt builder output";
};

test("live mode reports the exact missing server settings", () => {
  assert.deepEqual(liveStatus({}), {
    liveGenerationEnabled: false,
    model: null,
    missing: ["THESYS_API_KEY", "THESYS_MODEL"]
  });
  assert.equal(liveStatus({ THESYS_API_KEY: "secret" }).missing[0], "THESYS_MODEL");
});

test("OpenUI library is valid JSON and names the interactive decision root", () => {
  assert.equal(librarySpec.root, "DecisionBrief");
  assert.ok(librarySpec.schema.properties.Option);
  assert.ok(librarySpec.schema.actions.CutTask);
});

test("static server exposes only browser assets, never server configuration or source", () => {
  assert.ok(resolvePublicFilePath("/").endsWith("/index.html"));
  assert.ok(resolvePublicFilePath("/src/app.js").endsWith("/src/app.js"));
  for (const path of ["/.env", "/server.mjs", "/package.json", "/openui.library.json", "/test/server.test.js", "/.git/config", "/%zz"]) {
    assert.equal(resolvePublicFilePath(path), null, path + " must not be served");
  }
});

test("actual HTTP server returns 200 for GET /, GET /src/app.js, and HEAD /", async (t) => {
  const socketPath = `/tmp/unfold-http-${process.pid}-${Date.now()}.sock`;
  try {
    await new Promise((resolveListen, rejectListen) => {
      const onError = (error) => rejectListen(error);
      server.once("error", onError);
      server.listen(socketPath, () => {
        server.off("error", onError);
        resolveListen();
      });
    });
  } catch (error) {
    if (error.code === "EPERM") {
      t.skip("sandbox blocks local HTTP server sockets; route assertions run when listening is permitted");
      return;
    }
    throw error;
  }

  const send = (method, path) => new Promise((resolveResponse, rejectResponse) => {
    const request = httpRequest({ socketPath, method, path, agent: false }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolveResponse({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString("utf8")
      }));
    });
    request.once("error", rejectResponse);
    request.end();
  });

  try {
    const home = await send("GET", "/");
    const app = await send("GET", "/src/app.js");
    const comparePage = await send("GET", "/?view=compare");
    const sourcePage = await send("GET", "/?view=source");
    const tutorialPage = await send("GET", "/?view=tutorial");
    const tutorialModule = await send("GET", "/src/tutorial.js");
    assert.equal(tutorialPage.status, 200);
    assert.equal(tutorialModule.status, 200);
    assert.match(tutorialPage.body, /<main id="tutorial-view"/);
    assert.match(tutorialModule.body, /progressTutorial/);
    const head = await send("HEAD", "/");
    assert.equal(comparePage.status, 200);
    assert.equal(sourcePage.status, 200);
    assert.match(comparePage.body, /<main id="compare-view"/);
    assert.match(sourcePage.body, /<main id="source-view"/);
    assert.match(home.body, /href="\/\?view=compare"/);
    assert.match(home.body, /href="\/\?view=source"/);
    assert.doesNotMatch(home.body, /<details[^>]+source-details|id="comparison-panel"/);
    assert.equal(home.status, 200);
    assert.match(home.headers["content-type"], /text\/html/);
    assert.match(home.body, /<!doctype html>/i);
    assert.equal(app.status, 200);
    assert.match(app.headers["content-type"], /javascript/);
    assert.match(app.body, /makeSeededOpenUIProgram/);
    assert.equal(head.status, 200);
    assert.equal(head.body, "");
    assert.equal(head.headers["content-length"], home.headers["content-length"]);
  } finally {
    await new Promise((resolveClose, rejectClose) => server.close((error) => error ? rejectClose(error) : resolveClose()));
    try {
      unlinkSync(socketPath);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
});

test("missing credentials stop before any provider call", async () => {
  let requests = 0;
  await assert.rejects(
    generateDecisionUI({
      env: {},
      input: { prompt: "Review this plan" },
      fetchImpl: async () => { requests += 1; throw new Error("must not call"); }
    }),
    { statusCode: 503, message: /THESYS_API_KEY and THESYS_MODEL/ }
  );
  assert.equal(requests, 0);
});

test("configured provider call stays server-side and validates live OpenUI", async () => {
  let captured;
  const result = await generateDecisionUI({
    env: { THESYS_API_KEY: "server-test-key", THESYS_MODEL: "openai/gpt-5" },
    input: {
      prompt: "Find the smallest scope cut.",
      scenario: { name: "Branch A", availableHours: 24, cutTaskIds: [] }
    },
    promptBuilder: testPromptBuilder,
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return sseResponse(validProgram);
    }
  });
  assert.equal(captured.url, "https://api.thesys.dev/v1/chat/completions");
  assert.equal(captured.options.headers.Authorization, "Bearer server-test-key");
  assert.equal(JSON.parse(captured.options.body).stream, true);
  assert.equal(captured.options.headers.Accept, "text/event-stream");
  assert.equal(JSON.parse(captured.options.body).messages[0].content, "test prompt builder output");
  assert.ok(!JSON.stringify(result).includes("server-test-key"));
  assert.equal(result.model, "openai/gpt-5");
});

test("malformed live output fails without reaching the browser renderer", async () => {
  await assert.rejects(
    generateDecisionUI({
      env: { THESYS_API_KEY: "server-test-key", THESYS_MODEL: "openai/gpt-5" },
      input: { prompt: "Review", scenario: { availableHours: 24 } },
      promptBuilder: testPromptBuilder,
      fetchImpl: async () => sseResponse(validProgram.replace('@CutTask("visual-polish")', '@CutTask("core-flow")'))
    }),
    { statusCode: 502, message: /did not match/ }
  );
});

test("a truncated upstream stream is rejected before completion", async () => {
  await assert.rejects(
    generateDecisionUI({
      env: { THESYS_API_KEY: "server-test-key", THESYS_MODEL: "openai/gpt-5" },
      input: { prompt: "Review", scenario: { availableHours: 24 } },
      promptBuilder: testPromptBuilder,
      fetchImpl: async () => sseResponse(validProgram, false)
    }),
    /completion marker/
  );
});

test("aborting the browser request cancels the upstream response reader", async () => {
  const abortController = new AbortController();
  let capturedSignal;
  let upstreamCancelled = false;
  const upstream = new ReadableStream({
    cancel() {
      upstreamCancelled = true;
    }
  });
  await assert.rejects(async () => {
    for await (const _delta of streamDecisionUI({
      env: { THESYS_API_KEY: "server-test-key", THESYS_MODEL: "openai/gpt-5" },
      input: { prompt: "Review", scenario: { availableHours: 24 } },
      promptBuilder: testPromptBuilder,
      signal: abortController.signal,
      fetchImpl: async (_url, options) => {
        capturedSignal = options.signal;
        abortController.abort(new Error("Browser connection closed."));
        return new Response(upstream, { status: 200 });
      }
    })) {}
  }, /Browser connection closed/);
  assert.equal(capturedSignal, abortController.signal);
  assert.equal(upstreamCancelled, true);
});
