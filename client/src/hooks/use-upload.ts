import { useState, useCallback, useEffect, useRef } from "react";
import { computeUploadWaitMs, isUploadWaitStatus } from "@/lib/uploadBackoff";

export interface UploadResponse {
  objectPath: string;
  metadata: {
    name: string;
    size: number;
    contentType: string;
  };
}

interface UseUploadOptions {
  onSuccess?: (response: UploadResponse) => void;
  onError?: (error: Error) => void;
}

export type UploadResult =
  | { success: true; data: UploadResponse }
  | { success: false; data: null; networkError: boolean; error: Error; cancelled?: boolean };

function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(new DOMException("Upload cancelled", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

export function useUpload(options: UseUploadOptions = {}) {
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [progress, setProgress] = useState(0);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const cancelUpload = useCallback(() => controllerRef.current?.abort(), []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
    };
  }, []);

  const uploadFile = useCallback(
    async (file: File): Promise<UploadResult> => {
      if (controllerRef.current) {
        return { success: false, data: null, networkError: false, cancelled: true,
          error: new Error("An upload is already in progress") };
      }
      const controller = new AbortController();
      controllerRef.current = controller;
      setIsUploading(true);
      setError(null);
      setProgress(0);
      setRetryAt(null);

      try {
        setProgress(10);
        const formData = new FormData();
        formData.append("file", file);

        let response: Response;
        let previousWaits = 0;
        while (true) {
          controller.signal.throwIfAborted();
          response = await fetch("/api/uploads/direct", {
            method: "POST",
            body: formData,
            credentials: "include",
            signal: controller.signal,
          });
          if (!isUploadWaitStatus(response.status)) break;
          const waitMs = computeUploadWaitMs(response.headers.get("Retry-After"), previousWaits++);
          // Release the rejected response before retaining the file through the wait.
          await response.body?.cancel();
          controller.signal.throwIfAborted();
          setRetryAt(Date.now() + waitMs);
          await waitForRetry(waitMs, controller.signal);
          setRetryAt(null);
        }

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          throw new Error(errorData.message || errorData.error || "Failed to upload file");
        }

        setProgress(100);
        const result: UploadResponse = await response.json();
        controller.signal.throwIfAborted();
        options.onSuccess?.(result);
        return { success: true, data: result };
      } catch (err) {
        const error = err instanceof Error ? err : new Error("Upload failed");
        if (controller.signal.aborted) {
          return { success: false, data: null, networkError: false, cancelled: true, error };
        }
        const networkError =
          error.message === "Failed to fetch" ||
          error.message === "Load failed" ||
          error.message === "NetworkError when attempting to fetch resource." ||
          !navigator.onLine;
        setError(error);
        options.onError?.(error);
        return { success: false, data: null, networkError, error };
      } finally {
        controllerRef.current = null;
        if (mountedRef.current) {
          setRetryAt(null);
          setIsUploading(false);
        }
      }
    },
    [options]
  );

  return {
    uploadFile,
    isUploading,
    error,
    progress,
    retryAt,
    cancelUpload,
  };
}
