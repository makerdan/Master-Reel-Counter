import { useState, useMemo, useEffect } from "react";
import {
  dashboardStateKey,
  lastSessionKey,
  readKey,
  readSessionKey,
  writeSessionKey,
  clearIdentityScopedBrowserState,
} from "@/lib/storageKeys";
const reelIconPath = "/favicon.png";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import {
  Cable, Plus, LogOut, MapPin, Clock, Trash2, ChevronRight, Settings, BarChart3,
  Pencil, Hash, Ruler, CheckCircle2, RotateCcw, Camera, Layers, Users,
  FolderPlus, Folder, MoreVertical, Copy, FolderInput,
  Search, X, ArrowUpDown, ArrowUp, ArrowDown, AlertTriangle,
  Lock, Unlock, History, Download, FileText, FileSpreadsheet, Loader2, RotateCw,
  SlidersHorizontal, Lightbulb,
} from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { ThemeToggle } from "@/components/theme-toggle";
import HelpMenu from "@/components/HelpMenu";
import { useAuth } from "@/hooks/use-auth";
import { queryClient } from "@/lib/queryClient";
import { useTimezone } from "@/hooks/use-timezone";
import { formatTimestamp } from "@/lib/timezone";
import type { Folder as FolderType } from "@shared/schema";
import { toDisplayUnit, unitLabel } from "@/lib/unit-conversion";
import type { UnitType } from "@/lib/unit-conversion";
import { findFolderConflict, getNextAutoNumberedName } from "@/lib/folder-conflicts";
import { FolderConflictDialog } from "@/components/folder-conflict-dialog";
import { LogoutGuardDialog } from "@/components/LogoutGuardDialog";
import { useNetworkStatus } from "@/hooks/use-network-status";
import { useDashboardSessions } from "./dashboard/hooks/useDashboardSessions";
import { useDashboardSearch } from "./dashboard/hooks/useDashboardSearch";
import { useDashboardExports } from "./dashboard/hooks/useDashboardExports";
import { useDashboardFolderActions, type FolderConflict } from "./dashboard/hooks/useDashboardFolderActions";
import { useDashboardSessionActions } from "./dashboard/hooks/useDashboardSessionActions";
import { DashboardPdfQualityDialog } from "./dashboard/components/DashboardPdfQualityDialog";
import { DashboardFolderTree } from "./dashboard/components/DashboardFolderTree";
import type { SessionWithStats, SharedSessionWithStats, SortField } from "./dashboard/types";

export default function Dashboard() {
  const { user, identityId, identityAliases, logout } = useAuth();
  const storageUserId = identityId ?? user?.id;
  const { pendingCount } = useNetworkStatus(identityId, identityAliases);
  const [logoutDialogOpen, setLogoutDialogOpen] = useState(false);
  const [, setLocation] = useLocation();
  const tz = useTimezone();
  const { data: dashSettings } = useQuery<{ defaultUnit: string }>({
    queryKey: ["/api/settings"],
    select: (data: any) => ({ defaultUnit: data?.defaultUnit ?? "feet" }),
  });
  const currentUnit: UnitType = (dashSettings?.defaultUnit as UnitType) || "feet";
  const uLabel = unitLabel(currentUnit);
  const [newDialogOpen, setNewDialogOpen] = useState(false);
  const [sessionName, setSessionName] = useState("");
  const [sessionLocation, setSessionLocation] = useState("");
  const [editingSession, setEditingSession] = useState<SessionWithStats | null>(null);
  const [editName, setEditName] = useState("");
  const [editLocation, setEditLocation] = useState("");
  const [duplicatingSession, setDuplicatingSession] = useState<SessionWithStats | null>(null);
  const [duplicateName, setDuplicateName] = useState("");
  const [newFolderDialogOpen, setNewFolderDialogOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [renamingFolder, setRenamingFolder] = useState<FolderType | null>(null);
  const [renameFolderName, setRenameFolderName] = useState("");
  const [openFolders, setOpenFolders] = useState<Set<number>>(() => {
    try {
      const stored = storageUserId ? readSessionKey(dashboardStateKey("openFolders", storageUserId)) : null;
      return stored ? new Set<number>(JSON.parse(stored)) : new Set();
    } catch { return new Set(); }
  });

  const [inlineRenameId, setInlineRenameId] = useState<number | null>(null);
  const [inlineRenameValue, setInlineRenameValue] = useState("");
  useEffect(() => { if (storageUserId) writeSessionKey(dashboardStateKey("openFolders", storageUserId), JSON.stringify([...openFolders])); }, [openFolders, storageUserId]);

  const [_moveSessionTarget, setMoveSessionTarget] = useState<SessionWithStats | null>(null);
  const [createFolderForSession, setCreateFolderForSession] = useState<SessionWithStats | null>(null);
  const [inlineFolderName, setInlineFolderName] = useState("");
  const [selectedSessions, setSelectedSessions] = useState<Set<number>>(new Set());
  const [bulkMoveOpen, setBulkMoveOpen] = useState(false);
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<{ id: number; name: string; sessionCount: number } | null>(null);
  const [permanentDeleteFolderTarget, setPermanentDeleteFolderTarget] = useState<{ id: number; name: string } | null>(null);
  const [deleteSessionTarget, setDeleteSessionTarget] = useState<{ id: number; name: string } | null>(null);
  const [permanentDeleteTarget, setPermanentDeleteTarget] = useState<{ id: number; name: string } | null>(null);
  const [resetSessionTarget, setResetSessionTarget] = useState<{ id: number; name: string } | null>(null);
  const [showTrash, setShowTrash] = useState(false);

  const [folderConflict, setFolderConflict] = useState<FolderConflict | null>(null);

  const { data: userSettings } = useQuery<{
    thumbnailSize: string;
    defaultExportFormat: string;
    companyName: string | null;
    exportFooterText: string | null;
    encodingEnabled: boolean;
  }>({
    queryKey: ["/api/settings"],
    enabled: !!user,
  });
  const dashboardExports = useDashboardExports(userSettings);
  const {
    pdfQualityOpen, pdfQualityChoice, setPdfQualityChoice,
    pdfDialogWaiting, pdfProgress, handleExportExcel, handleExportPdf,
    confirmPdfQualityExport, cancelPdfQualityDialog,
  } = dashboardExports;

  const thumbSize = userSettings?.thumbnailSize || "medium";
  const thumbClasses: Record<string, string> = {
    none: "hidden",
    small: "w-8 h-8",
    medium: "w-12 h-12",
    large: "w-16 h-16",
  };
  const thumbIconClasses: Record<string, string> = {
    small: "h-3.5 w-3.5",
    medium: "h-5 w-5",
    large: "h-6 w-6",
  };

  const sessionData = useDashboardSessions(!!user, showTrash);
  const {
    PAGE_SIZE, sessions, setSessionsOffset, sessionsTotal,
    hasMoreSessions, isLoading, isFetchingSessions, sessionsError,
    sharedSessions, userFolders, trashedFolders, invalidateAll,
  } = sessionData;

  const search = useDashboardSearch({
    userEnabled: !!user,
    storageUserId,
    sessions,
    sharedSessions,
    hasMoreSessions,
    isFetchingSessions,
    showTrash,
    pageSize: PAGE_SIZE,
    setSessionsOffset,
  });
  const {
    searchQuery, setSearchQuery, searchInside, setSearchInside,
    showRecentSearches, setShowRecentSearches, showFilterBar, setShowFilterBar,
    filterStatus, setFilterStatus, filterCollaborator, setFilterCollaborator,
    filterWireType, setFilterWireType, filterMinFootage, setFilterMinFootage,
    filterDateMonth, setFilterDateMonth, filterDateYear, setFilterDateYear,
    sortField, setSortField, sortDirection, setSortDirection,
    searchInputRef, recentDropdownRef, recentSearches, addRecentSearch,
    removeRecentSearch, clearRecentSearches, searchResults, isSearchLoading,
    isSearchFetching, searchError, retrySearch, isSearching, matchReasons,
    entrySnippets, hasUnloadedSearchMatches, filteredSessions,
    filteredSharedSessions, sortSessions, hasActiveFilters,
  } = search;

  const folderedSessions = useMemo(() => {
    const map = new Map<number | null, SessionWithStats[]>();
    map.set(null, []);
    for (const folder of (userFolders || [])) {
      map.set(folder.id, []);
    }
    for (const session of filteredSessions) {
      const key = session.folderId ?? null;
      if (!map.has(key)) map.set(null, [...(map.get(null) || []), session]);
      else map.get(key)!.push(session);
    }
    for (const [key, list] of map.entries()) {
      map.set(key, sortSessions(list));
    }
    return map;
  }, [filteredSessions, userFolders, sortSessions]);

  const folderActions = useDashboardFolderActions({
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
  });
  const {
    createFolder, renameFolder, moveFolder, deleteFolder, restoreFolder,
    permanentDeleteFolder, moveSession, createFolderAndMove,
    handleFolderConflictResolution,
  } = folderActions;
  const sessionActions = useDashboardSessionActions({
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
  });
  const {
    createSession, deleteSession, restoreSession, permanentDeleteSession,
    resetSession, updateSession, editingSessionVersionRef, toggleStatus,
    toggleLock, duplicateSession, bulkUpdateStatus, bulkMove, bulkDelete,
    toggleSessionSelection,
  } = sessionActions;

  const openEditDialog = (session: SessionWithStats, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setEditingSession(session);
    setEditName(session.name);
    setEditLocation(session.location || "");
  };

  const openDuplicateDialog = (session: SessionWithStats, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setDuplicatingSession(session);
    setDuplicateName(`${session.name} (Copy)`);
  };

  const toggleFolderCollapse = (folderId: number) => {
    setOpenFolders(prev => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  };

  const formatDate = (date: string | Date | null) => {
    if (!date) return "";
    return formatTimestamp(date, tz);
  };

  const formatElapsedMinutes = (first: string | null, last: string | null) => {
    if (!first || !last) return null;
    const diff = new Date(last).getTime() - new Date(first).getTime();
    if (diff <= 0) return null;
    if (diff < 60000) return `${Math.floor(diff / 1000)}s`;
    const totalMinutes = Math.round(diff / 60000);
    if (totalMinutes < 60) return `${totalMinutes}m`;
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  };

  const reasonLabels: Record<string, string> = {
    name: "Matched Name",
    location: "Matched Location",
    status: "Matched Status",
    date: "Matched Date",
    footage: `Matched Footage (${uLabel})`,
    reels: "Matched Reels",
    collaborator: "Matched Collaborator",
    entries: "Matched Entry Content",
  };

  const renderSessionCard = (session: SessionWithStats, isShared = false) => {
    const prefix = isShared ? "shared-" : "";
    const sessionReasons = isSearching ? (matchReasons[session.id] || []) : [];
    const sessionSnippets = isSearching ? (entrySnippets[session.id] || []) : [];
    const isSelected = selectedSessions.has(session.id);
    return (
      <Card
        key={session.id}
        className={`hover-elevate cursor-pointer ${isSelected ? "border border-primary ring-2 ring-primary/30" : "border-0"}`}
        data-testid={`card-${prefix}session-${session.id}`}
        onClick={() => { if (inlineRenameId !== session.id) setLocation(`/session/${session.id}`); }}
      >
        <CardContent className="p-4">
          <div className="flex items-start justify-between gap-2">
            {!isShared && (
              <div className="-ml-1 mt-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                <Checkbox
                  checked={isSelected}
                  onCheckedChange={() => toggleSessionSelection(session.id, { stopPropagation: () => {} } as React.MouseEvent)}
                  data-testid={`checkbox-select-session-${session.id}`}
                />
              </div>
            )}
            <div className={`shrink-0 ${thumbSize === "none" ? "hidden" : ""}`} data-testid={`img-session-thumbnail-${session.id}`}>
              {session.thumbnailKey ? (
                <img
                  src={session.thumbnailKey}
                  alt=""
                  className={`${thumbClasses[thumbSize] || thumbClasses.medium} rounded-md object-cover`}
                />
              ) : (
                <div className={`${thumbClasses[thumbSize] || thumbClasses.medium} rounded-md bg-muted flex items-center justify-center`}>
                  <Camera className={thumbIconClasses[thumbSize] || thumbIconClasses.medium + " text-muted-foreground"} />
                </div>
              )}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                {!isShared && inlineRenameId === session.id ? (
                  <input
                    autoFocus
                    value={inlineRenameValue}
                    onClick={e => e.stopPropagation()}
                    onChange={e => setInlineRenameValue(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === "Enter") {
                        const trimmed = inlineRenameValue.trim();
                        if (trimmed && trimmed !== session.name) {
                          updateSession.mutate({ id: session.id, name: trimmed, location: session.location || "", expectedLastUpdatedAt: session.lastUpdatedAt });
                        }
                        setInlineRenameId(null);
                      }
                      if (e.key === "Escape") { e.stopPropagation(); setInlineRenameId(null); }
                    }}
                    onBlur={() => {
                      const trimmed = inlineRenameValue.trim();
                      if (trimmed && trimmed !== session.name) {
                        updateSession.mutate({ id: session.id, name: trimmed, location: session.location || "", expectedLastUpdatedAt: session.lastUpdatedAt });
                      }
                      setInlineRenameId(null);
                    }}
                    className="font-semibold text-sm bg-transparent border-b border-primary outline-none min-w-0 flex-1 font-[inherit]"
                    data-testid={`input-inline-rename-${session.id}`}
                  />
                ) : (
                  <div
                    className={`inline-flex items-center gap-1 min-w-0 max-w-full${!isShared ? " group/rename cursor-text" : ""}`}
                    onClick={!isShared ? (e) => { e.stopPropagation(); setInlineRenameId(session.id); setInlineRenameValue(session.name); } : undefined}
                    title={!isShared ? "Click to rename" : undefined}
                    data-testid={`btn-rename-hint-${session.id}`}
                  >
                    <h3
                      className={`font-semibold text-sm truncate${!isShared ? " group-hover/rename:text-primary transition-colors" : ""}`}
                      data-testid={`text-${prefix}session-name-${session.id}`}
                    >
                      {session.name}
                    </h3>
                    {!isShared && (
                      <Pencil
                        className="h-3 w-3 shrink-0 text-muted-foreground opacity-100 sm:opacity-0 sm:group-hover/rename:opacity-100 transition-opacity"
                        data-testid={`icon-rename-hint-${session.id}`}
                      />
                    )}
                  </div>
                )}
                <Badge
                  variant={session.status === "active" ? "default" : "secondary"}
                  className="no-default-hover-elevate no-default-active-elevate"
                  data-testid={`badge-${prefix}session-status-${session.id}`}
                >
                  {session.status}
                </Badge>
                {session.isLocked && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Lock className="h-3.5 w-3.5 text-amber-500" data-testid={`icon-locked-${session.id}`} />
                    </TooltipTrigger>
                    <TooltipContent>Session is locked</TooltipContent>
                  </Tooltip>
                )}
                {isShared && (session as SharedSessionWithStats).role && (
                  <Badge
                    variant="outline"
                    className="no-default-hover-elevate no-default-active-elevate"
                    data-testid={`badge-shared-session-role-${session.id}`}
                  >
                    {(session as SharedSessionWithStats).role}
                  </Badge>
                )}
                {sessionReasons.length > 0 && (
                  <span className="flex items-center gap-1 flex-wrap" data-testid={`match-reasons-${session.id}`}>
                    <span className="text-xs text-primary/70 font-medium">Matched:</span>
                    {sessionReasons.map(reason => (
                      <Badge
                        key={reason}
                        variant="outline"
                        className="no-default-hover-elevate no-default-active-elevate border-primary/40 text-primary bg-primary/5 text-xs"
                        data-testid={`badge-match-reason-${reason}-${session.id}`}
                      >
                        {reasonLabels[reason] || reason}
                      </Badge>
                    ))}
                  </span>
                )}
              </div>
              {(() => {
                const wt = session.wireTypes;
                if (!wt || wt.length === 0 || session.entryCount === 0) return null;
                const shown = wt.slice(0, 2).join(" · ");
                return (
                  <p className="text-xs text-muted-foreground mt-0.5 truncate mono" data-testid={`text-wire-summary-${session.id}`}>
                    {shown} — {wt.length} wire type{wt.length !== 1 ? "s" : ""}, {session.entryCount} reel{session.entryCount !== 1 ? "s" : ""}
                  </p>
                );
              })()}
              <div className="flex items-start gap-3 mt-2 text-xs text-muted-foreground flex-wrap">
                {isShared && (session as SharedSessionWithStats).ownerUsername && (
                  <span className="flex items-center gap-1" data-testid={`text-shared-session-owner-${session.id}`}>
                    <Users className="h-3 w-3 shrink-0" />
                    {(session as SharedSessionWithStats).ownerUsername}
                  </span>
                )}
                {session.location && (
                  <span className="flex items-center gap-1">
                    <MapPin className="h-3 w-3 shrink-0" />
                    {session.location}
                  </span>
                )}
                <span className="flex items-center gap-1" data-testid={`text-${prefix}session-time-${session.id}`}>
                  <Clock className="h-3 w-3 shrink-0" />
                  {session.firstPhotoAt
                    ? `${formatDate(session.firstPhotoAt)}${session.lastPhotoAt && session.lastPhotoAt !== session.firstPhotoAt ? ` - ${formatDate(session.lastPhotoAt)}` : ""}`
                    : "No photos yet"}
                  {(() => {
                    const elapsed = formatElapsedMinutes(session.firstPhotoAt, session.lastPhotoAt);
                    return elapsed ? <span className="ml-1 mono" data-testid={`badge-${prefix}session-elapsed-${session.id}`}>({elapsed})</span> : null;
                  })()}
                </span>
                <span className="flex items-center gap-1 mono" data-testid={`text-${prefix}session-photos-${session.id}`}>
                  <Camera className="h-3 w-3 shrink-0" />
                  {session.photoCount} photos
                </span>
                {session.sectionCount > 0 && (
                  <span className="flex items-center gap-1 mono" data-testid={`text-${prefix}session-sections-${session.id}`}>
                    <Layers className="h-3 w-3 shrink-0" />
                    {session.sectionCount} sections
                  </span>
                )}
                <span className="flex items-center gap-1 mono" data-testid={`text-${prefix}session-entries-${session.id}`}>
                  <Hash className="h-3 w-3 shrink-0" />
                  {session.entryCount} reels
                </span>
                {session.totalFootage > 0 && (
                  <span className="flex items-center gap-1 mono" data-testid={`text-${prefix}session-footage-${session.id}`}>
                    <Ruler className="h-3 w-3 shrink-0" />
                    {toDisplayUnit(session.totalFootage, currentUnit).toLocaleString()} {uLabel}
                  </span>
                )}
              </div>
              {(session as any).collaboratorUsernames?.length > 0 && (
                <div className="flex items-center gap-1 mt-2" data-testid={`avatars-session-${session.id}`}>
                  {(session as any).collaboratorUsernames.slice(0, 3).map((name: string, i: number) => (
                    <div
                      key={i}
                      className="w-6 h-6 rounded-full bg-primary/20 text-primary flex items-center justify-center text-[10px] font-bold uppercase border border-background"
                      title={name}
                      data-testid={`avatar-collaborator-${session.id}-${i}`}
                    >
                      {name.charAt(0)}
                    </div>
                  ))}
                  {(session as any).collaboratorUsernames.length > 3 && (
                    <span className="text-[10px] text-muted-foreground ml-0.5">
                      +{(session as any).collaboratorUsernames.length - 3}
                    </span>
                  )}
                </div>
              )}
              {sessionSnippets.length > 0 && (
                <div className="mt-2 space-y-0.5" data-testid={`entry-snippets-${session.id}`}>
                  {sessionSnippets.slice(0, 2).map((snippet, i) => (
                    <p key={i} className="text-xs text-muted-foreground italic" data-testid={`snippet-${session.id}-${i}`}>
                      <span className="font-medium not-italic text-muted-foreground/80">{snippet.field}:</span> "{snippet.preview}"
                    </p>
                  ))}
                </div>
              )}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {!isShared && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={(e) => e.stopPropagation()}
                      data-testid={`button-session-menu-${session.id}`}
                      title="Session menu"
                    >
                      <MoreVertical className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" collisionPadding={8} onClick={(e) => e.stopPropagation()}>
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleStatus.mutate({
                          id: session.id,
                          status: session.status === "active" ? "completed" : "active",
                          expectedLastUpdatedAt: session.lastUpdatedAt,
                        });
                      }}
                      data-testid={`menu-toggle-status-${session.id}`}
                    >
                      {session.status === "active" ? (
                        <><CheckCircle2 className="h-4 w-4 mr-2" /> Mark Complete</>
                      ) : (
                        <><RotateCcw className="h-4 w-4 mr-2" /> Reopen</>
                      )}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={(e) => openEditDialog(session, e)}
                      data-testid={`menu-rename-session-${session.id}`}
                    >
                      <Pencil className="h-4 w-4 mr-2" /> Rename Session
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        openDuplicateDialog(session, e);
                      }}
                      data-testid={`menu-duplicate-session-${session.id}`}
                    >
                      <Copy className="h-4 w-4 mr-2" /> Duplicate
                    </DropdownMenuItem>
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger data-testid={`menu-move-session-${session.id}`}>
                        <FolderInput className="h-4 w-4 mr-2" /> Move to Folder
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent collisionPadding={8}>
                        {session.folderId && (
                          <DropdownMenuItem
                            onClick={(e) => {
                              e.stopPropagation();
                              moveSession.mutate({ id: session.id, folderId: null });
                            }}
                            data-testid={`menu-move-unfiled-${session.id}`}
                          >
                            <X className="h-4 w-4 mr-2" /> Remove from folder
                          </DropdownMenuItem>
                        )}
                        {(userFolders || []).filter(f => f.id !== session.folderId).map(folder => (
                          <DropdownMenuItem
                            key={folder.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              moveSession.mutate({ id: session.id, folderId: folder.id });
                            }}
                            data-testid={`menu-move-to-folder-${folder.id}-${session.id}`}
                          >
                            <Folder className="h-4 w-4 mr-2" /> {folder.name}
                          </DropdownMenuItem>
                        ))}
                        {(userFolders || []).filter(f => f.id !== session.folderId).length > 0 && <DropdownMenuSeparator />}
                        <DropdownMenuItem
                          onClick={(e) => {
                            e.stopPropagation();
                            setCreateFolderForSession(session);
                            setInlineFolderName("");
                          }}
                          data-testid={`menu-create-folder-${session.id}`}
                        >
                          <FolderPlus className="h-4 w-4 mr-2" /> Create New Folder
                        </DropdownMenuItem>
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleLock.mutate({ id: session.id, locked: !session.isLocked });
                      }}
                      data-testid={`menu-lock-session-${session.id}`}
                    >
                      {session.isLocked ? (
                        <><Unlock className="h-4 w-4 mr-2" /> Unlock Session</>
                      ) : (
                        <><Lock className="h-4 w-4 mr-2" /> Lock Session</>
                      )}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        setLocation(`/session/${session.id}?activity=1`);
                      }}
                      data-testid={`menu-activity-log-${session.id}`}
                    >
                      <History className="h-4 w-4 mr-2" /> Activity Log
                    </DropdownMenuItem>
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger data-testid={`menu-export-session-${session.id}`}>
                        <Download className="h-4 w-4 mr-2" /> Export
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent collisionPadding={8}>
                        {(userSettings?.defaultExportFormat === "excel") ? (
                          <>
                            <DropdownMenuItem
                              onClick={(e) => {
                                e.stopPropagation();
                                handleExportExcel(session);
                              }}
                              data-testid={`menu-export-excel-${session.id}`}
                            >
                              <FileSpreadsheet className="h-4 w-4 mr-2" /> Excel
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={(e) => {
                                e.stopPropagation();
                                handleExportPdf(session);
                              }}
                              data-testid={`menu-export-pdf-${session.id}`}
                            >
                              <FileText className="h-4 w-4 mr-2" /> PDF
                            </DropdownMenuItem>
                          </>
                        ) : (
                          <>
                            <DropdownMenuItem
                              onClick={(e) => {
                                e.stopPropagation();
                                handleExportPdf(session);
                              }}
                              data-testid={`menu-export-pdf-${session.id}`}
                            >
                              <FileText className="h-4 w-4 mr-2" /> PDF
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={(e) => {
                                e.stopPropagation();
                                handleExportExcel(session);
                              }}
                              data-testid={`menu-export-excel-${session.id}`}
                            >
                              <FileSpreadsheet className="h-4 w-4 mr-2" /> Excel
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-destructive"
                      onClick={(e) => {
                        e.stopPropagation();
                        setResetSessionTarget({ id: session.id, name: session.name });
                      }}
                      data-testid={`menu-reset-session-${session.id}`}
                    >
                      <RotateCw className="h-4 w-4 mr-2" /> Reset to Photos Only
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="text-destructive"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteSessionTarget({ id: session.id, name: session.name });
                      }}
                      data-testid={`menu-delete-session-${session.id}`}
                    >
                      <Trash2 className="h-4 w-4 mr-2" /> Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            </div>
          </div>
        </CardContent>
      </Card>
    );
  };

  const unfiledSessions = folderedSessions.get(null) || [];

  return (
    <div className="min-h-screen bg-background dashboard-theme">
      <header className="sticky top-0 z-50 border-b bg-background/95 backdrop-blur">
        <div className="relative flex items-center gap-2 px-4 py-3 max-w-5xl mx-auto">
          <button
            className="flex items-center gap-2 shrink-0 min-w-0 hover:opacity-80 transition-opacity"
            onClick={() => { setLocation("/"); window.scrollTo({ top: 0, behavior: "smooth" }); }}
            data-testid="button-home-nav"
            title="Go to Sessions Dashboard"
          >
            <img src={reelIconPath} className="h-5 w-5 rounded-md shrink-0" alt="" />
            <span className="font-semibold text-sm truncate max-w-[80px] sm:max-w-none" data-testid="text-user-name">
              {user?.firstName || "User"}
            </span>
          </button>
          <div className="absolute inset-0 hidden sm:flex items-center justify-center pointer-events-none">
            <span className="text-sm font-semibold tracking-wide text-black dark:text-white underline truncate" data-testid="text-app-title">
              Master Reel Counter
            </span>
          </div>
          <div className="flex-1" />
          <div className="flex items-center gap-1 shrink-0">
            <ThemeToggle />
            <HelpMenu mode="dashboard" />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => setLocation("/stats")}
                  data-testid="button-stats"
                >
                  <BarChart3 className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Stats</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => setLocation("/settings")}
                  data-testid="button-settings"
                >
                  <Settings className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Settings</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => {
                    if (pendingCount > 0) {
                      setLogoutDialogOpen(true);
                    } else {
                      clearIdentityScopedBrowserState();
                      void logout();
                    }
                  }}
                  data-testid="button-logout"
                >
                  <LogOut className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Sign out</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-6 pb-[50vh]">
        <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
          <h1 className="text-2xl font-bold" data-testid="text-dashboard-title">
            Sessions Dashboard
          </h1>
          <div className="flex items-center gap-2">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant={showTrash ? "default" : "outline"}
                  size="sm"
                  className={showTrash ? "" : "border border-black"}
                  onClick={() => setShowTrash(v => !v)}
                  data-testid="button-toggle-trash"
                >
                  <Trash2 className="h-4 w-4 sm:mr-1" />
                  <span className="hidden sm:inline">Trash</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>{showTrash ? "Back to sessions" : "View trash"}</TooltipContent>
            </Tooltip>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="border border-black" data-testid="button-sort-sessions" title="Sort sessions">
                  <ArrowUpDown className="h-4 w-4 sm:mr-1" />
                  <span className="hidden sm:inline">{sortField === "date" ? "Date" : sortField === "name" ? "Name" : sortField === "entries" ? "Reels" : "Footage"}</span>
                  {sortDirection === "desc" ? <ArrowDown className="h-3 w-3 sm:ml-1" /> : <ArrowUp className="h-3 w-3 sm:ml-1" />}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {([
                  { field: "date" as SortField, label: "Date" },
                  { field: "name" as SortField, label: "Name" },
                  { field: "entries" as SortField, label: "Reels" },
                  { field: "footage" as SortField, label: "Footage" },
                ]).map(({ field, label }) => (
                  <DropdownMenuItem
                    key={field}
                    onClick={() => {
                      if (sortField === field) {
                        setSortDirection(d => d === "desc" ? "asc" : "desc");
                      } else {
                        setSortField(field);
                        setSortDirection(field === "name" ? "asc" : "desc");
                      }
                    }}
                    data-testid={`menu-sort-${field}`}
                  >
                    <span className="flex-1">{label}</span>
                    {sortField === field && (
                      sortDirection === "desc" ? <ArrowDown className="h-3 w-3 ml-2" /> : <ArrowUp className="h-3 w-3 ml-2" />
                    )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <Dialog open={newFolderDialogOpen} onOpenChange={setNewFolderDialogOpen}>
              <DialogTrigger asChild>
                <Button variant="outline" size="sm" className="border border-black" data-testid="button-new-folder" title="Create a new folder">
                  <FolderPlus className="h-4 w-4" />
                  <span className="hidden sm:inline">New Folder</span>
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>New Folder</DialogTitle>
                </DialogHeader>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!newFolderName.trim()) return;
                    const conflict = findFolderConflict(newFolderName.trim(), null, userFolders || []);
                    if (conflict) {
                      setFolderConflict({
                        mode: "create",
                        proposedName: newFolderName.trim(),
                        autoNumberedName: getNextAutoNumberedName(newFolderName.trim(), null, userFolders || []),
                        existingFolderId: conflict.id,
                      });
                      return;
                    }
                    createFolder.mutate(undefined);
                  }}
                  className="space-y-4"
                >
                  <div className="space-y-2">
                    <Label htmlFor="folder-name">Folder Name</Label>
                    <Input
                      id="folder-name"
                      value={newFolderName}
                      onChange={(e) => setNewFolderName(e.target.value)}
                      placeholder="e.g., Building A Counts"
                      data-testid="input-folder-name"
                    />
                  </div>
                  <Button
                    type="submit"
                    className="w-full"
                    disabled={!newFolderName.trim() || createFolder.isPending}
                    data-testid="button-create-folder"
                  >
                    {createFolder.isPending ? "Creating..." : "Create Folder"}
                  </Button>
                </form>
              </DialogContent>
            </Dialog>
            <Dialog open={newDialogOpen} onOpenChange={setNewDialogOpen}>
              <DialogTrigger asChild>
                <Button data-testid="button-new-session" title="Create a new counting session" size="sm">
                  <Plus className="h-4 w-4" />
                  <span className="hidden sm:inline">New Session</span>
                  <span className="sm:hidden">New</span>
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>New Counting Session</DialogTitle>
                </DialogHeader>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (sessionName.trim()) createSession.mutate();
                  }}
                  className="space-y-4"
                >
                  <div className="space-y-2">
                    <Label htmlFor="session-name">Session Name</Label>
                    <Input
                      id="session-name"
                      value={sessionName}
                      onChange={(e) => setSessionName(e.target.value)}
                      placeholder="e.g., Warehouse A - Bay 3"
                      data-testid="input-session-name"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="session-location">Location (optional)</Label>
                    <Input
                      id="session-location"
                      value={sessionLocation}
                      onChange={(e) => setSessionLocation(e.target.value)}
                      placeholder="e.g., Building 2, Dock 5"
                      data-testid="input-session-location"
                    />
                  </div>
                  <Button
                    type="submit"
                    className="w-full"
                    disabled={!sessionName.trim() || createSession.isPending}
                    data-testid="button-create-session"
                  >
                    {createSession.isPending ? "Creating..." : "Create Session"}
                  </Button>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        </div>

        <div className="mb-4 space-y-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onFocus={() => { if (!searchQuery && recentSearches.length > 0) setShowRecentSearches(true); }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && searchQuery.trim()) {
                  addRecentSearch(searchQuery);
                  setShowRecentSearches(false);
                  (e.target as HTMLInputElement).blur();
                }
              }}
              placeholder="Search sessions..."
              className="pl-9 pr-20"
              data-testid="input-search-sessions"
            />
            <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="icon"
                    variant={showFilterBar ? "default" : "ghost"}
                    className="h-7 w-7"
                    onClick={() => setShowFilterBar(v => !v)}
                    data-testid="button-toggle-filter-bar"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Filters{hasActiveFilters ? " (active)" : ""}</TooltipContent>
              </Tooltip>
              {searchQuery && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      onClick={() => { setSearchQuery(""); setShowRecentSearches(false); }}
                      data-testid="button-clear-search"
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Clear search</TooltipContent>
                </Tooltip>
              )}
            </div>
            {showRecentSearches && recentSearches.length > 0 && !searchQuery && (
              <div
                ref={recentDropdownRef}
                className="absolute top-full left-0 right-0 z-50 mt-1 rounded-md border bg-popover shadow-md"
                data-testid="dropdown-recent-searches"
              >
                <div className="flex items-center justify-between px-3 py-2 border-b">
                  <span className="text-xs font-medium text-muted-foreground">Recent searches</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-auto p-0 text-xs text-muted-foreground hover:text-foreground"
                    onClick={clearRecentSearches}
                    data-testid="button-clear-recent-searches"
                  >
                    Clear all
                  </Button>
                </div>
                {recentSearches.map((term) => (
                  <div
                    key={term}
                    className="flex items-center justify-between"
                    data-testid={`item-recent-search-${term}`}
                  >
                    <Button
                      variant="ghost"
                      className="flex-1 justify-start gap-2 h-auto py-2 px-3 rounded-none text-sm font-normal"
                      onClick={() => {
                        setSearchQuery(term);
                        setShowRecentSearches(false);
                        addRecentSearch(term);
                      }}
                      data-testid={`button-select-recent-${term}`}
                    >
                      <Clock className="h-3 w-3 text-muted-foreground shrink-0" />
                      <span className="truncate">{term}</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 shrink-0 mr-1"
                      onClick={(e) => { e.stopPropagation(); removeRecentSearch(term); }}
                      data-testid={`button-remove-recent-${term}`}
                      title="Remove"
                    >
                      <X className="h-3 w-3" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap" data-testid="toggle-search-inside">
              <div className="flex items-center gap-2">
                <Switch
                  id="search-inside"
                  checked={searchInside}
                  onCheckedChange={setSearchInside}
                  data-testid="switch-search-inside"
                />
                <label htmlFor="search-inside" className="text-sm font-medium cursor-pointer select-none">
                  Search inside sessions
                </label>
              </div>
              {searchInside && searchResults?.encryptionActive && searchQuery.trim() && (
                <span
                  role="status"
                  aria-live="polite"
                  className="text-xs font-medium px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 flex items-center gap-1"
                  data-testid="text-dashboard-search-encryption-notice"
                >
                  Encryption on — entry search limited to location fields
                </span>
              )}
            </div>
            {(hasActiveFilters) && (
              <div className="flex items-center gap-1 flex-wrap">
                {filterStatus && (
                  <Badge
                    variant="secondary"
                    className="gap-1 pr-1 cursor-pointer"
                    data-testid="chip-filter-status"
                    onClick={() => setFilterStatus("")}
                  >
                    Status: {filterStatus}
                    <X className="h-3 w-3" />
                  </Badge>
                )}
                {filterCollaborator && (
                  <Badge
                    variant="secondary"
                    className="gap-1 pr-1 cursor-pointer"
                    data-testid="chip-filter-collaborator"
                    onClick={() => setFilterCollaborator("")}
                  >
                    Collaborator: {filterCollaborator}
                    <X className="h-3 w-3" />
                  </Badge>
                )}
                {filterWireType && (
                  <Badge
                    variant="secondary"
                    className="gap-1 pr-1 cursor-pointer"
                    data-testid="chip-filter-wiretype"
                    onClick={() => setFilterWireType("")}
                  >
                    Wire: {filterWireType}
                    <X className="h-3 w-3" />
                  </Badge>
                )}
                {(userSettings?.encodingEnabled || searchResults?.wireTypeFilterDisabled) && (
                  <span
                    role="status"
                    aria-live="polite"
                    className="text-xs font-medium px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 flex items-center gap-1"
                    data-testid="text-wiretype-encryption-notice"
                  >
                    Encryption on — wire type filter unavailable
                  </span>
                )}
                {filterMinFootage && (
                  <Badge
                    variant="secondary"
                    className="gap-1 pr-1 cursor-pointer"
                    data-testid="chip-filter-footage"
                    onClick={() => setFilterMinFootage("")}
                  >
                    Min {filterMinFootage} {uLabel}
                    <X className="h-3 w-3" />
                  </Badge>
                )}
                {(filterDateMonth || filterDateYear) && (
                  <Badge
                    variant="secondary"
                    className="gap-1 pr-1 cursor-pointer"
                    data-testid="chip-filter-date"
                    onClick={() => { setFilterDateMonth(""); setFilterDateYear(""); }}
                  >
                    Date: {filterDateMonth ? ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][parseInt(filterDateMonth)-1] : ""}{filterDateMonth && filterDateYear ? " " : ""}{filterDateYear}
                    <X className="h-3 w-3" />
                  </Badge>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs text-muted-foreground"
                  onClick={() => { setFilterStatus(""); setFilterCollaborator(""); setFilterWireType(""); setFilterMinFootage(""); setFilterDateMonth(""); setFilterDateYear(""); }}
                  data-testid="button-clear-all-filters"
                >
                  Clear filters
                </Button>
              </div>
            )}
          </div>

          {showFilterBar && (
            <div className="rounded-lg border bg-muted/30 p-3 space-y-2" data-testid="filter-bar">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Status</label>
                  <div className="flex gap-1">
                    {(["", "active", "completed"] as const).map(s => (
                      <button
                        key={s || "any"}
                        type="button"
                        onClick={() => setFilterStatus(s)}
                        className={`text-xs px-2 py-1 rounded border transition-colors ${filterStatus === s ? "bg-primary text-primary-foreground border-primary" : "bg-background border-border hover:bg-muted"}`}
                        data-testid={`filter-status-${s || "any"}`}
                      >
                        {s === "" ? "Any" : s.charAt(0).toUpperCase() + s.slice(1)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Collaborator</label>
                  <Input
                    value={filterCollaborator}
                    onChange={e => setFilterCollaborator(e.target.value)}
                    placeholder="Username..."
                    className="h-7 text-xs"
                    data-testid="input-filter-collaborator"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">
                    Wire Type
                    {(userSettings?.encodingEnabled || searchResults?.wireTypeFilterDisabled) && (
                      <span className="ml-1 text-amber-600 dark:text-amber-400" title="Encryption is on — wire type values are stored as ciphertext and cannot be searched">
                        (unavailable)
                      </span>
                    )}
                  </label>
                  <Input
                    value={filterWireType}
                    onChange={e => setFilterWireType(e.target.value)}
                    placeholder={(userSettings?.encodingEnabled || searchResults?.wireTypeFilterDisabled) ? "Unavailable with encryption" : "e.g. THHN"}
                    className={`h-7 text-xs${(userSettings?.encodingEnabled || searchResults?.wireTypeFilterDisabled) ? " opacity-50" : ""}`}
                    disabled={!!(userSettings?.encodingEnabled || searchResults?.wireTypeFilterDisabled)}
                    title={(userSettings?.encodingEnabled || searchResults?.wireTypeFilterDisabled) ? "Encryption is on — wire type values are stored as ciphertext and cannot be searched" : undefined}
                    data-testid="input-filter-wiretype"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Min Footage ({uLabel})</label>
                  <Input
                    type="number"
                    value={filterMinFootage}
                    onChange={e => setFilterMinFootage(e.target.value)}
                    placeholder="e.g. 500"
                    className="h-7 text-xs"
                    data-testid="input-filter-footage"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Month</label>
                  <select
                    value={filterDateMonth}
                    onChange={e => setFilterDateMonth(e.target.value)}
                    className="w-full h-7 text-xs rounded-md border border-border bg-background px-2"
                    data-testid="select-filter-month"
                  >
                    <option value="">Any</option>
                    {["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"].map((m, i) => (
                      <option key={m} value={String(i+1)}>{m}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Year</label>
                  <Input
                    type="number"
                    value={filterDateYear}
                    onChange={e => setFilterDateYear(e.target.value)}
                    placeholder="e.g. 2025"
                    className="h-7 text-xs"
                    data-testid="input-filter-year"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {showTrash ? (
          <div className="space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <Trash2 className="h-5 w-5 text-muted-foreground" />
              <h2 className="text-xl font-bold" data-testid="text-trash-title">Trash</h2>
              <span className="text-sm text-muted-foreground">({sessionsTotal} session{sessionsTotal !== 1 ? "s" : ""})</span>
            </div>
            <p className="text-xs text-muted-foreground">Sessions in trash are automatically permanently deleted after 30 days.</p>
            {isLoading && sessions.length === 0 ? (
              <div className="space-y-3">
                {[1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-24 w-full rounded-xl" />
                ))}
              </div>
            ) : sessions.length === 0 ? (
              <Card className="border border-border">
                <CardContent className="py-12 text-center">
                  <Trash2 className="h-10 w-10 mx-auto mb-3 text-muted-foreground" />
                  <p className="text-muted-foreground text-sm">Trash is empty</p>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-2">
                {sessions.map(session => (
                  <Card
                    key={session.id}
                    className="border border-border hover:border-primary/40 transition-colors"
                    data-testid={`card-trash-session-${session.id}`}
                  >
                    <CardContent className="py-3 px-4">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium truncate" data-testid={`text-trash-session-name-${session.id}`}>{session.name}</p>
                          {session.location && (
                            <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                              <MapPin className="h-3 w-3" /> {session.location}
                            </p>
                          )}
                          <p className="text-xs text-muted-foreground mt-0.5">
                            Deleted {session.deletedAt ? formatTimestamp(session.deletedAt, tz) : ""}
                          </p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => restoreSession.mutate(session.id)}
                                disabled={restoreSession.isPending}
                                data-testid={`button-restore-session-${session.id}`}
                              >
                                <RotateCcw className="h-3.5 w-3.5 mr-1" /> Restore
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>Restore this session</TooltipContent>
                          </Tooltip>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                size="sm"
                                variant="destructive-outline"
                                onClick={() => setPermanentDeleteTarget({ id: session.id, name: session.name })}
                                disabled={permanentDeleteSession.isPending}
                                data-testid={`button-permanent-delete-session-${session.id}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>Permanently delete</TooltipContent>
                          </Tooltip>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
                {hasMoreSessions && (
                  <div className="flex justify-center pt-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setSessionsOffset(prev => prev + PAGE_SIZE)}
                      disabled={isLoading}
                      data-testid="button-load-more-trash"
                    >
                      {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
                      Load more
                    </Button>
                  </div>
                )}
              </div>
            )}

            {(trashedFolders ?? []).length > 0 && (
              <div className="space-y-2 mt-6">
                <div className="flex items-center gap-2 mb-1">
                  <Folder className="h-4 w-4 text-muted-foreground" />
                  <h3 className="text-base font-semibold" data-testid="text-trash-folders-title">Trashed Folders</h3>
                  <span className="text-sm text-muted-foreground">({(trashedFolders ?? []).length})</span>
                </div>
                {(trashedFolders ?? []).map(folder => (
                  <Card key={folder.id} className="border border-border hover:border-primary/40 transition-colors" data-testid={`card-trash-folder-${folder.id}`}>
                    <CardContent className="py-3 px-4">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium truncate" data-testid={`text-trash-folder-name-${folder.id}`}>{folder.name}</p>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            Deleted {folder.deletedAt ? formatTimestamp(folder.deletedAt, tz) : ""}
                          </p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => restoreFolder.mutate(folder.id)}
                                disabled={restoreFolder.isPending}
                                data-testid={`button-restore-folder-${folder.id}`}
                              >
                                <RotateCcw className="h-3.5 w-3.5 mr-1" /> Restore
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>Restore this folder</TooltipContent>
                          </Tooltip>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                size="sm"
                                variant="destructive-outline"
                                onClick={() => setPermanentDeleteFolderTarget({ id: folder.id, name: folder.name })}
                                disabled={permanentDeleteFolder.isPending}
                                data-testid={`button-permanent-delete-folder-${folder.id}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>Permanently delete</TooltipContent>
                          </Tooltip>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>
        ) : (
        <>
        {(() => {
          try {
            const lastId = storageUserId ? readKey(lastSessionKey(storageUserId)) : null;
            if (!lastId || !sessions?.length) return null;
            const lastSession = sessions.find(s => s.id === parseInt(lastId));
            if (!lastSession || lastSession.status === "completed") return null;
            if (!lastSession.folderId) return null;
            return (
              <div className="mb-4 flex items-center gap-1">
                <Button
                  variant="outline"
                  className="flex-1 justify-start gap-2 border-primary/40 hover:bg-primary/5"
                  onClick={() => setLocation(`/session/${lastSession.id}`)}
                  data-testid="button-continue-last-session"
                  title="Continue your last session"
                >
                  <ChevronRight className="h-4 w-4 text-primary" />
                  <span className="text-sm">Continue: <strong>{lastSession.name}</strong></span>
                  {lastSession.location && <span className="hidden sm:inline text-xs text-muted-foreground">({lastSession.location})</span>}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="icon" variant="ghost" data-testid="button-continue-session-menu" title="Session menu">
                      <MoreVertical className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onClick={() => {
                        toggleStatus.mutate({
                          id: lastSession.id,
                          status: lastSession.status === "active" ? "completed" : "active",
                          expectedLastUpdatedAt: lastSession.lastUpdatedAt,
                        });
                      }}
                      data-testid="menu-continue-toggle-status"
                    >
                      {lastSession.status === "active" ? (
                        <><CheckCircle2 className="h-4 w-4 mr-2" /> Mark Complete</>
                      ) : (
                        <><RotateCcw className="h-4 w-4 mr-2" /> Reopen</>
                      )}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => openEditDialog(lastSession)}
                      data-testid="menu-continue-rename-session"
                    >
                      <Pencil className="h-4 w-4 mr-2" /> Rename Session
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => openDuplicateDialog(lastSession)}
                      data-testid="menu-continue-duplicate-session"
                    >
                      <Copy className="h-4 w-4 mr-2" /> Duplicate
                    </DropdownMenuItem>
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger data-testid="menu-continue-move-session">
                        <FolderInput className="h-4 w-4 mr-2" /> Move to Folder
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent>
                        {lastSession.folderId && (
                          <DropdownMenuItem
                            onClick={() => moveSession.mutate({ id: lastSession.id, folderId: null })}
                            data-testid="menu-continue-move-unfiled"
                          >
                            <X className="h-4 w-4 mr-2" /> Remove from folder
                          </DropdownMenuItem>
                        )}
                        {(userFolders || []).filter(f => f.id !== lastSession.folderId).map(folder => (
                          <DropdownMenuItem
                            key={folder.id}
                            onClick={() => moveSession.mutate({ id: lastSession.id, folderId: folder.id })}
                            data-testid={`menu-continue-move-to-folder-${folder.id}`}
                          >
                            <Folder className="h-4 w-4 mr-2" /> {folder.name}
                          </DropdownMenuItem>
                        ))}
                        {(userFolders || []).filter(f => f.id !== lastSession.folderId).length > 0 && <DropdownMenuSeparator />}
                        <DropdownMenuItem
                          onClick={() => {
                            setCreateFolderForSession(lastSession);
                            setInlineFolderName("");
                          }}
                          data-testid="menu-continue-create-folder"
                        >
                          <FolderPlus className="h-4 w-4 mr-2" /> Create New Folder
                        </DropdownMenuItem>
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    <DropdownMenuItem
                      onClick={() => toggleLock.mutate({ id: lastSession.id, locked: !lastSession.isLocked })}
                      data-testid="menu-continue-lock-session"
                    >
                      {lastSession.isLocked ? (
                        <><Unlock className="h-4 w-4 mr-2" /> Unlock Session</>
                      ) : (
                        <><Lock className="h-4 w-4 mr-2" /> Lock Session</>
                      )}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => setLocation(`/session/${lastSession.id}?activity=1`)}
                      data-testid="menu-continue-activity-log"
                    >
                      <History className="h-4 w-4 mr-2" /> Activity Log
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-destructive"
                      onClick={() => setDeleteSessionTarget({ id: lastSession.id, name: lastSession.name })}
                      data-testid="menu-continue-delete-session"
                    >
                      <Trash2 className="h-4 w-4 mr-2" /> Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            );
          } catch { return null; }
        })()}

        {isLoading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-24 w-full rounded-xl" />
            ))}
          </div>
        ) : sessionsError ? (
          <Card className="border border-destructive/30">
            <CardContent className="py-12 text-center">
              <AlertTriangle className="h-10 w-10 mx-auto mb-3 text-destructive" />
              <p className="text-sm font-medium mb-1">Unable to load sessions</p>
              <p className="text-xs text-muted-foreground mb-4">There was a problem connecting to the server. Please try again.</p>
              <Button variant="outline" size="sm" onClick={() => queryClient.invalidateQueries({ queryKey: ["/api/sessions"] })} data-testid="button-retry-sessions" title="Retry loading sessions">
                <RotateCcw className="h-3 w-3 mr-1" /> Retry
              </Button>
            </CardContent>
          </Card>
        ) : isSearching && searchError ? (
          <Card className="border border-destructive/30">
            <CardContent className="py-10 text-center">
              <AlertTriangle className="h-10 w-10 mx-auto mb-3 text-destructive" />
              <p className="text-sm font-medium mb-1">Search failed</p>
              <p className="text-xs text-muted-foreground mb-4">There was a problem connecting to the server. Please try again.</p>
              <Button variant="outline" size="sm" onClick={() => retrySearch()} data-testid="button-retry-search">
                <RotateCcw className="h-3 w-3 mr-1" /> Retry search
              </Button>
            </CardContent>
          </Card>
        ) : isSearching && (isSearchLoading || isSearchFetching || hasUnloadedSearchMatches || isFetchingSessions) && !filteredSessions.length && !filteredSharedSessions.length ? (
          <Card className="border border-border">
            <CardContent className="py-10 text-center">
              <Loader2 className="h-10 w-10 mx-auto mb-3 animate-spin text-muted-foreground" />
              <p className="text-sm font-medium">Searching sessions…</p>
              <p className="text-xs text-muted-foreground">Loading all matching sessions</p>
            </CardContent>
          </Card>
        ) : !filteredSessions.length && !isSearching && !(userFolders || []).length ? (
          <Card className="border border-border">
            <CardContent className="py-12 text-center">
              <Cable className="h-10 w-10 mx-auto mb-3 text-muted-foreground" />
              <p className="text-muted-foreground text-sm">No sessions yet. Create one to start counting reels.</p>
            </CardContent>
          </Card>
        ) : !filteredSessions.length && !isSearching && (userFolders || []).length > 0 ? (
          <div className="space-y-4">
            <DashboardFolderTree
              folders={userFolders || []}
              folderedSessions={folderedSessions}
              openFolders={openFolders}
              isSearching={isSearching}
              onToggle={toggleFolderCollapse}
              onRename={(folder) => {
                setRenamingFolder(folder);
                setRenameFolderName(folder.name);
              }}
              onMove={(id, parentFolderId) => moveFolder.mutate({ id, parentFolderId })}
              onDelete={(folder, sessionCount) => setDeleteFolderTarget({
                id: folder.id, name: folder.name, sessionCount,
              })}
              renderSession={renderSessionCard}
            />
            <Card className="border border-border">
              <CardContent className="py-8 text-center">
                <Cable className="h-8 w-8 mx-auto mb-3 text-muted-foreground" />
                <p className="text-muted-foreground text-sm">No sessions yet. Create one to start counting reels.</p>
              </CardContent>
            </Card>
          </div>
        ) : isSearching && !filteredSessions.length && !filteredSharedSessions.length ? (
          <Card className="border border-border">
            <CardContent className="py-10 text-center space-y-3" data-testid="no-search-results">
              <Search className="h-10 w-10 mx-auto text-muted-foreground/50" />
              <div>
                <p className="text-sm font-medium mb-0.5">{searchQuery.trim() ? `No sessions found for "${searchQuery}"` : "No sessions match the active filters"}</p>
                <p className="text-xs text-muted-foreground">Try refining your search or clear filters</p>
              </div>
              <div className="flex flex-col items-center gap-1.5 pt-1">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Lightbulb className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                  <span>Try a wire type like <button className="underline hover:text-foreground" onClick={() => { setFilterWireType("THHN"); setShowFilterBar(true); }} data-testid="tip-wiretype">THHN</button></span>
                </div>
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Lightbulb className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                  <span>Enable <button className="underline hover:text-foreground" onClick={() => setSearchInside(true)} data-testid="tip-search-inside">"Search inside sessions"</button> to search entry fields</span>
                </div>
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Lightbulb className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                  <span>Search by collaborator username using the Filters panel</span>
                </div>
              </div>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-4">
            {isSearching && (
              <p className="text-sm text-muted-foreground" data-testid="text-search-result-count">
                Found {filteredSessions.length + filteredSharedSessions.length} result{filteredSessions.length + filteredSharedSessions.length !== 1 ? "s" : ""} matching "{searchQuery}":
              </p>
            )}
            <DashboardFolderTree
              folders={userFolders || []}
              folderedSessions={folderedSessions}
              openFolders={openFolders}
              isSearching={isSearching}
              onToggle={toggleFolderCollapse}
              onRename={(folder) => {
                setRenamingFolder(folder);
                setRenameFolderName(folder.name);
              }}
              onMove={(id, parentFolderId) => moveFolder.mutate({ id, parentFolderId })}
              onDelete={(folder, sessionCount) => setDeleteFolderTarget({
                id: folder.id, name: folder.name, sessionCount,
              })}
              renderSession={renderSessionCard}
            />

            {unfiledSessions.length > 0 && (
              <div className="space-y-2">
                {unfiledSessions.map(session => renderSessionCard(session))}
              </div>
            )}
          </div>
        )}

        {filteredSharedSessions.length > 0 && (
          <>
            <div className="flex items-center gap-2 mt-8 mb-4">
              <Users className="h-5 w-5 text-muted-foreground" />
              <h2 className="text-xl font-bold" data-testid="text-shared-sessions-title">
                Shared with me
              </h2>
            </div>
            <div className="space-y-3">
              {filteredSharedSessions.map((session) => renderSessionCard(session as any, true))}
            </div>
          </>
        )}

        {hasMoreSessions && !showTrash && !(isSearching && !filteredSessions.length && !filteredSharedSessions.length) && (
          <div className="flex justify-center pt-4">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSessionsOffset(prev => prev + PAGE_SIZE)}
              disabled={isFetchingSessions}
              data-testid="button-load-more-sessions"
            >
              {isFetchingSessions ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              Load more ({sessions.length} of {sessionsTotal})
            </Button>
          </div>
        )}
        </>
        )}
      </main>

      <Dialog open={!!editingSession} onOpenChange={(o) => {
        if (!o && editingSession && editName.trim() && (editName !== editingSession.name || (editLocation || "") !== (editingSession.location || ""))) {
          updateSession.mutate({ id: editingSession.id, name: editName, location: editLocation, expectedLastUpdatedAt: editingSessionVersionRef.current ?? editingSession.lastUpdatedAt });
        }
        if (!o) setEditingSession(null);
      }}>
        <DialogContent onClick={(e) => e.stopPropagation()}>
          <DialogHeader>
            <DialogTitle>Edit Session</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="edit-session-name">Session Name</Label>
              <Input
                id="edit-session-name"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                data-testid="input-edit-session-name"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-session-location">Location</Label>
              <Input
                id="edit-session-location"
                value={editLocation}
                onChange={(e) => setEditLocation(e.target.value)}
                data-testid="input-edit-session-location"
              />
            </div>
            <p className="text-xs text-muted-foreground text-center">Changes are saved automatically</p>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!duplicatingSession} onOpenChange={(o) => {
        if (!o) setDuplicatingSession(null);
      }}>
        <DialogContent onClick={(e) => e.stopPropagation()}>
          <DialogHeader>
            <DialogTitle>Duplicate Session</DialogTitle>
            <DialogDescription>Enter a name for the duplicated session.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="duplicate-session-name">Session Name</Label>
              <Input
                id="duplicate-session-name"
                value={duplicateName}
                onChange={(e) => setDuplicateName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && duplicateName.trim() && duplicatingSession) {
                    duplicateSession.mutate({ id: duplicatingSession.id, name: duplicateName.trim() });
                  }
                }}
                data-testid="input-duplicate-session-name"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDuplicatingSession(null)} data-testid="button-cancel-duplicate">
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (duplicatingSession && duplicateName.trim()) {
                  duplicateSession.mutate({ id: duplicatingSession.id, name: duplicateName.trim() });
                }
              }}
              disabled={!duplicateName.trim() || duplicateSession.isPending}
              data-testid="button-confirm-duplicate"
            >
              {duplicateSession.isPending ? "Duplicating..." : "Duplicate"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!renamingFolder} onOpenChange={(o) => {
        if (!o && renamingFolder && renameFolderName.trim() && renameFolderName !== renamingFolder.name) {
          renameFolder.mutate({ id: renamingFolder.id, name: renameFolderName });
        }
        if (!o) setRenamingFolder(null);
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename Folder</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="rename-folder-name">Folder Name</Label>
              <Input
                id="rename-folder-name"
                value={renameFolderName}
                onChange={(e) => setRenameFolderName(e.target.value)}
                data-testid="input-rename-folder"
              />
            </div>
            <p className="text-xs text-muted-foreground text-center">Changes are saved automatically</p>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!createFolderForSession} onOpenChange={(o) => { if (!o) { setCreateFolderForSession(null); setInlineFolderName(""); } }}>
        <DialogContent onClick={(e) => e.stopPropagation()}>
          <DialogHeader>
            <DialogTitle>Create New Folder</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Create a folder and move "{createFolderForSession?.name}" into it.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!createFolderForSession || !inlineFolderName.trim()) return;
              const conflict = findFolderConflict(inlineFolderName.trim(), null, userFolders || []);
              if (conflict) {
                setFolderConflict({
                  mode: "create-and-move",
                  proposedName: inlineFolderName.trim(),
                  autoNumberedName: getNextAutoNumberedName(inlineFolderName.trim(), null, userFolders || []),
                  existingFolderId: conflict.id,
                  sessionId: createFolderForSession.id,
                });
                return;
              }
              createFolderAndMove.mutate({ sessionId: createFolderForSession.id, folderName: inlineFolderName });
            }}
            className="space-y-4"
          >
            <div className="space-y-2">
              <Label htmlFor="inline-folder-name">Folder Name</Label>
              <Input
                id="inline-folder-name"
                value={inlineFolderName}
                onChange={(e) => setInlineFolderName(e.target.value)}
                placeholder="e.g., Building A Counts"
                data-testid="input-inline-folder-name"
              />
            </div>
            <Button
              type="submit"
              className="w-full"
              disabled={!inlineFolderName.trim() || createFolderAndMove.isPending}
              data-testid="button-create-folder-and-move"
            >
              {createFolderAndMove.isPending ? "Creating..." : "Create & Move"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      <LogoutGuardDialog
        pendingCount={pendingCount}
        open={logoutDialogOpen}
        onOpenChange={setLogoutDialogOpen}
        onConfirm={() => {
          clearIdentityScopedBrowserState();
          void logout();
        }}
      />

      <FolderConflictDialog
        open={!!folderConflict}
        onOpenChange={(o) => { if (!o) setFolderConflict(null); }}
        conflictingName={folderConflict?.proposedName || ""}
        autoNumberedName={folderConflict?.autoNumberedName || ""}
        existingFolderId={folderConflict?.existingFolderId || 0}
        onResolve={handleFolderConflictResolution}
        isPending={createFolder.isPending || createFolderAndMove.isPending || moveSession.isPending}
        mode={folderConflict?.mode || "create"}
      />

      <Dialog open={bulkMoveOpen} onOpenChange={setBulkMoveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Move {selectedSessions.size} Session(s)</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Button
              variant="outline"
              className="w-full justify-start"
              onClick={() => bulkMove.mutate({ ids: Array.from(selectedSessions), folderId: null })}
              disabled={bulkMove.isPending}
              data-testid="button-bulk-move-unfiled"
            >
              <Cable className="h-4 w-4 mr-2" /> Sessions
            </Button>
            {(userFolders || []).map(folder => (
              <Button
                key={folder.id}
                variant="outline"
                className="w-full justify-start"
                onClick={() => bulkMove.mutate({ ids: Array.from(selectedSessions), folderId: folder.id })}
                disabled={bulkMove.isPending}
                data-testid={`button-bulk-move-folder-${folder.id}`}
              >
                <Folder className="h-4 w-4 mr-2" /> {folder.name}
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteSessionTarget} onOpenChange={(o) => { if (!o) setDeleteSessionTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Move "{deleteSessionTarget?.name}" to trash?</AlertDialogTitle>
            <AlertDialogDescription>
              This session will be moved to trash. You can restore it within 30 days, after which it will be permanently deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-delete-session">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleteSessionTarget) deleteSession.mutate(deleteSessionTarget.id);
                setDeleteSessionTarget(null);
              }}
              data-testid="button-confirm-delete-session"
            >
              Move to Trash
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!permanentDeleteTarget} onOpenChange={(o) => { if (!o) setPermanentDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Permanently delete "{permanentDeleteTarget?.name}"?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete this session and all its entries, photos, and pins. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-permanent-delete">Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (permanentDeleteTarget) permanentDeleteSession.mutate(permanentDeleteTarget.id);
                setPermanentDeleteTarget(null);
              }}
              data-testid="button-confirm-permanent-delete"
            >
              Delete Permanently
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!resetSessionTarget} onOpenChange={(o) => { if (!o) setResetSessionTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset "{resetSessionTarget?.name}" to photos only?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete all entries, pins, comments, scan results, and other data — keeping only photos with their metadata. The session status will be reset to active. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-reset-session">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (resetSessionTarget) resetSession.mutate(resetSessionTarget.id);
                setResetSessionTarget(null);
              }}
              data-testid="button-confirm-reset-session"
            >
              Reset to Photos Only
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!deleteFolderTarget} onOpenChange={(o) => { if (!o) setDeleteFolderTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Move folder "{deleteFolderTarget?.name}" to trash?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteFolderTarget?.sessionCount
                ? `This folder contains ${deleteFolderTarget.sessionCount} session${deleteFolderTarget.sessionCount !== 1 ? "s" : ""}. The sessions will be moved to the main Sessions list. The folder can be restored from trash.`
                : "This empty folder will be moved to trash and can be restored later."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-delete-folder">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleteFolderTarget) deleteFolder.mutate(deleteFolderTarget.id);
                setDeleteFolderTarget(null);
              }}
              data-testid="button-confirm-delete-folder"
            >
              Move to Trash
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!permanentDeleteFolderTarget} onOpenChange={(o) => { if (!o) setPermanentDeleteFolderTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Permanently delete "{permanentDeleteFolderTarget?.name}"?</AlertDialogTitle>
            <AlertDialogDescription>
              This folder will be permanently removed. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-permanent-delete-folder">Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (permanentDeleteFolderTarget) permanentDeleteFolder.mutate(permanentDeleteFolderTarget.id);
                setPermanentDeleteFolderTarget(null);
              }}
              data-testid="button-confirm-permanent-delete-folder"
            >
              Delete Permanently
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {selectedSessions.size > 0 && (() => {
        const selectedList = (sessions || []).filter((s: any) => selectedSessions.has(s.id));
        const hasActive = selectedList.some((s: any) => s.status === "active");
        const hasCompleted = selectedList.some((s: any) => s.status === "completed");
        return (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 bg-background border border-primary rounded-lg shadow-lg px-4 py-3 flex items-center gap-2 flex-wrap justify-center max-w-[calc(100vw-2rem)]" data-testid="bulk-action-bar">
          <span className="text-sm font-medium">{selectedSessions.size} selected</span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setBulkMoveOpen(true)}
            data-testid="button-bulk-move"
            title="Move to folder"
          >
            <FolderInput className="h-3 w-3 mr-1" /> Move
          </Button>
          {hasActive && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => bulkUpdateStatus.mutate({ ids: Array.from(selectedSessions), status: "completed" })}
            disabled={bulkUpdateStatus.isPending}
            data-testid="button-bulk-complete"
            title="Mark as complete"
          >
            <CheckCircle2 className="h-3 w-3 mr-1" /> Complete
          </Button>
          )}
          {hasCompleted && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => bulkUpdateStatus.mutate({ ids: Array.from(selectedSessions), status: "active" })}
            disabled={bulkUpdateStatus.isPending}
            data-testid="button-bulk-reopen"
            title="Reopen sessions"
          >
            <RotateCcw className="h-3 w-3 mr-1" /> Reopen
          </Button>
          )}
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button size="sm" variant="destructive-outline" data-testid="button-bulk-delete" title="Delete selected sessions">
                <Trash2 className="h-3 w-3 mr-1" /> Delete
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete {selectedSessions.size} session(s)?</AlertDialogTitle>
                <AlertDialogDescription>
                  This will permanently delete the selected sessions and all their data. This cannot be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => bulkDelete.mutate(Array.from(selectedSessions))}
                  data-testid="button-confirm-bulk-delete"
                >
                  Delete
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
        );
      })()}

      <DashboardPdfQualityDialog
        open={pdfQualityOpen}
        quality={pdfQualityChoice}
        onQualityChange={setPdfQualityChoice}
        waiting={pdfDialogWaiting}
        progress={pdfProgress}
        onCancel={cancelPdfQualityDialog}
        onConfirm={confirmPdfQualityExport}
      />
    </div>
  );
}
