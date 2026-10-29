import { useCallback, useEffect, useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import type { Folder as FolderType } from "@shared/schema";
import { findFolderConflict, getNextAutoNumberedName } from "@/lib/folder-conflicts";
import type { ConflictResolution } from "@/components/folder-conflict-dialog";
import type { SessionWithStats } from "../types";

export type FolderConflict = {
  mode: "create" | "create-and-move";
  proposedName: string;
  autoNumberedName: string;
  existingFolderId: number;
  sessionId?: number;
};

type UseDashboardFolderActionsOptions = {
  userFolders?: FolderType[];
  invalidateAll: () => void;
  setOpenFolders: React.Dispatch<React.SetStateAction<Set<number>>>;
  newFolderName: string;
  setNewFolderDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setNewFolderName: React.Dispatch<React.SetStateAction<string>>;
  renamingFolder: FolderType | null;
  renameFolderName: string;
  setCreateFolderForSession: React.Dispatch<React.SetStateAction<SessionWithStats | null>>;
  setInlineFolderName: React.Dispatch<React.SetStateAction<string>>;
  setMoveSessionTarget: React.Dispatch<React.SetStateAction<SessionWithStats | null>>;
  folderConflict: FolderConflict | null;
  setFolderConflict: React.Dispatch<React.SetStateAction<FolderConflict | null>>;
};

export function useDashboardFolderActions({
  userFolders,
  invalidateAll,
  setOpenFolders,
  newFolderName,
  setNewFolderDialogOpen,
  setNewFolderName,
  renamingFolder,
  renameFolderName,
  setCreateFolderForSession,
  setInlineFolderName,
  setMoveSessionTarget,
  folderConflict,
  setFolderConflict,
}: UseDashboardFolderActionsOptions) {
  const { toast } = useToast();
  const createFolder = useMutation({
    mutationFn: async (nameOverride?: string) => {
      const res = await apiRequest("POST", "/api/folders", { name: nameOverride || newFolderName });
      return res.json() as Promise<FolderType>;
    },
    onSuccess: (newFolder) => {
      setOpenFolders((prev) => new Set([...prev, newFolder.id]));
      invalidateAll();
      setNewFolderDialogOpen(false);
      setNewFolderName("");
      toast({ title: "Folder created" });
    },
    onError: () => {
      toast({ title: "Failed to create folder", variant: "destructive" });
    },
  });

  const renameFolder = useMutation({
    mutationFn: async ({ id, name }: { id: number; name: string }) => {
      const res = await apiRequest("PATCH", `/api/folders/${id}`, { name });
      return res.json();
    },
    onSuccess: () => invalidateAll(),
    onError: () => toast({ title: "Failed to rename folder", variant: "destructive" }),
  });

  const moveFolder = useMutation({
    mutationFn: async ({ id, parentFolderId }: { id: number; parentFolderId: number | null }) => {
      const res = await apiRequest("PATCH", `/api/folders/${id}`, { parentFolderId });
      return res.json();
    },
    onSuccess: () => {
      invalidateAll();
      toast({ title: "Folder moved" });
    },
    onError: () => toast({ title: "Failed to move folder", variant: "destructive" }),
  });

  const folderAutoSaveRef = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    if (!renamingFolder) return;
    if (!renameFolderName.trim()) return;
    if (renameFolderName === renamingFolder.name) return;
    clearTimeout(folderAutoSaveRef.current);
    folderAutoSaveRef.current = setTimeout(() => {
      renameFolder.mutate({ id: renamingFolder.id, name: renameFolderName });
    }, 1000);
    return () => clearTimeout(folderAutoSaveRef.current);
  }, [renameFolderName, renamingFolder]);

  const deleteFolder = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/folders/${id}`);
    },
    onSuccess: () => {
      invalidateAll();
      queryClient.invalidateQueries({ queryKey: ["/api/folders/trash"] });
      toast({ title: "Folder moved to trash (sessions moved to main list)" });
    },
    onError: () => toast({ title: "Failed to delete folder", variant: "destructive" }),
  });

  const restoreFolder = useMutation({
    mutationFn: async (id: number) => {
      const res = await apiRequest("POST", `/api/folders/${id}/restore`);
      return res.json() as Promise<{ success: boolean; relinkedCount: number; relinkedSessionNames: string[] }>;
    },
    onSuccess: (data, folderId) => {
      invalidateAll();
      queryClient.invalidateQueries({ queryKey: ["/api/folders/trash"] });
      const count = data?.relinkedCount ?? 0;
      const names = data?.relinkedSessionNames ?? [];
      let description: React.ReactNode;
      if (count === 0) {
        description = "No sessions could be relinked (they may have been moved or deleted).";
      } else if (count <= 3) {
        description = `${names.join(", ")} ${count === 1 ? "was" : "were"} moved back into the folder.`;
      } else {
        description = (
          <span>
            {count} sessions were moved back into the folder.{" "}
            <button
              className="underline font-medium"
              onClick={() => {
                setOpenFolders((prev) => new Set([...prev, folderId]));
                const element = document.getElementById(`folder-section-${folderId}`);
                element?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
            >
              View folder
            </button>
          </span>
        );
      }
      toast({ title: "Folder restored", description });
    },
    onError: () => toast({ title: "Failed to restore folder", variant: "destructive" }),
  });

  const permanentDeleteFolder = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/folders/${id}/permanent`);
    },
    onSuccess: () => {
      invalidateAll();
      queryClient.invalidateQueries({ queryKey: ["/api/folders/trash"] });
      toast({ title: "Folder permanently deleted" });
    },
    onError: () => toast({ title: "Failed to permanently delete folder", variant: "destructive" }),
  });

  const moveSession = useMutation({
    mutationFn: async ({ id, folderId }: { id: number; folderId: number | null }) => {
      const res = await apiRequest("POST", `/api/sessions/${id}/move`, { folderId });
      return res.json();
    },
    onSuccess: (_data, variables) => {
      if (variables.folderId != null) {
        setOpenFolders((prev) => new Set([...prev, variables.folderId!]));
      }
      invalidateAll();
      setMoveSessionTarget(null);
      toast({ title: "Session moved" });
    },
    onError: () => toast({ title: "Failed to move session", variant: "destructive" }),
  });

  const createFolderAndMove = useMutation({
    mutationFn: async ({ sessionId, folderName }: { sessionId: number; folderName: string }) => {
      const folderResponse = await apiRequest("POST", "/api/folders", { name: folderName });
      const folder = await folderResponse.json() as FolderType;
      await apiRequest("POST", `/api/sessions/${sessionId}/move`, { folderId: folder.id });
      return folder;
    },
    onSuccess: (newFolder) => {
      setOpenFolders((prev) => new Set([...prev, newFolder.id]));
      invalidateAll();
      setCreateFolderForSession(null);
      setInlineFolderName("");
      toast({ title: "Folder created and session moved" });
    },
    onError: () => toast({ title: "Failed to create folder", variant: "destructive" }),
  });

  const handleFolderConflictResolution = useCallback((resolution: ConflictResolution) => {
    if (!folderConflict) return;
    const { mode, sessionId } = folderConflict;
    switch (resolution.type) {
      case "rename": {
        const name = resolution.newName;
        const conflict = findFolderConflict(name, null, userFolders || []);
        if (conflict) {
          setFolderConflict({
            ...folderConflict,
            proposedName: name,
            autoNumberedName: getNextAutoNumberedName(name, null, userFolders || []),
            existingFolderId: conflict.id,
          });
          return;
        }
        setFolderConflict(null);
        if (mode === "create") createFolder.mutate(name);
        else if (mode === "create-and-move" && sessionId) {
          createFolderAndMove.mutate({ sessionId, folderName: name });
        }
        break;
      }
      case "auto-number": {
        const name = resolution.newName;
        setFolderConflict(null);
        if (mode === "create") createFolder.mutate(name);
        else if (mode === "create-and-move" && sessionId) {
          createFolderAndMove.mutate({ sessionId, folderName: name });
        }
        break;
      }
      case "merge":
        setFolderConflict(null);
        if (mode === "create-and-move" && sessionId) {
          moveSession.mutate({ id: sessionId, folderId: resolution.existingFolderId });
          setCreateFolderForSession(null);
          setInlineFolderName("");
        } else {
          setNewFolderDialogOpen(false);
          setNewFolderName("");
          const targetFolder = (userFolders || []).find((folder) => folder.id === resolution.existingFolderId);
          if (targetFolder) {
            setOpenFolders((prev) => new Set([...prev, targetFolder.id]));
            toast({ title: `Folder "${targetFolder.name}" already exists` });
          }
        }
        break;
    }
  }, [
    folderConflict, userFolders, createFolder, createFolderAndMove, moveSession,
    setFolderConflict, setCreateFolderForSession, setInlineFolderName,
    setNewFolderDialogOpen, setNewFolderName, setOpenFolders, toast,
  ]);

  return {
    createFolder,
    renameFolder,
    moveFolder,
    deleteFolder,
    restoreFolder,
    permanentDeleteFolder,
    moveSession,
    createFolderAndMove,
    handleFolderConflictResolution,
  };
}
