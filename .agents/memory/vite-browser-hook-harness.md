---
name: Vite browser hook harnesses
description: Importing real React hooks into disposable browser documents under a client-root Vite server.
---

Use Vite's module-ID routes when a disposable browser document imports package
dependencies; do not assume root-relative node_modules URLs are served. For
CommonJS dependencies, the module-ID response can expose only a default export.

**Why:** The app's Vite root is a client subdirectory. A root-relative
node_modules request can return application HTML instead of JavaScript, so a
browser fixture never reaches its hook assertions.

**How to apply:** Keep the fixture on the app origin, import the actual hook
through its source-module route, and use the resolved dependency default exports.
Separate module-loading failures from application assertion failures.

Disposable HTML importing React TSX components needs Vite's React-refresh
preamble before the component module loads.

**Why:** Direct source-hook fixtures without JSX can load without it, while a
TSX indicator import fails before the fixture initializes. That failure is not
evidence about the hook's behavior.

**How to apply:** Install the standard refresh runtime hook and preamble marker
in an earlier module script, and surface browser module errors separately from
state assertions.

Resolve context-provider imports to the same optimized module URL used by the
production component, including its version query.

**Why:** An `/@id/` package import and Vite's optimized dependency URL can create
separate context singletons. A mounted provider then does not satisfy the real
component's context, even though both imports name the same package.

**How to apply:** Inspect the served component's transformed imports and reuse
that exact provider module URL in disposable browser documents.

Pause virtual browser time before mounting timer-owning hooks.

**Why:** Pausing after mounting consumes a variable part of the first deadline;
later exact-boundary assertions can then fail despite correct timer behavior.

**How to apply:** Install and pause the clock before the fixture document mounts
its hook, then advance only the durations the scenario explicitly controls.

For routed WebSockets, drive drops through the server-side route and establish
browser-side admission using an observable room-sync refresh barrier.

**Why:** An init-script wrapper around the native WebSocket can see Vite's socket
instead of Playwright's replacement session socket, depending on injection order.
Tracking socket count or closing those native instances does not establish that
the hook was admitted or that its session transport was dropped.

**How to apply:** Send joined through the controlled route, then a room sync
whose query refresh is observable; wait for it before closing that same route.
