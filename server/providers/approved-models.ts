export type PoeCapability = "text-chat-stream" | "vision-json";
export type PoeUseCase = "help-chat" | "label-scan" | "session-scan";
export type PoeCapabilityEvidence = "yes" | "no" | "unknown";

const POE_CHAT_COMPLETIONS = "https://api.poe.com/v1/chat/completions";

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value as unknown as Record<string, unknown>)) deepFreeze(nested);
  }
  return value;
}

export const HELP_CHAT_LIMITS = Object.freeze({
  maxConcurrent: 4,
  maxInputCharacters: 16_000,
  maxOutputTokens: 512,
  deadlineMs: 20_000,
  providerResponseBytes: 256 * 1024,
  maxStreamEvents: 4_096,
} as const);

/**
 * The only Poe model authority. Metadata is code-owned: runtime configuration,
 * provider responses, persisted values, and browser input cannot add routes or
 * capabilities. Evidence was checked against current Poe Creator API docs on
 * 2026-11-07; review before changing a model, endpoint, or declared capability.
 */
export const POE_MODEL_REGISTRY = {
  "Gemini-3.1-Pro": {
    id: "Gemini-3.1-Pro",
    label: "Gemini 3.1 Pro",
    enabled: true,
    priority: 2,
    endpoint: POE_CHAT_COMPLETIONS,
    routes: {
      "help-chat": true,
      "label-scan": false,
      "session-scan": false,
    },
    capabilities: {
      textInput: "yes",
      textOutput: "yes",
      streamedText: "yes",
      imageInput: "unknown",
      responseFormatJson: "no",
    },
    limits: {
      helpChatInputCharacters: HELP_CHAT_LIMITS.maxInputCharacters,
      helpChatMaxOutputTokens: HELP_CHAT_LIMITS.maxOutputTokens,
      helpChatTimeoutMs: HELP_CHAT_LIMITS.deadlineMs,
      helpChatMaxAttempts: 1,
      providerResponseBytes: HELP_CHAT_LIMITS.providerResponseBytes,
      maxStreamEvents: HELP_CHAT_LIMITS.maxStreamEvents,
    },
    approvedDataUse:
      "Bounded help-chat messages and the public approved help source only; no private warehouse images or provider-specific state.",
    evidence: {
      sources: [
        "https://creator.poe.com/docs/external-applications/openai-compatible-api",
        "https://creator.poe.com/api-reference/createChatCompletion",
      ],
      verifier: "Replit Agent; current provider documentation reviewed for this task",
      verifiedAt: "2026-11-07",
      details:
        "Poe documents this exact model in Chat Completions examples, streaming, max_tokens, and the /v1/chat/completions endpoint. Image input is unknown for this exact entry and is not enabled.",
    },
    reviewTrigger:
      "Review on Poe API/model documentation changes, route changes, or a provider incident.",
    eligibleFallbackFailures: [
      "quota",
      "rate_limit",
      "model_unavailable",
      "provider_unavailable",
    ],
    failurePolicy:
      "Reject unknown capabilities locally. Help-chat may transition once to the separate Replit AI adapter only before any Poe content is emitted; never retry ambiguous transmissions or fall back for local, configuration, authentication, policy, validation, or cancellation failures.",
    failClosed:
      "If this entry is disabled, unsupported, or lacks a required yes capability, reject locally before Poe transport.",
  },
  "Claude-Sonnet-4.5": {
    id: "Claude-Sonnet-4.5",
    label: "Claude Sonnet 4.5",
    enabled: true,
    priority: 1,
    endpoint: POE_CHAT_COMPLETIONS,
    routes: {
      "help-chat": true,
      "label-scan": true,
      "session-scan": true,
    },
    capabilities: {
      textInput: "yes",
      textOutput: "yes",
      streamedText: "yes",
      imageInput: "yes",
      responseFormatJson: "no",
    },
    limits: {
      helpChatInputCharacters: HELP_CHAT_LIMITS.maxInputCharacters,
      helpChatMaxOutputTokens: HELP_CHAT_LIMITS.maxOutputTokens,
      helpChatTimeoutMs: HELP_CHAT_LIMITS.deadlineMs,
      helpChatMaxAttempts: 1,
      scanInputBytes: 50 * 1024 * 1024,
      scanMaxImages: 20,
      scanPromptCharacters: 4_096,
      scanMaxOutputTokens: 2_000,
      scanTimeoutMs: 15_000,
      scanMaxAttempts: 3,
      providerResponseBytes: HELP_CHAT_LIMITS.providerResponseBytes,
      maxStreamEvents: HELP_CHAT_LIMITS.maxStreamEvents,
    },
    approvedDataUse:
      "Help-chat receives bounded messages and public approved help content only. Label scanning receives only authorized server-cropped warehouse-label images, not full photos or unrelated account data.",
    evidence: {
      sources: [
        "https://creator.poe.com/api-reference/listModels",
        "https://creator.poe.com/api-reference/createChatCompletion",
        "https://creator.poe.com/docs/external-applications/openai-compatible-api",
      ],
      verifier: "Replit Agent; current provider documentation reviewed for this task",
      verifiedAt: "2026-11-07",
      details:
        "Poe's model-reference example identifies this exact model with text and image input and text output. Chat Completions documents image_url input, streaming, max_tokens, and the exact endpoint. response_format is documented as ignored; scanner JSON is prompt-driven and strictly validated by the application.",
    },
    reviewTrigger:
      "Review on Poe API/model documentation changes, route changes, image-input changes, or a provider incident.",
    eligibleFallbackFailures: [
      "quota",
      "rate_limit",
      "model_unavailable",
      "provider_unavailable",
    ],
    failurePolicy:
      "Reject unknown capabilities locally. Help-chat may transition once to the separate Replit AI adapter only before any Poe content is emitted; scanner calls never fall back. Never retry ambiguous transmissions or fall back for local, configuration, authentication, policy, validation, or cancellation failures.",
    failClosed:
      "If this entry is disabled, unsupported, or lacks a required yes capability, reject locally before Poe transport.",
  },
} as const satisfies Record<string, {
  id: string;
  label: string;
  enabled: boolean;
  priority: number;
  endpoint: string;
  routes: Record<PoeUseCase, boolean>;
  capabilities: Record<string, PoeCapabilityEvidence>;
  limits: Record<string, number>;
  approvedDataUse: string;
  evidence: { sources: readonly string[]; verifier: string; verifiedAt: string; details: string };
  reviewTrigger: string;
  eligibleFallbackFailures: readonly string[];
  failurePolicy: string;
  failClosed: string;
}>;
deepFreeze(POE_MODEL_REGISTRY);

export type PoeModelId = keyof typeof POE_MODEL_REGISTRY;
export type PoeRegistryEntry = (typeof POE_MODEL_REGISTRY)[PoeModelId];

export const APPROVED_POE_MODELS = Object.freeze([
  POE_MODEL_REGISTRY["Gemini-3.1-Pro"],
  POE_MODEL_REGISTRY["Claude-Sonnet-4.5"],
] as const);

export const APPROVED_POE_MODEL_IDS = Object.freeze(
  APPROVED_POE_MODELS.map(({ id }) => id),
);

export const REPLIT_AI_MODELS = Object.freeze({
  helpChat: "gpt-4o-mini",
  audioResponse: "gpt-audio",
  audioTranscription: "gpt-4o-mini-transcribe",
  imageGeneration: "gpt-image-1",
} as const);

export type ReplitAiUseCase = keyof typeof REPLIT_AI_MODELS;

export function isApprovedPoeModelId(modelId: string): boolean {
  return Object.prototype.hasOwnProperty.call(POE_MODEL_REGISTRY, modelId);
}

export function isApprovedReplitAiModel(
  useCase: ReplitAiUseCase,
  modelId: string,
): boolean {
  return REPLIT_AI_MODELS[useCase] === modelId;
}