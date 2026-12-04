import { useQuery } from "@tanstack/react-query";
import type { SharedWireCatalog } from "@shared/schema";
import { currentGuestIdentity } from "@/lib/guest-runtime";

export const SHARED_WIRE_CATALOGS_KEY = ["/api/shared-wire-catalogs"] as const;

export function useSharedWireCatalogs(enabled = true) {
  return useQuery<SharedWireCatalog[]>({
    queryKey: SHARED_WIRE_CATALOGS_KEY,
    enabled: enabled && !currentGuestIdentity(),
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
  });
}
