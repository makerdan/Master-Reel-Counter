import OpenAI from "openai";
import { z } from "zod";
import {
  APPROVED_POE_MODELS,
  HELP_CHAT_LIMITS,
  POE_MODEL_REGISTRY,
  isApprovedPoeModelId,
  type PoeCapability,
  type PoeRegistryEntry,
  type PoeUseCase,
} from "./approved-models";
import { createResponseByteLimitedFetch } from "./bounded-fetch";
import { recordAiUsage, type AiUsageEvent } from "./ai-usage";

export const POE_ENDPOINT = "https://api.poe.com/v1";
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 2;
const MAX_IN_FLIGHT = 4;
const MAX_PROVIDER_RESPONSE_BYTES = HELP_CHAT_LIMITS.providerResponseBytes;

export type { PoeCapability, PoeUseCase } from "./approved-models";

export type PoeModelHealth = {
  id: string;
  label: string;
  enabled: boolean;
  availability: "unknown";
  routes: PoeRegistryEntry["routes"];
};

export interface PoeTextMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface PoeImageMessage {
  role: "user";
  content: Array<
    | { type: "text"; text: string }
    | { type: "image_url"; image_url: { url: string; detail: "high" } }
  >;
}

export type PoeMessage = PoeTextMessage | PoeImageMessage;

export interface PoeUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface PoeTelemetryEvent {
  provider: "poe";
  model: string | null;
  endpoint: string;
  useCase: PoeUseCase;
  latencyMs: number;
  status: "success" | "error" | "cancelled";
  retries: number;
  fallbackState: string;
  cacheState: "not-applicable";
  usage: PoeUsage;
  userId: string | null;
}

export type PoeErrorCode =
  | "configuration"
  | "authentication"
  | "quota"
  | "rate_limit"
  | "model"
  | "capability"
  | "validation"
  | "timeout"
  | "upstream"
  | "backpressure"
  | "cancelled";

export class PoeProviderError extends Error {
  readonly code: PoeErrorCode;
  readonly statusCode: number;
  readonly retryable: boolean;
  readonly retries: number;
  readonly fallbackEligible: boolean;

  constructor(
    code: PoeErrorCode,
    message: string,
    statusCode: number,
    retryable = false,
    retries = 0,
    fallbackEligible = false,
  ) {
    super(message);
    this.name = "PoeProviderError";
    this.code = code;
    this.statusCode = statusCode;
    this.retryable = retryable;
    this.retries = retries;
    this.fallbackEligible = fallbackEligible;
  }
}

const completionSchema = z.object({
  choices: z.array(z.object({
    message: z.object({
      content: z.union([z.string(), z.null()]).optional(),
    }).passthrough(),
  }).passthrough()).min(1),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative().optional(),
    completion_tokens: z.number().int().nonnegative().optional(),
  }).optional(),
}).passthrough();

const streamChunkSchema = z.object({
  choices: z.array(z.object({
    delta: z.object({
      content: z.union([z.string(), z.null()]).optional(),
    }).passthrough().optional(),
    finish_reason: z.string().nullable().optional(),
  }).passthrough()).optional(),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative().optional(),
    completion_tokens: z.number().int().nonnegative().optional(),
  }).optional(),
}).passthrough();

const visionLabelsSchema = z.object({
  labels: z.array(z.union([z.string(), z.null()])),
}).strict();

const visionComparisonSchema = z.object({
  matchScore: z.number().finite().min(0).max(1),
}).strict();

const VISION_CONFIRM_MAX_OUTPUT_TOKENS = 256;
const VISION_CONFIRM_DEFAULT_TIMEOUT_MS = 8_000;

export type AutoPinStickerVerdictValue = "foreground" | "background" | "false_positive";

export interface AutoPinStickerVerdict {
  candidateId: string;
  verdict: AutoPinStickerVerdictValue;
  confidence: number;
  labelClarity?: number;
  labelHint?: string;
}

export interface AutoPinUnstickeredReel {
  xPercent: number;
  yPercent: number;
  confidence: number;
  labelClarity?: number;
  labelHint?: string;
}

export interface AutoPinVisionResult {
  stickerVerdicts: AutoPinStickerVerdict[];
  additionalReels: AutoPinUnstickeredReel[];
}

export const MAX_AUTO_PIN_VISION_ADDITIONAL_REELS = 50;

const autoPinStickerVerdictSchema = z.object({
  candidateId: z.string().min(1).max(64),
  verdict: z.enum(["foreground", "background", "false_positive"]),
  confidence: z.number().finite().min(0).max(1),
  labelClarity: z.number().finite().min(0).max(1).optional(),
  labelHint: z.string().max(120).optional(),
}).strict();

const autoPinAdditionalReelSchema = z.object({
  xPercent: z.number().finite().min(0).max(100),
  yPercent: z.number().finite().min(0).max(100),
  confidence: z.number().finite().min(0).max(1),
  labelClarity: z.number().finite().min(0).max(1).optional(),
  labelHint: z.string().max(120).optional(),
}).strict();

const autoPinVisionSchema = z.object({
  stickerVerdicts: z.array(autoPinStickerVerdictSchema),
  additionalReels: z.array(autoPinAdditionalReelSchema),
}).strict();
const inFlight = { count: 0 };

export function selectPoeModel(
  capability: PoeCapability,
  useCase: PoeUseCase,
  requestedModelId?: string,
): PoeRegistryEntry {
  if (requestedModelId !== undefined && !isApprovedPoeModelId(requestedModelId)) {
    throw new PoeProviderError("model", "The selected Poe model is not approved.", 400);
  }
  const required = capability === "text-chat-stream"
    ? ["textInput", "textOutput", "streamedText"] as const
    : ["imageInput", "textOutput"] as const;
  const eligible = Object.values(POE_MODEL_REGISTRY)
    .filter((model) =>
      model.enabled &&
      model.routes[useCase] &&
      required.every((name) => model.capabilities[name] === "yes"),
    )
    .sort((a, b) => a.priority - b.priority);
  const match = requestedModelId === undefined
    ? eligible[0]
    : eligible.find((model) => model.id === requestedModelId);
  if (!match) {
    const requested = requestedModelId
      ? POE_MODEL_REGISTRY[requestedModelId as keyof typeof POE_MODEL_REGISTRY]
      : undefined;
    throw new PoeProviderError(
      requested ? "capability" : requestedModelId ? "model" : "capability",
      requestedModelId
        ? "The selected Poe model is disabled or incompatible with this use case."
        : "No statically approved Poe model satisfies the requested capability.",
      requestedModelId && !requested ? 400 : 503,
    );
  }
  return match;
}

const MAX_JSON_OBJECT_SCAN_FAILURES = 64;

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function findMatchingBraceEnd(text: string, startIndex: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIndex; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inString = false;
      }
      continue;
    }
    if (ch === "\"") {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractBalancedJsonObjects(text: string): unknown[] {
  const candidates: unknown[] = [];
  let failedStarts = 0;
  let index = 0;
  while (index < text.length) {
    const start = text.indexOf("{", index);
    if (start === -1) break;
    const end = findMatchingBraceEnd(text, start);
    if (end !== -1) {
      try {
        const parsed: unknown = JSON.parse(text.slice(start, end + 1));
        if (isPlainJsonObject(parsed)) {
          candidates.push(parsed);
          if (candidates.length > 1) return candidates;
          index = end + 1;
          continue;
        }
      } catch {
        // Not valid JSON; advance past this opening brace below.
      }
    }
    failedStarts++;
    if (failedStarts >= MAX_JSON_OBJECT_SCAN_FAILURES) break;
    index = start + 1;
  }
  return candidates;
}

function extractVisionLabelsPayload(content: string): unknown {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new PoeProviderError("validation", "Poe returned invalid structured output.", 502);
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    // Fall through to markdown-fence and prose-wrapped JSON extraction.
  }

  const fencePattern = /```(?:[a-zA-Z0-9_-]+)?[ \t]*(?:\r?\n)?([\s\S]*?)```/g;
  const fencedCandidates: unknown[] = [];
  let outsideFences = "";
  let lastIndex = 0;
  for (const match of trimmed.matchAll(fencePattern)) {
    const matchIndex = match.index ?? 0;
    outsideFences += `${trimmed.slice(lastIndex, matchIndex)}\n`;
    lastIndex = matchIndex + match[0].length;
    const block = match[1]?.trim() ?? "";
    if (!block) continue;
    try {
      const parsed: unknown = JSON.parse(block);
      if (isPlainJsonObject(parsed)) {
        fencedCandidates.push(parsed);
      }
    } catch {
      // Ignore non-JSON fenced blocks; balanced-object scan below handles remaining text.
    }
  }
  outsideFences += trimmed.slice(lastIndex);

  if (fencedCandidates.length > 1) {
    throw new PoeProviderError("validation", "Poe returned invalid structured output.", 502);
  }
  if (fencedCandidates.length === 1) {
    if (extractBalancedJsonObjects(outsideFences).length > 0) {
      throw new PoeProviderError("validation", "Poe returned invalid structured output.", 502);
    }
    return fencedCandidates[0];
  }

  const candidates = extractBalancedJsonObjects(trimmed);
  if (candidates.length === 1) {
    return candidates[0];
  }
  throw new PoeProviderError("validation", "Poe returned invalid structured output.", 502);
}

export function validateVisionLabels(content: string, expectedCount: number): string[] {
  const parsed = extractVisionLabelsPayload(content);
  // Enforce the existing exact-count contract before allocating per-label
  // validation issues. Do not rely on Zod's internal early-abort parse option.
  const labels = parsed && typeof parsed === "object"
    ? (parsed as { labels?: unknown }).labels : undefined;
  if (!Array.isArray(labels) || labels.length !== expectedCount) {
    throw new PoeProviderError("validation", "Poe returned invalid structured output.", 502);
  }
  const result = visionLabelsSchema.safeParse(parsed);
  if (!result.success || result.data.labels.length !== expectedCount) {
    throw new PoeProviderError("validation", "Poe returned invalid structured output.", 502);
  }
  return result.data.labels.map((label) => label ?? "");
}

export function validateVisionComparison(content: string): number {
  const parsed = extractVisionLabelsPayload(content);
  const result = visionComparisonSchema.safeParse(parsed);
  if (!result.success) {
    throw new PoeProviderError("validation", "Poe returned invalid structured output.", 502);
  }
  return result.data.matchScore;
}

export function validateAutoPinVisionResponse(
  content: string,
  expectedCandidateIds: readonly string[],
  maxAdditionalReels = MAX_AUTO_PIN_VISION_ADDITIONAL_REELS,
): AutoPinVisionResult {
  const parsed = extractVisionLabelsPayload(content);
  if (!isPlainJsonObject(parsed)) {
    throw new PoeProviderError("validation", "Poe returned invalid structured output.", 502);
  }
  const rawVerdicts = parsed.stickerVerdicts;
  const rawAdditional = parsed.additionalReels;
  // Bound array lengths before Zod parses individual elements.
  if (
    !Array.isArray(rawVerdicts) ||
    rawVerdicts.length !== expectedCandidateIds.length ||
    !Array.isArray(rawAdditional) ||
    rawAdditional.length > maxAdditionalReels
  ) {
    throw new PoeProviderError("validation", "Poe returned invalid structured output.", 502);
  }
  const result = autoPinVisionSchema.safeParse(parsed);
  if (!result.success) {
    throw new PoeProviderError("validation", "Poe returned invalid structured output.", 502);
  }
  const expectedSet = new Set(expectedCandidateIds);
  const seen = new Set<string>();
  for (const verdict of result.data.stickerVerdicts) {
    if (!expectedSet.has(verdict.candidateId) || seen.has(verdict.candidateId)) {
      throw new PoeProviderError("validation", "Poe returned invalid structured output.", 502);
    }
    seen.add(verdict.candidateId);
  }
  if (seen.size !== expectedSet.size) {
    throw new PoeProviderError("validation", "Poe returned invalid structured output.", 502);
  }
  return result.data;
}
function validateVisionInput(
  messages: PoeImageMessage[],
  expectedImages: number,
  limits: PoeRegistryEntry["limits"],
  promptLimitKey: "scanPromptCharacters" | "autoPinPromptCharacters" = "scanPromptCharacters",
): void {
  const maxBytes = "scanInputBytes" in limits ? limits.scanInputBytes : 0;
  const maxImages = "scanMaxImages" in limits ? limits.scanMaxImages : 0;
  const maxPromptCharacters = promptLimitKey in limits
    ? (limits as Record<string, number>)[promptLimitKey]
    : ("scanPromptCharacters" in limits ? limits.scanPromptCharacters : 0);
  if (messages.length !== 1 || messages[0]?.role !== "user") {
    throw new PoeProviderError("validation", "The scan request is invalid.", 400);
  }
  let imageCount = 0;
  let imageBytes = 0;
  let promptCharacters = 0;
  for (const item of messages[0].content) {
    if (item.type === "text") {
      promptCharacters += item.text.length;
      continue;
    }
    imageCount++;
    const match = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(item.image_url.url);
    if (!match || match[1].length % 4 !== 0) {
      throw new PoeProviderError("validation", "The scan image payload is invalid.", 400);
    }
    const padding = match[1].endsWith("==") ? 2 : match[1].endsWith("=") ? 1 : 0;
    imageBytes += (match[1].length / 4) * 3 - padding;
  }
  if (
    imageCount !== expectedImages ||
    imageCount > maxImages ||
    imageBytes > maxBytes ||
    promptCharacters > maxPromptCharacters
  ) {
    throw new PoeProviderError("validation", "The scan request exceeds its configured limits.", 400);
  }
}

export function normalizePoeError(error: unknown, retries = 0): PoeProviderError {
  if (error instanceof PoeProviderError) {
    return new PoeProviderError(
      error.code,
      error.message,
      error.statusCode,
      error.retryable,
      retries,
      error.fallbackEligible,
    );
  }
  const status = typeof (error as { status?: unknown })?.status === "number"
    ? (error as { status: number }).status
    : 0;
  if (status === 401) return new PoeProviderError("authentication", "Poe authentication failed.", 503, false, retries);
  if (status === 402) return new PoeProviderError("quota", "Poe quota is unavailable.", 503, false, retries, true);
  if (status === 404) return new PoeProviderError("model", "The selected Poe model is unavailable.", 503, false, retries, true);
  if (status === 429) return new PoeProviderError("rate_limit", "Poe is rate limited.", 503, true, retries, true);
  if (status >= 500) return new PoeProviderError("upstream", "Poe is temporarily unavailable.", 502, false, retries, true);
  if ((error as { name?: string })?.name === "AbortError") {
    return new PoeProviderError("timeout", "Poe request timed out.", 504, false, retries);
  }
  return new PoeProviderError("upstream", "Poe request failed.", 502, false, retries);
}

function errorForConfiguration(): PoeProviderError {
  if (!process.env.POE_API_KEY_001) {
    return new PoeProviderError("configuration", "Poe is not configured.", 503);
  }
  return new PoeProviderError("configuration", "Poe configuration is invalid.", 503);
}

function combineSignals(signal: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
  controller: AbortController;
} {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
    },
    controller,
  };
}

function cancelledProviderError(retries = 0): PoeProviderError {
  return new PoeProviderError("cancelled", "Poe request was cancelled.", 499, false, retries);
}

function retryDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(cancelledProviderError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(finish, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(cancelledProviderError());
    };
    function finish() {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function recordUsage(event: PoeTelemetryEvent): Promise<void> {
  const usage: AiUsageEvent = {
    provider: event.provider,
    model: event.model,
    endpoint: event.endpoint,
    useCase: event.useCase,
    latencyMs: event.latencyMs,
    status: event.status,
    retries: event.retries,
    fallbackState: event.fallbackState,
    cacheState: event.cacheState,
    promptTokens: event.usage.promptTokens,
    completionTokens: event.usage.completionTokens,
    userId: event.userId,
  };
  await recordAiUsage(usage);
}

export interface PoeProvider {
  streamText(args: {
    messages: PoeTextMessage[];
    useCase: "help-chat";
    modelId?: string;
    maxTokens: number;
    signal?: AbortSignal;
    userId: string | null;
  }): Promise<{
    model: string;
    retries: number;
    usage: Promise<PoeUsage>;
    stream: AsyncIterable<string>;
    abort: () => void;
  }>;
  completeVision(args: {
    messages: PoeImageMessage[];
    expectedLabels: number;
    useCase: "label-scan" | "session-scan";
    modelId?: string;
    maxTokens: number;
    signal?: AbortSignal;
    userId: string | null;
  }): Promise<{ model: string; retries: number; labels: string[] }>;
  compareVision?(args: {
    messages: PoeImageMessage[];
    useCase: "label-scan" | "session-scan" | "auto-pin";
    modelId?: string;
    maxTokens: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    userId: string | null;
  }): Promise<{ model: string; retries: number; matchScore: number }>;
  completeVisionAutoPin?(args: {
    messages: PoeImageMessage[];
    expectedCandidateIds: readonly string[];
    useCase: "auto-pin";
    modelId?: string;
    maxTokens: number;
    maxAdditionalReels?: number;
    signal?: AbortSignal;
    userId: string | null;
  }): Promise<{ model: string; retries: number; result: AutoPinVisionResult }>;
}

export type PoeHealthStatus = {
  configured: boolean;
  availability: "unknown";
  models: PoeModelHealth[];
};

export function getPoeHealthStatus(): PoeHealthStatus {
  return {
    configured: Boolean(process.env.POE_API_KEY_001),
    availability: "unknown",
    models: APPROVED_POE_MODELS.map(({ id, label, enabled, routes }) => ({
      id,
      label,
      enabled,
      availability: "unknown",
      routes,
    })),
  };
}

class PoeProviderImpl implements PoeProvider {
  private client: OpenAI | null = null;
  private readonly endpoint: string;

  constructor(private readonly usageRecorder: typeof recordUsage = recordUsage) {
    this.endpoint = POE_ENDPOINT;
  }

  private getClient(): OpenAI {
    if (this.client) return this.client;
    const apiKey = process.env.POE_API_KEY_001;
    if (!apiKey) throw errorForConfiguration();
    try {
      this.client = new OpenAI({
        apiKey,
        baseURL: this.endpoint,
        maxRetries: 0,
        fetch: createResponseByteLimitedFetch(MAX_PROVIDER_RESPONSE_BYTES),
      });
    } catch {
      throw errorForConfiguration();
    }
    return this.client;
  }

  private async acquire(): Promise<void> {
    if (inFlight.count >= MAX_IN_FLIGHT) {
      throw new PoeProviderError("backpressure", "Poe is busy; please retry shortly.", 503, true);
    }
    inFlight.count++;
  }

  private release(): void {
    inFlight.count = Math.max(0, inFlight.count - 1);
  }

  private async withRetry<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    callerSignal: AbortSignal | undefined,
    timeoutMs = REQUEST_TIMEOUT_MS,
    maxRetries = MAX_RETRIES,
  ): Promise<{ value: T; retries: number }> {
    await this.acquire();
    let retries = 0;
    const deadlineController = new AbortController();
    const deadlineTimer = setTimeout(() => deadlineController.abort(), timeoutMs);
    const requestSignal = AbortSignal.any([
      callerSignal ?? new AbortController().signal,
      deadlineController.signal,
    ]);
    try {
      while (true) {
        if (callerSignal?.aborted) throw cancelledProviderError(retries);
        if (deadlineController.signal.aborted) {
          throw new PoeProviderError("timeout", "Poe request timed out.", 504, false, retries);
        }
        const combined = combineSignals(requestSignal, timeoutMs);
        try {
          const value = await operation(combined.signal);
          return { value, retries };
        } catch (error) {
          if (callerSignal?.aborted) throw cancelledProviderError(retries);
          if (deadlineController.signal.aborted) {
            throw new PoeProviderError("timeout", "Poe request timed out.", 504, false, retries);
          }
          const normalized = normalizePoeError(error, retries);
          if (!normalized.retryable || retries >= maxRetries) throw normalized;
          retries++;
          try {
            await retryDelay(100 * 2 ** retries, requestSignal);
          } catch {
            if (callerSignal?.aborted) throw cancelledProviderError(retries);
            if (deadlineController.signal.aborted) {
              throw new PoeProviderError("timeout", "Poe request timed out.", 504, false, retries);
            }
            throw normalized;
          }
        } finally {
          combined.cleanup();
        }
      }
    } finally {
      clearTimeout(deadlineTimer);
      this.release();
    }
  }

  async streamText(args: {
    messages: PoeTextMessage[];
    useCase: "help-chat";
    modelId?: string;
    maxTokens: number;
    signal?: AbortSignal;
    userId: string | null;
  }): Promise<{
    model: string;
    retries: number;
    usage: Promise<PoeUsage>;
    stream: AsyncIterable<string>;
    abort: () => void;
  }> {
    const startedAt = Date.now();
    const model = selectPoeModel("text-chat-stream", args.useCase, args.modelId);
    const inputCharacters = args.messages.reduce((total, message) => total + message.content.length, 0);
    if (
      !Number.isInteger(args.maxTokens) ||
      args.maxTokens < 1 ||
      args.maxTokens > model.limits.helpChatMaxOutputTokens ||
      inputCharacters > model.limits.helpChatInputCharacters
    ) {
      throw new PoeProviderError("validation", "The help-chat request exceeds its configured limits.", 400);
    }

    const abortController = new AbortController();
    const abort = () => abortController.abort();
    let resolveUsage!: (usage: PoeUsage) => void;
    const usage = new Promise<PoeUsage>((resolve) => { resolveUsage = resolve; });
    let usageValue: PoeUsage = { promptTokens: 0, completionTokens: 0 };
    let settled = false;
    let eventCount = 0;
    let responseBytes = 0;
    let outputBytes = 0;
    let finished = false;

    const stream = (async function* (provider: PoeProviderImpl) {
      let acquired = false;
      let combined: ReturnType<typeof combineSignals> | undefined;
      let terminalStatus: PoeTelemetryEvent["status"] | undefined;
      let terminalError: PoeProviderError | undefined;
      try {
        await provider.acquire();
        acquired = true;
        // Recheck the static registry immediately before SDK transport.
        const authorized = selectPoeModel("text-chat-stream", args.useCase, model.id);
        if (authorized.endpoint !== `${POE_ENDPOINT}/chat/completions`) {
          throw new PoeProviderError("capability", "The configured Poe endpoint is not approved.", 503);
        }
        combined = combineSignals(
          AbortSignal.any([args.signal ?? new AbortController().signal, abortController.signal]),
          model.limits.helpChatTimeoutMs,
        );
        const client = provider.getClient();
        const upstream = await client.chat.completions.create({
          model: authorized.id,
          messages: args.messages,
          stream: true,
          max_tokens: args.maxTokens,
        }, { signal: combined.signal, maxRetries: 0 });
        for await (const rawChunk of upstream) {
          eventCount++;
          responseBytes += Buffer.byteLength(JSON.stringify(rawChunk), "utf8");
          if (
            eventCount > model.limits.maxStreamEvents ||
            responseBytes > MAX_PROVIDER_RESPONSE_BYTES
          ) {
            throw new PoeProviderError("validation", "Poe exceeded the configured response limit.", 502);
          }
          const parsed = streamChunkSchema.safeParse(rawChunk);
          if (!parsed.success) throw new PoeProviderError("validation", "Poe returned invalid stream data.", 502);
          const chunkUsage = parsed.data.usage;
          if (chunkUsage) {
            usageValue = {
              promptTokens: chunkUsage.prompt_tokens ?? usageValue.promptTokens,
              completionTokens: chunkUsage.completion_tokens ?? usageValue.completionTokens,
            };
          }
          const choice = parsed.data.choices?.[0];
          if (choice?.finish_reason === "stop" || choice?.finish_reason === "length") {
            finished = true;
          } else if (choice?.finish_reason) {
            throw new PoeProviderError("validation", "Poe returned an unsupported terminal state.", 502);
          }
          const content = choice?.delta?.content;
          if (content) {
            outputBytes += Buffer.byteLength(content, "utf8");
            if (outputBytes > args.maxTokens * 64) {
              throw new PoeProviderError("validation", "Poe exceeded the configured output limit.", 502);
            }
            yield content;
          }
        }
        if (!finished) {
          throw new PoeProviderError("validation", "Poe stream ended without a completion marker.", 502);
        }
        terminalStatus = "success";
      } catch (error) {
        terminalStatus = args.signal?.aborted || abortController.signal.aborted ? "cancelled" : "error";
        terminalError = terminalStatus === "cancelled"
          ? new PoeProviderError("cancelled", "Poe request was cancelled.", 499)
          : normalizePoeError(error);
        throw terminalError;
      } finally {
        if (!terminalStatus) {
          abortController.abort();
          terminalStatus = "cancelled";
        }
        combined?.cleanup();
        if (acquired) provider.release();
        if (!settled) {
          settled = true;
          resolveUsage(usageValue);
          await provider.usageRecorder({
            provider: "poe",
            model: model.id,
            endpoint: model.endpoint,
            useCase: args.useCase,
            latencyMs: Date.now() - startedAt,
            status: terminalStatus,
            retries: 0,
            fallbackState: "none",
            cacheState: "not-applicable",
            usage: usageValue,
            userId: args.userId,
          });
        }
      }
    })(this);

    return { model: model.id, retries: 0, usage, stream, abort };
  }

  async completeVision(args: {
    messages: PoeImageMessage[];
    expectedLabels: number;
    useCase: "label-scan" | "session-scan";
    modelId?: string;
    maxTokens: number;
    signal?: AbortSignal;
    userId: string | null;
  }): Promise<{ model: string; retries: number; labels: string[] }> {
    const startedAt = Date.now();
    let model: PoeRegistryEntry | undefined;
    let retries = 0;
    try {
      model = selectPoeModel("vision-json", args.useCase, args.modelId);
      const scanMaxOutputTokens = "scanMaxOutputTokens" in model.limits
        ? model.limits.scanMaxOutputTokens
        : 0;
      validateVisionInput(args.messages, args.expectedLabels, model.limits);
      if (
        !Number.isInteger(args.expectedLabels) ||
        args.expectedLabels < 1 ||
        !Number.isInteger(args.maxTokens) ||
        args.maxTokens < 1 ||
        args.maxTokens > scanMaxOutputTokens
      ) {
        throw new PoeProviderError("validation", "The scan request exceeds its configured limits.", 400);
      }
      const result = await this.withRetry(
        (signal) => {
          // Recheck the static registry immediately before SDK transport.
          const authorized = selectPoeModel("vision-json", args.useCase, model!.id);
          if (authorized.endpoint !== `${POE_ENDPOINT}/chat/completions`) {
            throw new PoeProviderError("capability", "The configured Poe endpoint is not approved.", 503);
          }
          const requestBody: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming & {
            extra_body: { web_search: false };
          } = {
            model: authorized.id,
            messages: args.messages as never,
            max_tokens: args.maxTokens,
            extra_body: { web_search: false },
          };
          return this.getClient().chat.completions.create(requestBody, { signal, maxRetries: 0 });
        },
        args.signal,
        "scanTimeoutMs" in model.limits ? model.limits.scanTimeoutMs : REQUEST_TIMEOUT_MS,
        "scanMaxAttempts" in model.limits ? model.limits.scanMaxAttempts - 1 : 0,
      );
      retries = result.retries;
      const parsed = completionSchema.safeParse(result.value);
      if (!parsed.success) throw new PoeProviderError("validation", "Poe returned invalid response data.", 502);
      const content = parsed.data.choices[0]?.message.content;
      if (typeof content !== "string") throw new PoeProviderError("validation", "Poe returned invalid response data.", 502);
      const labels = validateVisionLabels(content, args.expectedLabels);
      await this.usageRecorder({
        provider: "poe", model: model.id, endpoint: this.endpoint, useCase: args.useCase,
        latencyMs: Date.now() - startedAt, status: "success", retries,
        fallbackState: "none", cacheState: "not-applicable",
        usage: {
          promptTokens: parsed.data.usage?.prompt_tokens ?? 0,
          completionTokens: parsed.data.usage?.completion_tokens ?? 0,
        },
        userId: args.userId,
      });
      return { model: model.id, retries, labels };
    } catch (error) {
      const normalized = normalizePoeError(error, retries);
      await this.usageRecorder({
        provider: "poe", model: model?.id ?? null, endpoint: this.endpoint, useCase: args.useCase,
        latencyMs: Date.now() - startedAt, status: args.signal?.aborted ? "cancelled" : "error",
        retries: normalized.retries, fallbackState: "none", cacheState: "not-applicable",
        usage: { promptTokens: 0, completionTokens: 0 }, userId: args.userId,
      });
      throw normalized;
    }
  }
  async compareVision(args: {
    messages: PoeImageMessage[];
    useCase: "label-scan" | "session-scan" | "auto-pin";
    modelId?: string;
    maxTokens: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    userId: string | null;
  }): Promise<{ model: string; retries: number; matchScore: number }> {
    const startedAt = Date.now();
    let model: PoeRegistryEntry | undefined;
    let retries = 0;
    try {
      model = selectPoeModel("vision-json", args.useCase, args.modelId);
      const scanMaxOutputTokens = "scanMaxOutputTokens" in model.limits
        ? model.limits.scanMaxOutputTokens
        : 0;
      const scanTimeoutMs = "scanTimeoutMs" in model.limits
        ? model.limits.scanTimeoutMs
        : REQUEST_TIMEOUT_MS;
      const maxAllowedTokens = Math.min(scanMaxOutputTokens, VISION_CONFIRM_MAX_OUTPUT_TOKENS);
      validateVisionInput(args.messages, 2, model.limits);
      if (
        !Number.isInteger(args.maxTokens) ||
        args.maxTokens < 1 ||
        args.maxTokens > maxAllowedTokens
      ) {
        throw new PoeProviderError("validation", "The vision comparison request exceeds its configured limits.", 400);
      }
      const effectiveTimeoutMs = args.timeoutMs ?? Math.min(VISION_CONFIRM_DEFAULT_TIMEOUT_MS, scanTimeoutMs);
      if (!Number.isFinite(effectiveTimeoutMs) || effectiveTimeoutMs < 100 || effectiveTimeoutMs > scanTimeoutMs) {
        throw new PoeProviderError("validation", "The vision comparison timeout exceeds its configured limits.", 400);
      }
      const result = await this.withRetry(
        (signal) => {
          // Recheck the static registry immediately before SDK transport.
          const authorized = selectPoeModel("vision-json", args.useCase, model!.id);
          if (authorized.endpoint !== `${POE_ENDPOINT}/chat/completions`) {
            throw new PoeProviderError("capability", "The configured Poe endpoint is not approved.", 503);
          }
          const requestBody: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming & {
            extra_body: { web_search: false };
          } = {
            model: authorized.id,
            messages: args.messages as never,
            max_tokens: args.maxTokens,
            extra_body: { web_search: false },
          };
          return this.getClient().chat.completions.create(requestBody, { signal, maxRetries: 0 });
        },
        args.signal,
        effectiveTimeoutMs,
        0,
      );
      retries = result.retries;
      const parsed = completionSchema.safeParse(result.value);
      if (!parsed.success) throw new PoeProviderError("validation", "Poe returned invalid response data.", 502);
      const content = parsed.data.choices[0]?.message.content;
      if (typeof content !== "string") throw new PoeProviderError("validation", "Poe returned invalid response data.", 502);
      const matchScore = validateVisionComparison(content);
      await this.usageRecorder({
        provider: "poe", model: model.id, endpoint: this.endpoint, useCase: args.useCase,
        latencyMs: Date.now() - startedAt, status: "success", retries,
        fallbackState: "none", cacheState: "not-applicable",
        usage: {
          promptTokens: parsed.data.usage?.prompt_tokens ?? 0,
          completionTokens: parsed.data.usage?.completion_tokens ?? 0,
        },
        userId: args.userId,
      });
      return { model: model.id, retries, matchScore };
    } catch (error) {
      const callerCancelled = Boolean(args.signal?.aborted);
      const normalized = normalizePoeError(error, retries);
      await this.usageRecorder({
        provider: "poe", model: model?.id ?? null, endpoint: this.endpoint, useCase: args.useCase,
        latencyMs: Date.now() - startedAt, status: callerCancelled ? "cancelled" : "error",
        retries: normalized.retries, fallbackState: "none", cacheState: "not-applicable",
        usage: { promptTokens: 0, completionTokens: 0 }, userId: args.userId,
      });
      throw normalized;
    }
  }

  async completeVisionAutoPin(args: {
    messages: PoeImageMessage[];
    expectedCandidateIds: readonly string[];
    useCase: "auto-pin";
    modelId?: string;
    maxTokens: number;
    maxAdditionalReels?: number;
    signal?: AbortSignal;
    userId: string | null;
  }): Promise<{ model: string; retries: number; result: AutoPinVisionResult }> {
    const startedAt = Date.now();
    let model: PoeRegistryEntry | undefined;
    let retries = 0;
    try {
      model = selectPoeModel("vision-json", args.useCase, args.modelId);
      const scanMaxOutputTokens = "scanMaxOutputTokens" in model.limits
        ? model.limits.scanMaxOutputTokens
        : 0;
      const maxAdditionalReels = args.maxAdditionalReels ?? MAX_AUTO_PIN_VISION_ADDITIONAL_REELS;
      validateVisionInput(args.messages, 1, model.limits, "autoPinPromptCharacters");
      if (
        !Array.isArray(args.expectedCandidateIds) ||
        args.expectedCandidateIds.length > MAX_AUTO_PIN_VISION_ADDITIONAL_REELS ||
        !Number.isInteger(maxAdditionalReels) ||
        maxAdditionalReels < 0 ||
        maxAdditionalReels > MAX_AUTO_PIN_VISION_ADDITIONAL_REELS ||
        !Number.isInteger(args.maxTokens) ||
        args.maxTokens < 1 ||
        args.maxTokens > scanMaxOutputTokens
      ) {
        throw new PoeProviderError("validation", "The auto-pin request exceeds its configured limits.", 400);
      }
      const response = await this.withRetry(
        (signal) => {
          // Recheck the static registry immediately before SDK transport.
          const authorized = selectPoeModel("vision-json", args.useCase, model!.id);
          if (authorized.endpoint !== `${POE_ENDPOINT}/chat/completions`) {
            throw new PoeProviderError("capability", "The configured Poe endpoint is not approved.", 503);
          }
          const requestBody: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming & {
            extra_body: { web_search: false };
          } = {
            model: authorized.id,
            messages: args.messages as never,
            max_tokens: args.maxTokens,
            extra_body: { web_search: false },
          };
          return this.getClient().chat.completions.create(requestBody, { signal, maxRetries: 0 });
        },
        args.signal,
        "scanTimeoutMs" in model.limits ? model.limits.scanTimeoutMs : REQUEST_TIMEOUT_MS,
        "scanMaxAttempts" in model.limits ? model.limits.scanMaxAttempts - 1 : 0,
      );
      retries = response.retries;
      const parsed = completionSchema.safeParse(response.value);
      if (!parsed.success) throw new PoeProviderError("validation", "Poe returned invalid response data.", 502);
      const content = parsed.data.choices[0]?.message.content;
      if (typeof content !== "string") throw new PoeProviderError("validation", "Poe returned invalid response data.", 502);
      const validated = validateAutoPinVisionResponse(content, args.expectedCandidateIds, maxAdditionalReels);
      await this.usageRecorder({
        provider: "poe", model: model.id, endpoint: this.endpoint, useCase: args.useCase,
        latencyMs: Date.now() - startedAt, status: "success", retries,
        fallbackState: "none", cacheState: "not-applicable",
        usage: {
          promptTokens: parsed.data.usage?.prompt_tokens ?? 0,
          completionTokens: parsed.data.usage?.completion_tokens ?? 0,
        },
        userId: args.userId,
      });
      return { model: model.id, retries, result: validated };
    } catch (error) {
      const normalized = normalizePoeError(error, retries);
      await this.usageRecorder({
        provider: "poe", model: model?.id ?? null, endpoint: this.endpoint, useCase: args.useCase,
        latencyMs: Date.now() - startedAt, status: args.signal?.aborted ? "cancelled" : "error",
        retries: normalized.retries, fallbackState: "none", cacheState: "not-applicable",
        usage: { promptTokens: 0, completionTokens: 0 }, userId: args.userId,
      });
      throw normalized;
    }
  }
}

let provider: PoeProvider | undefined;

export function createPoeProvider(
  options: { recordUsage?: typeof recordUsage } = {},
): PoeProvider {
  return new PoeProviderImpl(options.recordUsage);
}

export function getPoeProvider(): PoeProvider {
  provider ??= new PoeProviderImpl();
  return provider;
}

export function setPoeProviderForTests(next: PoeProvider): void {
  provider = next;
}