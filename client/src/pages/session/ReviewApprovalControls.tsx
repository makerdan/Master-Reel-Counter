import * as React from "react";
import { Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

export function ReviewApprovalButton({
  pending, blockedByFlaggedPin, onApprove,
}: {
  pending: boolean;
  blockedByFlaggedPin: boolean;
  onApprove: () => void;
}) {
  return (
    <Button
      variant="default" className="flex-1"
      onClick={onApprove}
      disabled={pending || blockedByFlaggedPin}
      aria-describedby={blockedByFlaggedPin ? "text-approve-blocked" : undefined}
      data-testid="button-approve"
    >
      {pending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Check className="h-4 w-4 mr-1" />}
      Approve
    </Button>
  );
}

export function ReviewApprovalNotice({ blockedByFlaggedPin }: { blockedByFlaggedPin: boolean }) {
  if (!blockedByFlaggedPin) return null;
  return (
    <p id="text-approve-blocked" className="text-center text-sm text-muted-foreground" data-testid="text-approve-blocked">
      Un-flag the linked pin before approving this reel.
    </p>
  );
}
