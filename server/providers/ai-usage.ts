import { sql } from "drizzle-orm";
import { db } from "../db";
import type { PoeUseCase } from "./approved-models";

export type AiUsageProvider = "poe" | "replit-ai";
export type AiUsageStatus = "success" | "error" | "cancelled";

export interface AiUsageEvent {
  provider: AiUsageProvider;
  model: string | null;
  endpoint: string;
  useCase: PoeUseCase;
  latencyMs: number;
  status: AiUsageStatus;
  retries: number;
  fallbackState: string;
  cacheState: "hit" | "miss" | "not-applicable";
  promptTokens: number;
  completionTokens: number;
  userId: string | null;
}

/** Usage records contain provider metadata only; prompts and responses are never stored. */
export async function recordAiUsage(event: AiUsageEvent): Promise<void> {
  try {
    await db.execute(sql`
      INSERT INTO ai_usage_logs
        (user_id, feature, model, prompt_tokens, completion_tokens, provider, endpoint,
         route, status, latency_ms, retry_count, fallback_state, cache_state, created_at)
      VALUES
        (${event.userId}, ${event.useCase}, ${event.model ?? "unselected"},
         ${event.promptTokens}, ${event.completionTokens}, ${event.provider},
         ${event.endpoint}, ${event.useCase}, ${event.status}, ${event.latencyMs},
         ${event.retries}, ${event.fallbackState}, ${event.cacheState}, NOW())
    `);
  } catch {
    // Best-effort telemetry must never change the provider result.
  }
}
