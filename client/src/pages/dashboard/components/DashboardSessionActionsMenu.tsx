import { useEffect, useRef } from "react";
import {
  CheckCircle2,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  History,
  Lock,
  MoreVertical,
  Pencil,
  RotateCw,
  RotateCcw,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import type { MouseEvent } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import type { Folder as FolderType } from "@shared/schema";
import type { SessionWithStats } from "../types";

type DashboardSessionActionsMenuProps = {
  session: SessionWithStats;
  folders: FolderType[];
  defaultExportFormat?: string;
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

export function DashboardSessionActionsMenu({
  session,
  folders,
  defaultExportFormat,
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
}: DashboardSessionActionsMenuProps) {
  const availableFolders = folders.filter((folder) => folder.id !== session.folderId);
  const pendingDialogAction = useRef<(() => void) | null>(null);
  useEffect(() => () => { pendingDialogAction.current = null; }, []);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          onClick={(event) => event.stopPropagation()}
          data-testid={`button-session-menu-${session.id}`}
          title="Session menu"
        >
          <MoreVertical className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        collisionPadding={8}
        onClick={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          const openDialog = pendingDialogAction.current;
          if (!openDialog) return;
          event.preventDefault();
          pendingDialogAction.current = null;
          // Open the dialog only after the menu releases its modal/focus locks.
          openDialog();
        }}
      >
        <DropdownMenuItem
          onClick={(event) => {
            event.stopPropagation();
            onToggleStatus(session);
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
          onClick={(event) => onRename(session, event)}
          data-testid={`menu-rename-session-${session.id}`}
        >
          <Pencil className="h-4 w-4 mr-2" /> Rename Session
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={(event) => {
            event.stopPropagation();
            onDuplicate(session, event);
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
                onClick={(event) => {
                  event.stopPropagation();
                  onMove(session, null);
                }}
                data-testid={`menu-move-unfiled-${session.id}`}
              >
                <X className="h-4 w-4 mr-2" /> Remove from folder
              </DropdownMenuItem>
            )}
            {availableFolders.map((folder) => (
              <DropdownMenuItem
                key={folder.id}
                onClick={(event) => {
                  event.stopPropagation();
                  onMove(session, folder.id);
                }}
                data-testid={`menu-move-to-folder-${folder.id}-${session.id}`}
              >
                <Folder className="h-4 w-4 mr-2" /> {folder.name}
              </DropdownMenuItem>
            ))}
            {availableFolders.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem
              onClick={(event) => {
                event.stopPropagation();
                onCreateFolder(session);
              }}
              data-testid={`menu-create-folder-${session.id}`}
            >
              <FolderPlus className="h-4 w-4 mr-2" /> Create New Folder
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem
          onClick={(event) => {
            event.stopPropagation();
            onToggleLock(session);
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
          onClick={(event) => {
            event.stopPropagation();
            onActivity(session);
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
            {defaultExportFormat === "excel" ? (
              <>
                <DropdownMenuItem
                  onClick={(event) => {
                    event.stopPropagation();
                    onExportExcel(session);
                  }}
                  data-testid={`menu-export-excel-${session.id}`}
                >
                  <FileSpreadsheet className="h-4 w-4 mr-2" /> Excel
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={(event) => {
                    event.stopPropagation();
                    pendingDialogAction.current = () => onExportPdf(session);
                  }}
                  data-testid={`menu-export-pdf-${session.id}`}
                >
                  <FileText className="h-4 w-4 mr-2" /> PDF
                </DropdownMenuItem>
              </>
            ) : (
              <>
                <DropdownMenuItem
                  onClick={(event) => {
                    event.stopPropagation();
                    pendingDialogAction.current = () => onExportPdf(session);
                  }}
                  data-testid={`menu-export-pdf-${session.id}`}
                >
                  <FileText className="h-4 w-4 mr-2" /> PDF
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={(event) => {
                    event.stopPropagation();
                    onExportExcel(session);
                  }}
                  data-testid={`menu-export-excel-${session.id}`}
                >
                  <FileSpreadsheet className="h-4 w-4 mr-2" /> Excel
                </DropdownMenuItem>
              </>
            )}
            <DropdownMenuItem
              onClick={(event) => {
                event.stopPropagation();
                pendingDialogAction.current = () => onExportExplodedPdf(session);
              }}
              data-testid={`menu-export-pdf-exploded-${session.id}`}
            >
              <FileText className="h-4 w-4 mr-2" /> Exploded PDF
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="text-destructive"
          onClick={(event) => {
            event.stopPropagation();
            pendingDialogAction.current = () => onReset(session);
          }}
          data-testid={`menu-reset-session-${session.id}`}
        >
          <RotateCw className="h-4 w-4 mr-2" /> Reset to Photos Only
        </DropdownMenuItem>
        <DropdownMenuItem
          className="text-destructive"
          onClick={(event) => {
            event.stopPropagation();
            onDelete(session);
          }}
          data-testid={`menu-delete-session-${session.id}`}
        >
          <Trash2 className="h-4 w-4 mr-2" /> Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
