import assert from "node:assert/strict";
import "./ai-resource-abuse-cases";
import http from "node:http";
import { once } from "node:events";
import express, { type RequestHandler } from "express";
import { describe, test } from "node:test";
import { registerAudioRoutes } from "../replit_integrations/audio/routes.js";
import {
  InvalidAudioPayloadError,
  MAX_AUDIO_BYTES,
  openai,
  speechToText,
} from "../replit_integrations/audio/client.js";
import {
  MAX_IMAGE_PROMPT_CHARACTERS,
  registerImageRoutes,
} from "../replit_integrations/image/routes.js";
import type { IChatStorage } from "../replit_integrations/chat/storage.js";
import { DEFAULT_AI_MODEL_SELECTIONS, REPLIT_AI_MODELS } from "../providers/approved-models.js";
import { createHelpChatHandler } from "../routes.js";
import { PoeProviderError, type PoeProvider } from "../providers/poe.js";
import { createReplitTextProvider, type ReplitTextProvider } from "../providers/replit-text.js";
import { streamHelpChat } from "../providers/help-chat.js";
import type { AiUsageEvent } from "../providers/ai-usage.js";

const configuredHelpChatModel = async () => DEFAULT_AI_MODEL_SELECTIONS.helpChatModelId;

const authenticatedUser: RequestHandler = (req, _res, next) => {
  (req as typeof req & { user: { claims: { sub: string } } }).user = {
    claims: { sub: req.get("x-ai-safety-user") ?? "ai-safety-test-user" },
  };
  next();
};

function createStorage(savedMessages: Array<{ role: string; content: string }> = []): IChatStorage {
  const conversation = { id: 1, userId: "ai-safety-test-user", title: "Audio test" } as any;
  return {
    getConversation: async (id, userId) =>
      id === 1 && userId === "ai-safety-test-user" ? conversation : undefined,
    getAllConversations: async () => [conversation],
    createConversation: async () => conversation,
    deleteConversation: async () => {},
    getMessagesByConversation: async () => savedMessages as any,
    createMessage: async (_id, role, content) => {
      const message = { role, content };
      savedMessages.push(message);
      return message as any;
    },
  };
}

async function withServer<T>(app: express.Express, run: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = http.createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

function openAiStreamResponse(content: string): Response {
  const events = [
    { choices: [{ index: 0, delta: { content }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ];
  const body = `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("AI provider API safety", () => {
  test("aborting during an audio provider retry wait prevents another attempt", async () => {
    const originalFetch = openai.fetch;
    const controller = new AbortController();
    let firstAttemptStarted!: () => void;
    const firstAttempt = new Promise<void>((resolve) => { firstAttemptStarted = resolve; });
    let errorBodyRead!: () => void;
    const providerErrorRead = new Promise<void>((resolve) => { errorBodyRead = resolve; });
    let providerAttempts = 0;

    openai.fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "data:,") return new Response("form-data probe");
      providerAttempts++;
      firstAttemptStarted();
      const response = new Response(JSON.stringify({ error: { message: "rate limited" } }), {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "x-should-retry": "true",
          "retry-after-ms": "5000",
        },
      });
      const readResponseText = response.text.bind(response);
      response.text = async () => {
        const text = await readResponseText();
        errorBodyRead();
        return text;
      };
      return response;
    };

    try {
      const transcription = speechToText(Buffer.from("test audio"), "wav", controller.signal);
      await firstAttempt;
      let errorReadTimeout: NodeJS.Timeout | undefined;
      await Promise.race([
        providerErrorRead,
        new Promise((_, reject) => {
          errorReadTimeout = setTimeout(() => reject(new Error("provider error was not handled")), 1000);
        }),
      ]).finally(() => {
        if (errorReadTimeout) clearTimeout(errorReadTimeout);
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      controller.abort();
      await assert.rejects(transcription);
      assert.equal(providerAttempts, 1);
    } finally {
      controller.abort();
      openai.fetch = originalFetch;
    }
  });

  test("help chat rejects unapproved model IDs and prevents client overrides of the admin-configured model", async () => {
    const app = express();
    app.use(express.json());
    const selectedModels: Array<string | undefined> = [];
    const provider: PoeProvider = {
      streamText: async ({ modelId }) => {
        selectedModels.push(modelId);
        return {
          model: modelId ?? "default",
          retries: 0,
          usage: Promise.resolve({ promptTokens: 0, completionTokens: 0 }),
          stream: (async function* () { yield "safe response"; })(),
          abort: () => {},
        };
      },
      completeVision: async () => ({ model: "vision", retries: 0, labels: [] }),
    };
    app.post(
      "/api/help-chat",
      authenticatedUser,
      createHelpChatHandler(provider, "test", undefined, async () => "GPT-4.1-mini"),
    );

    await withServer(app, async (baseUrl) => {
      const rejected = await fetch(`${baseUrl}/api/help-chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "unapproved-model",
          messages: [{ role: "user", content: "private customer question" }],
        }),
      });
      assert.equal(rejected.status, 400);
      await rejected.arrayBuffer();
      assert.deepEqual(selectedModels, []);

      const accepted = await fetch(`${baseUrl}/api/help-chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "Gemini-3.1-Pro",
          messages: [{ role: "user", content: "approved customer question" }],
        }),
      });
      assert.equal(accepted.status, 200);
      assert.match(await accepted.text(), /safe response/);
      assert.deepEqual(selectedModels, ["GPT-4.1-mini"]);
    });
  });

  test("eligible confirmed Poe failure transitions once to managed Replit text with bounded help context", async () => {
    const app = express();
    app.use(express.json());
    const primaryFailure = new PoeProviderError("quota", "private provider detail", 503, false, 0, true);
    let primaryMessages: Array<{ role: string; content: string }> = [];
    let fallbackMessages: Array<{ role: string; content: string }> = [];
    let fallbackCalls = 0;
    let fallbackReason = "";
    const provider: PoeProvider = {
      streamText: async ({ messages }) => {
        primaryMessages = messages;
        return {
          model: "Claude-Sonnet-4.5",
          retries: 0,
          usage: Promise.resolve({ promptTokens: 0, completionTokens: 0 }),
          stream: (async function* () { throw primaryFailure; })(),
          abort: () => {},
        };
      },
      completeVision: async () => ({ model: "Claude-Sonnet-4.5", retries: 0, labels: [] }),
    };
    const fallback: ReplitTextProvider = {
      streamText: async ({ messages, model, fallbackReason: reason }) => {
        fallbackCalls++;
        fallbackMessages = messages;
        fallbackReason = reason;
        return {
          model,
          abort: () => {},
          stream: (async function* () { yield "managed fallback response"; })(),
        };
      },
    };
    app.post(
      "/api/help-chat",
      authenticatedUser,
      createHelpChatHandler(provider, "approved help context", fallback, configuredHelpChatModel),
    );

    await withServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/help-chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "approved question" }] }),
      });
      assert.equal(response.status, 200);
      const body = await response.text();
      assert.match(body, /managed fallback response/);
      assert.match(body, /"done":true/);
      assert.doesNotMatch(body, /private provider detail/);
    });
    assert.equal(fallbackCalls, 1);
    assert.equal(fallbackReason, "quota");
    assert.deepEqual(fallbackMessages, primaryMessages);
    assert.match(fallbackMessages[0].content, /approved help context/);
    assert.equal(fallbackMessages.at(-1)?.content, "approved question");
  });

  test("local, authentication, cancellation, backpressure, and ambiguous failures never fall back", async () => {
    const app = express();
    app.use(express.json());
    const failures: unknown[] = [
      new PoeProviderError("configuration", "private configuration detail", 503),
      new PoeProviderError("authentication", "private authentication detail", 503),
      new PoeProviderError("model", "private model rejection", 400),
      new PoeProviderError("capability", "private capability rejection", 400),
      new PoeProviderError("validation", "private validation detail", 400),
      new PoeProviderError("cancelled", "private cancellation detail", 499),
      new PoeProviderError("backpressure", "private capacity detail", 503),
      new Error("ambiguous transmission detail"),
    ];
    let currentFailure: unknown = failures[0];
    let primaryCalls = 0;
    let fallbackCalls = 0;
    const provider: PoeProvider = {
      streamText: async () => {
        primaryCalls++;
        return {
          model: "Gemini-3.1-Pro",
          retries: 0,
          usage: Promise.resolve({ promptTokens: 0, completionTokens: 0 }),
          stream: (async function* () { throw currentFailure; })(),
          abort: () => {},
        };
      },
      completeVision: async () => ({ model: "Claude-Sonnet-4.5", retries: 0, labels: [] }),
    };
    const fallback: ReplitTextProvider = {
      streamText: async () => {
        fallbackCalls++;
        return { model: REPLIT_AI_MODELS.helpChat, abort: () => {}, stream: (async function* () { yield "should not run"; })() };
      },
    };
    app.post(
      "/api/help-chat",
      authenticatedUser,
      createHelpChatHandler(provider, "test", fallback, configuredHelpChatModel),
    );

    await withServer(app, async (baseUrl) => {
      for (const [index, failure] of failures.entries()) {
        currentFailure = failure;
        const response = await fetch(`${baseUrl}/api/help-chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages: [{ role: "user", content: "question" }] }),
        });
        assert.equal(response.status, 500);
        const body = await response.text();
        assert.match(body, /Failed to get response/);
        assert.doesNotMatch(body, /private|ambiguous transmission detail/);
        assert.doesNotMatch(body, /"done":true/);
        assert.equal(primaryCalls, index + 1);
      }
    });
    assert.equal(primaryCalls, failures.length);
    assert.equal(fallbackCalls, 0);
  });

  test("partial Poe output is terminated with one error and is never spliced with fallback", async () => {
    const app = express();
    app.use(express.json());
    let fallbackCalls = 0;
    const provider: PoeProvider = {
      streamText: async () => ({
        model: "Claude-Sonnet-4.5",
        retries: 0,
        usage: Promise.resolve({ promptTokens: 0, completionTokens: 0 }),
        stream: (async function* () {
          yield "partial Poe answer";
          throw new PoeProviderError("upstream", "private upstream detail", 502, false, 0, true);
        })(),
        abort: () => {},
      }),
      completeVision: async () => ({ model: "Claude-Sonnet-4.5", retries: 0, labels: [] }),
    };
    const fallback: ReplitTextProvider = {
      streamText: async () => {
        fallbackCalls++;
        return { model: REPLIT_AI_MODELS.helpChat, abort: () => {}, stream: (async function* () { yield "mixed answer"; })() };
      },
    };
    app.post(
      "/api/help-chat",
      authenticatedUser,
      createHelpChatHandler(provider, "test", fallback, configuredHelpChatModel),
    );

    await withServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/help-chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "question" }] }),
      });
      assert.equal(response.status, 200);
      const body = await response.text();
      assert.match(body, /partial Poe answer/);
      assert.match(body, /"error":"Failed to get response"/);
      assert.doesNotMatch(body, /mixed answer|"done":true|private upstream detail/);
    });
    assert.equal(fallbackCalls, 0);
  });

  test("help-chat SSE waits for backpressure and removes drain and disconnect listeners", async () => {
    const app = express();
    app.use(express.json());
    let requestAbortAdds = 0;
    let requestAbortRemoves = 0;
    let responseCloseAdds = 0;
    let responseCloseRemoves = 0;
    let drainListenersAtFinish = -1;
    const provider: PoeProvider = {
      streamText: async () => ({
        model: "Claude-Sonnet-4.5",
        retries: 0,
        usage: Promise.resolve({ promptTokens: 0, completionTokens: 0 }),
        stream: (async function* () { yield "backpressure-safe response"; })(),
        abort: () => {},
      }),
      completeVision: async () => ({ model: "Claude-Sonnet-4.5", retries: 0, labels: [] }),
    };
    app.post("/api/help-chat", authenticatedUser, (req, res, next) => {
      const requestOn = req.on.bind(req);
      const requestOff = req.off.bind(req);
      req.on = ((...args: any[]) => {
        if (args[0] === "aborted") requestAbortAdds++;
        return requestOn(...args);
      }) as typeof req.on;
      req.off = ((...args: any[]) => {
        if (args[0] === "aborted") requestAbortRemoves++;
        return requestOff(...args);
      }) as typeof req.off;

      const responseOn = res.on.bind(res);
      const responseOff = res.off.bind(res);
      res.on = ((...args: any[]) => {
        if (args[0] === "close") responseCloseAdds++;
        return responseOn(...args);
      }) as typeof res.on;
      res.off = ((...args: any[]) => {
        if (args[0] === "close") responseCloseRemoves++;
        return responseOff(...args);
      }) as typeof res.off;

      const originalWrite = res.write.bind(res);
      let firstWrite = true;
      res.write = ((...args: any[]) => {
        const written = originalWrite(...args);
        if (firstWrite) {
          firstWrite = false;
          setImmediate(() => res.emit("drain"));
          return false;
        }
        return written;
      }) as typeof res.write;
      res.once("finish", () => {
        drainListenersAtFinish = res.listenerCount("drain");
      });
      next();
    }, createHelpChatHandler(provider, "test", undefined, configuredHelpChatModel));

    await withServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/help-chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "question" }] }),
      });
      assert.equal(response.status, 200);
      const body = await response.text();
      assert.match(body, /backpressure-safe response/);
      assert.match(body, /"done":true/);
    });
    assert.equal(requestAbortAdds, 1);
    assert.equal(requestAbortRemoves, 1);
    assert.ok(responseCloseAdds >= 1);
    assert.equal(responseCloseAdds, responseCloseRemoves);
    assert.equal(drainListenersAtFinish, 0);
  });

  test("dual-provider failure has one stable terminal error and no recursive retry", async () => {
    const app = express();
    app.use(express.json());
    let fallbackCalls = 0;
    const provider: PoeProvider = {
      streamText: async () => ({
        model: "Claude-Sonnet-4.5",
        retries: 0,
        usage: Promise.resolve({ promptTokens: 0, completionTokens: 0 }),
        stream: (async function* () {
          throw new PoeProviderError("rate_limit", "private Poe detail", 503, false, 0, true);
        })(),
        abort: () => {},
      }),
      completeVision: async () => ({ model: "Claude-Sonnet-4.5", retries: 0, labels: [] }),
    };
    const fallback: ReplitTextProvider = {
      streamText: async () => {
        fallbackCalls++;
        return {
          model: REPLIT_AI_MODELS.helpChat,
          abort: () => {},
          stream: (async function* () { throw new Error("private Replit detail"); })(),
        };
      },
    };
    app.post(
      "/api/help-chat",
      authenticatedUser,
      createHelpChatHandler(provider, "test", fallback, configuredHelpChatModel),
    );

    await withServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/help-chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "question" }] }),
      });
      assert.equal(response.status, 500);
      const body = await response.text();
      assert.equal(body, JSON.stringify({ error: "Failed to get response" }));
    });
    assert.equal(fallbackCalls, 1);
  });

  test("cancellation and one shared deadline prevent fallback replay or late output", async () => {
    const messages = [{ role: "user" as const, content: "question" }];
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    let primaryCalls = 0;
    let fallbackCalls = 0;
    const provider: PoeProvider = {
      streamText: async ({ signal }) => {
        primaryCalls++;
        return {
          model: "Gemini-3.1-Pro",
          retries: 0,
          usage: Promise.resolve({ promptTokens: 0, completionTokens: 0 }),
          stream: (async function* () { yield signal?.aborted ? "late output" : "response"; })(),
          abort: () => {},
        };
      },
      completeVision: async () => ({ model: "Claude-Sonnet-4.5", retries: 0, labels: [] }),
    };
    const fallback: ReplitTextProvider = {
      streamText: async ({ signal, model }) => {
        fallbackCalls++;
        return {
          model,
          abort: () => {},
          stream: (async function* () {
            await new Promise<void>((resolve) => {
              if (signal.aborted) resolve();
              else signal.addEventListener("abort", () => resolve(), { once: true });
            });
            throw new Error("deadline ended fallback");
          })(),
        };
      },
    };

    await assert.rejects(async () => {
      for await (const _content of streamHelpChat({
        messages,
        signal: alreadyAborted.signal,
        userId: null,
        poeProvider: provider,
        replitProvider: fallback,
        deadlineMs: 100,
      })) { /* consume */ }
    });
    assert.equal(primaryCalls, 0);
    assert.equal(fallbackCalls, 0);

    const eligibleProvider: PoeProvider = {
      ...provider,
      streamText: async () => {
        primaryCalls++;
        return {
          model: "Gemini-3.1-Pro",
          retries: 0,
          usage: Promise.resolve({ promptTokens: 0, completionTokens: 0 }),
          stream: (async function* () {
            throw new PoeProviderError("quota", "private", 503, false, 0, true);
          })(),
          abort: () => {},
        };
      },
    };
    await assert.rejects(async () => {
      for await (const _content of streamHelpChat({
        messages,
        userId: null,
        poeProvider: eligibleProvider,
        replitProvider: fallback,
        deadlineMs: 20,
      })) { /* consume */ }
    });
    assert.equal(primaryCalls, 1);
    assert.equal(fallbackCalls, 1);
  });

  test("four active help chats hold capacity through stream completion and release on cancellation", async () => {
    const controllers = Array.from({ length: 4 }, () => new AbortController());
    let providerCalls = 0;
    const provider: PoeProvider = {
      streamText: async ({ signal }) => {
        providerCalls++;
        const call = providerCalls;
        return {
          model: "Claude-Sonnet-4.5",
          retries: 0,
          usage: Promise.resolve({ promptTokens: 0, completionTokens: 0 }),
          stream: call <= 4
            ? (async function* () {
              await new Promise<void>((resolve) => {
                if (signal?.aborted) resolve();
                else signal?.addEventListener("abort", () => resolve(), { once: true });
              });
              throw new PoeProviderError("cancelled", "cancelled", 499);
            })()
            : (async function* () { yield "capacity released"; })(),
          abort: () => {},
        };
      },
      completeVision: async () => ({ model: "Claude-Sonnet-4.5", retries: 0, labels: [] }),
    };
    const fallback: ReplitTextProvider = {
      streamText: async () => {
        throw new Error("fallback must not run");
      },
    };
    const open = controllers.map((controller) => streamHelpChat({
      messages: [{ role: "user", content: "question" }],
      signal: controller.signal,
      userId: null,
      poeProvider: provider,
      replitProvider: fallback,
    }));
    const pending = open.map((stream) => stream.next());
    while (providerCalls < 4) await new Promise<void>((resolve) => setImmediate(resolve));
    const overflow = streamHelpChat({
      messages: [{ role: "user", content: "question" }],
      userId: null,
      poeProvider: provider,
      replitProvider: fallback,
    });
    await assert.rejects(() => overflow.next());
    assert.equal(providerCalls, 4);

    controllers.forEach((controller) => controller.abort());
    const cancelled = await Promise.allSettled(pending);
    assert.ok(cancelled.every((result) => result.status === "rejected"));
    const replacement = streamHelpChat({
      messages: [{ role: "user", content: "question" }],
      userId: null,
      poeProvider: provider,
      replitProvider: fallback,
    });
    assert.deepEqual(await replacement.next(), { value: "capacity released", done: false });
    assert.deepEqual(await replacement.next(), { value: undefined, done: true });
    assert.equal(providerCalls, 5);
  });

  test("Replit text adapter uses the fixed managed model and fails closed without configuration", async () => {
    const originalFetch = globalThis.fetch;
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const usageEvents: AiUsageEvent[] = [];
    process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "fake-managed-key";
    process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = "https://managed-ai.example/v1";
    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push({ url, body });
      return openAiStreamResponse("managed response");
    };
    try {
      const adapter = createReplitTextProvider({
        recordUsage: async (event) => { usageEvents.push(event); },
      });
      const result = await adapter.streamText({
        messages: [{ role: "user", content: "bounded question" }],
        model: REPLIT_AI_MODELS.helpChat,
        signal: new AbortController().signal,
        userId: null,
        fallbackReason: "quota",
      });
      const content: string[] = [];
      for await (const delta of result.stream) content.push(delta);
      assert.deepEqual(content, ["managed response"]);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].url, "https://managed-ai.example/v1/chat/completions");
      assert.equal(requests[0].body.model, REPLIT_AI_MODELS.helpChat);
      assert.equal(requests[0].body.max_tokens, 512);
      assert.equal(usageEvents[0].provider, "replit-ai");
      assert.equal(usageEvents[0].fallbackState, "poe-to-replit:quota");
      assert.equal(usageEvents[0].status, "success");
      assert.doesNotMatch(JSON.stringify(usageEvents), /bounded question|managed response|fake-managed-key/);

      process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "";
      process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = "";
      let attemptedFetch = false;
      globalThis.fetch = async () => {
        attemptedFetch = true;
        return openAiStreamResponse("must not be sent");
      };
      const missing = await adapter.streamText({
        messages: [{ role: "user", content: "bounded question" }],
        model: REPLIT_AI_MODELS.helpChat,
        signal: new AbortController().signal,
        userId: null,
        fallbackReason: "quota",
      });
      await assert.rejects(async () => {
        for await (const _delta of missing.stream) { /* consume */ }
      });
      assert.equal(attemptedFetch, false);
      assert.equal(usageEvents[1].provider, "replit-ai");
      assert.equal(usageEvents[1].status, "error");
    } finally {
      globalThis.fetch = originalFetch;
      delete process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
      delete process.env.AI_INTEGRATIONS_OPENAI_BASE_URL;
    }
  });

  test("rejects unapproved audio and image models before sending customer content", async () => {
    const app = express();
    app.use(express.json());
    let transcriptionCalls = 0;
    let audioGenerationCalls = 0;
    let imageGenerationCalls = 0;
    const imageModels: string[] = [];
    const savedMessages: Array<{ role: string; content: string }> = [];

    registerAudioRoutes(app, {
      authenticate: authenticatedUser,
      storage: createStorage(savedMessages),
      convertAudio: async (buffer) => ({ buffer, format: "wav" }),
      transcribe: async () => {
        transcriptionCalls++;
        return "private audio transcript";
      },
      createAudioStream: async () => {
        audioGenerationCalls++;
        return (async function* () {
          yield { choices: [{ delta: { audio: { transcript: "response", data: "pcm" } } }] };
        })();
      },
    });
    registerImageRoutes(app, {
      authenticate: authenticatedUser,
      generate: async ({ model }) => {
        imageGenerationCalls++;
        imageModels.push(model);
        return { data: [{ b64_json: "generated-image" }] };
      },
    });

    await withServer(app, async (baseUrl) => {
      const rejectedAudio = await fetch(`${baseUrl}/api/conversations/1/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audio: "c2VjcmV0LWF1ZGlv", model: "unapproved-audio-model" }),
      });
      assert.equal(rejectedAudio.status, 400);
      await rejectedAudio.arrayBuffer();

      const rejectedImage = await fetch(`${baseUrl}/api/generate-image`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "private image prompt", model: "unapproved-image-model" }),
      });
      assert.equal(rejectedImage.status, 400);
      await rejectedImage.arrayBuffer();

      const oversizedImage = await fetch(`${baseUrl}/api/generate-image`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "p".repeat(MAX_IMAGE_PROMPT_CHARACTERS + 1) }),
      });
      assert.equal(oversizedImage.status, 413);
      assert.deepEqual(await oversizedImage.json(), { error: "Image prompt is too long" });

      assert.equal(transcriptionCalls, 0);
      assert.equal(audioGenerationCalls, 0);
      assert.equal(imageGenerationCalls, 0);
      assert.deepEqual(savedMessages, []);

      const acceptedImage = await fetch(`${baseUrl}/api/generate-image`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-ai-safety-user": "accepted-image-user" },
        body: JSON.stringify({
          prompt: "approved image prompt",
          model: REPLIT_AI_MODELS.imageGeneration,
        }),
      });
      assert.equal(acceptedImage.status, 200);
      assert.deepEqual(await acceptedImage.json(), { b64_json: "generated-image" });

      const acceptedAudio = await fetch(`${baseUrl}/api/conversations/1/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audio: "c2FmZS1hdWRpbw==", model: REPLIT_AI_MODELS.audioResponse }),
      });
      assert.equal(acceptedAudio.status, 200);
      const body = await acceptedAudio.text();
      assert.match(body, /"type":"done"/);
      assert.equal(transcriptionCalls, 1);
      assert.equal(audioGenerationCalls, 1);
      assert.deepEqual(imageModels, [REPLIT_AI_MODELS.imageGeneration]);
      assert.deepEqual(savedMessages.map(({ role }) => role), ["user", "assistant"]);
    });
  });

  test("rejects malformed and oversized audio before transcription", async () => {
    const app = express();
    let conversionCalls = 0;
    let transcriptionCalls = 0;
    let audioGenerationCalls = 0;

    registerAudioRoutes(app, {
      authenticate: authenticatedUser,
      storage: createStorage(),
      convertAudio: async (buffer) => {
        conversionCalls++;
        if (buffer.toString() === "malformed-audio") throw new InvalidAudioPayloadError();
        if (buffer.toString() === "expands-audio") {
          return { buffer: Buffer.alloc(MAX_AUDIO_BYTES + 1), format: "wav" };
        }
        return { buffer, format: "wav" };
      },
      transcribe: async () => {
        transcriptionCalls++;
        return "unexpected transcript";
      },
      createAudioStream: async () => {
        audioGenerationCalls++;
        return (async function* () {})();
      },
    });

    await withServer(app, async (baseUrl) => {
      const malformedBase64 = await fetch(`${baseUrl}/api/conversations/1/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audio: "not-base64!" }),
      });
      assert.equal(malformedBase64.status, 400);
      assert.deepEqual(await malformedBase64.json(), { error: "Invalid audio data" });

      const malformedAudio = await fetch(`${baseUrl}/api/conversations/1/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audio: Buffer.from("malformed-audio").toString("base64") }),
      });
      assert.equal(malformedAudio.status, 400);
      assert.deepEqual(await malformedAudio.json(), { error: "Invalid audio data" });

      const oversizedConvertedAudio = await fetch(`${baseUrl}/api/conversations/1/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audio: Buffer.from("expands-audio").toString("base64") }),
      });
      assert.equal(oversizedConvertedAudio.status, 413);
      assert.deepEqual(await oversizedConvertedAudio.json(), { error: "Audio payload is too large" });

      const oversizedAudio = await fetch(`${baseUrl}/api/conversations/1/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audio: Buffer.alloc(MAX_AUDIO_BYTES + 1).toString("base64"),
        }),
      });
      assert.equal(oversizedAudio.status, 413);
      assert.deepEqual(await oversizedAudio.json(), { error: "Audio payload is too large" });

      assert.equal(conversionCalls, 2);
      assert.equal(transcriptionCalls, 0);
      assert.equal(audioGenerationCalls, 0);
    });
  });

  test("aborting during transcription prevents subsequent audio generation", async () => {
    const app = express();
    app.use(express.json());
    let transcriptionStarted!: () => void;
    const started = new Promise<void>((resolve) => { transcriptionStarted = resolve; });
    let transcriptionAborted = false;
    let generationCalls = 0;

    registerAudioRoutes(app, {
      authenticate: authenticatedUser,
      storage: createStorage(),
      convertAudio: async (buffer) => ({ buffer, format: "wav" }),
      transcribe: async (_buffer, _format, signal) => {
        transcriptionStarted();
        await new Promise<void>((resolve) => {
          if (signal?.aborted) {
            transcriptionAborted = true;
            resolve();
          } else {
            signal?.addEventListener("abort", () => {
              transcriptionAborted = true;
              resolve();
            }, { once: true });
          }
        });
        throw new Error("transcription cancelled");
      },
      createAudioStream: async () => {
        generationCalls++;
        return (async function* () {})();
      },
    });

    await withServer(app, async (baseUrl) => {
      const controller = new AbortController();
      const responsePromise = fetch(`${baseUrl}/api/conversations/1/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audio: "c2FmZS1hdWRpbw==" }),
        signal: controller.signal,
      });
      await started;
      controller.abort();
      await assert.rejects(responsePromise, (error: unknown) =>
        error instanceof Error && error.name === "AbortError",
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(transcriptionAborted, true);
      assert.equal(generationCalls, 0);
    });
  });

  test("aborting an audio stream cancels provider work and prevents assistant persistence", async () => {
    const app = express();
    app.use(express.json());
    const savedMessages: Array<{ role: string; content: string }> = [];
    let providerAborted!: () => void;
    const aborted = new Promise<void>((resolve) => { providerAborted = resolve; });
    let audioGenerationCalls = 0;
    let providerSignalAborted = false;

    registerAudioRoutes(app, {
      authenticate: authenticatedUser,
      storage: createStorage(savedMessages),
      convertAudio: async (buffer) => ({ buffer, format: "wav" }),
      transcribe: async () => "recognized user speech",
      createAudioStream: async ({ signal }) => {
        audioGenerationCalls++;
        signal.addEventListener("abort", () => {
          providerSignalAborted = true;
          providerAborted();
        }, { once: true });
        return (async function* () {
          yield { choices: [{ delta: { audio: { transcript: "partial reply", data: "pcm" } } }] };
          await aborted;
        })();
      },
    });

    await withServer(app, async (baseUrl) => {
      const controller = new AbortController();
      const response = await fetch(`${baseUrl}/api/conversations/1/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audio: "c2FmZS1hdWRpbw==" }),
        signal: controller.signal,
      });
      assert.equal(response.status, 200);
      const reader = response.body?.getReader();
      assert.ok(reader);
      const decoder = new TextDecoder();
      let received = "";
      try {
        while (!received.includes('"type":"audio"')) {
          const { value, done } = await reader.read();
          if (done) break;
          received += decoder.decode(value, { stream: true });
        }
      } finally {
        controller.abort();
        await reader.cancel().catch(() => {});
      }
      let abortTimeout: NodeJS.Timeout | undefined;
      await Promise.race([
        aborted,
        new Promise((_, reject) => {
          abortTimeout = setTimeout(() => reject(new Error("provider did not abort")), 1000);
        }),
      ]).finally(() => {
        if (abortTimeout) clearTimeout(abortTimeout);
      });
      await new Promise((resolve) => setTimeout(resolve, 20));

      assert.match(received, /"type":"audio"/);
      assert.doesNotMatch(received, /"type":"done"/);
      assert.equal(providerSignalAborted, true);
      assert.equal(audioGenerationCalls, 1);
      assert.deepEqual(savedMessages.map(({ role }) => role), ["user"]);
    });
  });
});