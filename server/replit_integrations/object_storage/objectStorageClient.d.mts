import type { File, Storage, StorageOptions } from "@google-cloud/storage";

export const objectStorageClient: Storage;

export function createObjectStorageClient(clientOptions?: StorageOptions["clientOptions"]): Storage;

export function createCancellableObjectStorageClient(signal?: AbortSignal, transportOptions?: {
  timeout?: number;
  adapter?: (options: any, send: (options: any) => Promise<any>) => Promise<any>;
}): Promise<Storage>;

export function canonicalPhysicalObjectKey(objectPath: string): string;

export function resolvePrivateObjectFile(
  client: Storage,
  privateObjectDir: string,
  objectPath: string,
): File;

export function deletePrivateObjectsAndVerify(options: {
  client?: Storage;
  privateObjectDir?: string;
  objectPaths: string[];
}): Promise<{ attempted: number; removed: number; batchId: string }>;