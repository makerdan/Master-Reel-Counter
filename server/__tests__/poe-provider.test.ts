import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  ADMIN_REQUESTED_AI_MODELS,
  APPROVED_POE_MODEL_IDS,
  DEFAULT_AI_MODEL_SELECTIONS,
  POE_MODEL_REGISTRY,
  getAdminAiModelFeatureOptions,
  getDefaultAiModelSelections,
  validateAdminAiModelSelection,
} from "../providers/approved-models.js";
import {
  normalizePoeError,
  getPoeHealthStatus,
  PoeProviderError,
  createPoeProvider,
  selectPoeModel,
  validateVisionLabels,
  validateVisionComparison,
  type PoeTelemetryEvent,
  validateAutoPinVisionResponse,
} from "../providers/poe.js";

const originalFetch = globalThis.fetch;
const originalPoeApiKey = process.env.POE_API_KEY_001;
const originalCapabilities = process.env.POE_MODEL_CAPABILITIES_JSON;
const originalEndpoint = process.env.POE_API_BASE_URL;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalPoeApiKey === undefined) delete process.env.POE_API_KEY_001;
  else process.env.POE_API_KEY_001 = originalPoeApiKey;
  if (originalCapabilities === undefined) delete process.env.POE_MODEL_CAPABILITIES_JSON;
  else process.env.POE_MODEL_CAPABILITIES_JSON = originalCapabilities;
  if (originalEndpoint === undefined) delete process.env.POE_API_BASE_URL;
  else process.env.POE_API_BASE_URL = originalEndpoint;
});

function streamResponse(): Response {
  const events = [
    {
      id: "test",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: { content: "safe response" }, finish_reason: null }],
    },
    {
      id: "test",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 4, completion_tokens: 2 },
    },
  ];
  const body = `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("Poe static model registry", () => {
  test("comparison output requires a finite numeric score with no extra properties", () => {
    for (const score of [0, 0.5, 0.98, 1]) {
      assert.equal(validateVisionComparison(JSON.stringify({ matchScore: score })), score);
    }
    for (const content of [
      '{"matchScore":"0.98"}', '{"matchScore":null}', '{"matchScore":-1}',
      '{"matchScore":1.01}', '{"matchScore":0.98,"link":true}', '{"labels":["yes"]}',
      '{"matchScore":NaN}', '{"matchScore":1} {"matchScore":0}',
    ]) assert.throws(() => validateVisionComparison(content), PoeProviderError);
  });

  test("comparison enforces models, image count, token bounds and a single fixed-endpoint attempt", async () => {
    process.env.POE_API_KEY_001 = "fake-poe-key";
    let calls = 0;
    let rateLimited = false;
    globalThis.fetch = async (input, init) => {
      calls++;
      assert.equal(String(input), "https://api.poe.com/v1/chat/completions");
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, "Claude-Sonnet-4.6");
      assert.equal(body.max_tokens, 128);
      assert.deepEqual(body.extra_body, { web_search: false });
      if (rateLimited) return Response.json({ error: { message: "quota" } }, { status: 429 });
      return Response.json({
        choices: [{ message: { content: '{"matchScore":0.98}' }, finish_reason: "stop" }],
      });
    };
    const provider = createPoeProvider({ recordUsage: async () => {} });
    const args = {
      messages: [{
        role: "user" as const,
        content: [1, 2].map(() => ({
          type: "image_url" as const,
          image_url: { url: "data:image/jpeg;base64,/9j/AA==", detail: "high" as const },
        })),
      }],
      useCase: "label-scan" as const, modelId: "Claude-Sonnet-4.6", maxTokens: 128, userId: null,
    };
    for (const invalid of [
      { ...args, modelId: "unapproved-model" },
      { ...args, modelId: "Gemini-3.1-Pro" },
      { ...args, maxTokens: 257 },
      { ...args, timeoutMs: 15001 },
      { ...args, messages: [{ ...args.messages[0], content: args.messages[0].content.slice(0, 1) }] },
    ]) await assert.rejects(provider.compareVision!(invalid), PoeProviderError);
    assert.equal(calls, 0);
    assert.equal((await provider.compareVision!(args)).matchScore, 0.98);
    rateLimited = true;
    await assert.rejects(provider.compareVision!(args),
      (error: unknown) => error instanceof PoeProviderError && error.code === "rate_limit");
    assert.equal(calls, 2, "rate-limited optional comparison must not retry");
  });

  test("comparison deadline aborts transport and reports an error without retries", async () => {
    process.env.POE_API_KEY_001 = "fake-poe-key";
    let calls = 0;
    let aborted = false;
    const events: PoeTelemetryEvent[] = [];
    globalThis.fetch = async (_input, init) => {
      calls++;
      return new Promise((_resolve, reject) => {
        const onAbort = () => {
          aborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        };
        if (init?.signal?.aborted) onAbort();
        else init?.signal?.addEventListener("abort", onAbort, { once: true });
      });
    };
    const provider = createPoeProvider({ recordUsage: async (event) => { events.push(event); } });
    await assert.rejects(provider.compareVision!({
      messages: [{
        role: "user", content: [1, 2].map(() => ({
          type: "image_url" as const,
          image_url: { url: "data:image/jpeg;base64,/9j/AA==", detail: "high" as const },
        })),
      }],
      useCase: "label-scan", maxTokens: 128, timeoutMs: 100, userId: null,
    }), (error: unknown) => error instanceof PoeProviderError && error.code === "timeout");
    assert.equal(aborted, true);
    assert.equal(calls, 1);
    assert.equal(events.length, 1);
    assert.equal(events[0].status, "error");
    assert.equal(events[0].retries, 0);
  });

  test("contains verified documented IDs and denies unknown capability claims", () => {
    const expectedIds = [
      "Claude-Sonnet-4.6",
      "Gemini-3-Flash",
      "GPT-4.1-mini",
      "GPT-4.1",
      "Gemini-3.1-Pro",
      "Claude-Sonnet-4.5",
    ];
    assert.deepEqual(APPROVED_POE_MODEL_IDS, expectedIds);
    assert.deepEqual(Object.keys(POE_MODEL_REGISTRY), expectedIds);
    assert.equal(Object.isFrozen(POE_MODEL_REGISTRY), true);
    assert.equal(Object.isFrozen(POE_MODEL_REGISTRY["Claude-Sonnet-4.6"].capabilities), true);
    assert.equal(Object.isFrozen(APPROVED_POE_MODEL_IDS), true);
    for (const model of Object.values(POE_MODEL_REGISTRY)) {
      assert.equal(model.endpoint, "https://api.poe.com/v1/chat/completions");
      assert.ok(Object.values(model.routes).every((enabled) => typeof enabled === "boolean"));
      assert.ok(
        Object.values(model.capabilities).every((value) =>
          value === "yes" || value === "no" || value === "unknown"),
      );
      assert.ok(Object.values(model.limits).every((limit) => Number.isFinite(limit) && limit > 0));
      assert.ok(model.approvedDataUse.length > 0);
      assert.ok(model.evidence.sources.length > 0);
      assert.match(model.evidence.verifiedAt, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(model.reviewTrigger.length > 0);
      assert.ok(model.failurePolicy.length > 0);
      assert.ok(model.failClosed.length > 0);
    }
    assert.equal(selectPoeModel("text-chat-stream", "help-chat").id, "Claude-Sonnet-4.6");
    assert.equal(selectPoeModel("vision-json", "label-scan").id, "Claude-Sonnet-4.6");
    assert.equal(selectPoeModel("vision-json", "session-scan").id, "Claude-Sonnet-4.6");
    assert.equal(selectPoeModel("vision-json", "auto-pin").id, "Claude-Sonnet-4.6");
    assert.equal(
      selectPoeModel("text-chat-stream", "help-chat", "Gemini-3.1-Pro").id,
      "Gemini-3.1-Pro",
    );
    assert.equal(
      selectPoeModel("vision-json", "label-scan", "GPT-4.1").id,
      "GPT-4.1",
    );
    assert.equal(
      selectPoeModel("vision-json", "auto-pin", "GPT-4.1").id,
      "GPT-4.1",
    );

    process.env.POE_MODEL_CAPABILITIES_JSON = JSON.stringify({
      "unapproved-model": ["vision-json"],
      "Gemini-3.1-Pro": ["vision-json"],
    });
    assert.throws(
      () => selectPoeModel("vision-json", "label-scan", "Gemini-3.1-Pro"),
      (error: unknown) => error instanceof PoeProviderError && error.code === "capability",
    );
    assert.throws(
      () => selectPoeModel("vision-json", "session-scan", "Gemini-3.1-Pro"),
      (error: unknown) => error instanceof PoeProviderError && error.code === "capability",
    );
    assert.throws(
      () => selectPoeModel("vision-json", "auto-pin", "Gemini-3.1-Pro"),
      (error: unknown) => error instanceof PoeProviderError && error.code === "capability",
    );
    assert.throws(
      () => selectPoeModel("text-chat-stream", "help-chat", "unapproved-model"),
      (error: unknown) => error instanceof PoeProviderError && error.code === "model",
    );
  });

  test("admin AI model options expose the five requested labels with per-feature capability checks", () => {
    assert.deepEqual(
      ADMIN_REQUESTED_AI_MODELS.map((m) => m.label),
      ["Claude-Sonnet-4.6", "Gemini-3-Flash", "GPT-4.1-mini", "GPT-4.1", "Gemini-3.1-Pro"],
    );
    assert.deepEqual(DEFAULT_AI_MODEL_SELECTIONS, {
      scanModelId: "Claude-Sonnet-4.6",
      helpChatModelId: "Claude-Sonnet-4.6",
    });
    assert.deepEqual(getDefaultAiModelSelections(), {
      scanModelId: "Claude-Sonnet-4.6",
      helpChatModelId: "Claude-Sonnet-4.6",
    });

    const scanOptions = getAdminAiModelFeatureOptions("scan");
    assert.deepEqual(
      scanOptions.map(({ id, label, supported }) => ({ id, label, supported })),
      [
        { id: "Claude-Sonnet-4.6", label: "Claude-Sonnet-4.6", supported: true },
        { id: "Gemini-3-Flash", label: "Gemini-3-Flash", supported: true },
        { id: "GPT-4.1-mini", label: "GPT-4.1-mini", supported: true },
        { id: "GPT-4.1", label: "GPT-4.1", supported: true },
        { id: "Gemini-3.1-Pro", label: "Gemini-3.1-Pro", supported: false },
      ],
    );
    assert.ok(scanOptions.find((o) => o.id === "Gemini-3.1-Pro")?.disabledReason);

    const helpOptions = getAdminAiModelFeatureOptions("helpChat");
    assert.deepEqual(
      helpOptions.map(({ id, label, supported }) => ({ id, label, supported })),
      [
        { id: "Claude-Sonnet-4.6", label: "Claude-Sonnet-4.6", supported: true },
        { id: "Gemini-3-Flash", label: "Gemini-3-Flash", supported: true },
        { id: "GPT-4.1-mini", label: "GPT-4.1-mini", supported: true },
        { id: "GPT-4.1", label: "GPT-4.1", supported: true },
        { id: "Gemini-3.1-Pro", label: "Gemini-3.1-Pro", supported: true },
      ],
    );

    assert.equal(validateAdminAiModelSelection("scan", "Gemini-3.1-Pro").ok, false);
    assert.equal(validateAdminAiModelSelection("scan", "Claude-Sonnet-4.5").ok, false);
    assert.equal(validateAdminAiModelSelection("scan", "unknown-model").ok, false);
    assert.equal(validateAdminAiModelSelection("scan", "GPT-4.1").ok, true);
    assert.equal(validateAdminAiModelSelection("helpChat", "Gemini-3.1-Pro").ok, true);
  });

  test("health reports configured metadata as unknown without provider traffic", () => {
    let requests = 0;
    globalThis.fetch = async () => {
      requests++;
      throw new Error("health must not make requests");
    };

    delete process.env.POE_API_KEY_001;
    const unconfiguredStatus = getPoeHealthStatus();
    assert.equal(unconfiguredStatus.configured, false);
    assert.equal(unconfiguredStatus.availability, "unknown");

    process.env.POE_API_KEY_001 = "fake-poe-key";
    const status = getPoeHealthStatus();
    assert.equal(status.configured, true);
    assert.equal(status.availability, "unknown");
    assert.equal(status.models.length, APPROVED_POE_MODEL_IDS.length);
    assert.ok(status.models.every((model) => model.availability === "unknown"));
    assert.deepEqual(
      status.models.map((model) => model.id),
      APPROVED_POE_MODEL_IDS,
    );
    assert.equal(requests, 0);
  });

  test("text and scanner dispatch use only the fixed completion endpoint", async () => {
    process.env.POE_API_KEY_001 = "fake-poe-key";
    process.env.POE_API_BASE_URL = "https://attacker.invalid/v1";
    const requests: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
    const usageEvents: PoeTelemetryEvent[] = [];
    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const auth = new Headers(init?.headers).get("authorization");
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push({ url, auth, body });
      if (body.stream === true) return streamResponse();
      return Response.json({
        choices: [{
          message: { role: "assistant", content: '{"labels":["A"]}' },
          finish_reason: "stop",
        }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      });
    };

    const provider = createPoeProvider({
      recordUsage: async (event) => { usageEvents.push(event); },
    });
    const text = await provider.streamText({
      messages: [{ role: "user", content: "safe question" }],
      useCase: "help-chat",
      maxTokens: 32,
      userId: null,
    });
    const streamed: string[] = [];
    for await (const content of text.stream) streamed.push(content);
    assert.deepEqual(streamed, ["safe response"]);

    const vision = await provider.completeVision({
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "Read one label." },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/AA==", detail: "high" } },
        ],
      }],
      expectedLabels: 1,
      useCase: "label-scan",
      maxTokens: 64,
      userId: null,
    });
    assert.deepEqual(vision.labels, ["A"]);
    assert.equal(requests.length, 2);
    assert.ok(requests.every(({ url }) => url === "https://api.poe.com/v1/chat/completions"));
    assert.ok(requests.every(({ url }) => !url.endsWith("/models")));
    assert.ok(requests.every(({ auth }) => auth === "Bearer fake-poe-key"));
    assert.equal(requests[0].body.model, "Claude-Sonnet-4.6");
    assert.equal(requests[1].body.model, "Claude-Sonnet-4.6");
    assert.equal("extra_body" in requests[0].body, false);
    assert.deepEqual(requests[1].body.extra_body, { web_search: false });
    assert.equal("response_format" in requests[1].body, false);
    assert.equal(usageEvents.length, 2);
    assert.ok(usageEvents.every((event) => event.provider === "poe" && event.status === "success"));
    assert.doesNotMatch(JSON.stringify(usageEvents), /safe question|data:image|{"labels":/);
  });

  test("completeVision dispatches an explicit verified scan model and rejects incompatible models before transport", async () => {
    let requests = 0;
    const sentModels: unknown[] = [];
    process.env.POE_API_KEY_001 = "fake-poe-key";
    globalThis.fetch = async (_input, init) => {
      requests++;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sentModels.push(body.model);
      return Response.json({
        choices: [{
          message: { role: "assistant", content: '{"labels":["B"]}' },
          finish_reason: "stop",
        }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      });
    };
    const provider = createPoeProvider({ recordUsage: async () => {} });
    const imageMessage = [{
      role: "user" as const,
      content: [
        { type: "text" as const, text: "Read one label." },
        { type: "image_url" as const, image_url: { url: "data:image/jpeg;base64,/9j/AA==", detail: "high" as const } },
      ],
    }];

    await assert.rejects(
      provider.completeVision({
        messages: imageMessage,
        expectedLabels: 1,
        useCase: "label-scan",
        modelId: "Gemini-3.1-Pro",
        maxTokens: 64,
        userId: null,
      }),
      (error: unknown) => error instanceof PoeProviderError && error.code === "capability",
    );
    await assert.rejects(
      provider.completeVision({
        messages: imageMessage,
        expectedLabels: 1,
        useCase: "session-scan",
        modelId: "unapproved-model",
        maxTokens: 64,
        userId: null,
      }),
      (error: unknown) => error instanceof PoeProviderError && error.code === "model",
    );
    assert.equal(requests, 0);

    const vision = await provider.completeVision({
      messages: imageMessage,
      expectedLabels: 1,
      useCase: "session-scan",
      modelId: "GPT-4.1",
      maxTokens: 64,
      userId: null,
    });
    assert.equal(vision.model, "GPT-4.1");
    assert.deepEqual(vision.labels, ["B"]);
    assert.equal(requests, 1);
    assert.deepEqual(sentModels, ["GPT-4.1"]);
  });

  test("unknown and incompatible selections fail locally without transport", async () => {
    let requests = 0;
    process.env.POE_API_KEY_001 = "fake-poe-key";
    globalThis.fetch = async () => {
      requests++;
      return streamResponse();
    };
    const provider = createPoeProvider({ recordUsage: async () => {} });
    await assert.rejects(
      provider.streamText({
        messages: [{ role: "user", content: "question" }],
        useCase: "help-chat",
        modelId: "unapproved-model",
        maxTokens: 10,
        userId: null,
      }),
      (error: unknown) => error instanceof PoeProviderError && error.code === "model",
    );
    await assert.rejects(
      async () => selectPoeModel("vision-json", "label-scan", "Gemini-3.1-Pro"),
    );
    assert.equal(requests, 0);
  });

  test("unsupported terminal stream states do not report Poe success", async () => {
    process.env.POE_API_KEY_001 = "fake-poe-key";
    globalThis.fetch = async () => new Response(
      [
        `data: ${JSON.stringify({ choices: [{ delta: { content: "partial" }, finish_reason: null }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "content_filter" }] })}\n\n`,
        "data: [DONE]\n\n",
      ].join(""),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
    const usageEvents: PoeTelemetryEvent[] = [];
    const provider = createPoeProvider({
      recordUsage: async (event) => { usageEvents.push(event); },
    });
    const stream = await provider.streamText({
      messages: [{ role: "user", content: "question" }],
      useCase: "help-chat",
      maxTokens: 24,
      userId: null,
    });
    const output: string[] = [];
    await assert.rejects(async () => {
      for await (const content of stream.stream) output.push(content);
    }, (error: unknown) => error instanceof PoeProviderError && error.code === "validation");
    assert.deepEqual(output, ["partial"]);
    assert.equal(usageEvents.at(-1)?.status, "error");
  });

  test("oversized and unterminated Poe streams fail without success telemetry", async () => {
    const originalFetchForTest = globalThis.fetch;
    process.env.POE_API_KEY_001 = "fake-poe-key";
    const usageEvents: PoeTelemetryEvent[] = [];
    let body = "";
    globalThis.fetch = async () => new Response(body, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
    const provider = createPoeProvider({
      recordUsage: async (event) => { usageEvents.push(event); },
    });
    try {
      body = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: "x".repeat(32_769) }, finish_reason: null }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
        "data: [DONE]\n\n",
      ].join("");
      const oversized = await provider.streamText({
        messages: [{ role: "user", content: "question" }],
        useCase: "help-chat",
        maxTokens: 512,
        userId: null,
      });
      await assert.rejects(async () => {
        for await (const _content of oversized.stream) { /* consume */ }
      });
      assert.equal(usageEvents.at(-1)?.status, "error");

      body = `data: ${JSON.stringify({
        choices: [{ delta: { content: "partial" }, finish_reason: null }],
      })}\n\n`;
      const unterminated = await provider.streamText({
        messages: [{ role: "user", content: "question" }],
        useCase: "help-chat",
        maxTokens: 512,
        userId: null,
      });
      const output: string[] = [];
      await assert.rejects(async () => {
        for await (const content of unterminated.stream) output.push(content);
      });
      assert.deepEqual(output, ["partial"]);
      assert.equal(usageEvents.at(-1)?.status, "error");
    } finally {
      globalThis.fetch = originalFetchForTest;
    }
  });

  test("missing Poe credentials fail on request without initializing network traffic", async () => {
    delete process.env.POE_API_KEY_001;
    let requests = 0;
    globalThis.fetch = async () => {
      requests++;
      return streamResponse();
    };
    const result = await createPoeProvider({ recordUsage: async () => {} }).streamText({
      messages: [{ role: "user", content: "question" }],
      useCase: "help-chat",
      maxTokens: 20,
      userId: null,
    });
    await assert.rejects(
      (async () => { for await (const _content of result.stream) { /* consume */ } })(),
      (error: unknown) => error instanceof PoeProviderError && error.code === "configuration",
    );
    assert.equal(requests, 0);
  });
});

describe("Poe response and error contracts", () => {
  test("requires exactly one structured label per crop", () => {
    assert.deepEqual(validateVisionLabels('{"labels":["A",""]}', 2), ["A", ""]);
    assert.throws(
      () => validateVisionLabels('{"labels":["A"]}', 2),
      (error: unknown) => error instanceof PoeProviderError && error.code === "validation" && error.statusCode === 502,
    );
    assert.throws(
      () => validateVisionLabels('{"labels":[{"raw":"A"}]}', 1),
      (error: unknown) => error instanceof PoeProviderError && error.code === "validation" && error.statusCode === 502,
    );
  });

  test("extracts valid vision labels from markdown fences and prose-wrapped single JSON objects", () => {
    assert.deepEqual(
      validateVisionLabels('```json\n{"labels":["12/2 NM-B",""]}\n```', 2),
      ["12/2 NM-B", ""],
    );
    assert.deepEqual(
      validateVisionLabels('```\n{"labels":["A"]}\n```', 1),
      ["A"],
    );
    assert.deepEqual(
      validateVisionLabels(
        'Here are the labels from the wire reel images:\n```json\n{\n  "labels": ["14/2 UF-B", null]\n}\n```\n\nLearn more:\n- [Wire types](https://example.com)',
        2,
      ),
      ["14/2 UF-B", ""],
    );
    assert.deepEqual(
      validateVisionLabels(
        'Looking at the image, the label reads {"labels":["12/2 {NM-B} \\"250FT\\""]}.\nLearn more: https://example.com',
        1,
      ),
      ['12/2 {NM-B} "250FT"'],
    );
  });

  test("fails closed with 502 validation error on malformed, ambiguous, or schema-invalid vision outputs", () => {
    const invalidInputs: Array<[string, number]> = [
      ["", 1],
      ["No readable label was found in the image.", 1],
      ['{"labels":["A"', 1],
      ['["A"]', 1],
      ['{"labels":["A"]} {"labels":["B"]}', 1],
      ['```json\n{"labels":["A"]}\n```\n```json\n{"labels":["B"]}\n```', 1],
      ['{"labels":["A"]}\n```json\n{"labels":["B"]}\n```', 1],
      ['Metadata: {"count":1} Result: {"labels":["A"]}', 1],
      ['{"labels":["A"],"extra":true}', 1],
      ['```json\n{"labels":["A"],"extra":true}\n```', 1],
      ['```json\n{"labels":[123]}\n```', 1],
      ['```json\n{"labels":["A"]}\n```', 2],
    ];
    for (const [payload, expectedCount] of invalidInputs) {
      assert.throws(
        () => validateVisionLabels(payload, expectedCount),
        (error: unknown) => error instanceof PoeProviderError && error.code === "validation" && error.statusCode === 502,
        `expected 502 validation error for: ${payload}`,
      );
    }
  });

  test("completeVision accepts fenced JSON with citations and sends web_search: false", async () => {
    process.env.POE_API_KEY_001 = "fake-poe-key";
    let sentBody: Record<string, unknown> | undefined;
    globalThis.fetch = async (_input, init) => {
      sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return Response.json({
        choices: [{
          message: {
            role: "assistant",
            content: 'Here are the labels:\n```json\n{"labels":["REEL-42"]}\n```\nLearn more: https://example.com',
          },
          finish_reason: "stop",
        }],
        usage: { prompt_tokens: 10, completion_tokens: 8 },
      });
    };
    const provider = createPoeProvider({ recordUsage: async () => {} });
    const vision = await provider.completeVision({
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "Read one label." },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/AA==", detail: "high" } },
        ],
      }],
      expectedLabels: 1,
      useCase: "label-scan",
      maxTokens: 64,
      userId: null,
    });
    assert.deepEqual(vision.labels, ["REEL-42"]);
    assert.deepEqual(sentBody?.extra_body, { web_search: false });
  });

  test("marks only confirmed eligible Poe responses as fallback candidates", () => {
    for (const status of [402, 404, 429, 503]) {
      assert.equal(normalizePoeError({ status }).fallbackEligible, true, `HTTP ${status}`);
    }
    for (const status of [400, 401, 403]) {
      assert.equal(normalizePoeError({ status }).fallbackEligible, false, `HTTP ${status}`);
    }
    assert.equal(normalizePoeError(new Error("ambiguous transmission")).fallbackEligible, false);
    assert.equal(normalizePoeError({ status: 429 }).retryable, true);
    assert.equal(normalizePoeError({ status: 503 }).retryable, false);
    const error = normalizePoeError({ status: 429, message: "secret provider body" }, 2);
    assert.equal(error.code, "rate_limit");
    assert.equal(error.statusCode, 503);
    assert.equal(error.retries, 2);
    assert.equal(error.message.includes("secret provider body"), false);
  });

  test("validateAutoPinVisionResponse enforces candidate IDs, bounds, and caps", () => {
    const valid = validateAutoPinVisionResponse(
      '```json\n{"stickerVerdicts":[{"candidateId":"S1","verdict":"foreground","confidence":0.92},{"candidateId":"S2","verdict":"background","confidence":0.85}],"additionalReels":[{"xPercent":50,"yPercent":62.5,"confidence":0.8}]}\n```',
      ["S1", "S2"],
    );
    assert.equal(valid.stickerVerdicts.length, 2);
    assert.equal(valid.additionalReels.length, 1);

    const empty = validateAutoPinVisionResponse(
      '{"stickerVerdicts":[],"additionalReels":[]}',
      [],
    );
    assert.deepEqual(empty, { stickerVerdicts: [], additionalReels: [] });

    const oversizedReels = Array.from({ length: 51 }, (_, i) => ({
      xPercent: (i % 10) * 9 + 5,
      yPercent: Math.floor(i / 10) * 15 + 10,
      confidence: 0.9,
    }));

    const invalidCases: Array<[string, string[]]> = [
      ["", ["S1"]],
      ["not json at all", ["S1"]],
      ['{"stickerVerdicts":[],"additionalReels":[],"extra":true}', []],
      // Missing candidate ID
      ['{"stickerVerdicts":[{"candidateId":"S1","verdict":"foreground","confidence":0.9}],"additionalReels":[]}', ["S1", "S2"]],
      // Duplicate candidate ID
      ['{"stickerVerdicts":[{"candidateId":"S1","verdict":"foreground","confidence":0.9},{"candidateId":"S1","verdict":"background","confidence":0.8}],"additionalReels":[]}', ["S1", "S2"]],
      // Unknown candidate ID
      ['{"stickerVerdicts":[{"candidateId":"S9","verdict":"foreground","confidence":0.9}],"additionalReels":[]}', ["S1"]],
      // Invalid verdict enum
      ['{"stickerVerdicts":[{"candidateId":"S1","verdict":"maybe","confidence":0.9}],"additionalReels":[]}', ["S1"]],
      // Confidence out of range
      ['{"stickerVerdicts":[{"candidateId":"S1","verdict":"foreground","confidence":1.2}],"additionalReels":[]}', ["S1"]],
      ['{"stickerVerdicts":[{"candidateId":"S1","verdict":"foreground","confidence":-0.1}],"additionalReels":[]}', ["S1"]],
      // Coordinates out of range
      ['{"stickerVerdicts":[],"additionalReels":[{"xPercent":-1,"yPercent":50,"confidence":0.9}]}', []],
      ['{"stickerVerdicts":[],"additionalReels":[{"xPercent":101,"yPercent":50,"confidence":0.9}]}', []],
      ['{"stickerVerdicts":[],"additionalReels":[{"xPercent":50,"yPercent":100.5,"confidence":0.9}]}', []],
      // Oversized additionalReels (> 50)
      [JSON.stringify({ stickerVerdicts: [], additionalReels: oversizedReels }), []],
    ];

    for (const [payload, expectedIds] of invalidCases) {
      assert.throws(
        () => validateAutoPinVisionResponse(payload, expectedIds),
        (error: unknown) => error instanceof PoeProviderError && error.code === "validation" && error.statusCode === 502,
        `expected 502 validation error for: ${payload.slice(0, 120)}`,
      );
    }
  });

  test("completeVisionAutoPin dispatches to Poe and records auto-pin usage telemetry", async () => {
    process.env.POE_API_KEY_001 = "fake-poe-key";
    const usageEvents: PoeTelemetryEvent[] = [];
    let sentBody: Record<string, unknown> | undefined;
    globalThis.fetch = async (_input, init) => {
      sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return Response.json({
        choices: [{
          message: {
            role: "assistant",
            content: JSON.stringify({
              stickerVerdicts: [{ candidateId: "S1", verdict: "foreground", confidence: 0.91 }],
              additionalReels: [{ xPercent: 45, yPercent: 55, confidence: 0.84 }],
            }),
          },
          finish_reason: "stop",
        }],
        usage: { prompt_tokens: 120, completion_tokens: 45 },
      });
    };
    const provider = createPoeProvider({
      recordUsage: async (event) => { usageEvents.push(event); },
    });
    const res = await provider.completeVisionAutoPin!({
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "Detect foreground reels." },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/AA==", detail: "high" } },
        ],
      }],
      expectedCandidateIds: ["S1"],
      useCase: "auto-pin",
      modelId: "GPT-4.1",
      maxTokens: 1000,
      userId: "user-auto-pin",
    });
    assert.equal(res.model, "GPT-4.1");
    assert.equal(res.result.stickerVerdicts[0].verdict, "foreground");
    assert.equal(res.result.additionalReels[0].xPercent, 45);
    assert.deepEqual(sentBody?.extra_body, { web_search: false });
    assert.equal(usageEvents.length, 1);
    assert.equal(usageEvents[0].useCase, "auto-pin");
    assert.equal(usageEvents[0].status, "success");
    assert.equal(usageEvents[0].model, "GPT-4.1");
    assert.equal(usageEvents[0].usage.promptTokens, 120);
  });
});
