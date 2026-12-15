import { Shield, ShieldOff, AlertTriangle, Lock, Unlock, Loader2, Cable, LogOut, Info, Pencil, Check, X, Mail, Download, Camera, Keyboard, Sun, Moon, Monitor, Target, ChevronDown, FileText, Upload, Trash2, HardDrive, RefreshCw, Plus, Search, FileUp } from "lucide-react";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { PullToRefresh } from "@/components/PullToRefresh";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Slider } from "@/components/ui/slider";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import { TabsContent } from "@/components/ui/tabs";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { clearKey, helpGuideStateKey } from "@/lib/storageKeys";
import {
  HELP_GUIDE_STATE_ENDPOINT,
  helpGuideStateQueryKey,
  type HelpGuideStateResponse,
} from "@/components/HelpMenu";
import { CATALOG, parseCatalogEntry } from "@/lib/wireReference";
import { toDisplayUnit, toBaseFeet, unitLabel, unitLabelFull } from "@/lib/unit-conversion";

import { useState, useEffect, useRef, useMemo } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient, parseApiErrorPayload } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useWireCatalogs } from "@/hooks/use-wire-catalogs";
import { backfillProgress, type BackfillBatchResult } from "@shared/backfill-progress";
import { PHOTO_STORAGE_QUOTA_BYTES } from "@shared/storage-limits";
import type { UserWireCatalog } from "@shared/schema";
import type { UnitType } from "@/lib/unit-conversion";

interface UserSettingsResponse {
  userId: string;
  encodingEnabled: boolean;
  defaultExportFormat: string;
  companyName: string | null;
  companyLogoKey: string | null;
  exportFooterText: string | null;
  photoQuality: number;
  useReceivingQuality: boolean;
  receivingPhotoQuality: number;
  useOnFloorQuality: boolean;
  onFloorPhotoQuality: number;
  defaultAislePrefix: string | null;
  sectionAdvanceStep: number;
  defaultUnit: string;
  defaultTheme: string;
  thumbnailSize: string;
  largerTouchTargets: boolean;
  textSize: string;
  timezone: string;
  autoLinkChildPins: boolean;
  helpGuideVersion: number;
  helpGuideCompletedAt: string | null;
}
export interface SettingsTabProps { user: any; identityId: string | null | undefined; pendingCount: number; logout: () => void; setLogoutDialogOpen: (open: boolean) => void; setThemeMode: (mode: "light" | "dark" | "system") => void; refreshDisabled?: boolean; }

type TextPreferenceField = "defaultAislePrefix" | "companyName" | "exportFooterText";
type TextPreferenceDrafts = Record<TextPreferenceField, string>;

const TEXT_PREFERENCE_FIELDS: TextPreferenceField[] = [
  "defaultAislePrefix",
  "companyName",
  "exportFooterText",
];

function detectDelimitedSeparator(text: string): "," | "\t" {
  let inQuotes = false;
  let commas = 0;
  let tabs = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "\"") {
      if (inQuotes && text[i + 1] === "\"") {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && (char === "\n" || char === "\r")) {
      break;
    } else if (!inQuotes && char === ",") {
      commas++;
    } else if (!inQuotes && char === "\t") {
      tabs++;
    }
  }
  return tabs > commas ? "\t" : ",";
}

function parseDelimitedRows(text: string, separator: "," | "\t"): Array<{ fields: string[]; line: number }> {
  const rows: Array<{ fields: string[]; line: number }> = [];
  let fields: string[] = [];
  let field = "";
  let inQuotes = false;
  let afterQuote = false;
  let line = 1;
  let rowLine = 1;

  const pushField = () => {
    fields.push(field.trim());
    field = "";
    afterQuote = false;
  };
  const pushRow = () => {
    pushField();
    if (fields.some((value) => value.length > 0)) rows.push({ fields, line: rowLine });
    fields = [];
    rowLine = line + 1;
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char === "\"" && text[i + 1] === "\"") {
        field += "\"";
        i++;
      } else if (char === "\"") {
        inQuotes = false;
        afterQuote = true;
      } else {
        field += char;
        if (char === "\n") line++;
      }
      continue;
    }

    if (afterQuote) {
      if (char === separator) {
        pushField();
      } else if (char === "\n" || char === "\r") {
        pushRow();
        if (char === "\r" && text[i + 1] === "\n") i++;
        line++;
        rowLine = line;
      } else if (char.trim() !== "") {
        throw new Error(`Unexpected character after a quoted value on row ${rowLine}.`);
      }
      continue;
    }

    if (char === "\"" && field.length === 0) {
      inQuotes = true;
    } else if (char === "\"") {
      throw new Error(`Unexpected quote in an unquoted value on row ${rowLine}.`);
    } else if (char === separator) {
      pushField();
    } else if (char === "\n" || char === "\r") {
      pushRow();
      if (char === "\r" && text[i + 1] === "\n") i++;
      line++;
      rowLine = line;
    } else {
      field += char;
    }
  }

  if (inQuotes) throw new Error(`Unclosed quoted value starting on row ${rowLine}.`);
  if (field.length > 0 || fields.length > 0 || afterQuote) pushRow();
  return rows;
}

export default function SettingsTab(props: SettingsTabProps) {
  const { user, identityId, pendingCount, logout, setLogoutDialogOpen, setThemeMode } = props;
  const { toast } = useToast();

  const [confirmDisableOpen, setConfirmDisableOpen] = useState(false);

  const [confirmEnableOpen, setConfirmEnableOpen] = useState(false);

  const [editingName, setEditingName] = useState(false);

  const [firstName, setFirstName] = useState(user?.firstName || "");

  const [lastName, setLastName] = useState(user?.lastName || "");

  const [limitationsOpen, setLimitationsOpen] = useState(false);

  const avatarInputRef = useRef<HTMLInputElement>(null);

  const [feedbackTopic, setFeedbackTopic] = useState("BUG_REPORT");

  const [feedbackMessage, setFeedbackMessage] = useState("");

  const [feedbackSent, setFeedbackSent] = useState(false);

  const [localPhotoQuality, setLocalPhotoQuality] = useState<number | null>(null);

  const [localReceivingQuality, setLocalReceivingQuality] = useState<number | null>(null);

  const [localOnFloorQuality, setLocalOnFloorQuality] = useState<number | null>(null);

  const logoInputRef = useRef<HTMLInputElement>(null);

  const [textPreferenceDrafts, setTextPreferenceDrafts] = useState<TextPreferenceDrafts>({
    defaultAislePrefix: "",
    companyName: "",
    exportFooterText: "",
  });
  const [textPreferenceDraftsReady, setTextPreferenceDraftsReady] = useState(false);
  const textPreferenceDraftsRef = useRef<TextPreferenceDrafts>(textPreferenceDrafts);
  const textPreferenceSavedRef = useRef<TextPreferenceDrafts>({
    defaultAislePrefix: "",
    companyName: "",
    exportFooterText: "",
  });
  const textPreferenceVersionsRef = useRef<Record<TextPreferenceField, number>>({
    defaultAislePrefix: 0,
    companyName: 0,
    exportFooterText: 0,
  });
  const textPreferenceDirtyRef = useRef(new Set<TextPreferenceField>());
  const textPreferenceInFlightRef = useRef(new Set<TextPreferenceField>());
  const textPreferenceTimersRef = useRef<Partial<Record<TextPreferenceField, ReturnType<typeof setTimeout>>>>({});

  const [encodingRetryPayload, setEncodingRetryPayload] = useState<{
    error: "verification_failed" | "mixed_key_state";
    message: string;
    remainingCount?: number;
    lastEnabled: boolean;
  } | null>(null);


  useEffect(() => {
    if (user) {
      setFirstName(user.firstName || "");
      setLastName(user.lastName || "");
    }
  }, [user]);


  const updateName = useMutation({
    mutationFn: async (data: { firstName: string; lastName: string }) => {
      const res = await apiRequest("PATCH", "/api/user/profile", data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] });
      setEditingName(false);
      toast({ title: "Name updated" });
    },
    onError: () => {
      toast({ title: "Failed to update name", variant: "destructive" });
    },
  });


  const uploadAvatar = useMutation({
    mutationFn: async (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/user/profile/avatar", {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      if (!res.ok) throw new Error("Upload failed");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] });
      toast({ title: "Photo updated" });
      if (avatarInputRef.current) avatarInputRef.current.value = "";
    },
    onError: () => {
      toast({ title: "Failed to upload photo", variant: "destructive" });
      if (avatarInputRef.current) avatarInputRef.current.value = "";
    },
  });


  const removeAvatar = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("DELETE", "/api/user/profile/avatar");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] });
      toast({ title: "Photo removed" });
    },
    onError: () => {
      toast({ title: "Failed to remove photo", variant: "destructive" });
    },
  });


  const uploadLogo = useMutation({
    mutationFn: async (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/settings/logo", {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      if (!res.ok) throw new Error("Upload failed");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/settings"] });
      toast({ title: "Logo uploaded" });
      if (logoInputRef.current) logoInputRef.current.value = "";
    },
    onError: () => {
      toast({ title: "Failed to upload logo", variant: "destructive" });
      if (logoInputRef.current) logoInputRef.current.value = "";
    },
  });


  const removeLogo = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("DELETE", "/api/settings/logo");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/settings"] });
      toast({ title: "Logo removed" });
    },
    onError: () => {
      toast({ title: "Failed to remove logo", variant: "destructive" });
    },
  });


  const { data: settings, isLoading, isError: settingsError } = useQuery<UserSettingsResponse>({
    queryKey: ["/api/settings"],
  });

  useEffect(() => {
    if (!settings) return;
    setTextPreferenceDrafts((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const field of TEXT_PREFERENCE_FIELDS) {
        if (textPreferenceDirtyRef.current.has(field) || textPreferenceInFlightRef.current.has(field)) continue;
        const value = settings[field] ?? "";
        textPreferenceSavedRef.current[field] = value;
        if (next[field] !== value) {
          next[field] = value;
          changed = true;
        }
        textPreferenceDraftsRef.current[field] = value;
      }
      return changed ? next : previous;
    });
    setTextPreferenceDraftsReady(true);
  }, [settings]);

  useEffect(() => () => {
    for (const timer of Object.values(textPreferenceTimersRef.current)) {
      if (timer) clearTimeout(timer);
    }
  }, []);


  const { data: storageUsage, isLoading: storageLoading } = useQuery<{
    userBytes: number;
    userPhotoCount: number;
    userSessionCount: number;
    unknownSizeCount: number;
    pendingIntentCount: number;
    oldestIntentAgeMinutes: number | null;
  }>({
    queryKey: ["/api/storage/usage"],
  });


  const [backfillCursor, setBackfillCursor] = useState<number | null>(null);

  useEffect(() => setBackfillCursor(null), [identityId]);

  const backfillSizes = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/storage/backfill-sizes", {
        afterPhotoId: backfillCursor ?? 0,
      });
      return res.json() as Promise<BackfillBatchResult>;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/storage/usage"] });
      const progress = backfillProgress(data);
      setBackfillCursor(progress.nextCursor);
      toast({ title: progress.title, description: progress.description });
    },
    onError: () => {
      toast({ title: "Backfill failed", variant: "destructive" });
    },
  });


  const toggleEncoding = useMutation({
    mutationFn: async ({ enabled }: { enabled: boolean }) => {
      const res = await apiRequest("POST", "/api/settings/encoding", { enabled });
      return res.json();
    },
    onSuccess: (data: any) => {
      setEncodingRetryPayload(null);
      queryClient.invalidateQueries({ queryKey: ["/api/settings"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions"] });
      if (data.encodingEnabled) {
        toast({ title: "Data encoding enabled", description: `${data.entriesEncoded || 0} entries have been encoded.` });
      } else {
        toast({ title: "Data encoding disabled", description: `${data.entriesDecoded || 0} entries have been decoded.` });
      }
    },
    onError: (error: Error, variables: { enabled: boolean }) => {
      const payload = parseApiErrorPayload(error);
      if (payload?.error === "verification_failed") {
        setEncodingRetryPayload({
          error: "verification_failed",
          message: String(payload.message || "Conversion failed — no data was changed. Please try again."),
          remainingCount: typeof payload.remainingCount === "number" ? payload.remainingCount : undefined,
          lastEnabled: variables.enabled,
        });
        return;
      }
      if (payload?.error === "mixed_key_state") {
        setEncodingRetryPayload({
          error: "mixed_key_state",
          message: String(payload.message || "Mixed encryption state detected. Disable encoding first, then re-enable."),
          lastEnabled: variables.enabled,
        });
        return;
      }
      toast({ title: "Failed to change encoding setting", variant: "destructive" });
    },
  });


  const updateSetting = useMutation({
    mutationFn: async (data: Partial<UserSettingsResponse>) => {
      const res = await apiRequest("PATCH", "/api/settings", data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/settings"] });
    },
    onError: () => {
      toast({ title: "Failed to save setting", variant: "destructive" });
    },
  });


  const saveSetting = (field: string, value: any) => {
    updateSetting.mutate({ [field]: value } as any);
  };

  const persistTextPreference = async (field: TextPreferenceField): Promise<void> => {
    if (textPreferenceInFlightRef.current.has(field)) return;
    const value = textPreferenceDraftsRef.current[field];
    const version = textPreferenceVersionsRef.current[field];
    textPreferenceInFlightRef.current.add(field);
    try {
      await updateSetting.mutateAsync({ [field]: value || null } as any);
      textPreferenceSavedRef.current[field] = value;
      if (textPreferenceVersionsRef.current[field] === version) {
        textPreferenceDirtyRef.current.delete(field);
      }
    } catch {
      // The mutation reports the failure. Keep the visible draft for recovery.
    } finally {
      textPreferenceInFlightRef.current.delete(field);
      if (
        textPreferenceVersionsRef.current[field] !== version &&
        textPreferenceDraftsRef.current[field] !== textPreferenceSavedRef.current[field]
      ) {
        void persistTextPreference(field);
      }
    }
  };

  const updateTextPreferenceDraft = (field: TextPreferenceField, value: string) => {
    textPreferenceDraftsRef.current[field] = value;
    textPreferenceVersionsRef.current[field] += 1;
    textPreferenceDirtyRef.current.add(field);
    setTextPreferenceDrafts((previous) => ({ ...previous, [field]: value }));
    const existingTimer = textPreferenceTimersRef.current[field];
    if (existingTimer) clearTimeout(existingTimer);
    textPreferenceTimersRef.current[field] = setTimeout(() => {
      delete textPreferenceTimersRef.current[field];
      void persistTextPreference(field);
    }, 300);
  };


  const submitFeedback = useMutation({
    mutationFn: async (data: { topic: string; message: string; page: string }) => {
      const res = await apiRequest("POST", "/api/feedback", data);
      return res.json();
    },
    onSuccess: () => {
      setFeedbackSent(true);
      setFeedbackMessage("");
      setFeedbackTopic("BUG_REPORT");
      setTimeout(() => setFeedbackSent(false), 3000);
    },
    onError: () => {
      toast({ title: "Failed to send feedback", variant: "destructive" });
    },
  });

  const replayHelpGuide = useMutation({
    mutationFn: async (_targetIdentityId: string) => {
      const res = await apiRequest("PATCH", HELP_GUIDE_STATE_ENDPOINT, {
        helpGuideVersion: 0,
        helpGuideCompletedAt: null,
      });
      return res.json() as Promise<HelpGuideStateResponse>;
    },
    onSuccess: (data, targetIdentityId) => {
      clearKey(helpGuideStateKey(targetIdentityId));
      queryClient.setQueryData(helpGuideStateQueryKey(targetIdentityId), data);
      queryClient.setQueryData<UserSettingsResponse>(["/api/settings"], (prev) =>
        prev
          ? {
              ...prev,
              helpGuideVersion: data.helpGuideVersion,
              helpGuideCompletedAt: data.helpGuideCompletedAt,
            }
          : prev,
      );
      window.dispatchEvent(new Event("help-guide-reset"));
      toast({ title: "Welcome guide reopened" });
    },
    onError: () => {
      toast({ title: "Failed to reset welcome guide", variant: "destructive" });
    },
  });


  const {
    catalogs: wireCatalogs,
    isLoading: wireCatalogsLoading,
    addCatalog,
    isAdding: isAddingCatalog,
    bulkAddCatalogs,
    isBulkAdding,
    deleteCatalog,
  } = useWireCatalogs();


  const [wireCatSearch, setWireCatSearch] = useState("");

  const [showAddCatalogForm, setShowAddCatalogForm] = useState(false);

  const [showBulkImport, setShowBulkImport] = useState(false);

  const [showBuiltInCatalog, setShowBuiltInCatalog] = useState(false);

  const [builtInSearch, setBuiltInSearch] = useState("");

  const [bulkCsvText, setBulkCsvText] = useState("");

  const [bulkPreview, setBulkPreview] = useState<Omit<UserWireCatalog, "id" | "userId">[] | null>(null);

  const [bulkError, setBulkError] = useState<string | null>(null);

  const csvFileInputRef = useRef<HTMLInputElement>(null);

  const [newCat, setNewCat] = useState({
    catalog: "", vendor: "", reelLength: "", description: "",
    color: "", jacketType: "", conductors: "", groundSize: "", wireType: "",
  });


  const filteredWireCatalogs = useMemo(() => {
    if (!wireCatSearch.trim()) return wireCatalogs;
    const q = wireCatSearch.toLowerCase();
    return wireCatalogs.filter(c =>
      c.catalog.toLowerCase().includes(q) ||
      c.vendor.toLowerCase().includes(q) ||
      (c.description || "").toLowerCase().includes(q) ||
      (c.wireType || "").toLowerCase().includes(q)
    );
  }, [wireCatalogs, wireCatSearch]);


  const filteredBuiltIn = useMemo(() => {
    if (!builtInSearch.trim()) return CATALOG;
    const q = builtInSearch.toLowerCase();
    return CATALOG.filter(c =>
      c.catalog.toLowerCase().includes(q) ||
      c.vendor.toLowerCase().includes(q) ||
      c.description.toLowerCase().includes(q)
    );
  }, [builtInSearch]);


  const parseCsvForImport = (text: string) => {
    setBulkError(null);
    const normalizedText = text.trim();
    if (!normalizedText) {
      setBulkError("CSV must have a header row and at least one data row.");
      setBulkPreview(null);
      return;
    }
    const sep = detectDelimitedSeparator(normalizedText);
    let parsedRows: Array<{ fields: string[]; line: number }>;
    try {
      parsedRows = parseDelimitedRows(normalizedText, sep);
    } catch (error) {
      setBulkError(error instanceof Error ? error.message : "Could not parse delimited catalog data.");
      setBulkPreview(null);
      return;
    }
    if (parsedRows.length < 2) {
      setBulkError("CSV must have a header row and at least one data row.");
      setBulkPreview(null);
      return;
    }
    const headers = parsedRows[0].fields.map(h => h.toLowerCase().replace(/[^a-z_\s]/g, ""));
    const colMap: Record<string, number> = {};
    const aliases: Record<string, string[]> = {
      catalog: ["catalog", "category", "sku", "code", "catalog code", "category code"],
      vendor: ["vendor", "vendor code"],
      reelLength: ["reel length", "reellength", "footage", "length", "reel_length", "feet"],
      description: ["description", "notes", "desc"],
      color: ["color", "colour"],
      jacketType: ["jacket type", "jackettype", "jacket_type", "jacket"],
      conductors: ["conductors", "number of conductors", "conductor count", "num conductors"],
      groundSize: ["ground size", "groundsize", "ground_size", "ground"],
      wireType: ["wire type", "wiretype", "wire_type", "type"],
      unit: ["unit", "units", "unit of measure", "uom"],
    };
    for (const [field, fieldAliases] of Object.entries(aliases)) {
      const idx = headers.findIndex(h => fieldAliases.includes(h));
      if (idx >= 0) colMap[field] = idx;
    }
    if (!("catalog" in colMap) || !("vendor" in colMap) || !("reelLength" in colMap)) {
      setBulkError("CSV must have columns for: Catalog (or SKU/Code), Vendor, and Reel Length (or Footage).");
      setBulkPreview(null);
      return;
    }
    const rows: Omit<UserWireCatalog, "id" | "userId">[] = [];
    const errors: string[] = [];
    for (let i = 1; i < parsedRows.length; i++) {
      const { fields: cols, line } = parsedRows[i];
      const catalog = cols[colMap.catalog] || "";
      const vendor = cols[colMap.vendor] || "";
      const reelLengthStr = cols[colMap.reelLength] || "";
      const rawReelLength = parseInt(reelLengthStr);
      if (!catalog) { errors.push(`Row ${line}: missing catalog code`); continue; }
      if (!vendor) { errors.push(`Row ${line}: missing vendor`); continue; }
      if (isNaN(rawReelLength) || rawReelLength <= 0) { errors.push(`Row ${line}: invalid reel length "${reelLengthStr}"`); continue; }
      const rowUnitStr = colMap.unit !== undefined ? (cols[colMap.unit] || "").toLowerCase().trim() : "";
      const rowUnit: UnitType = rowUnitStr === "meters" || rowUnitStr === "m" ? "meters" : rowUnitStr === "feet" || rowUnitStr === "ft" ? "feet" : currentUnit;
      const reelLength = toBaseFeet(rawReelLength, rowUnit);
      rows.push({
        catalog,
        vendor,
        reelLength,
        description: colMap.description !== undefined ? (cols[colMap.description] || null) : null,
        color: colMap.color !== undefined ? (cols[colMap.color] || null) : null,
        jacketType: colMap.jacketType !== undefined ? (cols[colMap.jacketType] || null) : null,
        conductors: colMap.conductors !== undefined ? (cols[colMap.conductors] || null) : null,
        groundSize: colMap.groundSize !== undefined ? (cols[colMap.groundSize] || null) : null,
        wireType: colMap.wireType !== undefined ? (cols[colMap.wireType] || null) : null,
      });
    }
    if (errors.length > 0 && rows.length === 0) {
      setBulkError(errors.join("; "));
      setBulkPreview(null);
      return;
    }
    if (errors.length > 0) {
      setBulkError(`${errors.length} row(s) skipped: ${errors.slice(0, 3).join("; ")}${errors.length > 3 ? "..." : ""}`);
    }
    setBulkPreview(rows);
  };


  const exportWireCatalogs = () => {
    const headers = ["Catalog", "Vendor", `Reel Length (${unitLabelFull(currentUnit)})`, "Description", "Color", "Jacket Type", "Conductors", "Ground Size", "Wire Type", "Source"];
    const builtInRows = CATALOG.map(c => {
      const parsed = parseCatalogEntry(c);
      return [c.catalog, c.vendor, parsed.footage ? String(toDisplayUnit(parsed.footage, currentUnit)) : "", c.description, "", "", "", "", parsed.wireType || "", "Built-in"];
    });
    const customRows = wireCatalogs.map(c => [
      c.catalog, c.vendor, String(toDisplayUnit(c.reelLength, currentUnit)), c.description || "", c.color || "",
      c.jacketType || "", c.conductors || "", c.groundSize || "", c.wireType || "", "Custom",
    ]);
    const allRows = [headers, ...builtInRows, ...customRows];
    const csvContent = allRows.map(row => row.map(cell => `"${(cell || "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "wire-catalogs.csv";
    a.click();
    URL.revokeObjectURL(url);
    toast({ title: `Exported ${CATALOG.length + wireCatalogs.length} catalog entries as CSV` });
  };


  const currentUnit: UnitType = (settings?.defaultUnit as UnitType) || "feet";

  const uLabel = unitLabel(currentUnit);


  const encodingEnabled = settings?.encodingEnabled ?? false;

  const refreshSettings = async () => {
    const settingsRefreshKeys = new Set([
      "/api/settings",
      "/api/storage/usage",
      "/api/auth/user",
      "/api/wire-catalogs",
      "/api/shared-wire-catalogs",
    ]);
    await queryClient.refetchQueries({
      type: "active",
      predicate: ({ queryKey }) =>
        queryKey.length === 1 && settingsRefreshKeys.has(String(queryKey[0])),
    }, { throwOnError: true });
  };

  const hasUnsavedTextPreferences = Boolean(
    textPreferenceDraftsReady &&
    settings &&
    TEXT_PREFERENCE_FIELDS.some(
      (field) => textPreferenceDrafts[field] !== (settings[field] ?? ""),
    ),
  );

  const settingsRefreshDisabled = Boolean(
    props.refreshDisabled ||
    confirmEnableOpen ||
    confirmDisableOpen ||
    editingName ||
    feedbackMessage.trim().length > 0 ||
    showAddCatalogForm ||
    showBulkImport ||
    hasUnsavedTextPreferences ||
    localPhotoQuality !== null ||
    localReceivingQuality !== null ||
    localOnFloorQuality !== null ||
    updateName.isPending ||
    uploadAvatar.isPending ||
    removeAvatar.isPending ||
    uploadLogo.isPending ||
    removeLogo.isPending ||
    backfillSizes.isPending ||
    toggleEncoding.isPending ||
    updateSetting.isPending ||
    submitFeedback.isPending ||
    isAddingCatalog ||
    isBulkAdding
  );

  return (
<>
          <TabsContent value="settings" className="mt-6">
            <PullToRefresh
              onRefresh={refreshSettings}
              disabled={settingsRefreshDisabled}
              testId="button-refresh-settings"
            >
            <div className="space-y-6">
            <p className="text-sm text-muted-foreground">
              Manage your account preferences, display, and data options.
            </p>

            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <HardDrive className="h-5 w-5 text-primary" />
                    <CardTitle className="text-base">Storage Usage</CardTitle>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      queryClient.invalidateQueries({ queryKey: ["/api/storage/usage"] });
                    }}
                    data-testid="button-refresh-storage"
                  >
                    <RefreshCw className={`h-4 w-4 ${storageLoading ? "animate-spin" : ""}`} />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {storageLoading ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="storage-loading">
                    <Loader2 className="h-4 w-4 animate-spin" /> Loading storage info...
                  </div>
                ) : storageUsage ? (() => {
                  const pct = Math.min((storageUsage.userBytes / PHOTO_STORAGE_QUOTA_BYTES) * 100, 100);
                  const formatBytes = (b: number) => {
                    if (b === 0) return "0 B";
                    if (b < 1024) return `${b} B`;
                    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
                    if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
                    return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
                  };
                  const hasUnknown = storageUsage.unknownSizeCount > 0;
                  return (
                    <>
                      <div>
                        <div className="flex items-center justify-between text-sm mb-1.5">
                          <span className="font-medium" data-testid="text-storage-used">
                            {formatBytes(storageUsage.userBytes)} used
                          </span>
                          <span className="text-muted-foreground" data-testid="text-storage-limit">
                            {formatBytes(PHOTO_STORAGE_QUOTA_BYTES)} limit
                          </span>
                        </div>
                        <Progress value={pct} className="h-2.5" data-testid="progress-storage" />
                        <p className="text-xs text-muted-foreground mt-1.5" data-testid="text-storage-details">
                          {storageUsage.userPhotoCount} photo{storageUsage.userPhotoCount !== 1 ? "s" : ""} across {storageUsage.userSessionCount} session{storageUsage.userSessionCount !== 1 ? "s" : ""}
                        </p>
                      </div>
                      {hasUnknown && (
                        <div className="flex items-center gap-2 bg-muted/50 rounded-md p-2.5">
                          <Info className="h-4 w-4 text-muted-foreground shrink-0" />
                          <div className="flex-1 text-xs text-muted-foreground">
                            {storageUsage.unknownSizeCount} photo{storageUsage.unknownSizeCount !== 1 ? "s" : ""} missing file size data.
                          </div>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => backfillSizes.mutate()}
                            disabled={backfillSizes.isPending}
                            data-testid="button-backfill-sizes"
                          >
                            {backfillSizes.isPending ? (
                              <Loader2 className="h-3 w-3 animate-spin mr-1" />
                            ) : (
                              <RefreshCw className="h-3 w-3 mr-1" />
                            )}
                            {backfillCursor === null ? "Calculate" : "Continue"}
                          </Button>
                        </div>
                      )}
                      {storageUsage.pendingIntentCount > 0 && (
                        <div className="flex items-center gap-2 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 rounded-md p-2.5" data-testid="banner-pending-uploads">
                          <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />
                          <p className="text-xs text-amber-700 dark:text-amber-400">
                            <span className="font-medium">{storageUsage.pendingIntentCount} pending upload{storageUsage.pendingIntentCount !== 1 ? "s" : ""}</span>
                            {storageUsage.oldestIntentAgeMinutes !== null && (
                              <> — oldest started {storageUsage.oldestIntentAgeMinutes < 60
                                ? `${storageUsage.oldestIntentAgeMinutes}m`
                                : `${Math.floor(storageUsage.oldestIntentAgeMinutes / 60)}h ${storageUsage.oldestIntentAgeMinutes % 60}m`} ago
                              </>
                            )}
                            {storageUsage.oldestIntentAgeMinutes !== null && storageUsage.oldestIntentAgeMinutes >= 60 && " (may be stalled)"}
                          </p>
                        </div>
                      )}
                    </>
                  );
                })() : (
                  <p className="text-sm text-muted-foreground" data-testid="text-storage-unavailable">Storage data unavailable.</p>
                )}
              </CardContent>
            </Card>

            {!settings && isLoading && (
              <Card data-testid="settings-loading">
                <CardContent className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading settings...
                </CardContent>
              </Card>
            )}

            {!settings && settingsError && (
              <Card data-testid="settings-error">
                <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
                  <div className="flex items-center gap-3">
                    <AlertTriangle className="h-5 w-5 text-destructive shrink-0" />
                    <p className="text-sm">Settings could not be loaded. Your saved preferences are unavailable.</p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => { void queryClient.refetchQueries({ queryKey: ["/api/settings"], exact: true }); }}
                    data-testid="button-retry-settings"
                  >
                    <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                    Retry
                  </Button>
                </CardContent>
              </Card>
            )}

            {settings && settingsError && (
              <Card data-testid="settings-refresh-error">
                <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
                  <p className="text-sm text-muted-foreground">Could not refresh settings. Showing the last successfully loaded preferences.</p>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => { void queryClient.refetchQueries({ queryKey: ["/api/settings"], exact: true }); }}
                    data-testid="button-retry-settings"
                  >
                    <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                    Retry
                  </Button>
                </CardContent>
              </Card>
            )}

            {settings && textPreferenceDraftsReady && (
              <>
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Monitor className="h-5 w-5 text-primary" />
                  <CardTitle className="text-base">Display</CardTitle>
                </div>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <Label className="text-sm font-medium">Theme</Label>
                    <p className="text-xs text-muted-foreground">Choose your preferred color theme.</p>
                  </div>
                  <Select
                    value={settings?.defaultTheme || "system"}
                    onValueChange={(val) => {
                      saveSetting("defaultTheme", val);
                      setThemeMode(val as "light" | "dark" | "system");
                    }}
                    data-testid="select-default-theme"
                  >
                    <SelectTrigger className="w-[140px]" data-testid="select-trigger-theme">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="light"><span className="flex items-center gap-2"><Sun className="h-3.5 w-3.5" /> Light</span></SelectItem>
                      <SelectItem value="dark"><span className="flex items-center gap-2"><Moon className="h-3.5 w-3.5" /> Dark</span></SelectItem>
                      <SelectItem value="system"><span className="flex items-center gap-2"><Monitor className="h-3.5 w-3.5" /> System</span></SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Separator />
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <Label className="text-sm font-medium">Dashboard Thumbnail Size</Label>
                    <p className="text-xs text-muted-foreground">Size of session preview images on the dashboard.</p>
                  </div>
                  <Select
                    value={settings?.thumbnailSize || "medium"}
                    onValueChange={(val) => saveSetting("thumbnailSize", val)}
                    data-testid="select-thumbnail-size"
                  >
                    <SelectTrigger className="w-[140px]" data-testid="select-trigger-thumbnail">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">None</SelectItem>
                      <SelectItem value="small">Small</SelectItem>
                      <SelectItem value="medium">Medium</SelectItem>
                      <SelectItem value="large">Large</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Separator />
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <Label className="text-sm font-medium">Timezone</Label>
                    <p className="text-xs text-muted-foreground">Used for all timestamps including photo capture times and PDF exports.</p>
                  </div>
                  <Select
                    value={settings?.timezone || "America/Chicago"}
                    onValueChange={(val) => saveSetting("timezone", val)}
                    data-testid="select-timezone"
                  >
                    <SelectTrigger className="w-[200px]" data-testid="select-trigger-timezone">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="America/New_York">Eastern (ET)</SelectItem>
                      <SelectItem value="America/Chicago">Central (CT)</SelectItem>
                      <SelectItem value="America/Denver">Mountain (MT)</SelectItem>
                      <SelectItem value="America/Los_Angeles">Pacific (PT)</SelectItem>
                      <SelectItem value="America/Anchorage">Alaska (AKT)</SelectItem>
                      <SelectItem value="Pacific/Honolulu">Hawaii (HT)</SelectItem>
                      <SelectItem value="America/Phoenix">Arizona (MST)</SelectItem>
                      <SelectItem value="UTC">UTC</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Target className="h-5 w-5 text-primary" />
                  <CardTitle className="text-base">Accessibility</CardTitle>
                </div>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <Label className="text-sm font-medium">Larger Touch Targets</Label>
                    <p className="text-xs text-muted-foreground">Increases pin and button tap areas for easier interaction on mobile devices.</p>
                  </div>
                  <Switch
                    checked={settings?.largerTouchTargets ?? false}
                    onCheckedChange={(checked) => saveSetting("largerTouchTargets", checked)}
                    data-testid="switch-larger-touch-targets"
                  />
                </div>
                <Separator />
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <Label className="text-sm font-medium">Text Size</Label>
                    <p className="text-xs text-muted-foreground">Adjust the base text size across the app. Disabled during Mobile Flow.</p>
                  </div>
                  <Select
                    value={settings?.textSize || "default"}
                    onValueChange={(val) => saveSetting("textSize", val)}
                    data-testid="select-text-size"
                  >
                    <SelectTrigger className="w-[140px]" data-testid="select-trigger-text-size">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="small"><span style={{ fontSize: "12px" }}>Small</span></SelectItem>
                      <SelectItem value="default"><span style={{ fontSize: "14px" }}>Default</span></SelectItem>
                      <SelectItem value="large"><span style={{ fontSize: "17px" }}>Large</span></SelectItem>
                      <SelectItem value="extra-large"><span style={{ fontSize: "20px" }}>Extra Large</span></SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Keyboard className="h-5 w-5 text-primary" />
                  <CardTitle className="text-base">Data Entry</CardTitle>
                </div>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <Label className="text-sm font-medium">Default Starting Aisle</Label>
                    <p className="text-xs text-muted-foreground">Auto-fill the aisle field with this value for new entries.</p>
                  </div>
                  <Input
                    className="w-[140px]"
                    placeholder="e.g. Receiving"
                    value={textPreferenceDrafts.defaultAislePrefix}
                    onChange={(e) => updateTextPreferenceDraft("defaultAislePrefix", e.target.value)}
                    data-testid="input-default-aisle-prefix"
                  />
                </div>
                <Separator />
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <Label className="text-sm font-medium">Section Auto-Advance Step</Label>
                    <p className="text-xs text-muted-foreground">How much the section number increments automatically (e.g., 1 = 01, 02, 03; 2 = 01, 03, 05).</p>
                  </div>
                  <Select
                    value={String(settings?.sectionAdvanceStep || 1)}
                    onValueChange={(val) => saveSetting("sectionAdvanceStep", parseInt(val))}
                    data-testid="select-section-advance"
                  >
                    <SelectTrigger className="w-[140px]" data-testid="select-trigger-section-advance">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">By 1 (001, 002, 003...)</SelectItem>
                      <SelectItem value="2">By 2 (001, 003, 005...)</SelectItem>
                      <SelectItem value="3">By 3 (001, 004, 007...)</SelectItem>
                      <SelectItem value="5">By 5 (001, 006, 011...)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Separator />
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <Label className="text-sm font-medium">Default Unit of Measurement</Label>
                    <p className="text-xs text-muted-foreground">Unit used for entering and displaying footage values. Changing this does not convert previously stored data — values are always stored internally in feet and converted for display.</p>
                  </div>
                  <Select
                    value={settings?.defaultUnit || "feet"}
                    onValueChange={(val) => saveSetting("defaultUnit", val)}
                    data-testid="select-default-unit"
                  >
                    <SelectTrigger className="w-[140px]" data-testid="select-trigger-unit">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="feet">Feet (ft)</SelectItem>
                      <SelectItem value="meters">Meters (m)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Separator />
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <Label className="text-sm font-medium">Auto-link child photo pins to parent pins</Label>
                    <p className="text-xs text-muted-foreground">
                      When Auto-Pin or AI Label Scanning completes on a detail photo, automatically link high-confidence, unambiguous pins to matching parent-photo pins. Ambiguous matches and conflicting entries stay unlinked for manual review.
                    </p>
                  </div>
                  <Switch
                    checked={settings?.autoLinkChildPins ?? false}
                    onCheckedChange={(checked) => saveSetting("autoLinkChildPins", checked)}
                    data-testid="switch-auto-link-child-pins"
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Cable className="h-5 w-5 text-primary" />
                    <CardTitle className="text-base">Wire Catalogs</CardTitle>
                    {wireCatalogs.length > 0 && (
                      <Badge variant="secondary" className="no-default-hover-elevate no-default-active-elevate" data-testid="badge-wire-catalog-count">
                        {wireCatalogs.length}
                      </Badge>
                    )}
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-xs text-muted-foreground">
                  Add custom wire catalog entries that appear in autocomplete alongside the built-in catalog.
                </p>

                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="outline" onClick={() => { setShowAddCatalogForm(!showAddCatalogForm); setShowBulkImport(false); }} data-testid="button-toggle-add-catalog">
                    <Plus className="h-3.5 w-3.5 mr-1" />
                    Add Catalog
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => { setShowBulkImport(!showBulkImport); setShowAddCatalogForm(false); setBulkPreview(null); setBulkError(null); setBulkCsvText(""); }} data-testid="button-toggle-bulk-import">
                    <FileUp className="h-3.5 w-3.5 mr-1" />
                    Bulk Import
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => exportWireCatalogs()} data-testid="button-export-csv">
                    <Download className="h-3.5 w-3.5 mr-1" />
                    Export CSV
                  </Button>
                </div>

                {showAddCatalogForm && (
                  <div className="border rounded-md p-3 space-y-3 bg-muted/20">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <Label className="text-xs">Catalog Code *</Label>
                          <Input value={newCat.catalog} onChange={(e) => setNewCat((s: typeof newCat) => ({ ...s, catalog: e.target.value }))} placeholder="e.g. THHN10BK500" className="h-8 text-sm" data-testid="input-new-cat-catalog" />
                      </div>
                      <div>
                        <Label className="text-xs">Vendor *</Label>
                          <Input value={newCat.vendor} onChange={(e) => setNewCat((s: typeof newCat) => ({ ...s, vendor: e.target.value }))} placeholder="e.g. COP" className="h-8 text-sm" data-testid="input-new-cat-vendor" />
                      </div>
                      <div>
                        <Label className="text-xs">Reel Length ({uLabel}) *</Label>
                          <Input type="number" value={newCat.reelLength} onChange={(e) => setNewCat((s: typeof newCat) => ({ ...s, reelLength: e.target.value }))} placeholder={currentUnit === "meters" ? "e.g. 305" : "e.g. 1000"} className="h-8 text-sm" data-testid="input-new-cat-reel-length" />
                      </div>
                      <div>
                        <Label className="text-xs">Description</Label>
                          <Input value={newCat.description} onChange={(e) => setNewCat((s: typeof newCat) => ({ ...s, description: e.target.value }))} placeholder="Optional notes" className="h-8 text-sm" data-testid="input-new-cat-description" />
                      </div>
                      <div>
                        <Label className="text-xs">Color</Label>
                          <Input value={newCat.color} onChange={(e) => setNewCat((s: typeof newCat) => ({ ...s, color: e.target.value }))} placeholder="e.g. BK" className="h-8 text-sm" data-testid="input-new-cat-color" />
                      </div>
                      <div>
                        <Label className="text-xs">Jacket Type</Label>
                          <Input value={newCat.jacketType} onChange={(e) => setNewCat((s: typeof newCat) => ({ ...s, jacketType: e.target.value }))} placeholder="e.g. THHN" className="h-8 text-sm" data-testid="input-new-cat-jacket" />
                      </div>
                      <div>
                        <Label className="text-xs">Conductors</Label>
                          <Input value={newCat.conductors} onChange={(e) => setNewCat((s: typeof newCat) => ({ ...s, conductors: e.target.value }))} placeholder="e.g. 3" className="h-8 text-sm" data-testid="input-new-cat-conductors" />
                      </div>
                      <div>
                        <Label className="text-xs">Ground Size</Label>
                          <Input value={newCat.groundSize} onChange={(e) => setNewCat((s: typeof newCat) => ({ ...s, groundSize: e.target.value }))} placeholder="e.g. 10" className="h-8 text-sm" data-testid="input-new-cat-ground" />
                      </div>
                      <div>
                        <Label className="text-xs">Wire Type</Label>
                          <Input value={newCat.wireType} onChange={(e) => setNewCat((s: typeof newCat) => ({ ...s, wireType: e.target.value }))} placeholder="e.g. THHN, SER, URD" className="h-8 text-sm" data-testid="input-new-cat-wire-type" />
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        disabled={!newCat.catalog.trim() || !newCat.vendor.trim() || !newCat.reelLength || isAddingCatalog}
                        onClick={async () => {
                          try {
                            await addCatalog({
                              catalog: newCat.catalog.trim(),
                              vendor: newCat.vendor.trim(),
                              reelLength: toBaseFeet(parseInt(newCat.reelLength), currentUnit),
                              description: newCat.description.trim() || null,
                              color: newCat.color.trim() || null,
                              jacketType: newCat.jacketType.trim() || null,
                              conductors: newCat.conductors.trim() || null,
                              groundSize: newCat.groundSize.trim() || null,
                              wireType: newCat.wireType.trim() || null,
                            });
                            setNewCat({ catalog: "", vendor: "", reelLength: "", description: "", color: "", jacketType: "", conductors: "", groundSize: "", wireType: "" });
                            toast({ title: "Catalog entry added" });
                          } catch {
                            toast({ title: "Failed to add catalog entry", variant: "destructive" });
                          }
                        }}
                        data-testid="button-save-catalog"
                      >
                        {isAddingCatalog ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <Check className="h-3 w-3 mr-1" />}
                        Save
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setShowAddCatalogForm(false)} data-testid="button-cancel-add-catalog">
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}

                {showBulkImport && (
                  <div className="border rounded-md p-3 space-y-3 bg-muted/20">
                    <p className="text-xs text-muted-foreground">
                      Paste CSV or upload a file (CSV or TSV — Excel not supported). Required columns: <strong>Catalog</strong> (or SKU/Code), <strong>Vendor</strong>, <strong>Reel Length</strong> (or Footage). Optional: Description, Color, Jacket Type, Conductors, Ground Size, Wire Type, Unit.
                      Reel lengths are assumed to be in {unitLabelFull(currentUnit)} (your current setting) unless a <strong>Unit</strong> column specifies "ft" or "m" per row.
                    </p>
                    <Textarea
                      placeholder={"Catalog,Vendor,Reel Length,Description,Wire Type\nTHHN10BK500,COP,500,#10 AWG THHN Black,THHN\nSER224500,COP,500,2/0-2/0-4 SER Cable,SER"}
                      value={bulkCsvText}
                      onChange={(e) => { setBulkCsvText(e.target.value); setBulkPreview(null); setBulkError(null); }}
                      rows={5}
                      className="text-xs font-mono"
                      data-testid="textarea-bulk-csv"
                    />
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={() => csvFileInputRef.current?.click()} data-testid="button-upload-csv">
                        <Upload className="h-3 w-3 mr-1" />
                        Upload File
                      </Button>
                      <input
                        ref={csvFileInputRef}
                        type="file"
                        accept=".csv,.tsv,.txt"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          const reader = new FileReader();
                          reader.onload = (ev) => {
                            const text = ev.target?.result as string;
                            setBulkCsvText(text);
                            parseCsvForImport(text);
                          };
                          reader.readAsText(file);
                          if (csvFileInputRef.current) csvFileInputRef.current.value = "";
                        }}
                        data-testid="input-csv-file"
                      />
                      <Button size="sm" onClick={() => parseCsvForImport(bulkCsvText)} disabled={!bulkCsvText.trim()} data-testid="button-preview-csv">
                        Preview
                      </Button>
                    </div>
                    {bulkError && (
                      <div className="flex items-start gap-2 text-xs text-destructive bg-destructive/10 rounded p-2" data-testid="text-bulk-error">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                        {bulkError}
                      </div>
                    )}
                    {bulkPreview && bulkPreview.length > 0 && (
                      <div className="space-y-2">
                        <p className="text-xs font-medium">{bulkPreview.length} catalog entries ready to import:</p>
                        <div className="max-h-40 overflow-y-auto border rounded">
                          <table className="w-full text-xs">
                            <thead className="bg-muted/50 sticky top-0">
                              <tr>
                                <th className="text-left p-1.5 font-medium">Catalog</th>
                                <th className="text-left p-1.5 font-medium">Vendor</th>
                                <th className="text-right p-1.5 font-medium">Length</th>
                                <th className="text-left p-1.5 font-medium">Wire Type</th>
                                <th className="text-left p-1.5 font-medium">Description</th>
                              </tr>
                            </thead>
                            <tbody>
                              {bulkPreview.slice(0, 20).map((row: any, i: number) => (
                                <tr key={i} className={i % 2 === 0 ? "" : "bg-muted/20"} data-testid={`row-bulk-preview-${i}`}>
                                  <td className="p-1.5 font-mono">{row.catalog}</td>
                                  <td className="p-1.5">{row.vendor}</td>
                                  <td className="p-1.5 text-right tabular-nums">{toDisplayUnit(row.reelLength, currentUnit)} {uLabel}</td>
                                  <td className="p-1.5">{row.wireType || "—"}</td>
                                  <td className="p-1.5 truncate max-w-[120px]">{row.description || "—"}</td>
                                </tr>
                              ))}
                              {bulkPreview.length > 20 && (
                                <tr><td colSpan={5} className="p-1.5 text-center text-muted-foreground">...and {bulkPreview.length - 20} more</td></tr>
                              )}
                            </tbody>
                          </table>
                        </div>
                        <Button
                          size="sm"
                          disabled={isBulkAdding}
                          onClick={async () => {
                            try {
                              await bulkAddCatalogs(bulkPreview);
                              toast({ title: `${bulkPreview.length} catalog entries imported` });
                              setBulkPreview(null);
                              setBulkCsvText("");
                              setBulkError(null);
                              setShowBulkImport(false);
                            } catch {
                              toast({ title: "Failed to import catalog entries", variant: "destructive" });
                            }
                          }}
                          data-testid="button-confirm-bulk-import"
                        >
                          {isBulkAdding ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <Check className="h-3 w-3 mr-1" />}
                          Import {bulkPreview.length} Catalog Entries
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                {wireCatalogs.length > 0 && (
                  <>
                    {wireCatalogs.length > 5 && (
                      <div className="relative">
                        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                        <Input
                          placeholder="Search catalog entries..."
                          value={wireCatSearch}
                          onChange={(e) => setWireCatSearch(e.target.value)}
                          className="h-8 text-sm pl-8"
                          data-testid="input-search-wire-catalogs"
                        />
                      </div>
                    )}
                    <div className="max-h-60 overflow-y-auto border rounded-md">
                      <table className="w-full text-xs">
                        <thead className="bg-muted/50 sticky top-0">
                          <tr>
                            <th className="text-left p-1.5 font-medium">Catalog</th>
                            <th className="text-left p-1.5 font-medium">Vendor</th>
                            <th className="text-right p-1.5 font-medium">Length</th>
                            <th className="text-left p-1.5 font-medium">Wire Type</th>
                            <th className="text-left p-1.5 font-medium">Description</th>
                            <th className="w-8"></th>
                          </tr>
                        </thead>
                        <tbody>
                        {filteredWireCatalogs.map((cat: any) => (
                            <tr key={cat.id} className="hover:bg-muted/30" data-testid={`row-wire-catalog-${cat.id}`}>
                              <td className="p-1.5 font-mono font-medium">{cat.catalog}</td>
                              <td className="p-1.5">{cat.vendor}</td>
                              <td className="p-1.5 text-right tabular-nums">{toDisplayUnit(cat.reelLength, currentUnit)} {uLabel}</td>
                              <td className="p-1.5">{cat.wireType || "—"}</td>
                              <td className="p-1.5 truncate max-w-[120px]" title={[cat.description, cat.color, cat.jacketType, cat.conductors ? `${cat.conductors} cond` : null, cat.groundSize ? `GND ${cat.groundSize}` : null].filter(Boolean).join(" | ")}>
                                {cat.description || "—"}
                              </td>
                              <td className="p-1">
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="h-6 w-6"
                                  onClick={() => deleteCatalog(cat.id)}
                                  data-testid={`button-delete-catalog-${cat.id}`}
                                >
                                  <Trash2 className="h-3 w-3 text-muted-foreground hover:text-destructive" />
                                </Button>
                              </td>
                            </tr>
                          ))}
                          {filteredWireCatalogs.length === 0 && (
                            <tr><td colSpan={6} className="p-3 text-center text-muted-foreground">No matching catalog entries found.</td></tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}

                {wireCatalogs.length === 0 && !wireCatalogsLoading && !showAddCatalogForm && !showBulkImport && (
                  <p className="text-xs text-muted-foreground italic" data-testid="text-no-wire-catalogs">
                    No custom catalog entries yet. Add entries individually or import them in bulk.
                  </p>
                )}

                <div className="border-t pt-3 mt-2">
                  <button
                    className="flex items-center gap-2 w-full text-left text-sm font-medium"
                    onClick={() => setShowBuiltInCatalog(!showBuiltInCatalog)}
                    data-testid="button-toggle-built-in-catalog"
                  >
                    <ChevronDown className={`h-4 w-4 transition-transform ${showBuiltInCatalog ? "" : "-rotate-90"}`} />
                    Built-in Catalog
                    <Badge variant="outline" className="no-default-hover-elevate no-default-active-elevate ml-1">
                      {CATALOG.length}
                    </Badge>
                  </button>
                  {showBuiltInCatalog && (
                    <div className="mt-3 space-y-2">
                      <p className="text-xs text-muted-foreground">
                        These are the default wire entries included with the app. They are always available in autocomplete.
                      </p>
                      <div className="relative">
                        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                        <Input
                          placeholder="Search built-in catalog..."
                          value={builtInSearch}
                          onChange={(e) => setBuiltInSearch(e.target.value)}
                          className="h-8 text-sm pl-8"
                          data-testid="input-search-built-in-catalog"
                        />
                      </div>
                      <div className="max-h-60 overflow-y-auto border rounded-md">
                        <table className="w-full text-xs">
                          <thead className="bg-muted/50 sticky top-0">
                            <tr>
                              <th className="text-left p-1.5 font-medium">Catalog</th>
                              <th className="text-left p-1.5 font-medium">Vendor</th>
                              <th className="text-left p-1.5 font-medium">Description</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredBuiltIn.map((entry: any, idx: number) => (
                              <tr key={idx} className="hover:bg-muted/30" data-testid={`row-built-in-${idx}`}>
                                <td className="p-1.5 font-mono font-medium">{entry.catalog}</td>
                                <td className="p-1.5">{entry.vendor}</td>
                                <td className="p-1.5 truncate max-w-[180px]" title={entry.description}>{entry.description}</td>
                              </tr>
                            ))}
                            {filteredBuiltIn.length === 0 && (
                              <tr><td colSpan={3} className="p-3 text-center text-muted-foreground">No matching entries found.</td></tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Showing {filteredBuiltIn.length} of {CATALOG.length} entries
                      </p>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Camera className="h-5 w-5 text-primary" />
                  <CardTitle className="text-base">Photo Capture</CardTitle>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div>
                  <div className="flex items-center justify-between gap-4 mb-2">
                    <div>
                      <Label className="text-sm font-medium">Photo Quality</Label>
                      <p className="text-xs text-muted-foreground">Lower quality saves bandwidth but may reduce zoom clarity on reel labels. Higher quality preserves detail for accurate reading.</p>
                    </div>
                    <span className="text-sm font-mono font-semibold tabular-nums w-[3ch] text-right" data-testid="text-photo-quality-value">{localPhotoQuality ?? settings?.photoQuality ?? 95}%</span>
                  </div>
                  <Slider
                    value={[localPhotoQuality ?? settings?.photoQuality ?? 95]}
                    onValueChange={(val) => setLocalPhotoQuality(val[0])}
                    onValueCommit={(val) => { saveSetting("photoQuality", val[0]); setLocalPhotoQuality(null); }}
                    min={30}
                    max={100}
                    step={5}
                    className="w-full"
                    data-testid="slider-photo-quality"
                  />
                  <div className="relative w-full h-4 mt-0.5">
                    {[30, 40, 50, 60, 70, 80, 85, 90, 95, 100].map((tick) => {
                      const pct = ((tick - 30) / 70) * 100;
                      const isSelected = (localPhotoQuality ?? settings?.photoQuality ?? 95) === tick;
                      return (
                        <div
                          key={tick}
                          className="absolute flex flex-col items-center"
                          style={{ left: `calc(10px + (100% - 20px) * ${pct / 100})`, transform: "translateX(-50%)" }}
                        >
                          <div className={`w-px h-1.5 ${isSelected ? "bg-primary" : "bg-muted-foreground/40"}`} />
                          <span className={`text-[9px] tabular-nums ${isSelected ? "text-primary font-semibold" : "text-muted-foreground/60"}`}>
                            {tick}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="border-t pt-3 mt-3">
                  <div className="flex items-center justify-between gap-4 mb-2">
                    <div className="flex-1">
                      <Label className="text-sm font-medium">Receiving — Quality Override</Label>
                      <p className="text-xs text-muted-foreground">Use a lower quality for Receiving photos outside Mobile Flow. Mobile Flow always uses the main Photo Quality value.</p>
                    </div>
                    <Switch
                      checked={settings?.useReceivingQuality ?? true}
                      onCheckedChange={(checked) => saveSetting("useReceivingQuality", checked)}
                      data-testid="switch-receiving-quality"
                    />
                  </div>
                  {(settings?.useReceivingQuality ?? true) && (
                    <div className="pl-2 border-l-2 border-primary/20 ml-1 mt-2 space-y-1">
                      <div className="flex items-center justify-between gap-4">
                        <Label className="text-xs text-muted-foreground">Receiving photo quality</Label>
                        <span className="text-sm font-mono font-semibold tabular-nums w-[3ch] text-right" data-testid="text-receiving-quality-value">{localReceivingQuality ?? settings?.receivingPhotoQuality ?? 40}%</span>
                      </div>
                      <Slider
                        value={[localReceivingQuality ?? settings?.receivingPhotoQuality ?? 40]}
                        onValueChange={(val) => setLocalReceivingQuality(val[0])}
                        onValueCommit={(val) => { saveSetting("receivingPhotoQuality", val[0]); setLocalReceivingQuality(null); }}
                        min={30}
                        max={100}
                        step={5}
                        className="w-full"
                        data-testid="slider-receiving-quality"
                      />
                      <div className="relative w-full h-4 mt-0.5">
                        {[30, 40, 50, 60, 70, 80, 90, 100].map((tick) => {
                          const pct = ((tick - 30) / 70) * 100;
                          const isSelected = (localReceivingQuality ?? settings?.receivingPhotoQuality ?? 40) === tick;
                          return (
                            <div
                              key={tick}
                              className="absolute flex flex-col items-center"
                              style={{ left: `calc(10px + (100% - 20px) * ${pct / 100})`, transform: "translateX(-50%)" }}
                            >
                              <div className={`w-px h-1.5 ${isSelected ? "bg-primary" : "bg-muted-foreground/40"}`} />
                              <span className={`text-[9px] tabular-nums ${isSelected ? "text-primary font-semibold" : "text-muted-foreground/60"}`}>
                                {tick}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <div className="border-t pt-3 mt-3">
                  <div className="flex items-center justify-between gap-4 mb-2">
                    <div className="flex-1">
                      <Label className="text-sm font-medium">On Floor, In Front Of — Quality Override</Label>
                      <p className="text-xs text-muted-foreground">Use a lower quality for On Floor photos outside Mobile Flow. Mobile Flow always uses the main Photo Quality value.</p>
                    </div>
                    <Switch
                      checked={settings?.useOnFloorQuality ?? true}
                      onCheckedChange={(checked) => saveSetting("useOnFloorQuality", checked)}
                      data-testid="switch-on-floor-quality"
                    />
                  </div>
                  {(settings?.useOnFloorQuality ?? true) && (
                    <div className="pl-2 border-l-2 border-primary/20 ml-1 mt-2 space-y-1">
                      <div className="flex items-center justify-between gap-4">
                        <Label className="text-xs text-muted-foreground">On Floor photo quality</Label>
                        <span className="text-sm font-mono font-semibold tabular-nums w-[3ch] text-right" data-testid="text-on-floor-quality-value">{localOnFloorQuality ?? settings?.onFloorPhotoQuality ?? 40}%</span>
                      </div>
                      <Slider
                        value={[localOnFloorQuality ?? settings?.onFloorPhotoQuality ?? 40]}
                        onValueChange={(val) => setLocalOnFloorQuality(val[0])}
                        onValueCommit={(val) => { saveSetting("onFloorPhotoQuality", val[0]); setLocalOnFloorQuality(null); }}
                        min={30}
                        max={100}
                        step={5}
                        className="w-full"
                        data-testid="slider-on-floor-quality"
                      />
                      <div className="relative w-full h-4 mt-0.5">
                        {[30, 40, 50, 60, 70, 80, 90, 100].map((tick) => {
                          const pct = ((tick - 30) / 70) * 100;
                          const isSelected = (localOnFloorQuality ?? settings?.onFloorPhotoQuality ?? 40) === tick;
                          return (
                            <div
                              key={tick}
                              className="absolute flex flex-col items-center"
                              style={{ left: `calc(10px + (100% - 20px) * ${pct / 100})`, transform: "translateX(-50%)" }}
                            >
                              <div className={`w-px h-1.5 ${isSelected ? "bg-primary" : "bg-muted-foreground/40"}`} />
                              <span className={`text-[9px] tabular-nums ${isSelected ? "text-primary font-semibold" : "text-muted-foreground/60"}`}>
                                {tick}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Download className="h-5 w-5 text-primary" />
                  <CardTitle className="text-base">Export</CardTitle>
                </div>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <Label className="text-sm font-medium">Default Export Format</Label>
                    <p className="text-xs text-muted-foreground">Preferred format when exporting session data.</p>
                  </div>
                  <Select
                    value={settings?.defaultExportFormat === "csv" ? "pdf" : (settings?.defaultExportFormat || "pdf")}
                    onValueChange={(val) => saveSetting("defaultExportFormat", val)}
                    data-testid="select-export-format"
                  >
                    <SelectTrigger className="w-[140px]" data-testid="select-trigger-export-format">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="pdf"><span className="flex items-center gap-2"><FileText className="h-3.5 w-3.5" /> PDF</span></SelectItem>
                      <SelectItem value="excel"><span className="flex items-center gap-2"><FileText className="h-3.5 w-3.5" /> Excel</span></SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Separator />
                <div className="space-y-2">
                  <Label className="text-sm font-medium">Company Name</Label>
                  <p className="text-xs text-muted-foreground">Appears in the header of exported PDF reports.</p>
                  <Input
                    placeholder="e.g. Acme Wire Co."
                    value={textPreferenceDrafts.companyName}
                    onChange={(e) => updateTextPreferenceDraft("companyName", e.target.value)}
                    data-testid="input-company-name"
                  />
                </div>
                <div className="space-y-2">
                  <Label className="text-sm font-medium">Company Logo</Label>
                  <p className="text-xs text-muted-foreground">Displayed alongside company name in PDF headers. Images are resized to fit (max 300x80px).</p>
                  {settings?.companyLogoKey ? (
                    <div className="flex items-center gap-3">
                      <div className="border rounded-md p-2 bg-muted/30 flex items-center justify-center" style={{ minWidth: 80, minHeight: 40 }}>
                        <img
                          src={settings.companyLogoKey}
                          alt="Company logo"
                          className="max-w-[150px] max-h-[40px] object-contain"
                          data-testid="img-company-logo"
                        />
                      </div>
                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => logoInputRef.current?.click()}
                          disabled={uploadLogo.isPending}
                          data-testid="button-change-logo"
                        >
                          {uploadLogo.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Upload className="h-3 w-3" />}
                          <span className="ml-1">Change</span>
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => removeLogo.mutate()}
                          disabled={removeLogo.isPending}
                          data-testid="button-remove-logo"
                        >
                          {removeLogo.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                          <span className="ml-1">Remove</span>
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => logoInputRef.current?.click()}
                      disabled={uploadLogo.isPending}
                      data-testid="button-upload-logo"
                    >
                      {uploadLogo.isPending ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <Upload className="h-3 w-3 mr-1" />}
                      Upload Logo
                    </Button>
                  )}
                  <input
                    ref={logoInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) uploadLogo.mutate(file);
                    }}
                    data-testid="input-logo-file"
                  />
                </div>
                <Separator />
                <div className="space-y-2">
                  <Label className="text-sm font-medium">PDF Footer Text</Label>
                  <p className="text-xs text-muted-foreground">Custom text displayed at the bottom of each exported PDF page.</p>
                  <Textarea
                    placeholder="e.g. Confidential — Internal Use Only"
                    value={textPreferenceDrafts.exportFooterText}
                    onChange={(e) => updateTextPreferenceDraft("exportFooterText", e.target.value)}
                    rows={2}
                    data-testid="input-export-footer"
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Shield className="h-5 w-5 text-primary" />
                  <CardTitle className="text-base">Data Encoding</CardTitle>
                  {encodingEnabled ? (
                    <Badge variant="default" className="no-default-hover-elevate no-default-active-elevate" data-testid="badge-encoding-status">
                      <Lock className="h-3 w-3 mr-1" />
                      Active
                    </Badge>
                  ) : (
                    <Badge variant="secondary" className="no-default-hover-elevate no-default-active-elevate" data-testid="badge-encoding-status">
                      <Unlock className="h-3 w-3 mr-1" />
                      Off
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-6">
                <p className="text-sm text-muted-foreground">
                  When enabled, your reel entry data (wire type, gauge, color, reel tags, manufacturer, notes, pallet ID, and position)
                  will be encrypted in the database using AES-256 encryption. A unique encryption key is generated automatically
                  and secured by the server. The data is automatically decrypted when you view it in the app.
                </p>

                {encodingRetryPayload && (
                  <div className="flex flex-col gap-3 p-3 rounded-md bg-amber-50 dark:bg-amber-900/20 border border-amber-300 dark:border-amber-700" data-testid="alert-encoding-retry">
                    <div className="flex items-start gap-3">
                      <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-amber-800 dark:text-amber-200">
                          {encodingRetryPayload.error === "verification_failed"
                            ? `Conversion failed${encodingRetryPayload.remainingCount != null ? ` — ${encodingRetryPayload.remainingCount} ${encodingRetryPayload.remainingCount === 1 ? "entry" : "entries"} not converted` : ""}`
                            : "Mixed encryption state"}
                        </p>
                        <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">{encodingRetryPayload.message}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 pl-8">
                      {encodingRetryPayload.error === "verification_failed" && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => toggleEncoding.mutate({ enabled: encodingRetryPayload.lastEnabled })}
                          disabled={toggleEncoding.isPending}
                          data-testid="button-retry-encoding"
                        >
                          {toggleEncoding.isPending ? (
                            <Loader2 className="h-3 w-3 animate-spin mr-1.5" />
                          ) : (
                            <RefreshCw className="h-3 w-3 mr-1.5" />
                          )}
                          Try Again
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-amber-700 dark:text-amber-300 hover:text-amber-900 dark:hover:text-amber-100"
                        onClick={() => setEncodingRetryPayload(null)}
                        data-testid="button-dismiss-encoding-error"
                      >
                        Dismiss
                      </Button>
                    </div>
                  </div>
                )}

                {encodingEnabled ? (
                  <div className="space-y-4">
                    <div className="flex items-center gap-3 p-3 rounded-md bg-primary/10 border border-primary/20">
                      <Shield className="h-5 w-5 text-primary shrink-0" />
                      <p className="text-sm">
                        Your data is currently encoded. Entry details are stored as encrypted text in the database and decrypted on-the-fly when you access them.
                      </p>
                    </div>

                    <Button
                      variant="outline"
                      onClick={() => setConfirmDisableOpen(true)}
                      disabled={toggleEncoding.isPending}
                      data-testid="button-disable-encoding"
                    >
                      {toggleEncoding.isPending ? (
                        <Loader2 className="h-4 w-4 animate-spin mr-2" />
                      ) : (
                        <ShieldOff className="h-4 w-4 mr-2" />
                      )}
                      Disable Encoding
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <p className="text-sm text-muted-foreground">
                      Encoding is currently off. Your entry data is stored as plain text in the database.
                      Enable encoding to encrypt sensitive fields automatically.
                    </p>

                    <Button
                      onClick={() => setConfirmEnableOpen(true)}
                      disabled={toggleEncoding.isPending}
                      data-testid="button-enable-encoding"
                    >
                      {toggleEncoding.isPending ? (
                        <Loader2 className="h-4 w-4 animate-spin mr-2" />
                      ) : (
                        <Shield className="h-4 w-4 mr-2" />
                      )}
                      Enable Encoding
                    </Button>
                  </div>
                )}

                <Separator />

                <Collapsible open={limitationsOpen} onOpenChange={setLimitationsOpen}>
                  <CollapsibleTrigger asChild>
                    <Button variant="ghost" size="sm" className="gap-2 px-2 w-full justify-start text-amber-600 dark:text-amber-400">
                      <AlertTriangle className="h-4 w-4" />
                      <span className="font-semibold text-sm">Encoding Limitations</span>
                      <ChevronDown className={`h-4 w-4 ml-auto transition-transform ${limitationsOpen ? "" : "-rotate-90"}`} />
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <div className="space-y-3 mt-3 pl-1">
                      <div className="flex gap-3">
                        <AlertTriangle className="h-4 w-4 text-amber-500 dark:text-amber-400 shrink-0 mt-0.5" />
                        <div>
                          <p className="text-sm font-medium">Search and filters are partially limited</p>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            While encoding is on, server-side search can only match on fields that are stored as plain text.
                            The following features are affected:
                          </p>
                          <ul className="mt-1.5 space-y-1 text-xs text-muted-foreground list-none">
                            <li className="flex items-start gap-1.5">
                              <span className="mt-0.5 text-amber-500 dark:text-amber-400 shrink-0">•</span>
                              <span><span className="font-medium text-foreground">Entry search</span> — only Aisle and Section are searchable. Wire Type, Reel Tag, Gauge, Color, Manufacturer, and Notes are encrypted and will not appear in results.</span>
                            </li>
                            <li className="flex items-start gap-1.5">
                              <span className="mt-0.5 text-amber-500 dark:text-amber-400 shrink-0">•</span>
                              <span><span className="font-medium text-foreground">Wire Type session filter</span> — the dashboard filter that narrows sessions by wire type cannot match encrypted wire type values and will return no results.</span>
                            </li>
                            <li className="flex items-start gap-1.5">
                              <span className="mt-0.5 text-amber-500 dark:text-amber-400 shrink-0">•</span>
                              <span><span className="font-medium text-foreground">Exports and in-app views</span> are unaffected — data is decrypted before display and export.</span>
                            </li>
                          </ul>
                        </div>
                      </div>
                      <Separator />
                      <div className="flex gap-3">
                        <Info className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                        <div>
                          <p className="text-sm font-medium">External API returns encoded data</p>
                          <p className="text-xs text-muted-foreground">
                            The Power Apps external API will return encrypted/unreadable values for encoded fields.
                            Any systems pulling data via the external API will see encoded strings instead of readable text.
                          </p>
                        </div>
                      </div>
                      <Separator />
                      <div className="flex gap-3">
                        <Info className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                        <div>
                          <p className="text-sm font-medium">Manual entry and catalog autocomplete unaffected</p>
                          <p className="text-xs text-muted-foreground">
                            Catalog autocomplete and catalog lookup work from a built-in reference, not from stored entries.
                            Any values you save will be encoded before storage.
                          </p>
                        </div>
                      </div>
                      <Separator />
                      <div className="flex gap-3">
                        <Info className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                        <div>
                          <p className="text-sm font-medium">CSV/PDF exports are automatically decoded</p>
                          <p className="text-xs text-muted-foreground">
                            When you export data through the app, entries are decrypted before export so your files are readable.
                            Only data accessed directly through the database or external APIs would appear encoded.
                          </p>
                        </div>
                      </div>
                      <Separator />
                      <div className="flex gap-3">
                        <Info className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                        <div>
                          <p className="text-sm font-medium">Toggling encoding migrates all existing entries</p>
                          <p className="text-xs text-muted-foreground">
                            When you turn encoding on, all your existing entries will be encrypted. When you turn it off,
                            they will all be decrypted back to plain text. For large datasets this may take a moment.
                          </p>
                        </div>
                      </div>
                      <Separator />
                      <div className="flex gap-3">
                        <Info className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                        <div>
                          <p className="text-sm font-medium">Only entry details are encoded</p>
                          <p className="text-xs text-muted-foreground">
                            Encoding applies to text fields within entries (reel tags, wire type, gauge, color, manufacturer, notes,
                            pallet ID, position). Session names, photo metadata, aisle/section identifiers, and numerical values
                            like footage and reel counts remain unencoded for sorting and functionality.
                          </p>
                        </div>
                      </div>
                      <Separator />
                      <div className="flex gap-3">
                        <Info className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                        <div>
                          <p className="text-sm font-medium">Encryption key is managed automatically</p>
                          <p className="text-xs text-muted-foreground">
                            A unique encryption key is generated for your account and secured by the server. You don't need to
                            remember a passphrase. The key is protected and cannot be read directly from the database.
                          </p>
                        </div>
                      </div>
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </CardContent>
            </Card>
              </>
            )}

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Cable className="h-5 w-5 text-primary" />
                  <CardTitle className="text-base">Account</CardTitle>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {(() => {
                  const effectiveAvatar = user?.customAvatarKey || user?.profileImageUrl;
                  const initials = [user?.firstName, user?.lastName].filter(Boolean).map(s => s![0]).join("").toUpperCase() || "?";
                  return (
                    <div className="flex items-center gap-4">
                      <Avatar className="h-16 w-16">
                        <AvatarImage src={effectiveAvatar || undefined} alt="Profile photo" />
                        <AvatarFallback className="text-lg">{initials}</AvatarFallback>
                      </Avatar>
                      <div className="flex flex-col gap-2">
                        <input
                          ref={avatarInputRef}
                          type="file"
                          accept="image/*"
                          className="hidden"
                          data-testid="input-avatar-file"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) uploadAvatar.mutate(file);
                          }}
                        />
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => avatarInputRef.current?.click()}
                          disabled={uploadAvatar.isPending}
                          data-testid="button-upload-avatar"
                        >
                          {uploadAvatar.isPending ? (
                            <Loader2 className="h-3 w-3 animate-spin mr-1.5" />
                          ) : (
                            <Upload className="h-3 w-3 mr-1.5" />
                          )}
                          Upload Photo
                        </Button>
                        {user?.customAvatarKey && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-destructive hover:text-destructive"
                            onClick={() => removeAvatar.mutate()}
                            disabled={removeAvatar.isPending}
                            data-testid="button-remove-avatar"
                          >
                            {removeAvatar.isPending ? (
                              <Loader2 className="h-3 w-3 animate-spin mr-1.5" />
                            ) : (
                              <Trash2 className="h-3 w-3 mr-1.5" />
                            )}
                            Remove Photo
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })()}
                <Separator />
                {editingName ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="firstName" className="text-xs">First Name</Label>
                        <Input
                          id="firstName"
                          value={firstName}
                          onChange={(e) => setFirstName(e.target.value)}
                          placeholder="First name"
                          data-testid="input-first-name"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="lastName" className="text-xs">Last Name</Label>
                        <Input
                          id="lastName"
                          value={lastName}
                          onChange={(e) => setLastName(e.target.value)}
                          placeholder="Last name"
                          data-testid="input-last-name"
                        />
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        onClick={() => updateName.mutate({ firstName, lastName })}
                        disabled={updateName.isPending || (!firstName.trim() && !lastName.trim())}
                        data-testid="button-save-name"
                      >
                        {updateName.isPending ? (
                          <Loader2 className="h-3 w-3 animate-spin mr-1" />
                        ) : (
                          <Check className="h-3 w-3 mr-1" />
                        )}
                        Save
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setFirstName(user?.firstName || "");
                          setLastName(user?.lastName || "");
                          setEditingName(false);
                        }}
                        disabled={updateName.isPending}
                        data-testid="button-cancel-name"
                      >
                        <X className="h-3 w-3 mr-1" />
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      <p className="text-sm font-medium" data-testid="text-settings-username">{user?.firstName} {user?.lastName}</p>
                      <p className="text-xs text-muted-foreground">Signed in via Replit</p>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setEditingName(true)}
                      data-testid="button-edit-name"
                    >
                      <Pencil className="h-3 w-3 mr-1" />
                      Edit Name
                    </Button>
                  </div>
                )}
                <Separator />
                <div className="flex items-center justify-end">
                  <Button
                    variant="outline"
                    onClick={() => pendingCount > 0 ? setLogoutDialogOpen(true) : logout()}
                    data-testid="button-settings-logout"
                  >
                    <LogOut className="h-4 w-4 mr-2" />
                    Sign Out
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Mail className="h-5 w-5 text-primary" />
                  <CardTitle className="text-base">Contact &amp; Feedback</CardTitle>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  Questions, bug reports, or feature ideas? Send feedback directly to the developer.
                </p>
                {feedbackSent ? (
                  <div className="flex items-center gap-2 rounded-md bg-green-500/10 border border-green-500/30 px-3 py-2 text-sm text-green-600 dark:text-green-400" data-testid="feedback-success-message">
                    <Check className="h-4 w-4 shrink-0" />
                    Thank you — feedback received!
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div>
                      <Label className="text-xs text-muted-foreground mb-1 block">Topic</Label>
                      <Select value={feedbackTopic} onValueChange={setFeedbackTopic}>
                        <SelectTrigger className="h-8 text-sm" data-testid="select-feedback-topic">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="BUG_REPORT">Bug Report</SelectItem>
                          <SelectItem value="FEATURE_REQUEST">Feature Request</SelectItem>
                          <SelectItem value="DESIGN">Design Feedback</SelectItem>
                          <SelectItem value="OTHER">Other</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label className="text-xs text-muted-foreground mb-1 block">Message</Label>
                      <Textarea
                        placeholder="Describe your feedback..."
                        value={feedbackMessage}
                        onChange={(e) => setFeedbackMessage(e.target.value)}
                        maxLength={1000}
                        rows={4}
                        className="text-sm resize-none"
                        data-testid="textarea-feedback-message"
                      />
                      <p className="text-xs text-muted-foreground text-right mt-0.5">
                        {feedbackMessage.length}/1000
                      </p>
                    </div>
                    <Button
                      size="sm"
                      disabled={feedbackMessage.trim().length < 20 || submitFeedback.isPending}
                      onClick={() => submitFeedback.mutate({ topic: feedbackTopic, message: feedbackMessage.trim(), page: window.location.pathname })}
                      data-testid="button-send-feedback"
                    >
                      {submitFeedback.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : null}
                      Send Feedback
                    </Button>
                  </div>
                )}
                <Separator />
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium">Welcome guide</p>
                    <p className="text-xs text-muted-foreground">Review the short introduction to the dashboard and counting workflows.</p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!identityId || replayHelpGuide.isPending}
                    onClick={() => {
                      if (!identityId) return;
                      replayHelpGuide.mutate(identityId);
                    }}
                    data-testid="button-replay-help-guide"
                  >
                    {replayHelpGuide.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : null}
                    Replay guide
                  </Button>
                </div>
              </CardContent>
            </Card>
            </div>
            </PullToRefresh>
          </TabsContent>
      <AlertDialog open={confirmEnableOpen} onOpenChange={setConfirmEnableOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Enable Data Encoding?</AlertDialogTitle>
            <AlertDialogDescription>
              This will encrypt all your existing entry data and all future entries using a secure,
              automatically generated key. Your data will still be fully readable within the app,
              but will appear as encrypted text if accessed directly from the database or external APIs.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-enable-encoding">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => toggleEncoding.mutate({ enabled: true })}
              data-testid="button-confirm-enable-encoding"
            >
              Enable Encoding
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmDisableOpen} onOpenChange={setConfirmDisableOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disable Data Encoding?</AlertDialogTitle>
            <AlertDialogDescription>
              This will decrypt all your entry data back to plain text. Your data will then be stored
              unencrypted in the database and visible through external APIs.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-disable-encoding">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => toggleEncoding.mutate({ enabled: false })}
              data-testid="button-confirm-disable-encoding"
            >
              Disable Encoding
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>


    </>
  );
}
