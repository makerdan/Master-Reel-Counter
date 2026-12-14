import * as React from "react";
import { Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

export function ReviewApprovalButton({
  pending, blockedByFlaggedPin, blockedByFlaggedReview, onApprove,
}: {
  pending: boolean;
  blockedByFlaggedPin: boolean;
  blockedByFlaggedReview: boolean;
  onApprove: () => void;
}) {
  const describedBy = [
    blockedByFlaggedPin && "text-approve-blocked",
    blockedByFlaggedReview && "text-approve-review-blocked",
  ].filter(Boolean).join(" ") || undefined;

  return (
    <Button
      variant="default" className="flex-1"
      onClick={onApprove}
      disabled={pending || blockedByFlaggedPin || blockedByFlaggedReview}
      aria-describedby={describedBy}
      data-testid="button-approve"
    >
      {pending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Check className="h-4 w-4 mr-1" />}
      Approve
    </Button>
  );
}

export function ReviewApprovalNotice({
  blockedByFlaggedPin, blockedByFlaggedReview,
}: {
  blockedByFlaggedPin: boolean;
  blockedByFlaggedReview: boolean;
}) {
  if (!blockedByFlaggedPin && !blockedByFlaggedReview) return null;
  return (
    <>
      {blockedByFlaggedPin && (
        <p id="text-approve-blocked" className="text-center text-sm text-muted-foreground" data-testid="text-approve-blocked">
          Un-flag the linked pin before approving this reel.
        </p>
      )}
      {blockedByFlaggedReview && (
        <p id="text-approve-review-blocked" className="text-center text-sm text-muted-foreground" data-testid="text-approve-review-blocked">
          Un-flag this reel before approving it.
        </p>
      )}
    </>
  );
}
