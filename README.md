# Unfold

Unfold is a focused decision workspace for a sprint deadline. Change the hours left, remove an optional task, or branch a scenario to see the workload, capacity buffer, task sequence and quality checks update immediately.

The Friday sprint in the app is a **seeded sample**, not live project data. Its calculations are deterministic and run locally. The sample label stays visible in the interface.

## Run and check

Requires Node.js 20 or later. The seeded replay needs no account, API key, `.env` file, install step, or AI request; the server uses Node's built-in modules.

From this project folder, start the app with this one command:

    npm run dev

Open http://127.0.0.1:4173. The labeled Friday sample loads locally and is ready to use.

Run the local checks:

    npm test

The tests use Node's built-in runner. They do not call the network or need API credentials.
The HTTP smoke test sends real GET and HEAD requests to the Node server over a
local socket. Restricted sandboxes may block local sockets with `EPERM`; in
that case the route test is reported as skipped and must be rerun on the Mac.

## Use the workspace

Start with **Start tutorial** if you are new, or choose **Skip** and go straight to the controls. **Tutorial** in the top bar reopens the full-page practice route at any time. The exercise uses the same plan engine, but never writes its practice branch to your workspace. Try cutting visual polish, then compare the actual buffer and included quality checks. No AI call is made.

- Set available work hours with the OpenUI range control.
- Select an optional task to include or remove it.
- Create a branch to try another plan without changing the current scenario.
- Compare scenarios side by side.
- Use the OpenUI action options to apply a suggested cut or adjust the deadline window.
- Open “Inspect OpenUI source and assumptions” to read the generated program and calculation rules.

Scenarios are stored in this browser's local storage. Reset sample restores the original seed.

## Seeded replay and OpenUI

The default decision interface is a clearly labeled seeded replay. It is assembled from a local OpenUI Lang program; it is not presented as an AI response and makes no model call.

The app includes a small component library in openui.library.json. The no-dependency renderer supports only the OpenUI Lang features used by this project: statements, component calls, arrays, strings, numbers, references, and three allowlisted actions. It does not claim full OpenUI specification conformance or use the official React renderer.

The local HTTP server serves only the browser entry point, stylesheet, and required JavaScript modules. It does not expose the repository, `.env`, tests, or configuration files as static assets.

If live generation is configured, the server uses the official generateSystemPrompt function with cloud mode and the Unfold LibrarySpec. That emits OpenUI Cloud's managed config block, allowing Gateway to build and validate against this library. The browser streams the Gateway response, keeps incomplete text in the source inspector, and renders only a complete program that passes the local component, action, and scenario checks.

The live route uses the documented OpenUI Gateway Chat Completions endpoint at https://api.thesys.dev/v1/chat/completions. It uses the official server-side THESYS_API_KEY credential and a configured THESYS_MODEL. There is no live model call on page load. You must click Generate with OpenUI to send a request.

## Optional live generation

The live route is disabled unless an inference key, model identifier and the official prompt-generation package are available.

1. Install the official package when network access is available, with its optional telemetry disabled:

       OPENUI_TELEMETRY_DISABLED=1 npm install @openuidev/lang-core

2. Copy .env.example to .env.
3. Set THESYS_API_KEY to an inference key from the Thesys Console.
4. Set THESYS_MODEL to a model currently available to your account.
5. Restart the server.

The key is read only by the server, never included in browser code, logs or API responses. The app sends the prompt you enter and the active scenario's task names, estimates, capacity and cuts to the OpenUI Gateway only after you click Generate. Avoid entering confidential project information. Model or provider use may incur charges.

This environment has no configured Thesys key. The npm registry was unreachable during this implementation, so @openuidev/lang-core is not installed here; the live request path could not be exercised against the real Gateway. The app reports those missing settings and remains usable in seeded mode.

## Schedule model

- Task estimates are fixed person-hours from the seeded example.
- Tasks run one at a time in the displayed order; the sample gives no credit for parallel work.
- Dependencies show which checks wait on earlier work.
- Planned load is the sum of included estimates. Buffer equals available hours minus planned load.
- Readiness is At risk when over capacity, Tight with zero or one hour of buffer, and Protected with at least two hours of buffer.
- Removing the accessibility pass is called out separately as a quality gap.
- These rules are a planning aid, not a probability forecast.

## Scope and limits

This is a narrow sprint prototype. It demonstrates deterministic scope and capacity changes, scenario branches, a live OpenUI Gateway integration path, and inspectable assumptions. The sample tasks and estimates are illustrative. The app has no authentication, shared database, deployment setup, project data connector, full OpenUI parser, or real project schedule. Local scenario data stays in browser storage. A public deployment would need a protected server environment for the inference key.

## Attribution and license

OpenUI Lang and OpenUI Gateway documentation:

- https://www.openui.com/docs/openui-lang
- https://www.openui.com/docs/gateway
- https://www.openui.com/docs/gateway/authentication
- https://github.com/thesysdev/openui

This prototype uses the OpenUI Lang format and documents its limited local implementation. It does not copy the OpenUI SDK or another application's source. See LICENSE for the project's license.


### Dedicated review pages

Stay in the sprint room to create or edit a branch. **Compare** opens a full-page review (`/?view=compare`) with the baseline, branch, and calculated differences. **Inspect OpenUI source and assumptions** opens a separate full-page reference (`/?view=source`) with the exact current program. The Back link and browser history return to the room without changing your locally saved plans. Neither page triggers an AI request.
