/**
 * Request-bound Clerk release assertion. A redirect chain is one logical load,
 * never URL-deduplicated. Responses retain their initiating frame/document even
 * after navigation. Only completed main documents own the once-per-boot check.
 */
export function createClerkScriptBootTracker(candidateOrigin, proxyPath) {
  const boots = [];
  const records = [];
  const requests = new WeakMap();
  const frames = new WeakMap();
  const activeBoots = new WeakMap();
  const errors = [];
  const startedAt = performance.now();
  const expectedPath = new RegExp(
    `^${proxyPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/npm/@clerk/clerk-js@[^/]+/dist/clerk\\.browser\\.js$`,
  );
  const redirects = new Set([301, 302, 303, 307, 308]);
  let overflow = false;
  let frameCount = 0;
  function fail(code) {
    if (errors.length < 12) errors.push(code);
    else overflow = true;
  }
  function elapsed() { return Math.round(performance.now() - startedAt); }
  function relevant(request) {
    return (request.isNavigationRequest() && request.resourceType() === "document") ||
      new URL(request.url()).pathname.endsWith("/dist/clerk.browser.js");
  }

  function observeRequest(request, mainFrame) {
    const predecessor = request.redirectedFrom();
    const parent = predecessor ? requests.get(predecessor) : undefined;
    if (!relevant(request) && !parent?.script) return;
    if (requests.has(request)) return fail("duplicate-request-event");
    if (records.length >= 80) { overflow = true; return; }
    let frame;
    try { frame = request.frame(); } catch { fail("unattributed-frame"); }
    if (frame && !frames.has(frame)) frames.set(frame, ++frameCount);
    const url = new URL(request.url());
    const document = request.isNavigationRequest() && request.resourceType() === "document";
    const script = !document;
    const record = {
      id: records.length + 1,
      frame: frame ? frames.get(frame) : null,
      mainFrame: frame === mainFrame,
      boot: parent?.boot ?? (frame ? activeBoots.get(frame) : undefined),
      resourceType: document ? "document" : request.resourceType() === "script" ? "script" : "other",
      script,
      path: script
        ? expectedPath.test(url.pathname)
          ? url.pathname.replace(/clerk-js@[^/]+/, "clerk-js@[version]")
          : "/[UNEXPECTED-SCRIPT-PATH]"
        : ["/", "/settings", "/stats", "/sign-in"].includes(url.pathname)
          ? url.pathname : "/[OTHER-DOCUMENT]",
      candidateOrigin: url.origin === candidateOrigin,
      expectedPath: expectedPath.test(url.pathname),
      parent,
      next: undefined,
      requestedMs: elapsed(),
      status: undefined,
      respondedMs: undefined,
      javascript: false,
      failed: false,
    };
    records.push(record);
    requests.set(request, record);
    if (predecessor && !parent) fail("unknown-redirect-parent");
    if (parent) {
      if (parent.next || parent.frame !== record.frame || parent.script !== script) fail("invalid-redirect-link");
      parent.next = record;
    } else if (script) {
      if (!record.boot) fail("script-without-document");
      else record.boot.loads.push(record);
    }
  }

  function observeResponse(response) {
    const request = response.request();
    const record = requests.get(request);
    if (!record) {
      if (relevant(request)) fail("response-without-request");
      return;
    }
    if (record.status !== undefined) return fail("duplicate-response-event");
    record.status = response.status();
    record.respondedMs = elapsed();
    record.javascript = /^(?:application|text)\/javascript\b/i.test(response.headers()["content-type"] ?? "");
    if (!record.script && record.status === 200) {
      const boot = {
        id: boots.length + 1, frame: record.frame, mainFrame: record.mainFrame,
        path: record.path, candidateOrigin: record.candidateOrigin, loads: [],
      };
      boots.push(boot);
      activeBoots.set(request.frame(), boot);
      // All navigation redirect hops belong to the resulting document.
      for (let hop = record; hop; hop = hop.parent) hop.boot = boot;
    }
  }

  function observeFailure(request) {
    const record = requests.get(request);
    if (record) {
      record.failed = true;
      record.respondedMs = elapsed();
    } else if (relevant(request)) fail("failure-without-request");
  }

  function assertValid() {
    if (overflow || errors.length) throw new Error(`Clerk script attribution is incomplete: ${overflow ? "diagnostic-overflow" : errors.join(", ")}`);
    const mainBoots = boots.filter((boot) => boot.mainFrame);
    if (!mainBoots.length) throw new Error("Clerk JavaScript must load during a completed candidate document boot");
    for (const [index, boot] of mainBoots.entries()) {
      if (!boot.candidateOrigin) throw new Error("Clerk main document must use the exact candidate origin");
      if (boot.loads.length !== 1) {
        throw new Error(`Clerk JavaScript must load once from the exact candidate proxy in document boot ${index + 1} (observed ${boot.loads.length})`);
      }
      // Validate every linked hop, including redirects. A redirect status alone
      // is not evidence of a completed chain, and never masks a wrong proxy.
      for (let hop = boot.loads[0]; hop; hop = hop.next) {
        if (!hop.candidateOrigin || !hop.expectedPath || hop.resourceType !== "script" ||
            hop.failed || hop.boot !== boot || hop.frame !== boot.frame) {
          throw new Error(`Clerk JavaScript must be a 200 JavaScript response from the exact candidate proxy in document boot ${index + 1}`);
        }
        if (redirects.has(hop.status)) {
          if (!hop.next) throw new Error("Clerk script redirect chain is incomplete");
        } else if (hop.status !== 200 || !hop.javascript || hop.next) {
          throw new Error(`Clerk JavaScript must be a 200 JavaScript response from the exact candidate proxy in document boot ${index + 1}`);
        }
      }
    }
  }

  // No query strings, hosts, headers, credentials, document titles or bodies.
  function diagnostic() {
    return {
      errors: [...errors], overflow,
      observations: records.map((r) => ({
        request: r.id, frame: r.frame, mainFrame: r.mainFrame, boot: r.boot?.id ?? null,
        resourceType: r.resourceType, path: r.path, candidateOrigin: r.candidateOrigin,
        expectedPath: r.expectedPath, redirectedFrom: r.parent?.id ?? null,
        redirectedTo: r.next?.id ?? null, requestedMs: r.requestedMs,
        respondedMs: r.respondedMs ?? null, status: r.status ?? null,
        javascript: r.javascript, failed: r.failed,
        scope: r.mainFrame ? "main-document" : "child-frame",
      })),
      boots: boots.slice(-10).map((boot) => ({
        boot: boot.id, frame: boot.frame, mainFrame: boot.mainFrame,
        document: boot.path, scriptCount: boot.loads.length,
        scriptRequests: boot.loads.map((r) => r.id),
      })),
    };
  }

  return { observeRequest, observeResponse, observeFailure, assertValid, diagnostic };
}
