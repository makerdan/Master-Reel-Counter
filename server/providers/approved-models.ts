export type PoeCapability = "text-chat-stream" | "vision-json";
export type PoeUseCase = "help-chat" | "label-scan" | "session-scan" | "auto-pin";
export type PoeCapabilityEvidence = "yes" | "no" | "unknown";
export type AiModelFeature = "scan" | "helpChat";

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

const STANDARD_SCAN_AND_CHAT_LIMITS = {
  helpChatInputCharacters: HELP_CHAT_LIMITS.maxInputCharacters,
  helpChatMaxOutputTokens: HELP_CHAT_LIMITS.maxOutputTokens,
  helpChatTimeoutMs: HELP_CHAT_LIMITS.deadlineMs,
  helpChatMaxAttempts: 1,
  scanInputBytes: 50 * 1024 * 1024,
  scanMaxImages: 20,
  scanPromptCharacters: 4_096,
  autoPinPromptCharacters: 8_192,
  scanMaxOutputTokens: 2_000,
  scanTimeoutMs: 15_000,
  scanMaxAttempts: 3,
  providerResponseBytes: HELP_CHAT_LIMITS.providerResponseBytes,
  maxStreamEvents: HELP_CHAT_LIMITS.maxStreamEvents,
} as const;

const HELP_CHAT_ONLY_LIMITS = {
  helpChatInputCharacters: HELP_CHAT_LIMITS.maxInputCharacters,
  helpChatMaxOutputTokens: HELP_CHAT_LIMITS.maxOutputTokens,
  helpChatTimeoutMs: HELP_CHAT_LIMITS.deadlineMs,
  helpChatMaxAttempts: 1,
  providerResponseBytes: HELP_CHAT_LIMITS.providerResponseBytes,
  maxStreamEvents: HELP_CHAT_LIMITS.maxStreamEvents,
} as const;

const ELIGIBLE_FALLBACK_FAILURES = [
  "quota",
  "rate_limit",
  "model_unavailable",
  "provider_unavailable",
] as const;

const SCAN_AND_CHAT_DATA_USE =
  "Help-chat receives bounded messages and public approved help content only. Label scanning receives only authorized server-cropped warehouse-label images, and auto-pin receives only an authorized resized warehouse section photo for foreground reel detection.";

const SCAN_AND_CHAT_FAILURE_POLICY =
  "Reject unknown capabilities locally. Help-chat may transition once to the separate Replit AI adapter only before any Poe content is emitted; scanner calls never fall back. Never retry ambiguous transmissions or fall back for local, configuration, authentication, policy, validation, or cancellation failures.";

const FAIL_CLOSED_POLICY =
  "If this entry is disabled, unsupported, or lacks a required yes capability, reject locally before Poe transport.";

/**
 * The only Poe model authority. Metadata is code-owned: runtime configuration,
 * provider responses, persisted values, and browser input cannot add routes or
 * capabilities. Evidence was checked against current Poe Creator API and model
 * docs on 2026-12-09; review before changing a model, endpoint, or declared capability.
 */
export const POE_MODEL_REGISTRY = {
  "Claude-Sonnet-4.6": {
    id: "Claude-Sonnet-4.6",
    label: "Claude-Sonnet-4.6",
    enabled: true,
    priority: 1,
    endpoint: POE_CHAT_COMPLETIONS,
    routes: {
      "help-chat": true,
      "label-scan": true,
      "session-scan": true,
      "auto-pin": true,
    },
    capabilities: {
      textInput: "yes",
      textOutput: "yes",
      streamedText: "yes",
      imageInput: "yes",
      responseFormatJson: "no",
    },
    limits: { ...STANDARD_SCAN_AND_CHAT_LIMITS },
    approvedDataUse: SCAN_AND_CHAT_DATA_USE,
    evidence: {
      sources: [
        "https://creator.poe.com/docs/external-applications/openai-compatible-api",
        "https://creator.poe.com/api-reference/createChatCompletion",
        "https://poe.com/Claude-Sonnet-4.6/api",
      ],
      verifier: "Replit Agent; current provider documentation reviewed for Task 1450",
      verifiedAt: "2026-12-09",
      details:
        "Poe's OpenAI-compatible API documentation explicitly uses exact ID Claude-Sonnet-4.6 on POST /v1/chat/completions for standard chat completions, streaming (stream: true), and base64 image_url file inputs. response_format is ignored; scanner JSON is prompt-driven and strictly validated by the application.",
    },
    reviewTrigger:
      "Review on Poe API/model documentation changes, route changes, image-input changes, or a provider incident.",
    eligibleFallbackFailures: [...ELIGIBLE_FALLBACK_FAILURES],
    failurePolicy: SCAN_AND_CHAT_FAILURE_POLICY,
    failClosed: FAIL_CLOSED_POLICY,
  },
  "Gemini-3-Flash": {
    id: "Gemini-3-Flash",
    label: "Gemini-3-Flash",
    enabled: true,
    priority: 2,
    endpoint: POE_CHAT_COMPLETIONS,
    routes: {
      "help-chat": true,
      "label-scan": true,
      "session-scan": true,
      "auto-pin": true,
    },
    capabilities: {
      textInput: "yes",
      textOutput: "yes",
      streamedText: "yes",
      imageInput: "yes",
      responseFormatJson: "no",
    },
    limits: { ...STANDARD_SCAN_AND_CHAT_LIMITS },
    approvedDataUse: SCAN_AND_CHAT_DATA_USE,
    evidence: {
      sources: [
        "https://poe.com/Gemini-3-Flash/api",
        "https://creator.poe.com/docs/external-applications/openai-compatible-api",
        "https://creator.poe.com/api-reference/createChatCompletion",
      ],
      verifier: "Replit Agent; current provider documentation reviewed for Task 1450",
      verifiedAt: "2026-12-09",
      details:
        "Poe's official model API page identifies Gemini-3-Flash (powered by Google gemini-3-flash-preview) with Chat Completions API examples and multimodal understanding. Chat Completions supports streaming, max_tokens, and image_url inputs; response_format is ignored and scanner JSON is strictly validated by the application.",
    },
    reviewTrigger:
      "Review on Poe API/model documentation changes, route changes, image-input changes, or a provider incident.",
    eligibleFallbackFailures: [...ELIGIBLE_FALLBACK_FAILURES],
    failurePolicy: SCAN_AND_CHAT_FAILURE_POLICY,
    failClosed: FAIL_CLOSED_POLICY,
  },
  "GPT-4.1-mini": {
    id: "GPT-4.1-mini",
    label: "GPT-4.1-mini",
    enabled: true,
    priority: 3,
    endpoint: POE_CHAT_COMPLETIONS,
    routes: {
      "help-chat": true,
      "label-scan": true,
      "session-scan": true,
      "auto-pin": true,
    },
    capabilities: {
      textInput: "yes",
      textOutput: "yes",
      streamedText: "yes",
      imageInput: "yes",
      responseFormatJson: "no",
    },
    limits: { ...STANDARD_SCAN_AND_CHAT_LIMITS },
    approvedDataUse: SCAN_AND_CHAT_DATA_USE,
    evidence: {
      sources: [
        "https://poe.com/GPT-4.1-mini/api",
        "https://creator.poe.com/docs/external-applications/openai-compatible-api",
        "https://creator.poe.com/api-reference/createChatCompletion",
      ],
      verifier: "Replit Agent; current provider documentation reviewed for Task 1450",
      verifiedAt: "2026-12-09",
      details:
        "Poe's official model API page identifies GPT-4.1-mini (powered by OpenAI gpt-4.1-mini-2025-04-14) with Chat Completions API support and vision-related task capability. Chat Completions documents streaming, max_tokens, and image_url inputs; response_format is ignored and scanner JSON is strictly validated by the application.",
    },
    reviewTrigger:
      "Review on Poe API/model documentation changes, route changes, image-input changes, or a provider incident.",
    eligibleFallbackFailures: [...ELIGIBLE_FALLBACK_FAILURES],
    failurePolicy: SCAN_AND_CHAT_FAILURE_POLICY,
    failClosed: FAIL_CLOSED_POLICY,
  },
  "GPT-4.1": {
    id: "GPT-4.1",
    label: "GPT-4.1",
    enabled: true,
    priority: 4,
    endpoint: POE_CHAT_COMPLETIONS,
    routes: {
      "help-chat": true,
      "label-scan": true,
      "session-scan": true,
      "auto-pin": true,
    },
    capabilities: {
      textInput: "yes",
      textOutput: "yes",
      streamedText: "yes",
      imageInput: "yes",
      responseFormatJson: "no",
    },
    limits: { ...STANDARD_SCAN_AND_CHAT_LIMITS },
    approvedDataUse: SCAN_AND_CHAT_DATA_USE,
    evidence: {
      sources: [
        "https://poe.com/GPT-4.1/api",
        "https://creator.poe.com/docs/external-applications/openai-compatible-api",
        "https://creator.poe.com/api-reference/createChatCompletion",
      ],
      verifier: "Replit Agent; current provider documentation reviewed for Task 1450",
      verifiedAt: "2026-12-09",
      details:
        "Poe's official model API page identifies GPT-4.1 (powered by OpenAI gpt-4.1-2025-04-14) with Chat Completions API support and explicitly states it supports native vision. Chat Completions documents streaming, max_tokens, and image_url inputs; response_format is ignored and scanner JSON is strictly validated by the application.",
    },
    reviewTrigger:
      "Review on Poe API/model documentation changes, route changes, image-input changes, or a provider incident.",
    eligibleFallbackFailures: [...ELIGIBLE_FALLBACK_FAILURES],
    failurePolicy: SCAN_AND_CHAT_FAILURE_POLICY,
    failClosed: FAIL_CLOSED_POLICY,
  },
  "Gemini-3.1-Pro": {
    id: "Gemini-3.1-Pro",
    label: "Gemini 3.1 Pro",
    enabled: true,
    priority: 5,
    endpoint: POE_CHAT_COMPLETIONS,
    routes: {
      "help-chat": true,
      "label-scan": false,
      "session-scan": false,
      "auto-pin": false,
    },
    capabilities: {
      textInput: "yes",
      textOutput: "yes",
      streamedText: "yes",
      imageInput: "unknown",
      responseFormatJson: "no",
    },
    limits: { ...HELP_CHAT_ONLY_LIMITS },
    approvedDataUse:
      "Bounded help-chat messages and the public approved help source only; no private warehouse images or provider-specific state.",
    evidence: {
      sources: [
        "https://poe.com/Gemini-3.1-Pro/api",
        "https://creator.poe.com/docs/external-applications/openai-compatible-api",
        "https://creator.poe.com/api-reference/createChatCompletion",
      ],
      verifier: "Replit Agent; current provider documentation reviewed for Task 1450",
      verifiedAt: "2026-12-09",
      details:
        "Poe documents this exact model in Chat Completions examples, streaming, max_tokens, and the /v1/chat/completions endpoint. Image input is not documented on its Poe model API page and remains unknown; Scan routes stay disabled.",
    },
    reviewTrigger:
      "Review on Poe API/model documentation changes, route changes, or a provider incident.",
    eligibleFallbackFailures: [...ELIGIBLE_FALLBACK_FAILURES],
    failurePolicy:
      "Reject unknown capabilities locally. Help-chat may transition once to the separate Replit AI adapter only before any Poe content is emitted; never retry ambiguous transmissions or fall back for local, configuration, authentication, policy, validation, or cancellation failures.",
    failClosed: FAIL_CLOSED_POLICY,
  },
  "Claude-Sonnet-4.5": {
    id: "Claude-Sonnet-4.5",
    label: "Claude Sonnet 4.5",
    enabled: true,
    priority: 6,
    endpoint: POE_CHAT_COMPLETIONS,
    routes: {
      "help-chat": true,
      "label-scan": true,
      "session-scan": true,
      "auto-pin": true,
    },
    capabilities: {
      textInput: "yes",
      textOutput: "yes",
      streamedText: "yes",
      imageInput: "yes",
      responseFormatJson: "no",
    },
    limits: { ...STANDARD_SCAN_AND_CHAT_LIMITS },
    approvedDataUse: SCAN_AND_CHAT_DATA_USE,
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
    eligibleFallbackFailures: [...ELIGIBLE_FALLBACK_FAILURES],
    failurePolicy: SCAN_AND_CHAT_FAILURE_POLICY,
    failClosed: FAIL_CLOSED_POLICY,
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
  POE_MODEL_REGISTRY["Claude-Sonnet-4.6"],
  POE_MODEL_REGISTRY["Gemini-3-Flash"],
  POE_MODEL_REGISTRY["GPT-4.1-mini"],
  POE_MODEL_REGISTRY["GPT-4.1"],
  POE_MODEL_REGISTRY["Gemini-3.1-Pro"],
  POE_MODEL_REGISTRY["Claude-Sonnet-4.5"],
] as const);

export const APPROVED_POE_MODEL_IDS = Object.freeze(
  APPROVED_POE_MODELS.map(({ id }) => id),
);

export const ADMIN_REQUESTED_AI_MODELS = Object.freeze([
  Object.freeze({ id: "Claude-Sonnet-4.6", label: "Claude-Sonnet-4.6" }),
  Object.freeze({ id: "Gemini-3-Flash", label: "Gemini-3-Flash" }),
  Object.freeze({ id: "GPT-4.1-mini", label: "GPT-4.1-mini" }),
  Object.freeze({ id: "GPT-4.1", label: "GPT-4.1" }),
  Object.freeze({ id: "Gemini-3.1-Pro", label: "Gemini-3.1-Pro" }),
] as const);

export type AdminRequestedAiModelId = (typeof ADMIN_REQUESTED_AI_MODELS)[number]["id"];

export const DEFAULT_AI_MODEL_SELECTIONS = Object.freeze({
  scanModelId: "Claude-Sonnet-4.6",
  helpChatModelId: "Claude-Sonnet-4.6",
} as const);

export type AdminAiModelOption = {
  id: AdminRequestedAiModelId;
  label: AdminRequestedAiModelId;
  supported: boolean;
  disabledReason: string | null;
};

function evaluateFeatureCompatibility(
  feature: AiModelFeature,
  modelId: string,
): { supported: boolean; disabledReason: string | null } {
  if (!Object.prototype.hasOwnProperty.call(POE_MODEL_REGISTRY, modelId)) {
    return {
      supported: false,
      disabledReason: "Exact Poe model ID is not verified in the static registry.",
    };
  }
  const entry = POE_MODEL_REGISTRY[modelId as PoeModelId];
  if (!entry.enabled) {
    return {
      supported: false,
      disabledReason: "This model is disabled in the static registry.",
    };
  }
  if (feature === "scan") {
    if (!entry.routes["label-scan"] || !entry.routes["session-scan"] || !entry.routes["auto-pin"]) {
      if (entry.capabilities.imageInput !== "yes") {
        return {
          supported: false,
          disabledReason: "Image input is not verified in current Poe documentation for Scan.",
        };
      }
      return {
        supported: false,
        disabledReason: "This model is not enabled for Scan routes.",
      };
    }
    if (entry.capabilities.imageInput !== "yes" || entry.capabilities.textOutput !== "yes") {
      return {
        supported: false,
        disabledReason: "Required Scan image-input or text-output capability is unverified.",
      };
    }
    return { supported: true, disabledReason: null };
  }

  if (!entry.routes["help-chat"]) {
    return {
      supported: false,
      disabledReason: "This model is not enabled for Help Chat.",
    };
  }
  if (
    entry.capabilities.textInput !== "yes" ||
    entry.capabilities.textOutput !== "yes" ||
    entry.capabilities.streamedText !== "yes"
  ) {
    return {
      supported: false,
      disabledReason: "Required Help Chat streamed-text capability is unverified.",
    };
  }
  return { supported: true, disabledReason: null };
}

export function getAdminAiModelFeatureOptions(feature: AiModelFeature): AdminAiModelOption[] {
  return ADMIN_REQUESTED_AI_MODELS.map(({ id, label }) => {
    const check = evaluateFeatureCompatibility(feature, id);
    return {
      id,
      label,
      supported: check.supported,
      disabledReason: check.disabledReason,
    };
  });
}

export function validateAdminAiModelSelection(
  feature: AiModelFeature,
  modelId: unknown,
): { ok: true; modelId: AdminRequestedAiModelId } | { ok: false; message: string } {
  if (typeof modelId !== "string" || modelId.trim().length === 0) {
    return { ok: false, message: "A valid model ID is required." };
  }
  const requested = ADMIN_REQUESTED_AI_MODELS.find((item) => item.id === modelId);
  if (!requested) {
    return { ok: false, message: "The selected model is not in the approved Admin model list." };
  }
  const check = evaluateFeatureCompatibility(feature, requested.id);
  if (!check.supported) {
    return {
      ok: false,
      message: check.disabledReason ?? "The selected model is not supported for this feature.",
    };
  }
  return { ok: true, modelId: requested.id };
}

export function getDefaultAiModelSelections(): {
  scanModelId: AdminRequestedAiModelId;
  helpChatModelId: AdminRequestedAiModelId;
} {
  const scanCheck = validateAdminAiModelSelection("scan", DEFAULT_AI_MODEL_SELECTIONS.scanModelId);
  const helpCheck = validateAdminAiModelSelection("helpChat", DEFAULT_AI_MODEL_SELECTIONS.helpChatModelId);
  if (!scanCheck.ok) {
    throw new Error(`Default Scan AI model is not verified: ${scanCheck.message}`);
  }
  if (!helpCheck.ok) {
    throw new Error(`Default Help Chat AI model is not verified: ${helpCheck.message}`);
  }
  return {
    scanModelId: scanCheck.modelId,
    helpChatModelId: helpCheck.modelId,
  };
}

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
