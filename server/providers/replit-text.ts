import OpenAI from "openai";
import { z } from "zod";
import {
  HELP_CHAT_LIMITS,
  REPLIT_AI_MODELS,
  isApprovedReplitAiModel,
} from "./approved-models";
import { createResponseByteLimitedFetch } from "./bounded-fetch";
import { recordAiUsage } from "./ai-usage";
import type { PoeTextMessage } from "./poe";

const REPLIT_CHAT_ENDPOINT_LABEL = "replit-managed-ai/chat/completions";
const MAX_PROVIDER_RESPONSE_BYTES = HELP_CHAT_LIMITS.providerResponseBytes;

const chunkSchema = z.object({
  choices: z.array(z.object({
    delta: z.object({ content: z.string().nullable().optional() }).passthrough().optional(),
    finish_reason: z.string().nullable().optional(),
  }).passthrough()).optional(),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative().optional(),
    completion_tokens: z.number().int().nonnegative().optional(),
  }).optional(),
}).passthrough();

export interface ReplitTextProvider {
  streamText(args: {
    messages: PoeTextMessage[];
    model: string;
    signal: AbortSignal;
    userId: string | null;
    fallbackReason: string;
  }): Promise<{ model: string; stream: AsyncIterable<string>; abort: () => void }>;
}

function configuredClient(): OpenAI {
  const apiKey = process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
  const baseURL = process.env.AI_INTEGRATIONS_OPENAI_BASE_URL;
  if (!apiKey || !baseURL) throw new Error("Replit AI text integration is not configured.");
  let parsed: URL;
  try {
    parsed = new URL(baseURL);
  } catch {
    throw new Error("Replit AI text integration is not configured.");
  }
  if (
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error("Replit AI text integration is not configured.");
  }
  return new OpenAI({
    apiKey,
    baseURL,
    maxRetries: 0,
    timeout: HELP_CHAT_LIMITS.deadlineMs,
    fetch: createResponseByteLimitedFetch(MAX_PROVIDER_RESPONSE_BYTES),
  });
}

export function createReplitTextProvider(options: {
  recordUsage?: typeof recordAiUsage;
} = {}): ReplitTextProvider {
  const recordUsage = options.recordUsage ?? recordAiUsage;
  return {
    async streamText(args) {
      if (!isApprovedReplitAiModel("helpChat", args.model)) {
        throw new Error("Replit AI model is not approved.");
      }
      const inputCharacters = args.messages.reduce((total, message) => total + message.content.length, 0);
      if (inputCharacters > HELP_CHAT_LIMITS.maxInputCharacters) {
        throw new Error("Replit AI input exceeds its configured limit.");
      }

      const abortController = new AbortController();
      const abort = () => abortController.abort();
      const externalAbort = () => abortController.abort();
      if (args.signal.aborted) abort();
      else args.signal.addEventListener("abort", externalAbort, { once: true });
      let promptTokens = 0;
      let completionTokens = 0;
      let events = 0;
      let responseBytes = 0;
      let outputBytes = 0;
      let finished = false;
      let completed = false;
      const startedAt = Date.now();

      const stream = (async function* () {
        let status: "success" | "error" | "cancelled" = "error";
        try {
          const client = configuredClient();
          const result = await client.chat.completions.create({
            model: REPLIT_AI_MODELS.helpChat,
            messages: args.messages,
            stream: true,
            max_tokens: HELP_CHAT_LIMITS.maxOutputTokens,
          }, { signal: abortController.signal, maxRetries: 0 });
          for await (const rawChunk of result) {
            events++;
            responseBytes += Buffer.byteLength(JSON.stringify(rawChunk), "utf8");
            if (
              events > HELP_CHAT_LIMITS.maxStreamEvents ||
              responseBytes > MAX_PROVIDER_RESPONSE_BYTES
            ) {
              throw new Error("Provider response exceeded configured limits.");
            }
            const parsed = chunkSchema.safeParse(rawChunk);
            if (!parsed.success) throw new Error("Provider returned invalid stream data.");
            if (parsed.data.usage) {
              promptTokens = parsed.data.usage.prompt_tokens ?? promptTokens;
              completionTokens = parsed.data.usage.completion_tokens ?? completionTokens;
            }
            const choice = parsed.data.choices?.[0];
            if (choice?.finish_reason === "stop" || choice?.finish_reason === "length") {
              finished = true;
            } else if (choice?.finish_reason) {
              throw new Error("Provider returned an unsupported terminal state.");
            }
            const content = choice?.delta?.content;
            if (content) {
              outputBytes += Buffer.byteLength(content, "utf8");
              if (outputBytes > HELP_CHAT_LIMITS.maxOutputTokens * 64) {
                throw new Error("Provider output exceeded configured limits.");
              }
              yield content;
            }
          }
          if (!finished) throw new Error("Provider stream ended without a completion marker.");
          status = "success";
          completed = true;
        } catch {
          status = args.signal.aborted || abortController.signal.aborted ? "cancelled" : "error";
          throw new Error("Replit AI text request failed.");
        } finally {
          const wasCancelled = args.signal.aborted || abortController.signal.aborted;
          if (!completed) abortController.abort();
          if (wasCancelled) status = "cancelled";
          args.signal.removeEventListener("abort", externalAbort);
          await recordUsage({
            provider: "replit-ai",
            model: REPLIT_AI_MODELS.helpChat,
            endpoint: REPLIT_CHAT_ENDPOINT_LABEL,
            useCase: "help-chat",
            latencyMs: Date.now() - startedAt,
            status,
            retries: 0,
            fallbackState: `poe-to-replit:${args.fallbackReason}`,
            cacheState: "not-applicable",
            promptTokens,
            completionTokens,
            userId: args.userId,
          });
        }
      })();

      return { model: REPLIT_AI_MODELS.helpChat, stream, abort };
    },
  };
}

export const replitTextProvider = createReplitTextProvider();
