import type { Express, RequestHandler } from "express";
import { storage } from "../storage";
import { HELP_SOURCE_TEXT } from "@shared/help-content";
import {
  getPoeProvider,
  selectPoeModel,
  PoeProviderError,
  type PoeProvider,
  type PoeTextMessage,
} from "../providers/poe";
import { isApprovedPoeModelId } from "../providers/approved-models";
import { streamHelpChat } from "../providers/help-chat";
import { replitTextProvider, type ReplitTextProvider } from "../providers/replit-text";
import type { AuthenticatedRequest } from "./request-types";
import { isAuthenticated } from "./context";
import { helpChatRateLimiter } from "./rate-limiters";

const MAX_HELP_CHAT_INPUT_MESSAGES = 50;
const MAX_HELP_CHAT_PROVIDER_MESSAGES = 12;
const MAX_HELP_CHAT_HISTORY_CHARACTERS = 8_000;
const MAX_HELP_CHAT_MESSAGE_CHARACTERS = 1200;

const HELP_SYSTEM_PROMPT = `You are a concise Help assistant for Master Reel Counter. Answer app questions only from the approved current help source appended to the system message. Do not use outside knowledge or infer missing product behavior. If the source does not answer a question, say that you do not know.`;

export function registerHelpChatRoute(app: Express): void {
  app.post(
    "/api/help-chat",
    isAuthenticated,
    helpChatRateLimiter,
    createHelpChatHandler(getPoeProvider(), HELP_SYSTEM_PROMPT),
  );
}

export function createHelpChatHandler(
  provider: PoeProvider = getPoeProvider(),
  helpSystemPrompt = "",
  fallbackProvider: ReplitTextProvider = replitTextProvider,
  getConfiguredModelId: () => Promise<string> = async () =>
    (await storage.getAiModelSettings()).helpChatModelId,
): RequestHandler {
  return async (req: any, res: any) => {
    let aborted = false;
    const requestAbort = new AbortController();
    const abortForDisconnect = () => {
      if (res.writableEnded) return;
      aborted = true;
      requestAbort.abort();
    };
    try {
      const { messages, model: clientModelId } = (req.body ?? {}) as any;
      if (clientModelId !== undefined &&
        (typeof clientModelId !== "string" || !isApprovedPoeModelId(clientModelId))) {
        return res.status(400).json({ error: "Unsupported model" });
      }
      if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_HELP_CHAT_INPUT_MESSAGES) {
        return res.status(400).json({ error: `messages must be a non-empty array (max ${MAX_HELP_CHAT_INPUT_MESSAGES})` });
      }

      const validRoles = new Set(["user", "assistant"]);
      const sanitized: PoeTextMessage[] = [];
      for (const message of messages) {
        if (!message || typeof message.content !== "string" || !validRoles.has(message.role)) {
          return res.status(400).json({ error: "Each message must have role (user/assistant) and content (string)" });
        }
        const content = message.content.trim().slice(0, MAX_HELP_CHAT_MESSAGE_CHARACTERS);
        if (!content) return res.status(400).json({ error: "Message content cannot be empty" });
        sanitized.push({ role: message.role as "user" | "assistant", content });
      }
      if (sanitized[sanitized.length - 1].role !== "user") {
        return res.status(400).json({ error: "The latest message must be a user question" });
      }

      // Always resolve Help Chat model from server-side Admin settings;
      // client-supplied model IDs can never override the configured model.
      const configuredModelId = await getConfiguredModelId();
      try {
        selectPoeModel("text-chat-stream", "help-chat", configuredModelId);
      } catch (selectionError) {
        const status = selectionError instanceof PoeProviderError ? selectionError.statusCode : 503;
        return res.status(status).json({ error: "Configured Help Chat model is unavailable" });
      }

      const chatMessages: PoeTextMessage[] = [
        {
          role: "system",
          content: `${helpSystemPrompt}\n\nApproved current help source (use only this source for product facts):\n${HELP_SOURCE_TEXT}\n\nNever invent settings, permissions, integrations, or recovery steps. If the answer is not in the approved source, say that you do not know and direct the user to Feedback.`,
        },
        ...boundHelpChatHistory(sanitized),
      ];

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");

      req.on("aborted", abortForDisconnect);
      res.on("close", abortForDisconnect);

      const output = streamHelpChat({
        messages: chatMessages,
        modelId: configuredModelId,
        signal: requestAbort.signal,
        userId: (req as AuthenticatedRequest).user?.claims?.sub ?? null,
        poeProvider: provider,
        replitProvider: fallbackProvider,
      });

      for await (const content of output) {
        if (aborted) break;
        if (content) await writeHelpChatEvent(res, { content }, requestAbort.signal);
      }

      if (!aborted && !requestAbort.signal.aborted) {
        await writeHelpChatEvent(res, { done: true }, requestAbort.signal);
        res.end();
      }
    } catch (error) {
      console.error("Error in help chat:", error instanceof PoeProviderError ? error.code : "unknown error");
      if (aborted || abortedOrEnded(res)) return;
      if (res.headersSent) {
        try {
          await writeHelpChatEvent(res, { error: "Failed to get response" });
        } catch {
          // A disconnected client cannot receive the terminal error event.
        }
        res.end();
      } else {
        res.status(500).json({ error: "Failed to get response" });
      }
    } finally {
      req.off("aborted", abortForDisconnect);
      res.off("close", abortForDisconnect);
    }
  };
}

async function writeHelpChatEvent(
  res: any,
  event: { content?: string; done?: true; error?: string },
  signal?: AbortSignal,
): Promise<void> {
  const encoded = `data: ${JSON.stringify(event)}\n\n`;
  if (Buffer.byteLength(encoded, "utf8") > 256 * 1024) {
    throw new Error("Help-chat event exceeds its configured limit.");
  }
  if (signal?.aborted || res.destroyed || res.writableEnded) {
    throw new Error("Help-chat response closed.");
  }
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      res.off("drain", onDrain);
      res.off("close", onClose);
      res.off("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };
    const onDrain = () => { cleanup(); resolve(); };
    const onClose = () => { cleanup(); reject(new Error("Help-chat response closed.")); };
    const onError = () => { cleanup(); reject(new Error("Help-chat response failed.")); };
    const onAbort = () => { cleanup(); reject(new Error("Help-chat request cancelled.")); };
    res.once("drain", onDrain);
    res.once("close", onClose);
    res.once("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      if (res.write(encoded)) {
        cleanup();
        resolve();
      } else if (signal?.aborted) {
        onAbort();
      }
    } catch {
      cleanup();
      reject(new Error("Help-chat response failed."));
    }
  });
}

function abortedOrEnded(res: any): boolean {
  return res.writableEnded === true || res.destroyed === true;
}

function boundHelpChatHistory(messages: PoeTextMessage[]): PoeTextMessage[] {
  const currentQuestion = messages[messages.length - 1];
  const completeExchanges: PoeTextMessage[][] = [];
  for (let index = 0; index < messages.length - 1;) {
    const userMessage = messages[index];
    const assistantMessage = messages[index + 1];
    if (userMessage.role === "user" && assistantMessage?.role === "assistant") {
      completeExchanges.push([userMessage, assistantMessage]);
      index += 2;
    } else {
      index += 1;
    }
  }

  const selectedExchanges: PoeTextMessage[][] = [];
  let messageCount = 1;
  let characterCount = currentQuestion.content.length;
  for (let index = completeExchanges.length - 1; index >= 0; index -= 1) {
    const exchange = completeExchanges[index];
    const exchangeCharacters = exchange[0].content.length + exchange[1].content.length;
    if (
      messageCount + exchange.length > MAX_HELP_CHAT_PROVIDER_MESSAGES
      || characterCount + exchangeCharacters > MAX_HELP_CHAT_HISTORY_CHARACTERS
    ) break;
    selectedExchanges.unshift(exchange);
    messageCount += exchange.length;
    characterCount += exchangeCharacters;
  }
  return [...selectedExchanges.flat(), currentQuestion];
}
