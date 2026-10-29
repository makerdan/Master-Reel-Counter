import { Folder, FolderInput, FolderOpen, MoreVertical, Pencil, Trash2, X } from "lucide-react";
import type { Folder as FolderType } from "@shared/schema";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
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
import type { SessionWithStats } from "../types";

type DashboardFolderTreeProps = {
  folders: FolderType[];
  folderedSessions: Map<number | null, SessionWithStats[]>;
  openFolders: Set<number>;
  isSearching: boolean;
  onToggle: (folderId: number) => void;
  onRename: (folder: FolderType) => void;
  onMove: (folderId: number, parentFolderId: number | null) => void;
  onDelete: (folder: FolderType, sessionCount: number) => void;
  renderSession: (session: SessionWithStats) => React.ReactNode;
};

export function DashboardFolderTree(props: DashboardFolderTreeProps) {
  return (
    <>
      {props.folders.filter((folder) => !folder.parentFolderId).map((folder) => (
        <DashboardFolderNode key={folder.id} folder={folder} visited={new Set()} {...props} />
      ))}
    </>
  );
}

function DashboardFolderNode({
  folder,
  visited,
  folders,
  folderedSessions,
  openFolders,
  isSearching,
  onToggle,
  onRename,
  onMove,
  onDelete,
  renderSession,
}: DashboardFolderTreeProps & { folder: FolderType; visited: Set<number> }) {
  if (visited.has(folder.id)) return null;
  const ancestorIds = new Set(visited);
  ancestorIds.add(folder.id);
  const folderSessions = folderedSessions.get(folder.id) || [];
  const isCollapsed = isSearching ? false : !openFolders.has(folder.id);
  const descendantIds = new Set<number>();
  const findDescendants = (parentId: number) => {
    for (const item of folders) {
      if (item.parentFolderId === parentId && !descendantIds.has(item.id)) {
        descendantIds.add(item.id);
        findDescendants(item.id);
      }
    }
  };
  findDescendants(folder.id);
  if (isSearching && folderSessions.length === 0) return null;
  const childFolders = folders.filter((item) => item.parentFolderId === folder.id);
  const moveTargets = folders.filter(
    (item) =>
      item.id !== folder.id &&
      item.id !== folder.parentFolderId &&
      !descendantIds.has(item.id),
  );

  return (
    <Collapsible key={folder.id} open={!isCollapsed}>
      <div
        id={`folder-section-${folder.id}`}
        className="rounded-md p-3"
        style={{ backgroundColor: "hsl(var(--folder-bg))", border: "1px solid hsl(var(--folder-border))" }}
      >
        <div className="flex items-start justify-between gap-2 group" data-testid={`folder-header-${folder.id}`}>
          <Button
            variant="ghost"
            size="sm"
            className="gap-2 px-2 items-start h-auto touch-manipulation min-w-0"
            data-testid={`button-toggle-folder-${folder.id}`}
            title="Toggle folder"
            onPointerDown={(event) => { event.preventDefault(); onToggle(folder.id); }}
          >
            {isCollapsed
              ? <Folder className="h-4 w-4 text-primary shrink-0 mt-0.5" />
              : <FolderOpen className="h-4 w-4 text-primary shrink-0 mt-0.5" />}
            <span className="font-semibold text-base text-left">{folder.name}</span>
            <Badge variant="secondary" className="ml-1 no-default-hover-elevate no-default-active-elevate text-xs shrink-0 mt-0.5">
              {folderSessions.length}
            </Badge>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                className="shrink-0"
                data-testid={`button-folder-menu-${folder.id}`}
                title="Folder options"
              >
                <MoreVertical className="h-3 w-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onClick={() => onRename(folder)} data-testid={`menu-rename-folder-${folder.id}`}>
                <Pencil className="h-4 w-4 mr-2" /> Rename Folder
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger data-testid={`menu-move-folder-${folder.id}`}>
                  <FolderInput className="h-4 w-4 mr-2" /> Move to Folder
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent collisionPadding={8}>
                  {folder.parentFolderId && (
                    <DropdownMenuItem onClick={() => onMove(folder.id, null)} data-testid={`menu-folder-move-root-${folder.id}`}>
                      <X className="h-4 w-4 mr-2" /> Move to Root
                    </DropdownMenuItem>
                  )}
                  {moveTargets.map((target) => (
                    <DropdownMenuItem
                      key={target.id}
                      onClick={() => onMove(folder.id, target.id)}
                      data-testid={`menu-folder-move-to-${target.id}-${folder.id}`}
                    >
                      <Folder className="h-4 w-4 mr-2" /> {target.name}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive"
                onClick={() => onDelete(folder, folderSessions.length)}
                data-testid={`menu-delete-folder-${folder.id}`}
              >
                <Trash2 className="h-4 w-4 mr-2" /> Delete Folder
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <CollapsibleContent>
          <div className="space-y-2 mt-2">
            {childFolders.map((child) => (
              <DashboardFolderNode key={child.id} folder={child} visited={ancestorIds} {...{
                folders, folderedSessions, openFolders, isSearching, onToggle,
                onRename, onMove, onDelete, renderSession,
              }} />
            ))}
            {folderSessions.length === 0 && childFolders.length === 0 ? (
              <p className="text-xs text-muted-foreground py-2 pl-2">No sessions in this folder</p>
            ) : (
              folderSessions.map((session) => renderSession(session))
            )}
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}
