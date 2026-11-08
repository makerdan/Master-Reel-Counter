import {
  HELP_CHAT_LIMITS,
  POE_MODEL_REGISTRY,
  REPLIT_AI_MODELS,
  isApprovedReplitAiModel,
} from "./approved-models";
import {
  PoeProviderError,
  type PoeProvider,
  type PoeTextMessage,
} from "./poe";
import type { ReplitTextProvider } from "./replit-text";

const MAX_HELP_CHAT_IN_FLIGHT = { count: 0 };

export class HelpChatError extends Error {
  constructor() {
    super("Failed to get response");
    this.name = "HelpChatError";
  }
}

function acquireHelpChatSlot(): void {
  if (MAX_HELP_CHAT_IN_FLIGHT.count >= HELP_CHAT_LIMITS.maxConcurrent) {
    throw new PoeProviderError("backpressure", "Help chat is busy.", 503);
  }
  MAX_HELP_CHAT_IN_FLIGHT.count++;
}

function releaseHelpChatSlot(): void {
  MAX_HELP_CHAT_IN_FLIGHT.count = Math.max(0, MAX_HELP_CHAT_IN_FLIGHT.count - 1);
}

function isEligiblePoeFailure(error: unknown, modelId: string | undefined): error is PoeProviderError {
  if (!(error instanceof PoeProviderError) || !error.fallbackEligible || !modelId) return false;
  const model = POE_MODEL_REGISTRY[modelId as keyof typeof POE_MODEL_REGISTRY];
  if (!model) return false;
  const failureClass = error.code === "quota"
    ? "quota"
    : error.code === "rate_limit"
      ? "rate_limit"
      : error.code === "model"
        ? "model_unavailable"
        : error.code === "upstream"
          ? "provider_unavailable"
          : undefined;
  return failureClass !== undefined && model.eligibleFallbackFailures.includes(failureClass);
}

export async function* streamHelpChat(args: {
  messages: PoeTextMessage[];
  modelId?: string;
  signal?: AbortSignal;
  userId: string | null;
  poeProvider: PoeProvider;
  replitProvider: ReplitTextProvider;
  deadlineMs?: number;
}): AsyncGenerator<string> {
  acquireHelpChatSlot();
  const deadlineController = new AbortController();
  const deadline = setTimeout(
    () => deadlineController.abort(),
    args.deadlineMs ?? HELP_CHAT_LIMITS.deadlineMs,
  );
  const callerSignal = args.signal ?? new AbortController().signal;
  const signal = AbortSignal.any([callerSignal, deadlineController.signal]);
  let poeStream: Awaited<ReturnType<PoeProvider["streamText"]>> | undefined;
  let activeAbort: (() => void) | undefined;
  let activeAbortCalled = false;
  const abortActiveProvider = () => {
    if (!activeAbort || activeAbortCalled) return;
    activeAbortCalled = true;
    try {
      activeAbort();
    } catch {
      // Cancellation must not replace the stable terminal error.
    }
  };
  const setActiveAbort = (abort: () => void) => {
    activeAbort = abort;
    activeAbortCalled = false;
    if (signal.aborted) abortActiveProvider();
  };
  signal.addEventListener("abort", abortActiveProvider, { once: true });
  let emittedText = false;
  let totalOutputBytes = 0;
  let completed = false;

  try {
    if (signal.aborted) throw new HelpChatError();
    const inputCharacters = args.messages.reduce((total, message) => total + message.content.length, 0);
    if (inputCharacters > HELP_CHAT_LIMITS.maxInputCharacters) {
      throw new PoeProviderError("validation", "Help-chat input exceeds its configured limit.", 400);
    }
    if (args.modelId && !Object.prototype.hasOwnProperty.call(POE_MODEL_REGISTRY, args.modelId)) {
      throw new PoeProviderError("model", "The selected Poe model is not approved.", 400);
    }

    let fallbackReason: string | undefined;
    try {
      poeStream = await args.poeProvider.streamText({
        messages: args.messages,
        useCase: "help-chat",
        modelId: args.modelId,
        maxTokens: HELP_CHAT_LIMITS.maxOutputTokens,
        signal,
        userId: args.userId,
      });
      setActiveAbort(poeStream.abort);
      for await (const content of poeStream.stream) {
        if (signal.aborted) throw new HelpChatError();
        if (!content) continue;
        totalOutputBytes += Buffer.byteLength(content, "utf8");
        if (totalOutputBytes > HELP_CHAT_LIMITS.maxOutputTokens * 64) throw new HelpChatError();
        emittedText = true;
        yield content;
      }
      completed = true;
      return;
    } catch (error) {
      abortActiveProvider();
      if (
        signal.aborted ||
        emittedText ||
        !isEligiblePoeFailure(error, poeStream?.model ?? args.modelId)
      ) {
        throw new HelpChatError();
      }
      fallbackReason = error.code;
    }

    if (!isApprovedReplitAiModel("helpChat", REPLIT_AI_MODELS.helpChat)) {
      throw new HelpChatError();
    }
    const fallback = await args.replitProvider.streamText({
      messages: args.messages,
      model: REPLIT_AI_MODELS.helpChat,
      signal,
      userId: args.userId,
      fallbackReason: fallbackReason!,
    });
    setActiveAbort(fallback.abort);
    for await (const content of fallback.stream) {
      if (signal.aborted) throw new HelpChatError();
      if (!content) continue;
      totalOutputBytes += Buffer.byteLength(content, "utf8");
      if (totalOutputBytes > HELP_CHAT_LIMITS.maxOutputTokens * 64) {
        fallback.abort();
        throw new HelpChatError();
      }
      emittedText = true;
      yield content;
    }
    completed = true;
  } catch {
    throw new HelpChatError();
  } finally {
    signal.removeEventListener("abort", abortActiveProvider);
    if (!completed) abortActiveProvider();
    clearTimeout(deadline);
    releaseHelpChatSlot();
  }
}
