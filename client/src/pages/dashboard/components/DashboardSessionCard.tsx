import {
  Camera,
  ChevronRight,
  Clock,
  Hash,
  Layers,
  Lock,
  MapPin,
  Pencil,
  Ruler,
  Users,
} from "lucide-react";
import type { MouseEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toDisplayUnit, type UnitType } from "@/lib/unit-conversion";
import type { Folder as FolderType } from "@shared/schema";
import type { SessionWithStats, SharedSessionWithStats } from "../types";
import { DashboardSessionActionsMenu } from "./DashboardSessionActionsMenu";

type EntrySnippet = { field: string; preview: string };

type DashboardSessionCardProps = {
  session: SessionWithStats | SharedSessionWithStats;
  isShared?: boolean;
  isSelected: boolean;
  isSearching: boolean;
  matchReasons: string[];
  entrySnippets: EntrySnippet[];
  currentUnit: UnitType;
  unitLabel: string;
  thumbnailSize: string;
  inlineRenameId: number | null;
  inlineRenameValue: string;
  folders: FolderType[];
  defaultExportFormat?: string;
  formatDate: (date: string | Date | null) => string;
  formatElapsedMinutes: (first: string | null, last: string | null) => string | null;
  onNavigate: (sessionId: number) => void;
  onToggleSelection: (sessionId: number, event: MouseEvent) => void;
  onStartInlineRename: (session: SessionWithStats) => void;
  onInlineRenameValueChange: (value: string) => void;
  onCommitInlineRename: (session: SessionWithStats) => void;
  onCancelInlineRename: () => void;
  onToggleStatus: (session: SessionWithStats) => void;
  onRename: (session: SessionWithStats, event: MouseEvent) => void;
  onDuplicate: (session: SessionWithStats, event: MouseEvent) => void;
  onMove: (session: SessionWithStats, folderId: number | null) => void;
  onCreateFolder: (session: SessionWithStats) => void;
  onToggleLock: (session: SessionWithStats) => void;
  onActivity: (session: SessionWithStats) => void;
  onExportExcel: (session: SessionWithStats) => void;
  onExportPdf: (session: SessionWithStats) => void;
  onExportExplodedPdf: (session: SessionWithStats) => void;
  onReset: (session: SessionWithStats) => void;
  onDelete: (session: SessionWithStats) => void;
};

const reasonLabels: Record<string, string> = {
  name: "Matched Name",
  location: "Matched Location",
  status: "Matched Status",
  date: "Matched Date",
  footage: "Matched Footage",
  reels: "Matched Reels",
  collaborator: "Matched Collaborator",
  entries: "Matched Entry Content",
};

const thumbnailClasses: Record<string, string> = {
  none: "hidden",
  small: "w-8 h-8",
  medium: "w-12 h-12",
  large: "w-16 h-16",
};

const thumbnailIconClasses: Record<string, string> = {
  small: "h-3.5 w-3.5",
  medium: "h-5 w-5",
  large: "h-6 w-6",
};

export function DashboardSessionCard({
  session,
  isShared = false,
  isSelected,
  isSearching,
  matchReasons,
  entrySnippets,
  currentUnit,
  unitLabel,
  thumbnailSize,
  inlineRenameId,
  inlineRenameValue,
  folders,
  defaultExportFormat,
  formatDate,
  formatElapsedMinutes,
  onNavigate,
  onToggleSelection,
  onStartInlineRename,
  onInlineRenameValueChange,
  onCommitInlineRename,
  onCancelInlineRename,
  onToggleStatus,
  onRename,
  onDuplicate,
  onMove,
  onCreateFolder,
  onToggleLock,
  onActivity,
  onExportExcel,
  onExportPdf,
  onExportExplodedPdf,
  onReset,
  onDelete,
}: DashboardSessionCardProps) {
  const prefix = isShared ? "shared-" : "";
  const ownerSession = session as SessionWithStats;
  const sharedSession = session as SharedSessionWithStats;
  const currentRenameValue = inlineRenameId === session.id;
  const thumbClass = thumbnailClasses[thumbnailSize] || thumbnailClasses.medium;
  const thumbIconClass = thumbnailIconClasses[thumbnailSize] || `${thumbnailIconClasses.medium} text-muted-foreground`;

  return (
    <Card
      className={`hover-elevate cursor-pointer ${isSelected ? "border border-primary ring-2 ring-primary/30" : "border-0"}`}
      data-testid={`card-${prefix}session-${session.id}`}
      onClick={() => {
        if (!currentRenameValue) onNavigate(session.id);
      }}
    >
      <CardContent className="p-4">
        <div className="flex items-start justify-between gap-2">
          {!isShared && (
            <div className="-ml-1 mt-1 shrink-0" onClick={(event) => event.stopPropagation()}>
              <Checkbox
                checked={isSelected}
                onCheckedChange={() => onToggleSelection(session.id, { stopPropagation: () => {} } as MouseEvent)}
                data-testid={`checkbox-select-session-${session.id}`}
              />
            </div>
          )}
          <div className={`shrink-0 ${thumbnailSize === "none" ? "hidden" : ""}`} data-testid={`img-session-thumbnail-${session.id}`}>
            {session.thumbnailKey ? (
              <img
                src={session.thumbnailKey}
                alt=""
                className={`${thumbClass} rounded-md object-cover`}
              />
            ) : (
              <div className={`${thumbClass} rounded-md bg-muted flex items-center justify-center`}>
                <Camera className={thumbIconClass} />
              </div>
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              {!isShared && currentRenameValue ? (
                <input
                  autoFocus
                  value={inlineRenameValue}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => onInlineRenameValueChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      onCommitInlineRename(ownerSession);
                      onCancelInlineRename();
                    }
                    if (event.key === "Escape") {
                      event.stopPropagation();
                      onCancelInlineRename();
                    }
                  }}
                  onBlur={() => {
                    onCommitInlineRename(ownerSession);
                    onCancelInlineRename();
                  }}
                  className="font-semibold text-sm bg-transparent border-b border-primary outline-none min-w-0 flex-1 font-[inherit]"
                  data-testid={`input-inline-rename-${session.id}`}
                />
              ) : (
                <div
                  className={`inline-flex items-center gap-1 min-w-0 max-w-full${!isShared ? " group/rename cursor-text" : ""}`}
                  onClick={!isShared ? (event) => {
                    event.stopPropagation();
                    onStartInlineRename(ownerSession);
                  } : undefined}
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
              {isShared && sharedSession.role && (
                <Badge
                  variant="outline"
                  className="no-default-hover-elevate no-default-active-elevate"
                  data-testid={`badge-shared-session-role-${session.id}`}
                >
                  {sharedSession.role}
                </Badge>
              )}
              {matchReasons.length > 0 && (
                <span className="flex items-center gap-1 flex-wrap" data-testid={`match-reasons-${session.id}`}>
                  <span className="text-xs text-primary/70 font-medium">Matched:</span>
                  {matchReasons.map((reason) => (
                    <Badge
                      key={reason}
                      variant="outline"
                      className="no-default-hover-elevate no-default-active-elevate border-primary/40 text-primary bg-primary/5 text-xs"
                      data-testid={`badge-match-reason-${reason}-${session.id}`}
                    >
                      {reason === "footage" ? `${reasonLabels[reason]} (${unitLabel})` : reasonLabels[reason] || reason}
                    </Badge>
                  ))}
                </span>
              )}
            </div>
            {(() => {
              const wireTypes = session.wireTypes;
              if (!wireTypes || wireTypes.length === 0 || session.entryCount === 0) return null;
              const shown = wireTypes.slice(0, 2).join(" · ");
              return (
                <p className="text-xs text-muted-foreground mt-0.5 truncate mono" data-testid={`text-wire-summary-${session.id}`}>
                  {shown} — {wireTypes.length} wire type{wireTypes.length !== 1 ? "s" : ""}, {session.entryCount} reel{session.entryCount !== 1 ? "s" : ""}
                </p>
              );
            })()}
            <div className="flex items-start gap-3 mt-2 text-xs text-muted-foreground flex-wrap">
              {isShared && sharedSession.ownerUsername && (
                <span className="flex items-center gap-1" data-testid={`text-shared-session-owner-${session.id}`}>
                  <Users className="h-3 w-3 shrink-0" />
                  {sharedSession.ownerUsername}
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
                  {toDisplayUnit(session.totalFootage, currentUnit).toLocaleString()} {unitLabel}
                </span>
              )}
            </div>
            {session.collaboratorUsernames?.length > 0 && (
              <div className="flex items-center gap-1 mt-2" data-testid={`avatars-session-${session.id}`}>
                {session.collaboratorUsernames.slice(0, 3).map((name, index) => (
                  <div
                    key={index}
                    className="w-6 h-6 rounded-full bg-primary/20 text-primary flex items-center justify-center text-[10px] font-bold uppercase border border-background"
                    title={name}
                    data-testid={`avatar-collaborator-${session.id}-${index}`}
                  >
                    {name.charAt(0)}
                  </div>
                ))}
                {session.collaboratorUsernames.length > 3 && (
                  <span className="text-[10px] text-muted-foreground ml-0.5">
                    +{session.collaboratorUsernames.length - 3}
                  </span>
                )}
              </div>
            )}
            {isSearching && entrySnippets.length > 0 && (
              <div className="mt-2 space-y-0.5" data-testid={`entry-snippets-${session.id}`}>
                {entrySnippets.slice(0, 2).map((snippet, index) => (
                  <p key={index} className="text-xs text-muted-foreground italic" data-testid={`snippet-${session.id}-${index}`}>
                    <span className="font-medium not-italic text-muted-foreground/80">{snippet.field}:</span> "{snippet.preview}"
                  </p>
                ))}
              </div>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {!isShared && (
              <DashboardSessionActionsMenu
                session={ownerSession}
                folders={folders}
                defaultExportFormat={defaultExportFormat}
                onToggleStatus={onToggleStatus}
                onRename={onRename}
                onDuplicate={onDuplicate}
                onMove={onMove}
                onCreateFolder={onCreateFolder}
                onToggleLock={onToggleLock}
                onActivity={onActivity}
                onExportExcel={onExportExcel}
                onExportPdf={onExportPdf}
                onExportExplodedPdf={onExportExplodedPdf}
                onReset={onReset}
                onDelete={onDelete}
              />
            )}
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
