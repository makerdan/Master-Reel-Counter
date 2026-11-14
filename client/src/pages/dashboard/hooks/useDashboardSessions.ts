import { useCallback, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import type { Folder as FolderType } from "@shared/schema";
import type { SessionWithStats, SharedSessionWithStats } from "../types";

const PAGE_SIZE = 50;

type SessionsResponse = {
  sessions: SessionWithStats[];
  total: number;
  limit: number;
  offset: number;
};

export function useDashboardSessions(userEnabled: boolean, showTrash: boolean) {
  const [sessionsOffset, setSessionsOffset] = useState(0);
  const [allLoadedSessions, setAllLoadedSessions] = useState<SessionWithStats[]>([]);

  const {
    data: sessionsData,
    isLoading,
    isFetching: isFetchingSessions,
    isError: sessionsError,
  } = useQuery<SessionsResponse>({
    queryKey: ["/api/sessions", showTrash, sessionsOffset],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (showTrash) params.set("trash", "true");
      params.set("limit", String(PAGE_SIZE));
      params.set("offset", String(sessionsOffset));
      const res = await fetch(`/api/sessions?${params}`);
      if (!res.ok) throw new Error("Failed to fetch sessions");
      return res.json();
    },
    enabled: userEnabled,
  });

  // Replace the collection for the first page; append later pages with ID
  // deduplication so concurrent inserts between requests don't duplicate rows.
  useEffect(() => {
    if (!sessionsData) return;
    if (sessionsOffset === 0) {
      setAllLoadedSessions(sessionsData.sessions);
    } else {
      setAllLoadedSessions((prev) => {
        const existingIds = new Set(prev.map((session) => session.id));
        return [
          ...prev,
          ...sessionsData.sessions.filter((session) => !existingIds.has(session.id)),
        ];
      });
    }
  }, [sessionsData, sessionsOffset]);

  useEffect(() => {
    setSessionsOffset(0);
    // Keep the current list visible until the offset-zero response replaces it.
  }, [showTrash]);

  const { data: sharedSessions } = useQuery<SharedSessionWithStats[]>({
    queryKey: ["/api/sessions/shared"],
    enabled: userEnabled && !showTrash,
    placeholderData: [],
  });

  const { data: userFolders } = useQuery<FolderType[]>({
    queryKey: ["/api/folders"],
    enabled: userEnabled,
    placeholderData: [],
  });

  const { data: trashedFolders } = useQuery<FolderType[]>({
    queryKey: ["/api/folders/trash"],
    enabled: userEnabled && showTrash,
    placeholderData: [],
  });

  const refreshSessions = useCallback(async () => {
    const matchesSessionPage = ({ queryKey }: { queryKey: readonly unknown[] }) =>
      queryKey[0] === "/api/sessions" &&
      typeof queryKey[1] === "boolean" &&
      queryKey[1] === showTrash &&
      queryKey.length === 3 &&
      typeof queryKey[2] === "number";
    await queryClient.refetchQueries({
      type: "all",
      predicate: matchesSessionPage,
    }, { throwOnError: true });

    const refreshedPages = queryClient.getQueriesData<SessionsResponse>({
      predicate: matchesSessionPage,
    });
    const seenIds = new Set<number>();
    const refreshedSessions = refreshedPages
      .filter((entry): entry is [readonly unknown[], SessionsResponse] => entry[1] !== undefined)
      .sort(([a], [b]) => Number(a[2]) - Number(b[2]))
      .flatMap(([, page]) => page.sessions)
      .filter((session) => {
        if (seenIds.has(session.id)) return false;
        seenIds.add(session.id);
        return true;
      });
    setAllLoadedSessions(refreshedSessions);
  }, [showTrash]);

  const invalidateAll = useCallback(() => {
    setSessionsOffset(0);
    setAllLoadedSessions([]);
    queryClient.invalidateQueries({ queryKey: ["/api/sessions"] });
    queryClient.invalidateQueries({ queryKey: ["/api/folders"] });
  }, []);

  return {
    PAGE_SIZE,
    sessions: allLoadedSessions,
    sessionsData,
    sessionsOffset,
    setSessionsOffset,
    setAllLoadedSessions,
    sessionsTotal: sessionsData?.total ?? 0,
    hasMoreSessions: allLoadedSessions.length < (sessionsData?.total ?? 0),
    isLoading,
    isFetchingSessions,
    sessionsError,
    sharedSessions,
    userFolders,
    trashedFolders,
    refreshSessions,
    invalidateAll,
  };
}
