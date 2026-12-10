import { AlertTriangle, Loader2, Check, ChevronDown, FileText, Globe, Trash2, RefreshCw, Users, UserCheck, UserX, Activity, Wrench, Brain, TrendingUp, Database } from "lucide-react";
import { BarChart, Bar, XAxis, YAxis, Tooltip as RechartsTooltip, ResponsiveContainer, Cell } from "recharts";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { PullToRefresh } from "@/components/PullToRefresh";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";
import { TabsContent } from "@/components/ui/tabs";
import { SWEEP_MIN_AGE_DAYS_KEY, readKey, writeKey } from "@/lib/storageKeys";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { USER_CAPABILITIES, type UserCapability } from "@shared/models/auth";
import { fetchAdminResource, isRetryableOwnerFailure } from "./admin-utils";
import SharedWireCatalogs from "./SharedWireCatalogs";
import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const USER_CAPABILITY_LABELS: Record<UserCapability, string> = {
  session_create: "Create sessions",
  session_delete: "Delete sessions",
  exports: "Export reports",
  photo_management: "Manage photos",
  ai_scanning: "Use AI scanning",
  collaborator_management: "Manage collaborators",
  statistics: "View statistics",
  account_settings: "Manage account settings",
};

const ADMIN_SELECTABLE_AI_MODELS = [
  { id: "Claude-Sonnet-4.6", label: "Claude-Sonnet-4.6" },
  { id: "Gemini-3-Flash", label: "Gemini-3-Flash" },
  { id: "GPT-4.1-mini", label: "GPT-4.1-mini" },
  { id: "GPT-4.1", label: "GPT-4.1" },
  { id: "Gemini-3.1-Pro", label: "Gemini-3.1-Pro" },
] as const;

export interface AdminTabProps { identityId: string | null | undefined; activeTab: string; isAdmin: boolean; refreshDisabled?: boolean; }

function formatAdminBytes(b: number) {
  if (b === 0) return "0 B";
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function AdminReadState({
  testId,
  label,
  isLoading,
  isError,
  isFetching,
  onRetry,
  children,
}: {
  testId: string;
  label: string;
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  onRetry: () => void;
  children: ReactNode;
}) {
  const [retryRequested, setRetryRequested] = useState(false);
  const isRetrying = retryRequested && isFetching;

  useEffect(() => {
    if (!isFetching) setRetryRequested(false);
  }, [isFetching]);

  if (isError || isRetrying) {
    return (
      <div
        className="flex items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
        role={isRetrying ? "status" : "alert"}
        data-testid={`${testId}-${isRetrying ? "retrying" : "error"}`}
      >
        <span>
          {isRetrying
            ? `Retrying ${label}…`
            : `We couldn’t load ${label}. Check your connection and try again.`}
        </span>
        <Button
          size="sm"
          variant="outline"
          className="shrink-0"
          onClick={() => {
            setRetryRequested(true);
            onRetry();
          }}
          disabled={isFetching}
          data-testid={`button-retry-${testId}`}
        >
          {isRetrying ? <><Loader2 className="h-4 w-4 animate-spin" /> Retrying…</> : "Retry"}
        </Button>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status" data-testid={`${testId}-loading`}>
        <Loader2 className="h-4 w-4 animate-spin" /> Loading {label}...
      </div>
    );
  }

  return <>{children}</>;
}

export default function AdminTab(props: AdminTabProps) {
  const { identityId, activeTab, isAdmin } = props;
  const isOwnerUser = isAdmin;
  const { toast } = useToast();


  const { data: globalUsage } = useQuery<{
    totalBytes: number;
    totalPhotoCount: number;
    distinctUserCount: number;
    stalledIntentCount: number;
    stalledIntentsByUser: Array<{
      userId: string;
      displayName: string;
      count: number;
      oldestAgeMinutes: number;
    }>;
  }>({
    queryKey: ["/api/storage/global-usage"],
    queryFn: async () => {
      const res = await fetch("/api/storage/global-usage", { credentials: "include" });
      if (!res.ok) throw new Error("Not authorized");
      return res.json();
    },
    retry: false,
  });


  const {
    data: adminUsers = [],
    isLoading: adminUsersLoading,
    error: adminUsersError,
    refetch: refetchAdminUsers,
  } = useQuery<any[]>({
    queryKey: ["/api/admin/users"],
    queryFn: () => fetchAdminResource<any[]>("/api/admin/users"),
    enabled: isAdmin,
    retry: false,
  });


  const {
    data: rejectedCountData,
    isLoading: rejectedCountLoading,
    error: rejectedCountError,
    refetch: refetchRejectedCount,
  } = useQuery<{ count: number }>({
    queryKey: ["/api/admin/rejected-users/count"],
    queryFn: () => fetchAdminResource<{ count: number }>("/api/admin/rejected-users/count"),
    enabled: isAdmin,
    retry: false,
  });


  const fixIntegrity = useMutation({
    mutationFn: async (checkId: string) => {
      const res = await apiRequest("POST", `/api/admin/integrity-fix/${checkId}`);
      return res.json() as Promise<{ fixed: number }>;
    },
    onSuccess: (data, checkId) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/integrity-checks"] });
      toast({ title: "Fix applied", description: `Repaired ${data.fixed} row${data.fixed !== 1 ? "s" : ""} for ${checkId}.` });
    },
    onError: () => {
      toast({ title: "Fix failed", variant: "destructive" });
    },
  });


  const { data: integrityData, isLoading: integrityLoading, refetch: refetchIntegrity } = useQuery<{
    checks: Array<{ id: string; label: string; description: string; count: number; fixable?: boolean }>;
  }>({
    queryKey: ["/api/admin/integrity-checks"],
    queryFn: async () => {
      const res = await fetch("/api/admin/integrity-checks", { credentials: "include" });
      if (!res.ok) throw new Error("Not authorized");
      return res.json();
    },
    enabled: isAdmin,
    staleTime: 60_000,
    retry: false,
  });


  const { data: crashData, isLoading: crashDataLoading } = useQuery<{
    count: number;
    crashes: Array<{
      timestamp: string;
      type: "uncaughtException" | "unhandledRejection";
      fatal: boolean;
      message: string;
      stack?: string;
    }>;
    pinRetryStats: {
      commitRetries: number;
      draftRetries: number;
      total: number;
      since: string;
      buckets: Array<{ minute: number; commitRetries: number; draftRetries: number; total: number }>;
    };
  }>({
    queryKey: ["/api/admin/crashes"],
    queryFn: async () => {
      const res = await fetch("/api/admin/crashes", { credentials: "include" });
      if (!res.ok) throw new Error("Not authorized");
      return res.json();
    },
    enabled: isAdmin,
    staleTime: 30_000,
    retry: false,
  });


  const {
    data: adminSummary,
    isLoading: adminSummaryLoading,
    isError: adminSummaryError,
    isFetching: adminSummaryFetching,
    refetch: refetchAdminSummary,
  } = useQuery<{
    totalUsers: number;
    newUsersWeek: number;
    newUsersMonth: number;
    totalSessions: number;
    totalEntries: number;
    totalPhotos: number;
  }>({
    queryKey: ["/api/admin/summary"],
    queryFn: async () => {
      const res = await fetch("/api/admin/summary", { credentials: "include" });
      if (!res.ok) throw new Error("Not authorized");
      return res.json();
    },
    enabled: isAdmin,
    staleTime: 60_000,
    retry: false,
  });


  const {
    data: aiUsageData,
    isLoading: aiUsageLoading,
    isError: aiUsageError,
    isFetching: aiUsageFetching,
    refetch: refetchAiUsage,
  } = useQuery<{
    totalRequests: number;
    totalPromptTokens: number;
    totalCompletionTokens: number;
    byFeature: Array<{ feature: string; requests: number; promptTokens: number; completionTokens: number }>;
    byUser: Array<{ userId: string | null; displayName: string; requests: number; tokens: number }>;
    dailyTrend: Array<{ date: string; requests: number }>;
  }>({
    queryKey: ["/api/admin/ai-usage"],
    queryFn: async () => {
      const res = await fetch("/api/admin/ai-usage", { credentials: "include" });
      if (!res.ok) throw new Error("Not authorized");
      return res.json();
    },
    enabled: isAdmin,
    staleTime: 60_000,
    retry: false,
  });


  const { data: aiHealthData } = useQuery<{
    configured: boolean;
    availability: "unknown";
    models: Array<{
      id: string;
      label: string;
      enabled: boolean;
      availability: "unknown";
    }>;
  }>({
    queryKey: ["/api/admin/ai-health"],
    queryFn: async () => {
      const res = await fetch("/api/admin/ai-health", { credentials: "include" });
      if (!res.ok) throw new Error("Not authorized");
      return res.json();
    },
    enabled: isAdmin,
    staleTime: 30_000,
    retry: false,
  });

  type AdminAiModelOption = {
    id: string;
    label: string;
    supported: boolean;
    disabledReason: string | null;
  };
  type AdminAiModelsResponse = {
    scanModelId: string;
    helpChatModelId: string;
    updatedAt: string | null;
    defaults: { scanModelId: string; helpChatModelId: string };
    features: {
      scan: { models: AdminAiModelOption[] };
      helpChat: { models: AdminAiModelOption[] };
    };
  };

  const {
    data: aiModelsData,
    isLoading: aiModelsLoading,
    isError: aiModelsError,
    isFetching: aiModelsFetching,
    refetch: refetchAiModels,
  } = useQuery<AdminAiModelsResponse>({
    queryKey: ["/api/admin/ai-models"],
    queryFn: () => fetchAdminResource<AdminAiModelsResponse>("/api/admin/ai-models"),
    enabled: isAdmin,
    staleTime: 30_000,
    retry: false,
  });

  const [selectedScanModel, setSelectedScanModel] = useState<string>("");
  const [selectedHelpChatModel, setSelectedHelpChatModel] = useState<string>("");
  const [aiModelsSaveError, setAiModelsSaveError] = useState<string | null>(null);
  const [aiModelsSavedMessage, setAiModelsSavedMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!aiModelsData) return;
    setSelectedScanModel(aiModelsData.scanModelId);
    setSelectedHelpChatModel(aiModelsData.helpChatModelId);
  }, [aiModelsData]);

  const updateAiModels = useMutation({
    mutationFn: async (payload: { scanModelId: string; helpChatModelId: string }) => {
      const res = await apiRequest("PATCH", "/api/admin/ai-models", payload);
      return res.json() as Promise<AdminAiModelsResponse>;
    },
    onSuccess: (updated) => {
      setAiModelsSaveError(null);
      setAiModelsSavedMessage("AI model selections saved app-wide.");
      queryClient.setQueryData(["/api/admin/ai-models"], updated);
      setSelectedScanModel(updated.scanModelId);
      setSelectedHelpChatModel(updated.helpChatModelId);
      toast({
        title: "AI models updated",
        description: `Scan: ${updated.scanModelId} · Help Chat: ${updated.helpChatModelId}`,
      });
    },
    onError: (error: unknown) => {
      setAiModelsSavedMessage(null);
      const message = error instanceof Error && error.message
        ? error.message.replace(/^\d+:\s*/, "")
        : "Failed to save AI model selections.";
      setAiModelsSaveError(message);
      toast({
        title: "Failed to save AI models",
        description: message,
        variant: "destructive",
      });
    },
  });


  const {
    data: pageViewData,
    isLoading: pageViewLoading,
    isError: pageViewError,
    isFetching: pageViewFetching,
    refetch: refetchPageViews,
  } = useQuery<{
    totalViews: number;
    uniqueVisitorsToday: number;
    byPath: Array<{ path: string; views: number }>;
    dailyTrend: Array<{ date: string; views: number }>;
  }>({
    queryKey: ["/api/admin/page-views"],
    queryFn: async () => {
      const res = await fetch("/api/admin/page-views", { credentials: "include" });
      if (!res.ok) throw new Error("Not authorized");
      return res.json();
    },
    enabled: isAdmin,
    staleTime: 60_000,
    retry: false,
  });


  const {
    data: adminFeedback,
    isLoading: adminFeedbackLoading,
    isError: adminFeedbackError,
    isFetching: adminFeedbackFetching,
    refetch: refetchAdminFeedback,
  } = useQuery<Array<{
    id: number;
    topic: string;
    message: string;
    page: string | null;
    status: string;
    createdAt: string;
  }>>({
    queryKey: ["/api/admin/feedback"],
    queryFn: async () => {
      const res = await fetch("/api/admin/feedback", { credentials: "include" });
      if (!res.ok) throw new Error("Not authorized");
      return res.json();
    },
    enabled: isAdmin,
    staleTime: 60_000,
    retry: false,
  });


  const { data: pdfJobsData } = useQuery<{
    activeCount: number;
    completedCount: number;
    totalBufferBytes: number;
    oldestJobAgeMs: number | null;
    jobs: Array<{ id: string; createdAt: number; complete: boolean; completedAt?: number }>;
  }>({
    queryKey: ["/api/admin/pdf-jobs"],
    queryFn: async () => {
      const res = await fetch("/api/admin/pdf-jobs", { credentials: "include" });
      if (!res.ok) throw new Error("Not authorized");
      return res.json();
    },
    enabled: isAdmin,
    staleTime: 15_000,
    refetchInterval: 15_000,
    retry: false,
  });


  const [confirmClearCrashesOpen, setConfirmClearCrashesOpen] = useState(false);

  const [confirmClearIntent, setConfirmClearIntent] = useState<{ userId: string; displayName: string; count: number } | null>(null);

  const [confirmClearRejectedOpen, setConfirmClearRejectedOpen] = useState(false);

  const [confirmRemoveStaleJobsOpen, setConfirmRemoveStaleJobsOpen] = useState(false);


  const PDF_STALE_MS = 15 * 60 * 1000;


  const removeStaleJobs = useMutation({
    mutationFn: async () => {
      const now = Date.now();
      const staleJobs = (pdfJobsData?.jobs ?? []).filter(
        (j) => !j.complete && now - j.createdAt >= PDF_STALE_MS,
      );
      const results = await Promise.allSettled(
        staleJobs.map((j) => apiRequest("DELETE", `/api/admin/pdf-jobs/${j.id}`)),
      );
      const succeeded = results.filter((r) => r.status === "fulfilled").length;
      const failed = results.filter((r) => r.status === "rejected").length;
      return { succeeded, failed };
    },
    onSuccess: ({ succeeded, failed }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/pdf-jobs"] });
      if (failed > 0) {
        toast({
          title: `Removed ${succeeded} job${succeeded !== 1 ? "s" : ""}, ${failed} already gone`,
        });
      } else {
        toast({ title: `Removed ${succeeded} stale PDF job${succeeded !== 1 ? "s" : ""}` });
      }
    },
    onError: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/pdf-jobs"] });
      toast({ title: "Failed to remove stale jobs", variant: "destructive" });
    },
  });


  const clearCrashes = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("DELETE", "/api/admin/crashes");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/crashes"] });
      toast({ title: "Crash history cleared" });
    },
    onError: () => {
      toast({ title: "Failed to clear crash history", variant: "destructive" });
    },
  });


  const toggleApproval = useMutation({
    mutationFn: async ({ userId, approved }: { userId: string; approved: boolean }) => {
      const res = await apiRequest("PATCH", `/api/admin/users/${userId}/approval`, { approved });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/rejected-users/count"] });
      toast({ title: "User approval updated" });
    },
    onError: () => {
      toast({ title: "Failed to update approval", variant: "destructive" });
    },
  });


  const updateCapabilities = useMutation({
    mutationFn: async ({
      userId,
      capability,
      enabled,
    }: { userId: string; capability: UserCapability; enabled: boolean }) => {
      const res = await apiRequest("PATCH", `/api/admin/users/${userId}/capabilities`, {
        [capability]: enabled,
      });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      toast({ title: "User permissions updated" });
    },
    onError: () => {
      toast({ title: "Failed to update user permissions", variant: "destructive" });
    },
  });


  const rejectUser = useMutation({
    mutationFn: async (userId: string) => {
      const res = await apiRequest("DELETE", `/api/admin/users/${userId}`);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/rejected-users/count"] });
      toast({ title: "User rejected" });
    },
    onError: () => {
      toast({ title: "Failed to reject user", variant: "destructive" });
    },
  });


  const clearRejected = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/users/clear-rejected");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/rejected-users/count"] });
      toast({ title: "Block list cleared", description: "Previously rejected users can now sign in again." });
    },
    onError: () => {
      toast({ title: "Failed to clear block list", variant: "destructive" });
    },
  });


  const [sweepPage, setSweepPage] = useState(0);

  const [sweepDeleted, setSweepDeleted] = useState(0);

  const [sweepMinAgeDays, setSweepMinAgeDays] = useState(() => {
    const stored = readKey(SWEEP_MIN_AGE_DAYS_KEY);
    const parsed = parseInt(stored ?? "", 10);
    return !isNaN(parsed) && parsed >= 1 && parsed <= 365 ? parsed : 7;
  });


  const sweepOrphans = useMutation({
    mutationFn: async () => {
      type SweepResult = { scanned: number; deleted: number; skipped: number; errors: number; nextPageToken: string | null; minAgeDays: number };
      let pageToken: string | null = null;
      let page = 0;
      const totals = { scanned: 0, deleted: 0, skipped: 0, errors: 0, minAgeDays: 0 };
      do {
        page++;
        setSweepPage(page);
        setSweepDeleted(totals.deleted);
        const res = await apiRequest("POST", "/api/admin/sweep-legacy-orphans", { minAgeDays: sweepMinAgeDays, ...(pageToken ? { pageToken } : {}) });
        const data: SweepResult = await res.json();
        totals.scanned += data.scanned;
        totals.deleted += data.deleted;
        totals.skipped += data.skipped;
        totals.errors += data.errors;
        totals.minAgeDays = data.minAgeDays;
        pageToken = data.nextPageToken;
      } while (pageToken !== null);
      return totals;
    },
    onSuccess: (data) => {
      setSweepPage(0);
      setSweepDeleted(0);
      const remaining = data.errors;
      toast({
        title: "Orphan sweep complete",
        description: `Scanned ${data.scanned}, deleted ${data.deleted}, skipped ${data.skipped}. Remaining: ${remaining}.`,
      });
    },
    onError: () => {
      setSweepPage(0);
      setSweepDeleted(0);
      toast({ title: "Orphan sweep failed", variant: "destructive" });
    },
  });


  const clearStalledIntents = useMutation({
    mutationFn: (userId: string) =>
      apiRequest("DELETE", `/api/admin/stalled-intents/${encodeURIComponent(userId)}`).then(
        (res) => res.json() as Promise<{ cleared: number }>
      ),
    onSuccess: (data) => {
      toast({
        title: "Stalled intents cleared",
        description: `Removed ${data.cleared} stalled upload intent${data.cleared !== 1 ? "s" : ""}.`,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/storage/global-usage"] });
    },
    onError: () => {
      toast({ title: "Failed to clear stalled intents", variant: "destructive" });
    },
  });

  const refreshAdmin = async () => {
    const adminRefreshKeys = new Set([
      "/api/storage/global-usage",
      "/api/admin/users",
      "/api/admin/rejected-users/count",
      "/api/admin/integrity-checks",
      "/api/admin/crashes",
      "/api/admin/summary",
      "/api/admin/ai-usage",
      "/api/admin/ai-health",
      "/api/admin/ai-models",
      "/api/admin/page-views",
      "/api/admin/feedback",
      "/api/admin/pdf-jobs",
      "/api/shared-wire-catalogs",
    ]);
    await queryClient.refetchQueries({
      type: "active",
      predicate: ({ queryKey }) => adminRefreshKeys.has(String(queryKey[0])),
    }, { throwOnError: true });
  };

  const adminRefreshDisabled = Boolean(
    props.refreshDisabled ||
    confirmClearCrashesOpen ||
    confirmClearIntent !== null ||
    confirmClearRejectedOpen ||
    confirmRemoveStaleJobsOpen ||
    fixIntegrity.isPending ||
    removeStaleJobs.isPending ||
    clearCrashes.isPending ||
    toggleApproval.isPending ||
    updateCapabilities.isPending ||
    rejectUser.isPending ||
    clearRejected.isPending ||
    sweepOrphans.isPending ||
    clearStalledIntents.isPending
  );

  return (
    <>
          {isOwnerUser && adminUsersLoading && (
            <TabsContent value="admin" className="mt-6">
              <div className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="admin-users-loading">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading users...
              </div>
            </TabsContent>
          )}
          {isAdmin && (
            <TabsContent value="admin" className="mt-6">
              <PullToRefresh
                onRefresh={refreshAdmin}
                disabled={adminRefreshDisabled}
                testId="button-refresh-admin"
              >
              <div className="space-y-6">
              <p className="text-sm text-muted-foreground">
                System health, user management, and storage operations.
              </p>

              {/* Stat summary row */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3" data-testid="admin-stat-summary">
                <div className="rounded-lg border bg-card p-3 space-y-0.5">
                  <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">Users</p>
                  <p className="text-2xl font-mono font-bold leading-tight" data-testid="stat-user-count">{adminUsers.length}</p>
                  {(() => {
                    const pending = adminUsers.filter((u: any) => !u.approved && !u.rejected).length;
                    return pending > 0 ? (
                      <p className="text-[10px] text-amber-500 font-medium" data-testid="stat-pending-count">{pending} pending</p>
                    ) : null;
                  })()}
                </div>
                <div className="rounded-lg border bg-card p-3 space-y-0.5">
                  <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">Storage</p>
                  <p className="text-2xl font-mono font-bold leading-tight" data-testid="stat-global-storage">
                    {globalUsage ? formatAdminBytes(globalUsage.totalBytes) : "—"}
                  </p>
                  {globalUsage && (
                    <p className="text-[10px] text-muted-foreground">{globalUsage.totalPhotoCount} photo{globalUsage.totalPhotoCount !== 1 ? "s" : ""}</p>
                  )}
                </div>
                <div className="rounded-lg border bg-card p-3 space-y-0.5">
                  <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">Crashes</p>
                  <p className={`text-2xl font-mono font-bold leading-tight ${crashData && crashData.count > 0 ? "text-destructive" : ""}`} data-testid="stat-crash-count">
                    {crashData ? crashData.count : "—"}
                  </p>
                  {crashData && crashData.count > 0 && (
                    <p className="text-[10px] text-destructive font-medium">needs review</p>
                  )}
                </div>
                <div className="rounded-lg border bg-card p-3 space-y-0.5">
                  <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">Integrity</p>
                  {(() => {
                      const issues = integrityData ? integrityData.checks.filter((c: any) => c.count > 0).length : null;
                    return (
                      <>
                        <p className={`text-2xl font-mono font-bold leading-tight ${issues !== null && issues > 0 ? "text-destructive" : ""}`} data-testid="stat-integrity-issues">
                          {issues !== null ? issues : "—"}
                        </p>
                        {issues !== null && issues > 0
                          ? <p className="text-[10px] text-destructive font-medium">issue{issues !== 1 ? "s" : ""}</p>
                          : issues === 0 ? <p className="text-[10px] text-green-600 dark:text-green-400 font-medium">healthy</p> : null}
                      </>
                    );
                  })()}
                </div>
              </div>

              <SharedWireCatalogs />

              <Card data-testid="card-admin-feedback">
                <CardHeader>
                  <CardTitle className="text-base">Recent Feedback</CardTitle>
                </CardHeader>
                <CardContent>
                  <AdminReadState
                    testId="admin-feedback"
                    label="recent feedback"
                    isLoading={adminFeedbackLoading}
                    isError={adminFeedbackError}
                    isFetching={adminFeedbackFetching}
                    onRetry={() => void refetchAdminFeedback()}
                  >
                    {!adminFeedback?.length ? (
                      <p className="text-sm text-muted-foreground" data-testid="admin-feedback-empty">No feedback received in the retained window.</p>
                    ) : (
                      <div className="space-y-2" role="table" aria-label="Recent feedback">
                        {adminFeedback.slice(0, 20).map((item: any) => (
                          <div key={item.id} className="rounded-md border p-2 text-sm" role="row">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium">{item.topic.replaceAll("_", " ")}</span>
                              <Badge variant="outline">{item.status}</Badge>
                            </div>
                            <p className="mt-1 text-muted-foreground break-words">{item.message}</p>
                            {item.page && <p className="mt-1 text-xs text-muted-foreground">{item.page}</p>}
                          </div>
                        ))}
                      </div>
                    )}
                  </AdminReadState>
                </CardContent>
              </Card>

              {/* Manage Users */}
              <Card data-testid="card-manage-users">
                <CardHeader>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Users className="h-5 w-5 text-primary" />
                      <CardTitle className="text-base">Manage Users</CardTitle>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs shrink-0"
                      onClick={() => setConfirmClearRejectedOpen(true)}
                      disabled={
                        clearRejected.isPending ||
                        rejectedCountLoading ||
                        !rejectedCountData ||
                        Boolean(rejectedCountError)
                      }
                      data-testid="button-clear-rejected"
                    >
                      {clearRejected.isPending ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
                      Clear Block List
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    Approve or reject users who have signed in. Only approved users can access the app.
                  </p>
                  {rejectedCountLoading ? (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="rejected-count-loading">
                      <Loader2 className="h-3 w-3 animate-spin" /> Loading blocked-user count...
                    </div>
                  ) : rejectedCountError ? (
                    <div className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs" data-testid="rejected-count-error">
                      <span>We couldn’t load the block-list count, so clearing it is temporarily unavailable.</span>
                      {isRetryableOwnerFailure(rejectedCountError, isOwnerUser) && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 shrink-0"
                          onClick={() => void refetchRejectedCount()}
                          data-testid="button-retry-rejected-count"
                        >
                          Retry
                        </Button>
                      )}
                    </div>
                  ) : null}
                </CardHeader>
                <CardContent className="space-y-3">
                  {adminUsersLoading ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" /> Loading users...
                    </div>
                  ) : adminUsers.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No users registered yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {adminUsers.map((u: any) => {
                        const isOwner = u.id === identityId;
                        return (
                          <div
                            key={u.id}
                            className="flex flex-col gap-3 p-3 rounded-lg border bg-card"
                            data-testid={`row-user-${u.id}`}
                          >
                            <div className="flex items-center justify-between gap-3">
                              <div className="flex items-center gap-3 min-w-0">
                                <Avatar className="h-8 w-8">
                                  {u.profileImageUrl ? (
                                    <AvatarImage src={u.profileImageUrl} alt={u.firstName || u.id} />
                                  ) : null}
                                  <AvatarFallback className="text-xs">
                                    {(u.firstName || u.id).charAt(0).toUpperCase()}
                                  </AvatarFallback>
                                </Avatar>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="text-sm font-medium truncate" data-testid={`text-username-${u.id}`}>
                                      {u.firstName || u.id}{u.lastName ? ` ${u.lastName}` : ""}
                                    </span>
                                    {isOwner && (
                                      <Badge variant="secondary" className="text-[10px] px-1.5 py-0">Owner</Badge>
                                    )}
                                    <Badge variant="outline" className="text-[10px] px-1.5 py-0" data-testid={`badge-role-${u.id}`}>
                                      {u.role || "User"}
                                    </Badge>
                                  </div>
                                  {u.email && (
                                    <span className="text-xs text-muted-foreground truncate block">{u.email}</span>
                                  )}
                                </div>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                {isOwner ? (
                                  <Badge className="bg-green-600 text-white text-xs">Approved</Badge>
                                ) : u.approved ? (
                                  <>
                                    <Badge className="bg-green-600 text-white text-xs" data-testid={`badge-approved-${u.id}`}>
                                      Approved
                                    </Badge>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      className="h-7 text-xs text-red-600 border-red-200 hover:bg-red-50 dark:border-red-800 dark:hover:bg-red-950"
                                      onClick={() => rejectUser.mutate(u.id)}
                                      disabled={rejectUser.isPending}
                                      data-testid={`button-reject-${u.id}`}
                                    >
                                      <UserX className="h-3 w-3 mr-1" />
                                      Reject
                                    </Button>
                                  </>
                                ) : u.rejected ? (
                                  <Badge variant="outline" className="text-xs text-red-600 border-red-300 dark:text-red-400 dark:border-red-700" data-testid={`badge-rejected-${u.id}`}>
                                    Rejected
                                  </Badge>
                                ) : (
                                  <>
                                    <Badge variant="outline" className="text-xs text-amber-600 border-amber-300 dark:text-amber-400 dark:border-amber-700" data-testid={`badge-pending-${u.id}`}>
                                      Pending
                                    </Badge>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      className="h-7 text-xs text-green-600 border-green-200 hover:bg-green-50 dark:border-green-800 dark:hover:bg-green-950"
                                      onClick={() => toggleApproval.mutate({ userId: u.id, approved: true })}
                                      disabled={toggleApproval.isPending}
                                      data-testid={`button-approve-${u.id}`}
                                    >
                                      <UserCheck className="h-3 w-3 mr-1" />
                                      Approve
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      className="h-7 text-xs text-red-600 border-red-200 hover:bg-red-50 dark:border-red-800 dark:hover:bg-red-950"
                                      onClick={() => rejectUser.mutate(u.id)}
                                      disabled={rejectUser.isPending}
                                      data-testid={`button-reject-pending-${u.id}`}
                                    >
                                      <UserX className="h-3 w-3 mr-1" />
                                      Reject
                                    </Button>
                                  </>
                                )}
                              </div>
                            </div>
                            {u.role === "Admin" ? (
                              <p className="text-xs text-muted-foreground border-t pt-2">
                                Admins always have full administration access.
                              </p>
                            ) : (
                              <div className="border-t pt-3">
                                <p className="text-xs text-muted-foreground mb-2">
                                  Approved Users can view and edit assigned sessions, upload photos, and enter inventory. Enable additional access as needed.
                                </p>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-2">
                                  {USER_CAPABILITIES.map((capability) => (
                                    <label key={capability} className="flex items-center justify-between gap-3 text-xs">
                                      <span>{USER_CAPABILITY_LABELS[capability]}</span>
                                      <Switch
                                        checked={u.capabilities?.[capability] === true}
                                        onCheckedChange={(enabled) => updateCapabilities.mutate({
                                          userId: u.id,
                                          capability,
                                          enabled,
                                        })}
                                        disabled={updateCapabilities.isPending}
                                        aria-label={`${USER_CAPABILITY_LABELS[capability]} for ${u.firstName || u.id}`}
                                        data-testid={`switch-capability-${capability}-${u.id}`}
                                      />
                                    </label>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Storage Operations */}
              {globalUsage && (() => {
                const STORAGE_LIMIT = 10 * 1024 * 1024 * 1024;
                const pct = Math.min((globalUsage.totalBytes / STORAGE_LIMIT) * 100, 100);
                return (
                  <Card data-testid="card-global-storage">
                    <CardHeader>
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Globe className="h-5 w-5 text-primary" />
                          <CardTitle className="text-base">Storage Operations</CardTitle>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="flex items-center gap-1.5">
                            <div className="flex items-center gap-1 text-xs text-muted-foreground">
                              <span>Min age</span>
                              <input
                                type="number"
                                min={1}
                                max={365}
                                value={sweepMinAgeDays}
                                onChange={e => {
                                  const val = Math.min(365, Math.max(1, parseInt(e.target.value) || 1));
                                  setSweepMinAgeDays(val);
                                  writeKey(SWEEP_MIN_AGE_DAYS_KEY, String(val));
                                }}
                                disabled={sweepOrphans.isPending}
                                className="w-14 h-7 rounded border border-input bg-background px-2 text-xs font-mono text-center disabled:opacity-50"
                                data-testid="input-sweep-min-age"
                              />
                              <span>days</span>
                            </div>
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-8 text-xs"
                              onClick={() => sweepOrphans.mutate()}
                              disabled={sweepOrphans.isPending}
                              data-testid="button-sweep-orphans"
                            >
                              {sweepOrphans.isPending ? (
                                <>
                                  <Loader2 className="h-3 w-3 animate-spin mr-1" />
                                  {sweepPage > 1
                                    ? `Page ${sweepPage}, ${sweepDeleted.toLocaleString()} deleted…`
                                    : "Sweeping…"}
                                </>
                              ) : (
                                <>
                                  <Trash2 className="h-3 w-3 mr-1" />
                                  Sweep Legacy Orphans
                                </>
                              )}
                            </Button>
                          </div>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            onClick={() => queryClient.invalidateQueries({ queryKey: ["/api/storage/global-usage"] })}
                            data-testid="button-refresh-global-storage"
                          >
                            <RefreshCw className="h-4 w-4" />
                          </Button>
                          <Badge variant="secondary" data-testid="badge-owner">Owner</Badge>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div>
                        <div className="flex items-center justify-between text-sm mb-1.5">
                          <span className="font-medium" data-testid="text-global-storage-used">
                            {formatAdminBytes(globalUsage.totalBytes)} used
                          </span>
                          <span className="text-muted-foreground" data-testid="text-global-storage-limit">
                            {formatAdminBytes(10 * 1024 * 1024 * 1024)} limit
                          </span>
                        </div>
                        <Progress value={pct} className="h-2.5" data-testid="progress-global-storage" />
                        <p className="text-xs text-muted-foreground mt-1.5" data-testid="text-global-storage-details">
                          {globalUsage.totalPhotoCount} photo{globalUsage.totalPhotoCount !== 1 ? "s" : ""} across {globalUsage.distinctUserCount} user{globalUsage.distinctUserCount !== 1 ? "s" : ""}
                        </p>
                      </div>
                      {globalUsage.stalledIntentCount > 0 && (
                        <Collapsible data-testid="banner-stalled-intents">
                          <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 rounded-md">
                            <CollapsibleTrigger asChild>
                              <button className="flex items-center gap-2 w-full p-2.5 text-left" data-testid="btn-stalled-intents-expand">
                                <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />
                                <p className="text-xs text-amber-700 dark:text-amber-400 flex-1">
                                  <span className="font-medium">{globalUsage.stalledIntentCount} upload intent{globalUsage.stalledIntentCount !== 1 ? "s" : ""} older than 1 hour</span> — likely stalled and will be purged by the hourly cleanup job.
                                </p>
                                <ChevronDown className="h-3.5 w-3.5 text-amber-500 shrink-0 transition-transform [[data-state=open]_&]:rotate-180" />
                              </button>
                            </CollapsibleTrigger>
                            <CollapsibleContent>
                              <div className="px-2.5 pb-2.5">
                                <table className="w-full text-xs" data-testid="table-stalled-intents-by-user">
                                  <thead>
                                    <tr className="text-amber-600 dark:text-amber-500 border-t border-amber-200 dark:border-amber-800/50">
                                      <th className="text-left py-1.5 font-medium">User</th>
                                      <th className="text-right py-1.5 font-medium">Count</th>
                                      <th className="text-right py-1.5 font-medium">Oldest</th>
                                      <th className="py-1.5" />
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {(globalUsage.stalledIntentsByUser ?? []).map((row: any) => (
                                      <tr key={row.userId} className="border-t border-amber-100 dark:border-amber-900/40" data-testid={`row-stalled-user-${row.userId}`}>
                                        <td className="py-1 text-amber-700 dark:text-amber-400 font-medium truncate max-w-[140px]" title={row.displayName}>{row.displayName}</td>
                                        <td className="py-1 text-right text-amber-700 dark:text-amber-400 mono">{row.count}</td>
                                        <td className="py-1 text-right text-amber-600 dark:text-amber-500">
                                          {row.oldestAgeMinutes >= 60
                                            ? `${Math.floor(row.oldestAgeMinutes / 60)}h ${row.oldestAgeMinutes % 60}m`
                                            : `${row.oldestAgeMinutes}m`}
                                        </td>
                                        <td className="py-1 pl-2 text-right">
                                          <Button
                                            variant="ghost"
                                            size="sm"
                                            className="h-5 px-1.5 text-xs text-amber-700 dark:text-amber-400 hover:bg-amber-100 dark:hover:bg-amber-900/40 hover:text-amber-900 dark:hover:text-amber-200"
                                            onClick={() => setConfirmClearIntent({ userId: row.userId, displayName: row.displayName, count: row.count })}
                                            disabled={clearStalledIntents.isPending && clearStalledIntents.variables === row.userId}
                                            data-testid={`button-clear-stalled-${row.userId}`}
                                          >
                                            {clearStalledIntents.isPending && clearStalledIntents.variables === row.userId ? (
                                              <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                            ) : (
                                              "Clear"
                                            )}
                                          </Button>
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </CollapsibleContent>
                          </div>
                        </Collapsible>
                      )}
                      {pdfJobsData !== undefined && (
                        <>
                          <Separator />
                          <div className="space-y-1.5" data-testid="section-pdf-jobs">
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-1.5">
                                <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                                <span className="text-xs font-medium">PDF Export Jobs</span>
                              </div>
                              <div className="flex items-center gap-1">
                                {(() => {
                                  const now = Date.now();
                                  const staleCount = (pdfJobsData.jobs ?? []).filter(
                                    (j: any) => !j.complete && now - j.createdAt >= PDF_STALE_MS,
                                  ).length;
                                  return staleCount > 0 ? (
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      className="h-6 px-2 text-xs text-destructive hover:text-destructive"
                                      onClick={() => setConfirmRemoveStaleJobsOpen(true)}
                                      disabled={removeStaleJobs.isPending}
                                      data-testid="button-remove-stale-pdf-jobs"
                                    >
                                      {removeStaleJobs.isPending ? (
                                        <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                                      ) : (
                                        <Trash2 className="h-3 w-3 mr-1" />
                                      )}
                                      Force remove stale ({staleCount})
                                    </Button>
                                  ) : null;
                                })()}
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6"
                                  onClick={() => queryClient.invalidateQueries({ queryKey: ["/api/admin/pdf-jobs"] })}
                                  data-testid="button-refresh-pdf-jobs"
                                >
                                  <RefreshCw className="h-3 w-3" />
                                </Button>
                              </div>
                            </div>
                            <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground">
                              <span>Active</span>
                              <span className="text-right font-mono" data-testid="text-pdf-active-count">{pdfJobsData.activeCount}</span>
                              <span>Awaiting download</span>
                              <span className="text-right font-mono" data-testid="text-pdf-completed-count">{pdfJobsData.completedCount}</span>
                              <span>Buffer memory</span>
                              <span className="text-right font-mono" data-testid="text-pdf-buffer-bytes">
                                {pdfJobsData.totalBufferBytes === 0
                                  ? "—"
                                  : pdfJobsData.totalBufferBytes < 1024 * 1024
                                    ? `${(pdfJobsData.totalBufferBytes / 1024).toFixed(1)} KB`
                                    : `${(pdfJobsData.totalBufferBytes / (1024 * 1024)).toFixed(2)} MB`}
                              </span>
                              {pdfJobsData.oldestJobAgeMs !== null && (
                                <>
                                  <span>Oldest job</span>
                                  <span className="text-right font-mono" data-testid="text-pdf-oldest-age">
                                    {pdfJobsData.oldestJobAgeMs < 60_000
                                      ? `${Math.round(pdfJobsData.oldestJobAgeMs / 1000)}s`
                                      : `${Math.round(pdfJobsData.oldestJobAgeMs / 60_000)}m`}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </>
                      )}
                    </CardContent>
                  </Card>
                );
              })()}

              {/* AI Model Selection — App-wide Scan & Help Chat models */}
              <Card data-testid="card-ai-model-selection">
                <CardHeader>
                  <div className="flex items-center gap-2">
                    <Brain className="h-5 w-5 text-primary" />
                    <CardTitle className="text-base">AI Model Selection</CardTitle>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  <p className="text-xs text-muted-foreground">
                    Choose the app-wide Poe models for label scanning and Help Chat. Only models verified for each feature can be selected.
                  </p>
                  <AdminReadState
                    testId="admin-ai-models"
                    label="AI model settings"
                    isLoading={aiModelsLoading}
                    isError={aiModelsError}
                    isFetching={aiModelsFetching}
                    onRetry={() => refetchAiModels()}
                  >
                    {aiModelsData && (() => {
                      const scanOptions = aiModelsData.features.scan.models;
                      const helpChatOptions = aiModelsData.features.helpChat.models;
                      const scanDisabled = scanOptions.filter((opt) => !opt.supported);
                      const helpChatDisabled = helpChatOptions.filter((opt) => !opt.supported);
                      const scanValue = selectedScanModel || aiModelsData.scanModelId;
                      const helpChatValue = selectedHelpChatModel || aiModelsData.helpChatModelId;
                      const hasChanges =
                        scanValue !== aiModelsData.scanModelId ||
                        helpChatValue !== aiModelsData.helpChatModelId;
                      const selectedScanSupported = scanOptions.some(
                        (opt) => opt.id === scanValue && opt.supported,
                      );
                      const selectedHelpChatSupported = helpChatOptions.some(
                        (opt) => opt.id === helpChatValue && opt.supported,
                      );

                      return (
                        <div className="space-y-4">
                          <div className="grid gap-4 sm:grid-cols-2">
                            <div className="space-y-2">
                              <Label htmlFor="select-ai-model-scan" className="text-xs font-medium">
                                Scan Model
                              </Label>
                              <Select
                                value={scanValue}
                                onValueChange={(value) => {
                                  setSelectedScanModel(value);
                                  setAiModelsSaveError(null);
                                  setAiModelsSavedMessage(null);
                                }}
                                disabled={updateAiModels.isPending}
                              >
                                <SelectTrigger
                                  id="select-ai-model-scan"
                                  data-testid="select-ai-model-scan"
                                  aria-label="Scan Model"
                                >
                                  <SelectValue placeholder="Select Scan model" />
                                </SelectTrigger>
                                <SelectContent>
                                  {scanOptions.map((option) => (
                                    <SelectItem
                                      key={option.id}
                                      value={option.id}
                                      disabled={!option.supported}
                                      data-testid={`option-ai-model-scan-${option.id}`}
                                    >
                                      {option.label}{!option.supported ? " (Unsupported for Scan)" : ""}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <p className="text-[11px] text-muted-foreground">
                                Applies to photo and session label scanning for all users.
                              </p>
                              {scanDisabled.length > 0 && (
                                <div
                                  className="rounded-md bg-muted/50 px-2.5 py-2 text-[11px] text-muted-foreground space-y-1"
                                  data-testid="text-ai-model-scan-disabled-note"
                                >
                                  {scanDisabled.map((opt) => (
                                    <p key={opt.id}>
                                      <span className="font-medium text-foreground">{opt.label}:</span>{" "}
                                      {opt.disabledReason}
                                    </p>
                                  ))}
                                </div>
                              )}
                            </div>

                            <div className="space-y-2">
                              <Label htmlFor="select-ai-model-help-chat" className="text-xs font-medium">
                                Help Chat Model
                              </Label>
                              <Select
                                value={helpChatValue}
                                onValueChange={(value) => {
                                  setSelectedHelpChatModel(value);
                                  setAiModelsSaveError(null);
                                  setAiModelsSavedMessage(null);
                                }}
                                disabled={updateAiModels.isPending}
                              >
                                <SelectTrigger
                                  id="select-ai-model-help-chat"
                                  data-testid="select-ai-model-help-chat"
                                  aria-label="Help Chat Model"
                                >
                                  <SelectValue placeholder="Select Help Chat model" />
                                </SelectTrigger>
                                <SelectContent>
                                  {helpChatOptions.map((option) => (
                                    <SelectItem
                                      key={option.id}
                                      value={option.id}
                                      disabled={!option.supported}
                                      data-testid={`option-ai-model-help-chat-${option.id}`}
                                    >
                                      {option.label}{!option.supported ? " (Unsupported for Help Chat)" : ""}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <p className="text-[11px] text-muted-foreground">
                                Applies to Help Chat for all users. The separate Replit AI fallback stays unchanged.
                              </p>
                              {helpChatDisabled.length > 0 && (
                                <div
                                  className="rounded-md bg-muted/50 px-2.5 py-2 text-[11px] text-muted-foreground space-y-1"
                                  data-testid="text-ai-model-help-chat-disabled-note"
                                >
                                  {helpChatDisabled.map((opt) => (
                                    <p key={opt.id}>
                                      <span className="font-medium text-foreground">{opt.label}:</span>{" "}
                                      {opt.disabledReason}
                                    </p>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>

                          {aiModelsSaveError && (
                            <div
                              role="alert"
                              className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
                              data-testid="status-ai-models-error"
                            >
                              {aiModelsSaveError}
                            </div>
                          )}
                          {aiModelsSavedMessage && (
                            <div
                              role="status"
                              className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-400"
                              data-testid="status-ai-models-saved"
                            >
                              {aiModelsSavedMessage}
                            </div>
                          )}

                          <div className="flex items-center justify-between gap-2 pt-1">
                            <span className="text-[11px] text-muted-foreground">
                              Default: {aiModelsData.defaults.scanModelId}
                            </span>
                            <Button
                              size="sm"
                              onClick={() => updateAiModels.mutate({
                                scanModelId: scanValue,
                                helpChatModelId: helpChatValue,
                              })}
                              disabled={
                                !hasChanges ||
                                !selectedScanSupported ||
                                !selectedHelpChatSupported ||
                                updateAiModels.isPending
                              }
                              data-testid="button-save-ai-models"
                            >
                              {updateAiModels.isPending ? (
                                <><Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> Saving…</>
                              ) : (
                                "Save AI Models"
                              )}
                            </Button>
                          </div>
                        </div>
                      );
                    })()}
                  </AdminReadState>
                </CardContent>
              </Card>

              {/* System Health — Crash History + Database Integrity */}
              <Card data-testid="card-system-health">
                <CardHeader>
                  <div className="flex items-center gap-2">
                    <Activity className="h-5 w-5 text-primary" />
                    <CardTitle className="text-base">System Health</CardTitle>
                  </div>
                </CardHeader>
                <CardContent className="space-y-6">
                  <div data-testid="section-ai-health">
                    <div className="flex items-center justify-between gap-2 mb-3">
                      <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">AI Services</p>
                      <Badge
                        variant="outline"
                        className="border-muted-foreground/30 text-muted-foreground"
                        data-testid="badge-ai-api-status"
                        aria-label={`Poe configuration ${aiHealthData?.configured ? "present" : "missing"}; availability unknown`}
                      >
                        {aiHealthData
                          ? `${aiHealthData.configured ? "Configured" : "Not configured"}; availability unknown`
                          : "Status unknown"}
                      </Badge>
                    </div>
                    {aiModelsData && (
                      <div
                        className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground mb-2.5"
                        data-testid="ai-health-active-summary"
                      >
                        <span data-testid="text-ai-health-active-scan">
                          Scan: <span className="font-medium text-foreground">{aiModelsData.scanModelId}</span>
                        </span>
                        <span data-testid="text-ai-health-active-help-chat">
                          Help Chat: <span className="font-medium text-foreground">{aiModelsData.helpChatModelId}</span>
                        </span>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2" role="list" aria-label="Supported AI models">
                      {(() => {
                        const selectableModels =
                          aiModelsData && aiModelsData.features.helpChat.models.length > 0
                            ? aiModelsData.features.helpChat.models
                            : ADMIN_SELECTABLE_AI_MODELS;
                        return selectableModels.map((model) => {
                          const status = aiHealthData?.models.find(
                            (configuredModel) => configuredModel.id === model.id,
                          );
                          const statusText = !status
                            ? "status unknown"
                            : status.enabled
                              ? "enabled"
                              : "disabled";
                          const activeRoles: string[] = [];
                          if (aiModelsData?.scanModelId === model.id) activeRoles.push("Scan");
                          if (aiModelsData?.helpChatModelId === model.id) activeRoles.push("Help Chat");
                          const isActive = activeRoles.length > 0;
                          return (
                            <Badge
                              key={model.id}
                              variant="outline"
                              role="listitem"
                              className={
                                isActive
                                  ? "border-primary/40 text-foreground"
                                  : "border-muted-foreground/30 text-muted-foreground"
                              }
                              data-testid={`badge-ai-model-${model.id}`}
                              aria-label={`${model.label}: ${statusText}${isActive ? `; active for ${activeRoles.join(" and ")}` : ""}; availability unknown`}
                            >
                              <span
                                className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-muted-foreground"
                                aria-hidden="true"
                              />
                              {model.label} · {statusText}
                              {isActive ? ` · Active: ${activeRoles.join(", ")}` : ""}
                            </Badge>
                          );
                        });
                      })()}
                    </div>
                  </div>

                  <Separator />

                  {/* Crash History section */}
                  <div data-testid="card-crash-history">
                    <div className="flex items-center justify-between gap-2 mb-3">
                      <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">Crash History</p>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          onClick={() => queryClient.invalidateQueries({ queryKey: ["/api/admin/crashes"] })}
                          data-testid="button-refresh-crashes"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </Button>
                        {crashData && crashData.crashes.length > 0 && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 text-xs text-muted-foreground hover:text-destructive"
                            onClick={() => setConfirmClearCrashesOpen(true)}
                            disabled={clearCrashes.isPending}
                            data-testid="button-clear-crashes"
                          >
                            {clearCrashes.isPending ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
                            Clear
                          </Button>
                        )}
                        {crashData && (
                          <Badge variant="secondary" data-testid="badge-crash-count">
                            {crashData.count} record{crashData.count !== 1 ? "s" : ""}
                          </Badge>
                        )}
                      </div>
                    </div>
                  {crashDataLoading ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" /> Loading crash history...
                    </div>
                  ) : !crashData ? (
                    <p className="text-sm text-muted-foreground">Unable to load crash history.</p>
                  ) : (
                    <div className="space-y-4">
                      {crashData.pinRetryStats && (
                        <div className="rounded-md border border-border bg-muted/30 px-3 py-2.5 space-y-3" data-testid="card-pin-retry-stats">
                          <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">Pin Creation Retries</p>
                          <div className="flex flex-wrap gap-4">
                            <div className="flex flex-col">
                              <span className="font-mono text-lg font-bold leading-tight" data-testid="stat-pin-retries-total">{crashData.pinRetryStats.total}</span>
                              <span className="text-[10px] text-muted-foreground">total</span>
                            </div>
                            <div className="flex flex-col">
                              <span className="font-mono text-lg font-bold leading-tight" data-testid="stat-pin-retries-commit">{crashData.pinRetryStats.commitRetries}</span>
                              <span className="text-[10px] text-muted-foreground">commit-path</span>
                            </div>
                            <div className="flex flex-col">
                              <span className="font-mono text-lg font-bold leading-tight" data-testid="stat-pin-retries-draft">{crashData.pinRetryStats.draftRetries}</span>
                              <span className="text-[10px] text-muted-foreground">draft-path</span>
                            </div>
                            <div className="flex flex-col justify-end ml-auto">
                              <span className="text-[10px] text-muted-foreground text-right">since {new Date(crashData.pinRetryStats.since).toLocaleString()}</span>
                            </div>
                          </div>
                          {crashData.pinRetryStats.buckets && crashData.pinRetryStats.buckets.length > 0 ? (
                            <div data-testid="table-pin-retry-buckets">
                              <p className="text-[10px] font-medium text-muted-foreground mb-1">Per-minute activity (last hour, most recent first)</p>
                              <div className="rounded border border-border overflow-hidden">
                                <table className="w-full text-[10px]">
                                  <thead>
                                    <tr className="bg-muted/50 border-b border-border">
                                      <th className="text-left px-2 py-1 text-muted-foreground font-medium">Time</th>
                                      <th className="text-right px-2 py-1 text-muted-foreground font-medium">Total</th>
                                      <th className="text-right px-2 py-1 text-muted-foreground font-medium">Commit</th>
                                      <th className="text-right px-2 py-1 text-muted-foreground font-medium">Draft</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {[...crashData.pinRetryStats.buckets].reverse().slice(0, 15).map((b, i) => (
                                      <tr key={b.minute} className={`border-b border-border last:border-0 ${b.total > 0 ? "" : "opacity-40"}`} data-testid={`retry-bucket-${i}`}>
                                        <td className="px-2 py-1 font-mono text-muted-foreground">{new Date(b.minute).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</td>
                                        <td className="px-2 py-1 font-mono text-right font-semibold" data-testid={`retry-bucket-total-${i}`}>{b.total}</td>
                                        <td className="px-2 py-1 font-mono text-right text-muted-foreground">{b.commitRetries}</td>
                                        <td className="px-2 py-1 font-mono text-right text-muted-foreground">{b.draftRetries}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          ) : (
                            <p className="text-[10px] text-muted-foreground" data-testid="text-no-retry-buckets">No retries recorded in the current tracking window.</p>
                          )}
                        </div>
                      )}
                      {crashData.crashes.length === 0 ? (
                        <p className="text-sm text-muted-foreground" data-testid="text-no-crashes">No crashes recorded.</p>
                      ) : (
                        <div className="space-y-2" data-testid="list-crashes">
                          {[...crashData.crashes].reverse().map((crash, i) => (
                            <Collapsible key={i} data-testid={`crash-record-${i}`}>
                              <div className={`rounded-md border ${crash.fatal ? "border-red-200 dark:border-red-800/50 bg-red-50/50 dark:bg-red-950/20" : "border-amber-200 dark:border-amber-800/50 bg-amber-50/50 dark:bg-amber-950/20"}`}>
                                <div className="flex items-start gap-2 p-2.5">
                                  <AlertTriangle className={`h-4 w-4 mt-0.5 shrink-0 ${crash.fatal ? "text-red-500" : "text-amber-500"}`} />
                                  <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="text-xs font-medium mono" data-testid={`crash-timestamp-${i}`}>
                                        {new Date(crash.timestamp).toLocaleString()}
                                      </span>
                                      <Badge
                                        variant="outline"
                                        className={`text-[10px] h-4 px-1 ${crash.fatal ? "border-red-300 text-red-600 dark:border-red-700 dark:text-red-400" : "border-amber-300 text-amber-600 dark:border-amber-700 dark:text-amber-400"}`}
                                        data-testid={`crash-fatal-${i}`}
                                      >
                                        {crash.fatal ? "fatal" : "non-fatal"}
                                      </Badge>
                                      <Badge variant="outline" className="text-[10px] h-4 px-1 text-muted-foreground" data-testid={`crash-type-${i}`}>
                                        {crash.type}
                                      </Badge>
                                    </div>
                                    <p className="text-xs text-foreground mt-0.5 break-words" data-testid={`crash-message-${i}`}>{crash.message}</p>
                                  </div>
                                  {crash.stack && (
                                    <CollapsibleTrigger asChild>
                                      <button className="shrink-0 mt-0.5" data-testid={`crash-expand-${i}`} aria-label="Toggle stack trace">
                                        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground transition-transform [[data-state=open]_&]:rotate-180" />
                                      </button>
                                    </CollapsibleTrigger>
                                  )}
                                </div>
                                {crash.stack && (
                                  <CollapsibleContent>
                                    <div className="px-2.5 pb-2.5">
                                      <pre className="text-[10px] leading-relaxed text-muted-foreground overflow-x-auto whitespace-pre-wrap break-words bg-muted/50 rounded p-2 max-h-48" data-testid={`crash-stack-${i}`}>{crash.stack}</pre>
                                    </div>
                                  </CollapsibleContent>
                                )}
                              </div>
                            </Collapsible>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  </div>

                  <Separator />

                  {/* Database Integrity section */}
                  <div data-testid="section-integrity-checks">
                    <div className="flex items-center justify-between gap-2 mb-3">
                      <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">Database Integrity</p>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        onClick={() => refetchIntegrity()}
                        data-testid="button-refresh-integrity"
                        aria-label="Refresh integrity checks"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                    {integrityLoading ? (
                      <div className="flex items-center gap-2 text-sm text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" /> Running checks...
                      </div>
                    ) : !integrityData ? (
                      <p className="text-sm text-muted-foreground">Unable to load integrity checks.</p>
                    ) : (
                      <div className="space-y-2" data-testid="list-integrity-checks">
                        {integrityData.checks.map((check: any) => {
                          const healthy = check.count === 0;
                          return (
                            <div
                              key={check.id}
                              className={`flex items-start gap-3 rounded-md border px-3 py-2.5 ${healthy ? "border-border bg-card" : "border-destructive/40 bg-destructive/5"}`}
                              data-testid={`integrity-check-${check.id}`}
                            >
                              <div className="mt-0.5 shrink-0">
                                {healthy
                                  ? <Check className="h-4 w-4 text-green-500" />
                                  : <AlertTriangle className="h-4 w-4 text-destructive" />
                                }
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center justify-between gap-2">
                                  <p className="text-xs font-medium leading-snug">{check.label}</p>
                                  <div className="flex items-center gap-2 shrink-0">
                                    {!healthy && check.fixable && (
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        className="h-6 text-[10px] px-2 text-destructive border-destructive/40 hover:bg-destructive/10"
                                        onClick={() => fixIntegrity.mutate(check.id)}
                                        disabled={fixIntegrity.isPending}
                                        data-testid={`button-fix-${check.id}`}
                                      >
                                        {fixIntegrity.isPending && fixIntegrity.variables === check.id
                                          ? <Loader2 className="h-3 w-3 animate-spin" />
                                          : <Wrench className="h-3 w-3 mr-1" />
                                        }
                                        Fix
                                      </Button>
                                    )}
                                    <span
                                      className={`font-mono text-xs font-semibold ${healthy ? "text-muted-foreground" : "text-destructive"}`}
                                      data-testid={`integrity-count-${check.id}`}
                                    >
                                      {check.count}
                                    </span>
                                  </div>
                                </div>
                                <p className="text-[10px] text-muted-foreground mt-0.5 leading-snug">{check.description}</p>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>

              {/* Summary Cards */}
              <Card className="border-border/60">
                <CardHeader className="pb-3 pt-4 px-4">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <Database className="h-4 w-4 text-primary" />
                    App Overview
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-4 pb-4">
                  <AdminReadState
                    testId="admin-summary"
                    label="the Admin overview"
                    isLoading={adminSummaryLoading}
                    isError={adminSummaryError}
                    isFetching={adminSummaryFetching}
                    onRetry={() => void refetchAdminSummary()}
                  >
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {[
                      { label: "Total Users", value: adminSummary?.totalUsers, sub: `+${adminSummary?.newUsersWeek ?? 0} this week` },
                      { label: "New (30d)", value: adminSummary?.newUsersMonth, sub: "registered users" },
                      { label: "Active Sessions", value: adminSummary?.totalSessions, sub: "non-trashed" },
                      { label: "Total Entries", value: adminSummary?.totalEntries, sub: "across all sessions" },
                      { label: "Total Photos", value: adminSummary?.totalPhotos, sub: "uploaded" },
                    ].map((card) => (
                      <div key={card.label} className="rounded-md border border-border/50 bg-muted/30 px-3 py-2">
                        <p className="text-[10px] text-muted-foreground uppercase tracking-wider mb-0.5">{card.label}</p>
                        <p className="font-mono text-lg font-bold text-foreground leading-tight" data-testid={`admin-stat-${card.label.toLowerCase().replace(/\s+/g, "-")}`}>
                          {adminSummary ? card.value?.toLocaleString() ?? "0" : "—"}
                        </p>
                        <p className="text-[10px] text-muted-foreground mt-0.5">{card.sub}</p>
                      </div>
                    ))}
                  </div>
                  {adminSummary && Object.values(adminSummary).every((value) => value === 0) && (
                    <p className="mt-3 text-xs text-muted-foreground text-center" data-testid="admin-summary-empty">
                      No overview activity recorded yet.
                    </p>
                  )}
                  </AdminReadState>
                </CardContent>
              </Card>

              {/* AI Usage */}
              <Card className="border-border/60">
                <CardHeader className="pb-3 pt-4 px-4">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <Brain className="h-4 w-4 text-primary" />
                    AI Usage
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-4 pb-4 space-y-4">
                  <AdminReadState
                    testId="admin-ai-usage"
                    label="AI usage"
                    isLoading={aiUsageLoading}
                    isError={aiUsageError}
                    isFetching={aiUsageFetching}
                    onRetry={() => void refetchAiUsage()}
                  >
                  <div className="grid grid-cols-3 gap-3">
                    {[
                      { label: "Total Calls", value: aiUsageData?.totalRequests },
                      { label: "Prompt Tokens", value: aiUsageData?.totalPromptTokens },
                      { label: "Output Tokens", value: aiUsageData?.totalCompletionTokens },
                    ].map((card) => (
                      <div key={card.label} className="rounded-md border border-border/50 bg-muted/30 px-3 py-2">
                        <p className="text-[10px] text-muted-foreground uppercase tracking-wider mb-0.5">{card.label}</p>
                        <p className="font-mono text-base font-bold text-foreground leading-tight" data-testid={`ai-stat-${card.label.toLowerCase().replace(/\s+/g, "-")}`}>
                          {aiUsageData ? (card.value ?? 0).toLocaleString() : "—"}
                        </p>
                      </div>
                    ))}
                  </div>

                  {aiUsageData && aiUsageData.byFeature.length > 0 && (
                    <div>
                      <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-2">Calls by Feature</p>
                      <ResponsiveContainer width="100%" height={90}>
                        <BarChart data={aiUsageData.byFeature} layout="vertical" margin={{ left: 8, right: 8 }}>
                          <XAxis type="number" tick={{ fontSize: 10 }} />
                          <YAxis type="category" dataKey="feature" tick={{ fontSize: 10 }} width={80} />
                          <RechartsTooltip
                            contentStyle={{ fontSize: 11, background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 6 }}
                            formatter={(v: number) => [v.toLocaleString(), "calls"]}
                          />
                          <Bar dataKey="requests" radius={[0, 3, 3, 0]}>
                          {aiUsageData.byFeature.map((_: any, i: number) => (
                              <Cell key={i} fill={i === 0 ? "hsl(var(--primary))" : i === 1 ? "hsl(var(--primary) / 0.7)" : "hsl(var(--primary) / 0.45)"} />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  )}

                  {aiUsageData && aiUsageData.dailyTrend.length > 0 && (
                    <div>
                      <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-2">Daily Calls (30d)</p>
                      <ResponsiveContainer width="100%" height={70}>
                        <BarChart data={aiUsageData.dailyTrend} margin={{ left: -8, right: 0 }}>
                          <XAxis dataKey="date" tick={false} />
                          <YAxis tick={{ fontSize: 9 }} width={28} />
                          <RechartsTooltip
                            contentStyle={{ fontSize: 11, background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 6 }}
                            formatter={(v: number) => [v, "calls"]}
                          />
                          <Bar dataKey="requests" fill="hsl(var(--primary) / 0.7)" radius={[2, 2, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  )}

                  {aiUsageData && aiUsageData.byUser.length > 0 && (
                    <div>
                      <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-2">Top Users</p>
                      <div className="space-y-1">
                        {aiUsageData.byUser.slice(0, 8).map((u: any, i: number) => (
                          <div key={i} className="flex items-center justify-between text-xs py-0.5 border-b border-border/30 last:border-0">
                            <span className="text-foreground/80 truncate max-w-[60%]">{u.displayName}</span>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-muted-foreground">{u.tokens.toLocaleString()} tok</span>
                              <span className="font-mono font-semibold text-foreground">{u.requests} calls</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {aiUsageData && aiUsageData.totalRequests === 0 && (
                    <p className="text-xs text-muted-foreground text-center py-2" data-testid="admin-ai-usage-empty">No AI calls recorded yet. Usage will appear here after label scans or chat sessions.</p>
                  )}
                  </AdminReadState>
                </CardContent>
              </Card>

              {/* Page Views */}
              <Card className="border-border/60">
                <CardHeader className="pb-3 pt-4 px-4">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <TrendingUp className="h-4 w-4 text-primary" />
                    Page Views (30d)
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-4 pb-4 space-y-4">
                  <AdminReadState
                    testId="admin-page-views"
                    label="page views"
                    isLoading={pageViewLoading}
                    isError={pageViewError}
                    isFetching={pageViewFetching}
                    onRetry={() => void refetchPageViews()}
                  >
                  <div className="grid grid-cols-2 gap-3">
                    {[
                      { label: "Views (30d)", value: pageViewData?.totalViews },
                      { label: "Unique Visitors Today", value: pageViewData?.uniqueVisitorsToday },
                    ].map((card) => (
                      <div key={card.label} className="rounded-md border border-border/50 bg-muted/30 px-3 py-2">
                        <p className="text-[10px] text-muted-foreground uppercase tracking-wider mb-0.5">{card.label}</p>
                        <p className="font-mono text-lg font-bold text-foreground leading-tight" data-testid={`pv-stat-${card.label.toLowerCase().replace(/\s+/g, "-")}`}>
                          {pageViewData ? (card.value ?? 0).toLocaleString() : "—"}
                        </p>
                      </div>
                    ))}
                  </div>

                  {pageViewData && pageViewData.dailyTrend.length > 0 && (
                    <div>
                      <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-2">Daily Views</p>
                      <ResponsiveContainer width="100%" height={80}>
                        <BarChart data={pageViewData.dailyTrend} margin={{ left: -8, right: 0 }}>
                          <XAxis dataKey="date" tick={false} />
                          <YAxis tick={{ fontSize: 9 }} width={28} />
                          <RechartsTooltip
                            contentStyle={{ fontSize: 11, background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 6 }}
                            formatter={(v: number) => [v, "views"]}
                          />
                          <Bar dataKey="views" fill="hsl(var(--primary) / 0.7)" radius={[2, 2, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  )}

                  {pageViewData && pageViewData.byPath.length > 0 && (
                    <div>
                      <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-2">Top Pages</p>
                      <div className="space-y-1">
                        {pageViewData.byPath.map((p: any, i: number) => (
                          <div key={i} className="flex items-center justify-between text-xs py-0.5 border-b border-border/30 last:border-0">
                            <span className="font-mono text-foreground/80 truncate max-w-[75%]">{p.path}</span>
                            <span className="font-mono font-semibold text-foreground shrink-0">{p.views.toLocaleString()}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {pageViewData && pageViewData.totalViews === 0 && (
                    <p className="text-xs text-muted-foreground text-center py-2" data-testid="admin-page-views-empty">No page views recorded yet. Views will appear here as users navigate the app.</p>
                  )}
                  </AdminReadState>
                </CardContent>
              </Card>

              </div>
              </PullToRefresh>
            </TabsContent>
          )}
          {isOwnerUser && isRetryableOwnerFailure(adminUsersError, isOwnerUser) && activeTab === "admin" && (
            <div
              className="mt-6 flex items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
              data-testid="admin-users-error"
            >
              <span>We couldn’t load account management. Check your connection and try again.</span>
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={() => void refetchAdminUsers()}
                data-testid="button-retry-admin-users"
              >
                Retry
              </Button>
            </div>
          )}
      <AlertDialog open={confirmClearCrashesOpen} onOpenChange={setConfirmClearCrashesOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear crash history?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently remove {crashData?.count ?? 0} crash record{(crashData?.count ?? 0) !== 1 ? "s" : ""} from the in-memory buffer and the persisted log file. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-clear-crashes">Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => clearCrashes.mutate()}
              data-testid="button-confirm-clear-crashes"
            >
              Clear {crashData?.count ?? 0} record{(crashData?.count ?? 0) !== 1 ? "s" : ""}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!confirmClearIntent} onOpenChange={(open) => { if (!open) setConfirmClearIntent(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear stalled intents?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently remove {confirmClearIntent?.count ?? 0} stalled upload intent{(confirmClearIntent?.count ?? 0) !== 1 ? "s" : ""} for <strong>{confirmClearIntent?.displayName}</strong>. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-clear-stalled">Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { if (confirmClearIntent) { clearStalledIntents.mutate(confirmClearIntent.userId); setConfirmClearIntent(null); } }}
              data-testid="button-confirm-clear-stalled"
            >
              Clear {confirmClearIntent?.count ?? 0} intent{(confirmClearIntent?.count ?? 0) !== 1 ? "s" : ""}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmClearRejectedOpen} onOpenChange={setConfirmClearRejectedOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear block list?</AlertDialogTitle>
            <AlertDialogDescription>
              {(rejectedCountData?.count ?? 0) > 0
                ? `This will unblock ${rejectedCountData!.count} rejected user${rejectedCountData!.count === 1 ? "" : "s"}, allowing them to sign in again. This action cannot be undone.`
                : "This will remove all rejected users from the block list, allowing them to sign in again. This action cannot be undone."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-clear-rejected">Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => clearRejected.mutate()}
              disabled={clearRejected.isPending}
              data-testid="button-confirm-clear-rejected"
            >
              {(rejectedCountData?.count ?? 0) > 0
                ? `Clear ${rejectedCountData!.count} blocked user${rejectedCountData!.count === 1 ? "" : "s"}`
                : "Clear Block List"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmRemoveStaleJobsOpen} onOpenChange={setConfirmRemoveStaleJobsOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Force remove stale PDF jobs?</AlertDialogTitle>
            <AlertDialogDescription>
              {(() => {
                const now = Date.now();
                const staleCount = (pdfJobsData?.jobs ?? []).filter(
                  (j) => !j.complete && now - j.createdAt >= PDF_STALE_MS,
                ).length;
                return `This will immediately remove ${staleCount} stuck PDF job${staleCount !== 1 ? "s" : ""} that ${staleCount !== 1 ? "have" : "has"} been running for over 15 minutes, freeing their buffer memory. Jobs that are actually still generating will be cancelled and users will need to re-export.`;
              })()}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-remove-stale-jobs">Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { setConfirmRemoveStaleJobsOpen(false); removeStaleJobs.mutate(); }}
              data-testid="button-confirm-remove-stale-jobs"
            >
              Force Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>


    </>
  );
}
