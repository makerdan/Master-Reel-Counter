import { ToastAction } from "@/components/ui/toast";

export function createDashboardExportRetryAction(onRetry: () => void) {
  return <ToastAction altText="Try again" onClick={onRetry}>Try Again</ToastAction>;
}
