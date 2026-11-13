import { useCallback, useEffect, useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import { apiRequest, parseApiErrorPayload, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { clearSessionKeys, clearSessionResetKeys } from "@/lib/storageKeys";
import { SESSION_VALIDATION_ERROR_CODE, type Session } from "@shared/schema";
import type { SessionWithStats } from "../types";

type UseDashboardSessionActionsOptions = {
  invalidateAll: () => void;
  sessionName: string;
  sessionLocation: string;
  setNewDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setSessionName: React.Dispatch<React.SetStateAction<string>>;
  setSessionLocation: React.Dispatch<React.SetStateAction<string>>;
  setLocation: (path: string) => void;
  editingSession: SessionWithStats | null;
  editName: string;
  editLocation: string;
  setDuplicatingSession: React.Dispatch<React.SetStateAction<SessionWithStats | null>>;
  setSelectedSessions: React.Dispatch<React.SetStateAction<Set<number>>>;
  setBulkMoveOpen: React.Dispatch<React.SetStateAction<boolean>>;
};

export function useDashboardSessionActions({
  invalidateAll,
  sessionName,
  sessionLocation,
  setNewDialogOpen,
  setSessionName,
  setSessionLocation,
  setLocation,
  editingSession,
  editName,
  editLocation,
  setDuplicatingSession,
  setSelectedSessions,
  setBulkMoveOpen,
}: UseDashboardSessionActionsOptions) {
  const { toast } = useToast();
  const createSession = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/sessions", {
        name: sessionName,
        location: sessionLocation || null,
      });
      return res.json();
    },
    onSuccess: (session: Session) => {
      invalidateAll();
      setNewDialogOpen(false);
      setSessionName("");
      setSessionLocation("");
      setLocation(`/session/${session.id}`);
    },
    onError: (error: unknown) => {
      const parsed = parseApiErrorPayload(error);
      if (parsed?.code === SESSION_VALIDATION_ERROR_CODE) return;
      toast({ title: "Failed to create session", variant: "destructive" });
    },
  });
  const createSessionErrorPayload = parseApiErrorPayload(createSession.error);
  const createSessionFieldErrors = createSessionErrorPayload?.code === SESSION_VALIDATION_ERROR_CODE
    && createSessionErrorPayload.errors
    && typeof createSessionErrorPayload.errors === "object"
    ? createSessionErrorPayload.errors as Record<string, unknown>
    : {};
  const getCreateSessionFieldError = (field: "name" | "location") => {
    const errors = createSessionFieldErrors[field];
    return Array.isArray(errors)
      ? errors.find((message): message is string => typeof message === "string")
      : undefined;
  };

  const deleteSession = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/sessions/${id}`);
    },
    onSuccess: (_data, id) => {
      clearSessionKeys(id);
      invalidateAll();
      toast({ title: "Session moved to trash" });
    },
    onError: () => toast({ title: "Failed to delete session", variant: "destructive" }),
  });

  const restoreSession = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("POST", `/api/sessions/${id}/restore`);
    },
    onSuccess: (_data, id) => {
      clearSessionKeys(id);
      invalidateAll();
      toast({ title: "Session restored" });
    },
    onError: () => toast({ title: "Failed to restore session", variant: "destructive" }),
  });

  const permanentDeleteSession = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/sessions/${id}/permanent`);
    },
    onSuccess: (_data, id) => {
      clearSessionKeys(id);
      invalidateAll();
      toast({ title: "Session permanently deleted" });
    },
    onError: () => toast({ title: "Failed to permanently delete session", variant: "destructive" }),
  });

  const resetSession = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("POST", `/api/sessions/${id}/reset-to-photos`);
    },
    onSuccess: (_data, id) => {
      clearSessionResetKeys(id);
      invalidateAll();
      toast({ title: "Session reset to photos only" });
    },
    onError: () => toast({ title: "Failed to reset session", variant: "destructive" }),
  });

  // Retain the authoritative version timestamp between autosaves and conflict responses.
  const editingSessionVersionRef = useRef<string | Date | null | undefined>(undefined);

  const updateSession = useMutation({
    mutationFn: async ({
      id,
      name,
      location,
      expectedLastUpdatedAt,
    }: {
      id: number;
      name: string;
      location: string;
      expectedLastUpdatedAt?: string | Date | null;
    }) => {
      const res = await apiRequest("PATCH", `/api/sessions/${id}`, {
        name,
        location: location || null,
        expectedLastUpdatedAt,
      });
      return res.json();
    },
    onSuccess: async (result) => {
      if (result?.lastUpdatedAt) editingSessionVersionRef.current = result.lastUpdatedAt;
      await queryClient.refetchQueries({ queryKey: ["/api/sessions"] });
    },
    onError: async (error: unknown) => {
      let message = "Failed to update session";
      const parsed = parseApiErrorPayload(error);
      if (parsed?.code === "SESSION_VERSION_CONFLICT") {
        if (typeof parsed.message === "string") message = parsed.message;
        if (typeof parsed.currentLastUpdatedAt === "string") {
          editingSessionVersionRef.current = parsed.currentLastUpdatedAt;
        }
        await queryClient.refetchQueries({ queryKey: ["/api/sessions"] });
      }
      toast({ title: message, variant: "destructive" });
    },
  });

  const sessionAutoSaveRef = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    if (!editingSession) return;
    if (!editName.trim()) return;
    if (editName === editingSession.name && (editLocation || "") === (editingSession.location || "")) return;
    clearTimeout(sessionAutoSaveRef.current);
    sessionAutoSaveRef.current = setTimeout(() => {
      updateSession.mutate({
        id: editingSession.id,
        name: editName,
        location: editLocation,
        expectedLastUpdatedAt: editingSessionVersionRef.current ?? editingSession.lastUpdatedAt,
      });
    }, 1000);
    return () => clearTimeout(sessionAutoSaveRef.current);
  }, [editName, editLocation, editingSession]);

  useEffect(() => {
    editingSessionVersionRef.current = editingSession?.lastUpdatedAt;
  }, [editingSession?.id]);

  const toggleStatus = useMutation({
    mutationFn: async ({
      id,
      status,
      expectedLastUpdatedAt,
    }: {
      id: number;
      status: string;
      expectedLastUpdatedAt?: string | Date | null;
    }) => {
      const body: any = { status, expectedLastUpdatedAt };
      if (status === "completed") body.completedAt = new Date().toISOString();
      else body.completedAt = null;
      const res = await apiRequest("PATCH", `/api/sessions/${id}`, body);
      return res.json();
    },
    onSuccess: async () => {
      await queryClient.refetchQueries({ queryKey: ["/api/sessions"] });
    },
    onError: async (error: unknown) => {
      let message = "Failed to update session status";
      const parsed = parseApiErrorPayload(error);
      if (parsed?.code === "SESSION_VERSION_CONFLICT") {
        if (typeof parsed.message === "string") message = parsed.message;
        await queryClient.refetchQueries({ queryKey: ["/api/sessions"] });
      }
      toast({ title: message, variant: "destructive" });
    },
  });

  const toggleLock = useMutation({
    mutationFn: async ({ id, locked }: { id: number; locked: boolean }) => {
      const res = await apiRequest("POST", `/api/sessions/${id}/lock`, { locked });
      return res.json();
    },
    onSuccess: async (_data, variables) => {
      await queryClient.refetchQueries({ queryKey: ["/api/sessions"] });
      await queryClient.refetchQueries({ queryKey: ["/api/shared-sessions"] });
      toast({ title: variables.locked ? "Session locked" : "Session unlocked" });
    },
    onError: () => toast({ title: "Failed to toggle lock", variant: "destructive" }),
  });

  const duplicateSession = useMutation({
    mutationFn: async ({ id, name }: { id: number; name?: string }) => {
      const res = await apiRequest("POST", `/api/sessions/${id}/duplicate`, { name });
      return res.json();
    },
    onSuccess: () => {
      invalidateAll();
      setDuplicatingSession(null);
      toast({ title: "Session duplicated" });
    },
    onError: () => toast({ title: "Failed to duplicate session", variant: "destructive" }),
  });

  const bulkUpdateStatus = useMutation({
    mutationFn: async ({ ids, status }: { ids: number[]; status: string }) => {
      const res = await apiRequest("POST", "/api/sessions/bulk/status", { ids, status });
      return res.json();
    },
    onSuccess: (data: any) => {
      invalidateAll();
      setSelectedSessions(new Set());
      toast({ title: `${data.updated.length} session(s) updated` });
    },
    onError: () => toast({ title: "Failed to update sessions", variant: "destructive" }),
  });

  const bulkMove = useMutation({
    mutationFn: async ({ ids, folderId }: { ids: number[]; folderId: number | null }) => {
      const res = await apiRequest("POST", "/api/sessions/bulk/move", { ids, folderId });
      return res.json();
    },
    onSuccess: (data: any) => {
      invalidateAll();
      setSelectedSessions(new Set());
      setBulkMoveOpen(false);
      toast({ title: `${data.moved.length} session(s) moved` });
    },
    onError: () => toast({ title: "Failed to move sessions", variant: "destructive" }),
  });

  const bulkDelete = useMutation({
    mutationFn: async (ids: number[]) => {
      const res = await apiRequest("POST", "/api/sessions/bulk/delete", { ids });
      return res.json();
    },
    onSuccess: (data: any) => {
      invalidateAll();
      setSelectedSessions(new Set());
      toast({ title: `${data.deleted.length} session(s) deleted` });
    },
    onError: () => toast({ title: "Failed to delete sessions", variant: "destructive" }),
  });

  const toggleSessionSelection = useCallback((id: number, event: React.MouseEvent) => {
    event.stopPropagation();
    setSelectedSessions((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, [setSelectedSessions]);

  return {
    createSession,
    createSessionFieldErrors: {
      name: getCreateSessionFieldError("name"),
      location: getCreateSessionFieldError("location"),
    },
    deleteSession,
    restoreSession,
    permanentDeleteSession,
    resetSession,
    updateSession,
    editingSessionVersionRef,
    toggleStatus,
    toggleLock,
    duplicateSession,
    bulkUpdateStatus,
    bulkMove,
    bulkDelete,
    toggleSessionSelection,
  };
}
