import { useMemo } from "react";
import { useWireCatalogs } from "./use-wire-catalogs";
import { useSharedWireCatalogs } from "./use-shared-wire-catalogs";
import { effectiveCatalog, userWireCatalogToParsedEntry } from "@/lib/wireReference";
import type { UserWireCatalog } from "@shared/schema";

const EMPTY_PERSONAL: UserWireCatalog[] = [];

/** Personal CRUD stays independent; a failed shared fetch cannot disable existing lookup. */
export function useEffectiveWireCatalog() {
  const personal = useWireCatalogs();
  const shared = useSharedWireCatalogs();
  const personalRows = personal.catalogs.length ? personal.catalogs : EMPTY_PERSONAL;
  const supplementalCatalog = useMemo(() => [
    ...personalRows.map(userWireCatalogToParsedEntry),
    ...(shared.data ?? []).map(userWireCatalogToParsedEntry),
  ], [personalRows, shared.data]);
  const catalog = useMemo(() => effectiveCatalog(supplementalCatalog), [supplementalCatalog]);
  return { supplementalCatalog, catalog, sharedError: shared.error, retryShared: shared.refetch };
}
