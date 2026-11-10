export interface BrowserTestTarget {
  port: number;
  isolatedFromPreview: boolean;
  baseUrl: string;
  external: boolean;
}

export function publicPreviewPorts(source?: string): number[];
export function allocateFreePort(excludedPorts?: number[]): Promise<number>;
export function assertPortFree(port: number): Promise<void>;
export function resolveBrowserTestTarget(
  env: NodeJS.ProcessEnv,
  options?: {
    allocatedPort?: number;
    previewPorts?: number[];
    allowExternal?: boolean;
  },
): BrowserTestTarget;
export function browserTestEnvironment(
  env: NodeJS.ProcessEnv,
  target: BrowserTestTarget,
): NodeJS.ProcessEnv;
