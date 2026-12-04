import { expect, type Page } from "@playwright/test";

declare global {
  interface Window {
    queueIdentity: {
      owner: string | undefined;
      hold: string | null;
      held: string[];
      completed: string[];
      releases: Array<() => void>;
      counts: Array<string | undefined>;
      submitted: Array<{ owner: string | undefined; key: string }>;
      accepted: string[];
      networkOwner: string | null;
      networkReleases: Array<() => void>;
      networkStatus: number;
      setOwner: (owner: string | undefined) => void;
      online: (value: boolean) => void;
      unmount: () => void;
      snapshot: (owner: string) => Promise<unknown>;
      refresh: () => void;
      settled: number;
      releaseReads: () => void;
      remountCapture: () => void;
    };
  }
}

// Production hook, indicator, optional Mobile Flow, and real IndexedDB. Only
// authentication and HTTP responses are page-owned. Deferred results ignore
// AbortSignal intentionally so tests exercise late publication, not just abort.
export async function mountIdentityQueue(
  page: Page,
  { mobile = false, active = false, activePhoto = false, oldCount = false, photoSession = 41 } = {},
) {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/src/hooks/use-auth.ts", route => route.fulfill({
    contentType: "application/javascript",
    body: `import React from "/@id/react";
      const aliases = [];
      export function useAuth() {
        const identityId = React.useSyncExternalStore(
          cb => { window.addEventListener("fixture-identity", cb); return () => window.removeEventListener("fixture-identity", cb); },
          () => window.queueIdentity.owner
        );
        return { identityId, identityAliases: aliases };
      }`,
  }));
  await page.route("**/src/lib/offlineQueue.ts", async route => {
    const response = await route.fetch();
    let body = await response.text();
    for (const name of ["getPendingCount", "getFailedQueuedEntries"]) {
      body = body.replace(`async function ${name}(`, `async function original_${name}(`);
      body += `\nexport async function ${name}(...args) {
        const h = window.queueIdentity;
        ${name === "getPendingCount" ? "h.counts.push(args[0]);" : ""}
        const result = await original_${name}(...args);
        const label = ${JSON.stringify(name)} + ":" + args[0];
        if (h.hold === label) {
          h.hold = null;
          h.held.push(label);
          await new Promise(resolve => h.releases.push(resolve));
          h.completed.push(label);
        }
        return result;
      }\n`;
    }
    await route.fulfill({ response, body });
  });
  if (oldCount) await page.route("**/src/hooks/use-network-status.ts", async route => {
    const response = await route.fetch();
    let body = await response.text();
    // Restore just the stale-count publication/reset defect in this served copy.
    body = body.replace("if (isCurrentIdentity()) setPendingCount(count);", "setPendingCount(count);")
      .replace("setPendingCount(0);", "");
    await route.fulfill({ response, body });
  });
  const mobileSource = await (await page.request.get("/src/pages/session/MobileCaptureView.tsx")).text();
  const queryModule = mobileSource.match(/from "([^"]*\/@tanstack_react-query\.js[^"]*)"/)?.[1];
  if (!queryModule) throw new Error("Could not resolve Mobile Flow's actual query context module");
  await page.route("**/__queue-identity", route => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html><head><link rel="stylesheet" href="/src/index.css"></head>
      <body><div id="root"></div><script type="module">
      import RefreshRuntime from "/@react-refresh";
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => type => type;
      window.__vite_plugin_react_preamble_installed__ = true;
      </script><script type="module">
      import React from "/@id/react";
      import ReactDOM from "/@id/react-dom/client";
      import { QueryClientProvider } from ${JSON.stringify(queryModule)};
      import { queryClient } from "/src/lib/queryClient.ts";
      import { NetworkStatusIndicator } from "/src/components/NetworkStatusIndicator.tsx";
      import MobileCaptureView from "/src/pages/session/MobileCaptureView.tsx";
      import * as queue from "/src/lib/offlineQueue.ts";
      const h = window.queueIdentity = {
        owner: "owner-A", hold: null, held: [], completed: [], releases: [], counts: [],
        submitted: [], accepted: [], networkOwner: null, networkReleases: [], networkStatus: 200, settled: 0
      };
      h.setOwner = owner => { h.owner = owner; window.dispatchEvent(new Event("fixture-identity")); };
      h.online = value => {
        Object.defineProperty(navigator, "onLine", { configurable: true, value });
        window.dispatchEvent(new Event(value ? "online" : "offline"));
      };
      h.online(${active || activePhoto});
      h.releaseReads = () => { h.hold = null; h.releases.splice(0).forEach(resolve => resolve()); };
      h.snapshot = async owner => ({
        photos: await Promise.all((await queue.getQueuedPhotos(undefined, owner)).map(async ({ blob, inFlight, claimedAt, ...record }) =>
          ({ ...record, bytes: Array.from(new Uint8Array(await blob.arrayBuffer())) }))),
        entries: (await queue.getQueuedEntries(undefined, owner)).map(({ inFlight, claimedAt, ...record }) => record)
      });
      h.refresh = () => window.dispatchEvent(new Event("offline-queue-change"));
      const photo = { id: "A-photo", registrationKey: "A-photo", userId: "owner-A",
        sessionId: ${photoSession}, blob: new Blob(["original-A-bytes"], {type: "image/jpeg"}),
        aisle: "A", section: "1", notes: "original", isReceiving: false, isOnFloor: false, createdAt: Date.now() };
      await queue.saveToQueue(photo);
      await queue.saveEntryToQueue({ id: "A-failed", userId: "owner-A", sessionId: 41,
        data: { aisle: "private-A" }, createdAt: Date.now(), permanentlyFailed: true, failureReason: "private A failure" });
      await queue.saveEntryToQueue({ id: "B-entry", userId: "owner-B", sessionId: 42,
        data: { aisle: "B" }, createdAt: Date.now(), inFlight: true, claimedAt: Date.now() });
      ${active ? `await queue.saveEntryToQueue({ id: "A-active", userId: "owner-A", sessionId: 41,
        data: { aisle: "A" }, createdAt: Date.now() }); h.networkOwner = "owner-A";` : ""}
      ${activePhoto ? 'h.networkOwner = "owner-A";' : ""}
      window.fetch = async (url, options) => {
        if (String(url) === "/api/settings") return new Response(JSON.stringify({photoQuality: 95}));
        if (options?.method !== "POST") throw new Error("Unexpected fixture read: " + url);
        const owner = h.owner;
        const key = String(url) === "/api/uploads/direct" ? "upload:" + options.body.get("file").name
          : options.headers?.["Idempotency-Key"] || JSON.parse(options.body).registrationKey;
        h.submitted.push({ owner, key });
        const status = h.networkStatus;
        if (owner === h.networkOwner) await new Promise(resolve => h.networkReleases.push(resolve));
        const result = new Response(JSON.stringify(String(url) === "/api/uploads/direct"
          ? { objectPath: "/objects/fixture-original" } : { id: 101 }), {
            status, headers: { "Content-Type": "application/json" }
          });
        if (status === 200 && !h.accepted.includes(key)) h.accepted.push(key);
        h.settled++;
        return result;
      };
      const root = ReactDOM.createRoot(document.getElementById("root"));
      h.unmount = () => root.unmount();
      function Fixture() {
        const [version, setVersion] = React.useState(0);
        h.remountCapture = () => setVersion(v => v + 1);
        return React.createElement(QueryClientProvider, {client: queryClient},
          React.createElement(React.Fragment, null,
            React.createElement(NetworkStatusIndicator, { wsStatus: "connected" }),
            ${mobile ? 'React.createElement(MobileCaptureView, { key: version, sessionId: 41, photos: [] })' : 'React.createElement("main", null, "Disposable account queue fixture")'}
          ));
      }
      root.render(React.createElement(Fixture));
      </script></body></html>`,
  }));
  await page.goto("/__queue-identity");
  await expect.poll(async () => errors.length ? errors.join("\n") :
    await page.evaluate(() => window.queueIdentity?.counts.length ? "ready" : "loading"),
  { message: "the disposable queue fixture must mount without module errors" }).toBe("ready");
}
