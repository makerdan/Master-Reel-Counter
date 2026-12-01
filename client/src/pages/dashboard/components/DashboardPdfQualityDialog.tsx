import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type DashboardPdfQualityDialogProps = {
  open: boolean;
  quality: "full" | "standard";
  layout: "standard" | "exploded";
  onQualityChange: (quality: "full" | "standard") => void;
  waiting: boolean;
  progress: { done: number; total: number } | null;
  onCancel: () => void;
  onConfirm: () => void;
};

export function DashboardPdfQualityDialog({
  open,
  quality,
  layout,
  onQualityChange,
  waiting,
  progress,
  onCancel,
  onConfirm,
}: DashboardPdfQualityDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) onCancel(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{layout === "exploded" ? "Exploded PDF Export Quality" : "PDF Export Quality"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 py-2">
          {(["full", "standard"] as const).map((option) => (
            <button
              key={option}
              onClick={() => onQualityChange(option)}
              className={`w-full text-left rounded-lg border-2 p-4 transition-colors ${
                quality === option
                  ? "border-orange-500 bg-orange-50 dark:bg-orange-950/30"
                  : "border-border hover:border-muted-foreground/40"
              }`}
              data-testid={`button-dashboard-pdf-quality-${option}`}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-sm">
                  {option === "full" ? "Full Quality" : "Standard"}
                </span>
                {option === "full" && (
                  <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-orange-100 dark:bg-orange-900/40 text-orange-700 dark:text-orange-300 uppercase tracking-wide">
                    Recommended
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                {option === "full"
                  ? "Original resolution — best for auditing reel labels"
                  : "1600 px wide — faster download, smaller file"}
              </p>
            </button>
          ))}
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={onCancel} data-testid="button-dashboard-pdf-quality-cancel">
            Cancel
          </Button>
          <Button
            onClick={onConfirm}
            disabled={waiting}
            className="bg-orange-600 hover:bg-orange-700 text-white"
            data-testid="button-dashboard-pdf-quality-confirm"
          >
            {waiting ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                {progress && progress.total > 0
                  ? `Generating… ${progress.done} of ${progress.total}`
                  : "Generating…"}
              </>
            ) : (
              "Export"
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
