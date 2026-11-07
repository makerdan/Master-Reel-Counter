import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { describe, test } from "node:test";
import express, { type RequestHandler } from "express";
import { registerAudioRoutes } from "../replit_integrations/audio/routes";
import { registerImageRoutes } from "../replit_integrations/image/routes";
import { AI_RESOURCE_LIMITS as LIMITS } from "../replit_integrations/ai-resource-protection";
import type { IChatStorage } from "../replit_integrations/chat/storage";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function fixture(
  run: (f: {
    post: (path: string, user?: string, body?: object) => Promise<Response>;
    url: string;
    calls: { conversion: number; transcription: number; audio: number; image: number };
  }) => Promise<void>,
  hooks: { image?: () => Promise<void>; convert?: (signal?: AbortSignal) => Promise<void> } = {},
) {
  const app = express();
  const authenticate: RequestHandler = (req, res, next) => {
    const sub = req.get("x-fixture-user");
    if (!sub) { res.sendStatus(401); return; }
    (req as any).user = { claims: { sub } };
    next();
  };
  const calls = { conversion: 0, transcription: 0, audio: 0, image: 0 };
  const storage = {
    getConversation: async () => ({ id: 1 }),
    getMessagesByConversation: async () => [],
    createMessage: async () => ({}),
  } as unknown as IChatStorage;
  registerAudioRoutes(app, {
    authenticate, storage,
    convertAudio: async (buffer, signal) => {
      calls.conversion++;
      await hooks.convert?.(signal);
      return { buffer, format: "wav" };
    },
    transcribe: async () => { calls.transcription++; return "speech"; },
    createAudioStream: async () => {
      calls.audio++;
      return (async function* () {
        yield { choices: [{ delta: { audio: { transcript: "reply" } } }] };
      })();
    },
  });
  // Production also parses ordinary JSON before the integration routes.
  app.use(express.json());
  registerImageRoutes(app, {
    authenticate,
    generate: async () => {
      calls.image++;
      await hooks.image?.();
      return { data: [{ b64_json: "image" }] };
    },
  });
  const server = http.createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}`;
  try {
    await run({
      url, calls,
      post: (path, user = "account-a", body = path.includes("messages")
        ? { audio: "c2FmZS1hdWRpbw==" } : { prompt: "draw a reel" }) => fetch(`${url}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json", "x-fixture-user": user,
          // These headers must not skip a limiter or change its account key.
          "x-replit-e2e": "1", "x-forwarded-for": `192.0.2.${Math.floor(Math.random() * 200) + 1}`,
        },
        body: JSON.stringify(body),
      }),
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const audioPath = "/api/conversations/1/messages";
const imagePath = "/api/generate-image";
async function expectStatus(response: Response, status: number) {
  assert.equal(response.status, status, await response.text());
  if (status === 429) assert.ok(Number(response.headers.get("retry-after")) > 0);
}

describe("AI resource abuse protection", { timeout: 15_000 }, () => {
  for (const [path, limit] of [
    [audioPath, LIMITS.audioPerMinute], [imagePath, LIMITS.imagesPerMinute],
  ] as const) {
    test(`account rate cap blocks paid work on ${path}`, async () => {
      await fixture(async ({ post, calls }) => {
        for (let i = 0; i < limit; i++) await expectStatus(await post(path), 200);
        const before = { ...calls };
        // A different conversation still shares the same audio endpoint cap.
        const retryPath = path === audioPath ? "/api/conversations/2/messages" : path;
        await expectStatus(await post(retryPath), 429);
        assert.deepEqual(calls, before);
        await expectStatus(await post(path, "account-b"), 200);
        if (path === audioPath) {
          assert.equal(calls.conversion, limit + 1);
          assert.equal(calls.transcription, limit + 1);
          assert.equal(calls.audio, limit + 1);
        } else assert.equal(calls.image, limit + 1);
      });
    });
  }

  test("shared daily cap spans audio and image; endpoint windows and daily allowance recover", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    try {
      await fixture(async ({ post, calls }) => {
        for (let i = 0; i < LIMITS.requestsPerDay; i++) {
          // Advance only Date: no network/HTTP timers or live server intervals are mocked.
          t.mock.timers.tick(60_001);
          await expectStatus(await post(i % 2 === 0 ? audioPath : imagePath), 200);
        }
        const before = { ...calls };
        t.mock.timers.tick(60_001);
        await expectStatus(await post(audioPath), 429);
        await expectStatus(await post(imagePath), 429);
        assert.deepEqual(calls, before, "daily rejections must not convert or spend");
        await expectStatus(await post(imagePath, "account-b"), 200);
        t.mock.timers.tick(24 * 60 * 60 * 1000);
        await expectStatus(await post(audioPath), 200);
      });
    } finally { t.mock.timers.reset(); }
  });

  test("both endpoints share account single flight and two server slots", async () => {
    const started = deferred();
    const release = deferred();
    let entered = 0;
    await fixture(async ({ post, calls }) => {
      const first = post(imagePath);
      await started.promise;
      await expectStatus(await post(audioPath), 429);
      assert.equal(calls.conversion, 0);
      const second = post(audioPath, "account-b");
      // Resolve when both actual operations have entered, not just the HTTP requests.
      while (entered < 2) await new Promise<void>((resolve) => setImmediate(resolve));
      await expectStatus(await post(imagePath, "account-c"), 429);
      assert.equal(calls.image, 1);
      assert.equal(calls.conversion, 1);
      release.resolve();
      await expectStatus(await first, 200);
      await expectStatus(await second, 200);
      await expectStatus(await post(imagePath, "account-c"), 200);
    }, {
      image: async () => { entered++; started.resolve(); await release.promise; },
      convert: async () => { entered++; await release.promise; },
    }).finally(() => release.resolve());
  });

  test("provider failure releases the shared slot and failed attempts still count", async () => {
    await fixture(async ({ post, calls }) => {
      for (let i = 0; i < LIMITS.imagesPerMinute; i++) {
        await expectStatus(await post(imagePath), 500);
      }
      await expectStatus(await post(imagePath), 429);
      assert.equal(calls.image, LIMITS.imagesPerMinute);
      await expectStatus(await post(audioPath), 200);
    }, { image: async () => { throw new Error("provider failed"); } });
  });

  test("disconnect cannot release an image slot before its provider settles", async () => {
    const started = deferred();
    const release = deferred();
    const settled = deferred();
    await fixture(async ({ url, post, calls }) => {
      const controller = new AbortController();
      const pending = fetch(`${url}${imagePath}`, {
        method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json", "x-fixture-user": "account-a" },
        body: JSON.stringify({ prompt: "reel" }),
      });
      await started.promise;
      controller.abort();
      await assert.rejects(pending);
      await expectStatus(await post(audioPath), 429);
      assert.equal(calls.conversion, 0);
      release.resolve();
      await settled.promise;
      // Let the handler resume and execute finally after the provider returns.
      await new Promise<void>((resolve) => setImmediate(resolve));
      await expectStatus(await post(audioPath), 200);
    }, {
      image: async () => { started.resolve(); await release.promise; settled.resolve(); },
    }).finally(() => release.resolve());
  });

  test("audio disconnect aborts work and releases its slot after conversion settles", async () => {
    const started = deferred();
    const aborted = deferred();
    const release = deferred();
    const settled = deferred();
    await fixture(async ({ url, post, calls }) => {
      const controller = new AbortController();
      const pending = fetch(`${url}${audioPath}`, {
        method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json", "x-fixture-user": "account-a" },
        body: JSON.stringify({ audio: "c2FmZS1hdWRpbw==" }),
      });
      await started.promise;
      controller.abort();
      await assert.rejects(pending);
      await aborted.promise;
      await expectStatus(await post(imagePath), 429);
      release.resolve();
      await settled.promise;
      await new Promise<void>((resolve) => setImmediate(resolve));
      await expectStatus(await post(imagePath), 200);
      assert.equal(calls.transcription, 0);
      assert.equal(calls.audio, 0);
    }, {
      convert: async (signal) => {
        signal?.addEventListener("abort", aborted.resolve, { once: true });
        started.resolve();
        await release.promise;
        settled.resolve();
      },
    }).finally(() => release.resolve());
  });

  test("authentication failures spend no allowance or provider work", async () => {
    await fixture(async ({ post, calls }) => {
      for (const path of [audioPath, imagePath]) {
        for (let i = 0; i < 6; i++) await expectStatus(await post(path, ""), 401);
        await expectStatus(await post(path), 200);
      }
      assert.deepEqual(calls, { conversion: 1, transcription: 1, audio: 1, image: 1 });
    });
  });
});
