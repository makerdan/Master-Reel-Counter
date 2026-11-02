class AdminRequestError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "AdminRequestError";
  }
}

export async function fetchAdminResource<T>(url: string): Promise<T> {
  let response: Response;
  try { response = await fetch(url, { credentials: "include" }); }
  catch { throw new AdminRequestError("The account-management request could not reach the server."); }
  if (!response.ok) throw new AdminRequestError(`Account-management request failed with status ${response.status}.`, response.status);
  try { return await response.json() as T; }
  catch { throw new AdminRequestError("The account-management response was invalid."); }
}

export function isRetryableOwnerFailure(error: unknown, isOwner: boolean): boolean {
  if (!isOwner || !(error instanceof AdminRequestError)) return false;
  return error.status === undefined || error.status === 401 || error.status >= 500;
}
