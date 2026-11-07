import type { Frame, Request, Response } from "@playwright/test";

export interface ClerkScriptBootTracker {
  observeRequest(request: Request, mainFrame: Frame): void;
  observeResponse(response: Response): void;
  observeFailure(request: Request): void;
  assertValid(): void;
  diagnostic(): {
    errors: string[];
    overflow: boolean;
    observations: Array<{
      request: number;
      frame: number | null;
      mainFrame: boolean;
      boot: number | null;
      resourceType: string;
      path: string;
      candidateOrigin: boolean;
      expectedPath: boolean;
      redirectedFrom: number | null;
      redirectedTo: number | null;
      requestedMs: number;
      respondedMs: number | null;
      status: number | null;
      javascript: boolean;
      failed: boolean;
      scope: string;
    }>;
    boots: Array<{
      boot: number;
      frame: number | null;
      mainFrame: boolean;
      document: string;
      scriptCount: number;
      scriptRequests: number[];
    }>;
  };
}

export function createClerkScriptBootTracker(
  candidateOrigin: string,
  proxyPath: string,
): ClerkScriptBootTracker;
