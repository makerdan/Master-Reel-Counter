import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  dashboardStateKey,
  recentSearchesKey,
  readKey,
  readSessionKey,
  writeKey,
  writeSessionKey,
} from "@/lib/storageKeys";
import type { SharedSessionWithStats, SearchResult, SessionWithStats, SortDirection, SortField } from "../types";

const MAX_RECENT = 8;
const EMPTY_SEARCH: SearchResult = {
  ownedIds: [],
  sharedIds: [],
  reasons: {},
  entrySnippets: {},
  encryptionActive: false,
  wireTypeFilterDisabled: false,
};

type SearchFilters = {
  status: "" | "active" | "completed";
  collaborator: string;
  wireType: string;
  minFootage: string;
  dateMonth: string;
  dateYear: string;
};

type UseDashboardSearchOptions = {
  userEnabled: boolean;
  storageUserId?: string;
  sessions: SessionWithStats[];
  sharedSessions?: SharedSessionWithStats[];
  hasMoreSessions: boolean;
  isFetchingSessions: boolean;
  showTrash: boolean;
  pageSize: number;
  setSessionsOffset: React.Dispatch<React.SetStateAction<number>>;
};

export function useDashboardSearch({
  userEnabled,
  storageUserId,
  sessions,
  sharedSessions,
  hasMoreSessions,
  isFetchingSessions,
  showTrash,
  pageSize,
  setSessionsOffset,
}: UseDashboardSearchOptions) {
  const readDashboardState = useCallback(
    (field: Parameters<typeof dashboardStateKey>[0]): string | null =>
      storageUserId ? readSessionKey(dashboardStateKey(field, storageUserId)) : null,
    [storageUserId],
  );

  const [searchQuery, setSearchQuery] = useState(() => readDashboardState("searchQuery") || "");
  const [searchInside, setSearchInside] = useState(() => readDashboardState("searchInside") === "true");
  const [showRecentSearches, setShowRecentSearches] = useState(false);
  const [showFilterBar, setShowFilterBar] = useState(() => readDashboardState("showFilterBar") === "true");
  const [filterStatus, setFilterStatus] = useState<SearchFilters["status"]>(
    () => (readDashboardState("filterStatus") as SearchFilters["status"]) || "",
  );
  const [filterCollaborator, setFilterCollaborator] = useState(() => readDashboardState("filterCollaborator") || "");
  const [filterWireType, setFilterWireType] = useState(() => readDashboardState("filterWireType") || "");
  const [filterMinFootage, setFilterMinFootage] = useState(() => readDashboardState("filterMinFootage") || "");
  const [filterDateMonth, setFilterDateMonth] = useState(() => readDashboardState("filterDateMonth") || "");
  const [filterDateYear, setFilterDateYear] = useState(() => readDashboardState("filterDateYear") || "");
  const [sortField, setSortField] = useState<SortField>(
    () => (readDashboardState("sortField") as SortField) || "date",
  );
  const [sortDirection, setSortDirection] = useState<SortDirection>(
    () => (readDashboardState("sortDirection") as SortDirection) || "desc",
  );

  const searchInputRef = useRef<HTMLInputElement>(null);
  const recentDropdownRef = useRef<HTMLDivElement>(null);

  const getRecentSearches = useCallback((): string[] => {
    try {
      const stored = storageUserId ? readKey(recentSearchesKey(storageUserId)) : null;
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  }, [storageUserId]);
  const [recentSearches, setRecentSearches] = useState<string[]>(getRecentSearches);

  const addRecentSearch = useCallback((query: string) => {
    const trimmed = query.trim();
    if (!trimmed) return;
    setRecentSearches((prev) => {
      const updated = [trimmed, ...prev.filter((term) => term !== trimmed)].slice(0, MAX_RECENT);
      if (storageUserId) writeKey(recentSearchesKey(storageUserId), JSON.stringify(updated));
      return updated;
    });
  }, [storageUserId]);

  const removeRecentSearch = useCallback((query: string) => {
    setRecentSearches((prev) => {
      const updated = prev.filter((term) => term !== query);
      if (storageUserId) writeKey(recentSearchesKey(storageUserId), JSON.stringify(updated));
      return updated;
    });
  }, [storageUserId]);

  const clearRecentSearches = useCallback(() => {
    if (storageUserId) {
      try {
        localStorage.removeItem(recentSearchesKey(storageUserId));
      } catch {}
    }
    setRecentSearches([]);
  }, [storageUserId]);

  useEffect(() => {
    const handler = (event: MouseEvent) => {
      if (
        recentDropdownRef.current &&
        !recentDropdownRef.current.contains(event.target as Node) &&
        searchInputRef.current &&
        !searchInputRef.current.contains(event.target as Node)
      ) {
        setShowRecentSearches(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  useEffect(() => { if (storageUserId) writeSessionKey(dashboardStateKey("searchQuery", storageUserId), searchQuery); }, [searchQuery, storageUserId]);
  useEffect(() => { if (storageUserId) writeSessionKey(dashboardStateKey("searchInside", storageUserId), String(searchInside)); }, [searchInside, storageUserId]);
  useEffect(() => { if (storageUserId) writeSessionKey(dashboardStateKey("showFilterBar", storageUserId), String(showFilterBar)); }, [showFilterBar, storageUserId]);
  useEffect(() => { if (storageUserId) writeSessionKey(dashboardStateKey("filterStatus", storageUserId), filterStatus); }, [filterStatus, storageUserId]);
  useEffect(() => { if (storageUserId) writeSessionKey(dashboardStateKey("filterCollaborator", storageUserId), filterCollaborator); }, [filterCollaborator, storageUserId]);
  useEffect(() => { if (storageUserId) writeSessionKey(dashboardStateKey("filterWireType", storageUserId), filterWireType); }, [filterWireType, storageUserId]);
  useEffect(() => { if (storageUserId) writeSessionKey(dashboardStateKey("filterMinFootage", storageUserId), filterMinFootage); }, [filterMinFootage, storageUserId]);
  useEffect(() => { if (storageUserId) writeSessionKey(dashboardStateKey("filterDateMonth", storageUserId), filterDateMonth); }, [filterDateMonth, storageUserId]);
  useEffect(() => { if (storageUserId) writeSessionKey(dashboardStateKey("filterDateYear", storageUserId), filterDateYear); }, [filterDateYear, storageUserId]);
  useEffect(() => { if (storageUserId) writeSessionKey(dashboardStateKey("sortField", storageUserId), sortField); }, [sortField, storageUserId]);
  useEffect(() => { if (storageUserId) writeSessionKey(dashboardStateKey("sortDirection", storageUserId), sortDirection); }, [sortDirection, storageUserId]);

  const activeFilters = {
    status: filterStatus || undefined,
    collaborator: filterCollaborator.trim() || undefined,
    wireType: filterWireType.trim() || undefined,
    minFootage: filterMinFootage ? parseInt(filterMinFootage) : undefined,
    dateMonth: filterDateMonth ? parseInt(filterDateMonth) : undefined,
    dateYear: filterDateYear ? parseInt(filterDateYear) : undefined,
  };
  const hasActiveFilters = !!(
    activeFilters.status ||
    activeFilters.collaborator ||
    activeFilters.wireType ||
    activeFilters.minFootage ||
    activeFilters.dateMonth ||
    activeFilters.dateYear
  );

  const {
    data: searchResults,
    isLoading: isSearchLoading,
    isFetching: isSearchFetching,
    isError: searchError,
    refetch: retrySearch,
  } = useQuery<SearchResult>({
    queryKey: ["/api/search/sessions", searchQuery, searchInside, activeFilters],
    queryFn: async () => {
      if (!searchQuery.trim() && !hasActiveFilters) return EMPTY_SEARCH;
      const params = new URLSearchParams({ q: searchQuery, inside: String(searchInside) });
      if (activeFilters.status) params.set("status", activeFilters.status);
      if (activeFilters.collaborator) params.set("collaborator", activeFilters.collaborator);
      if (activeFilters.wireType) params.set("wireType", activeFilters.wireType);
      if (activeFilters.minFootage) params.set("minFootage", String(activeFilters.minFootage));
      if (activeFilters.dateMonth) params.set("dateMonth", String(activeFilters.dateMonth));
      if (activeFilters.dateYear) params.set("dateYear", String(activeFilters.dateYear));
      const res = await fetch(`/api/search/sessions?${params}`);
      if (!res.ok) throw new Error("Failed to search sessions");
      return res.json();
    },
    enabled: userEnabled && (searchQuery.trim().length > 0 || hasActiveFilters),
    placeholderData: EMPTY_SEARCH,
    retry: false,
  });

  useEffect(() => {
    if (searchQuery.trim() && searchResults && (searchResults.ownedIds.length > 0 || searchResults.sharedIds.length > 0)) {
      addRecentSearch(searchQuery);
    }
  }, [searchResults]);

  const isSearching = searchQuery.trim().length > 0 || hasActiveFilters;
  const ownedMatchSet = useMemo(() => new Set(searchResults?.ownedIds || []), [searchResults]);
  const sharedMatchSet = useMemo(() => new Set(searchResults?.sharedIds || []), [searchResults]);
  const hasUnloadedSearchMatches = useMemo(() => {
    if (!isSearching || searchError || !searchResults || !hasMoreSessions) return false;
    const loadedIds = new Set(sessions.map((session) => session.id));
    return searchResults.ownedIds.some((id) => !loadedIds.has(id));
  }, [isSearching, searchError, searchResults, hasMoreSessions, sessions]);

  // Search covers all owned sessions, so load additional pages until all
  // matching IDs are present before showing a no-results state.
  useEffect(() => {
    if (
      !isSearching ||
      showTrash ||
      searchError ||
      isSearchLoading ||
      isSearchFetching ||
      isFetchingSessions ||
      !hasUnloadedSearchMatches
    ) return;
    setSessionsOffset((prev) => prev + pageSize);
  }, [
    isSearching,
    showTrash,
    searchError,
    isSearchLoading,
    isSearchFetching,
    isFetchingSessions,
    hasUnloadedSearchMatches,
    pageSize,
    setSessionsOffset,
  ]);

  const filteredSessions = useMemo(
    () => !isSearching ? sessions : sessions.filter((session) => ownedMatchSet.has(session.id)),
    [sessions, isSearching, ownedMatchSet],
  );

  const sortSessions = useCallback((list: SessionWithStats[]) => {
    return [...list].sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case "date":
          cmp = new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime();
          break;
        case "name":
          cmp = a.name.localeCompare(b.name);
          break;
        case "entries":
          cmp = a.entryCount - b.entryCount;
          break;
        case "footage":
          cmp = a.totalFootage - b.totalFootage;
          break;
      }
      return sortDirection === "desc" ? -cmp : cmp;
    });
  }, [sortField, sortDirection]);

  const filteredSharedSessions = useMemo(() => {
    if (!sharedSessions) return [];
    const filtered = isSearching ? sharedSessions.filter((session) => sharedMatchSet.has(session.id)) : sharedSessions;
    return sortSessions(filtered as SessionWithStats[]) as SharedSessionWithStats[];
  }, [sharedSessions, isSearching, sharedMatchSet, sortSessions]);

  return {
    searchQuery, setSearchQuery,
    searchInside, setSearchInside,
    showRecentSearches, setShowRecentSearches,
    showFilterBar, setShowFilterBar,
    filterStatus, setFilterStatus,
    filterCollaborator, setFilterCollaborator,
    filterWireType, setFilterWireType,
    filterMinFootage, setFilterMinFootage,
    filterDateMonth, setFilterDateMonth,
    filterDateYear, setFilterDateYear,
    sortField, setSortField,
    sortDirection, setSortDirection,
    searchInputRef, recentDropdownRef,
    recentSearches, addRecentSearch, removeRecentSearch, clearRecentSearches,
    activeFilters, hasActiveFilters,
    searchResults, isSearchLoading, isSearchFetching, searchError, retrySearch,
    isSearching, ownedMatchSet, sharedMatchSet,
    matchReasons: searchResults?.reasons || {},
    entrySnippets: searchResults?.entrySnippets || {},
    hasUnloadedSearchMatches, filteredSessions, filteredSharedSessions, sortSessions,
  };
}
