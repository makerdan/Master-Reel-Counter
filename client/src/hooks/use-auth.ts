import { useCallback, useEffect, useContext } from "react";
import { GuestContext } from "@/lib/guest-runtime";
import { useAuth as useClerkAuth, useClerk, useUser } from "@clerk/react";
import { useQuery, useQueryClient, type QueryObserverResult } from "@tanstack/react-query";
import type { User } from "@shared/models/auth";
import { clearIdentityScopedBrowserState } from "@/lib/storageKeys";
import { clearFlaggedParentPhotoCache } from "@/lib/flaggedPhotoCache";
import { SessionUnconfirmedError, withAuthDeadline } from "@/lib/auth-recovery";
import { buildSignInPath } from "@shared/auth-routing";

export type AuthUserState =
  | { kind: "unauthenticated"; user: null }
  | { kind: "not_provisioned"; user: null }
  | { kind: "authenticated"; user: AuthenticatedUser };

class IdentityBridgeError extends Error {
  constructor() {
    super("The identity service is temporarily unavailable.");
    this.name = "IdentityBridgeError";
  }
}

export type AuthenticatedUser = User & {
  identityAliases?: string[];
};

const NO_IDENTITY_ALIASES: string[] = [];

async function fetchUser(signal: AbortSignal, signedIn: boolean): Promise<AuthUserState> {
  try {
    return await withAuthDeadline(async (requestSignal) => {
      const response = await fetch("/api/auth/user", {
        credentials: "include",
        signal: requestSignal,
      });

      if (response.status === 401) {
        if (signedIn) throw new SessionUnconfirmedError();
        return { kind: "unauthenticated", user: null };
      }

      if (response.status === 404) {
        const body = await response.json().catch(() => null);
        if (body?.message === "not_provisioned") {
          return { kind: "not_provisioned", user: null };
        }
      }

      if (!response.ok) {
        throw new IdentityBridgeError();
      }

      return { kind: "authenticated", user: await response.json() };
    }, signal, 8_000);
  } catch (error) {
    if (signal.aborted || error instanceof IdentityBridgeError || error instanceof SessionUnconfirmedError) throw error;
    throw new IdentityBridgeError();
  }
}

async function clearProtectedOfflineData() {
  await clearFlaggedParentPhotoCache();
  if (!("serviceWorker" in navigator)) return;

  const controller = navigator.serviceWorker.controller;
  if (controller) {
    await new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      const timeout = window.setTimeout(resolve, 2_000);
      channel.port1.onmessage = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      controller.postMessage({ type: "CLEAR_API_CACHE" }, [channel.port2]);
    });
  }

  void navigator.serviceWorker.getRegistration().then((registration) => {
    const workers = new Set([
      registration?.active,
      registration?.waiting,
      registration?.installing,
    ]);
    workers.forEach((worker) => {
      if (worker !== controller) {
        worker?.postMessage({ type: "CLEAR_API_CACHE" });
      }
    });
  }).catch(() => {});
}

let lastObservedIdentity: { clerkId: string | null; account: string | null } | undefined;

async function clearClientState(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.clear();
  clearIdentityScopedBrowserState();
  await clearProtectedOfflineData();
}

async function clearIdentityTransitionState(
  queryClient: ReturnType<typeof useQueryClient>,
) {
  // Keep the auth query that is resolving the new identity. Removing it here
  // would turn an account switch into a refetch loop.
  queryClient.removeQueries({
    predicate: ({ queryKey }) => queryKey[0] !== "/api/auth/user",
  });
  clearIdentityScopedBrowserState();
  await clearProtectedOfflineData();
}
/**
 * App-state compatibility layer for Clerk identity.
 *
 * Clerk owns the browser session. The local request supplies the persisted
 * account and its approval/admission state.
 */
export function useAuth() {
  const guestContext = useContext(GuestContext);
  // Guest and account trees are separate, immutable mounts. A transition fully
  // reloads the document; guests never invoke Clerk account hydration hooks.
  if (guestContext) {
    return {
      user: null, identityId: guestContext.guest?.id, identityAliases: NO_IDENTITY_ALIASES,
      isLoading: false, isAuthenticated: !!guestContext.guest, isClerkSignedIn: false,
      authState: "guest", identityError: false, isNotProvisioned: false,
      sessionUnconfirmed: false, isRefreshingIdentity: false,
      refreshIdentity: async () => undefined,
      logout: guestContext.exit, signInAgain: guestContext.exit, isLoggingOut: false,
      isGuest: true, guest: guestContext.guest,
    };
  }
  return useAccountAuth();
}

function useAccountAuth() {
  const queryClient = useQueryClient();
  const { isLoaded, isSignedIn } = useClerkAuth();
  const { user: clerkUser } = useUser();
  const clerk = useClerk();
  const { signOut } = clerk;
  const session = clerk.session;
  const authIdentity = isSignedIn ? clerkUser?.id ?? null : null;
  const queryKey = ["/api/auth/user", authIdentity ?? "signed-out", session?.id ?? ""];
  const {
    data: authState,
    error: identityError,
    failureReason,
    isLoading: isLocalUserLoading,
    isFetching: isRefreshingIdentity,
    refetch,
  } = useQuery<AuthUserState>({
    // Include Clerk identity state so a completed sign-in cannot reuse a
    // signed-out null result that was cached before the redirect.
    queryKey,
    queryFn: async ({ signal, queryKey: currentKey }) => {
      const assertCurrentIdentity = () => {
        signal.throwIfAborted();
        if ((clerk.user?.id ?? "signed-out") !== currentKey[1] ||
            (clerk.session?.id ?? "") !== currentKey[2]) {
          throw new DOMException("Identity changed", "AbortError");
        }
      };
      assertCurrentIdentity();
      // TanStack owns the shared retry, including its single-flight promise.
      // Only a signed-in 401 gets one retry, after supported cookie-session
      // readiness. No tokens or browser-supplied approval are involved.
      if (queryClient.getQueryState(currentKey)?.fetchFailureCount) {
        try {
          if (!session) throw new SessionUnconfirmedError();
          await withAuthDeadline(() => session.touch(), signal, 4_000);
        } catch (error) {
          if (signal.aborted) throw error;
          throw new SessionUnconfirmedError();
        }
        assertCurrentIdentity();
      }
      const result = await fetchUser(signal, !!isSignedIn);
      assertCurrentIdentity();
      return result;
    },
    retry: (failureCount, error) => error instanceof SessionUnconfirmedError && failureCount < 1,
    retryDelay: 200,
    // Offline suspension must not pause the retry beyond our finite deadlines.
    networkMode: "always",
    staleTime: 0,
    retryOnMount: false,
    refetchOnMount: (query) => !(query.state.error instanceof SessionUnconfirmedError),
    refetchOnWindowFocus: (query) => !(query.state.error instanceof SessionUnconfirmedError),
    refetchOnReconnect: (query) => !(query.state.error instanceof SessionUnconfirmedError),
    // Wait for Clerk before asking the app server.
    enabled: isLoaded && (!isSignedIn || !!authIdentity),
  });

  const refreshIdentity = useCallback(async (): Promise<QueryObserverResult<AuthUserState, Error>> => {
    return refetch({ cancelRefetch: false });
  }, [refetch]);

  const sessionUnconfirmed = identityError instanceof SessionUnconfirmedError ||
    failureReason instanceof SessionUnconfirmedError;
  // Cached approval cannot override a fresh denial or failed account check.
  const localUser = isSignedIn && !identityError && !failureReason &&
    authState?.kind === "authenticated" ? authState.user : null;
  const logout = useCallback(async () => {
    await clearClientState(queryClient);
    await signOut({ redirectUrl: import.meta.env.BASE_URL });
  }, [queryClient, signOut]);
  const signInAgain = useCallback(async () => {
    const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
    const pathname = basePath && window.location.pathname.startsWith(`${basePath}/`)
      ? window.location.pathname.slice(basePath.length)
      : window.location.pathname;
    const returnPath = pathname + window.location.search + window.location.hash;
    await clearClientState(queryClient);
    await signOut({ redirectUrl: buildSignInPath(returnPath, basePath) });
  }, [queryClient, signOut]);

  // Existing app data uses the local user ID. For Clerk-native users that is
  // Clerk's external ID when present, otherwise its Clerk ID.
  const identityId = localUser?.id;
  const identityAliases = localUser?.identityAliases ?? NO_IDENTITY_ALIASES;
  const confirmedAccount = localUser
    ? `${localUser.id}:${localUser.approved}:${localUser.rejected}`
    : authState?.kind === "not_provisioned" && !identityError ? null : undefined;
  const isLoading = !isLoaded || isLocalUserLoading;

  useEffect(() => {
    if (!isLoaded || (isSignedIn && !authIdentity)) return;
    // Session disagreement/service failures are not account transitions.
    // Retain only the last confirmed cleanup baseline, never approval for use.
    const account = !isSignedIn ? null : confirmedAccount === undefined
      ? lastObservedIdentity?.clerkId === authIdentity ? lastObservedIdentity.account : null
      : confirmedAccount;
    if (
      lastObservedIdentity !== undefined &&
      (lastObservedIdentity.clerkId !== authIdentity || lastObservedIdentity.account !== account)
    ) {
      // A real Clerk identity or server-confirmed account/admission change
      // must clear protected browser state, unlike temporary session loss.
      lastObservedIdentity = { clerkId: authIdentity, account };
      void clearIdentityTransitionState(queryClient);
      return;
    }
    if (!isSignedIn || confirmedAccount !== undefined) {
      lastObservedIdentity = { clerkId: authIdentity, account };
    }
  }, [isLoaded, isSignedIn, authIdentity, confirmedAccount, queryClient]);

  return {
    isGuest: false,
    guest: null,
    user: localUser,
    identityId,
    identityAliases,
    isLoading,
    isAuthenticated: !!localUser,
    isClerkSignedIn: isSignedIn,
    authState: sessionUnconfirmed ? "session_unconfirmed" : identityError ? "bridge_error" : authState?.kind,
    identityError: identityError instanceof IdentityBridgeError,
    isNotProvisioned: authState?.kind === "not_provisioned",
    sessionUnconfirmed,
    isRefreshingIdentity,
    refreshIdentity,
    logout,
    signInAgain,
    isLoggingOut: false,
  };
}
