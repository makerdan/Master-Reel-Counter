import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertCircle, Check, Loader2, RefreshCw, Cable } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiRequest, parseApiErrorPayload, queryClient } from "@/lib/queryClient";
import { toBaseFeet, toDisplayUnit, unitLabel, type UnitType } from "@/lib/unit-conversion";
import { SHARED_WIRE_CATALOGS_KEY, useSharedWireCatalogs } from "@/hooks/use-shared-wire-catalogs";
import type { SharedWireCatalog } from "@shared/schema";
import { useVendorCodes } from "@/hooks/use-vendor-codes";

type CatalogForm = {
  catalog: string;
  vendor: string;
  reelLength: string;
  description: string;
  wireType: string;
  color: string;
  jacketType: string;
  conductors: string;
  groundSize: string;
};

const EMPTY_FORM: CatalogForm = {
  catalog: "",
  vendor: "",
  reelLength: "",
  description: "",
  wireType: "",
  color: "",
  jacketType: "",
  conductors: "",
  groundSize: "",
};

const FIELDS: Array<{ name: keyof CatalogForm; label: string; required?: boolean; hint?: string }> = [
  { name: "catalog", label: "Catalog", required: true },
  { name: "vendor", label: "Vendor", required: true },
  { name: "reelLength", label: "Reel length", required: true },
  { name: "wireType", label: "Wire type" },
  { name: "color", label: "Color" },
  { name: "jacketType", label: "Jacket type" },
  { name: "conductors", label: "Conductors" },
  { name: "groundSize", label: "Ground size" },
];

function serverMessage(error: Error): string {
  const payload = parseApiErrorPayload(error);
  const message = typeof payload?.message === "string" ? payload.message.trim() : "";
  const details = typeof payload?.details === "string"
    ? payload.details.trim()
    : Array.isArray(payload?.details)
      ? payload.details.filter((item): item is string => typeof item === "string").join(" ")
      : "";
  if (message && details && !message.includes(details)) return `${message} ${details}`;
  if (message || details) return message || details;
  if (payload?.error === "conflict" || /409|conflict|already exists/i.test(error.message)) {
    return "A shared catalog entry with these details already exists. Review the list and try a different catalog or vendor.";
  }
  return error.message.replace(/^\d+:\s*/, "").replace(/^\{"[^"]*":/, "").replace(/[{}"]/g, "").trim()
    || "The catalog could not be saved. Please try again.";
}

export default function SharedWireCatalogs() {
  const { data: settings } = useQuery<{ defaultUnit?: string }>({ queryKey: ["/api/settings"] });
  const currentUnit: UnitType = settings?.defaultUnit === "meters" ? "meters" : "feet";
  const { data: catalogs, isLoading, error, refetch, isFetching } = useSharedWireCatalogs();
  const [form, setForm] = useState<CatalogForm>(EMPTY_FORM);
  const [formError, setFormError] = useState("");
  const [saved, setSaved] = useState(false);
  const submitLock = useRef(false);
  const { allCodes } = useVendorCodes();

  const addCatalog = useMutation({
    mutationFn: async (values: CatalogForm) => {
      const res = await apiRequest("POST", "/api/shared-wire-catalogs", {
        catalog: values.catalog.trim(),
        vendor: values.vendor.trim(),
        reelLength: toBaseFeet(Number(values.reelLength), currentUnit),
        description: values.description.trim() || null,
        wireType: values.wireType.trim() || null,
        color: values.color.trim() || null,
        jacketType: values.jacketType.trim() || null,
        conductors: values.conductors.trim() || null,
        groundSize: values.groundSize.trim() || null,
      });
      return res.json() as Promise<SharedWireCatalog>;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: SHARED_WIRE_CATALOGS_KEY });
      setForm(EMPTY_FORM);
      setFormError("");
      setSaved(true);
    },
    onError: (error: Error) => {
      setFormError(serverMessage(error));
      setSaved(false);
    },
    onSettled: () => {
      submitLock.current = false;
    },
  });

  const setField = (name: keyof CatalogForm, value: string) => {
    setForm((current) => ({ ...current, [name]: value }));
    setFormError("");
    setSaved(false);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitLock.current || addCatalog.isPending) return;
    const length = Number(form.reelLength);
    if (!form.catalog.trim() || !form.vendor.trim()) {
      setFormError("Enter both a catalog and vendor.");
      setSaved(false);
      return;
    }
    if (!form.reelLength.trim() || !Number.isFinite(length) || length <= 0) {
      setFormError(`Enter a finite reel length greater than 0 ${unitLabel(currentUnit)}.`);
      setSaved(false);
      return;
    }
    const feet = toBaseFeet(length, currentUnit);
    if (!Number.isInteger(feet) || feet <= 0 || feet > 2147483647) {
      setFormError("Reel length must convert to a positive whole number of feet, at most 2,147,483,647.");
      setSaved(false);
      return;
    }
    submitLock.current = true;
    setFormError("");
    addCatalog.mutate(form);
  };

  return (
    <Card data-testid="card-shared-wire-catalogs">
      <CardHeader className="pb-3">
        <div className="flex items-start gap-3">
          <Cable className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
          <div className="min-w-0">
            <CardTitle className="text-base">Shared Wire Catalogs</CardTitle>
            <CardDescription className="mt-1">
              Add approved wire specifications for everyone using the reel counter.
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {FIELDS.slice(0, 3).map(({ name, label, required }) => (
              <div key={name} className="space-y-1.5">
                <Label htmlFor={`shared-catalog-${name}`}>{label}{required ? " *" : ""}</Label>
                <Input
                  id={`shared-catalog-${name}`}
                  data-testid={`shared-catalog-${name}`}
                  value={form[name]}
                  onChange={(event) => setField(name, event.target.value)}
                  required={required}
                  disabled={addCatalog.isPending}
                  maxLength={name === "catalog" ? 128 : name === "vendor" ? 32 : undefined}
                  list={name === "vendor" ? "shared-catalog-vendors" : undefined}
                  type={name === "reelLength" ? "number" : "text"}
                  min={name === "reelLength" ? "0" : undefined}
                  step={name === "reelLength" ? "any" : undefined}
                  inputMode={name === "reelLength" ? "decimal" : undefined}
                  aria-describedby={name === "reelLength" ? "shared-catalog-length-hint" : undefined}
                />
                {name === "reelLength" && (
                  <p id="shared-catalog-length-hint" className="text-xs text-muted-foreground">
                    Length in {unitLabel(currentUnit)}; saved in feet.
                  </p>
                )}
              </div>
            ))}
          </div>
          <datalist id="shared-catalog-vendors">
            {allCodes.map(code => <option key={code} value={code} />)}
          </datalist>
          <div className="space-y-1.5">
            <Label htmlFor="shared-catalog-description">Description <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input
              id="shared-catalog-description"
              data-testid="shared-catalog-description"
              value={form.description}
              onChange={(event) => setField("description", event.target.value)}
              placeholder="A short note about this wire"
              disabled={addCatalog.isPending}
              maxLength={1000}
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {FIELDS.slice(3).map(({ name, label }) => (
              <div key={name} className="space-y-1.5">
                <Label htmlFor={`shared-catalog-${name}`}>{label} <span className="font-normal text-muted-foreground">(optional)</span></Label>
                <Input
                  id={`shared-catalog-${name}`}
                  data-testid={`shared-catalog-${name}`}
                  value={form[name]}
                  onChange={(event) => setField(name, event.target.value)}
                  disabled={addCatalog.isPending}
                  maxLength={name === "wireType" || name === "jacketType" ? 128 : 64}
                />
              </div>
            ))}
          </div>
          {formError && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive" role="alert" data-testid="shared-catalog-error">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{formError}</span>
            </div>
          )}
          {saved && (
            <p className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400" role="status" data-testid="shared-catalog-success">
              <Check className="h-4 w-4" aria-hidden="true" /> Catalog added to the shared list.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={addCatalog.isPending} data-testid="button-add-shared-catalog">
              {addCatalog.isPending ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Saving…</> : "Add shared catalog"}
            </Button>
            <span className="text-xs text-muted-foreground">Fields marked * are required.</span>
          </div>
        </form>

        <div className="border-t pt-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold">Catalog list</h3>
              <p className="text-xs text-muted-foreground">Shared entries are read-only here.</p>
            </div>
            {!isLoading && !error && (
              <span className="text-xs tabular-nums text-muted-foreground" aria-live="polite">
                {isFetching ? "Refreshing…" : `${catalogs?.length ?? 0} ${catalogs?.length === 1 ? "entry" : "entries"}`}
              </span>
            )}
          </div>
          {isLoading ? (
            <div className="space-y-2" aria-label="Loading shared wire catalogs">
              {[0, 1, 2].map((item) => (
                <div key={item} className="h-[58px] animate-pulse rounded-md border bg-muted/50" />
              ))}
            </div>
          ) : error ? (
            <div className="flex flex-col gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 sm:flex-row sm:items-center sm:justify-between" role="alert" data-testid="shared-catalog-read-error">
              <p className="text-sm text-destructive">Shared catalogs could not be loaded. Check your connection and retry.</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={() => void refetch()}
                disabled={isFetching}
                data-testid="button-retry-shared-catalogs"
              >
                {isFetching ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-2 h-3.5 w-3.5" />}
                Retry
              </Button>
            </div>
          ) : !catalogs?.length ? (
            <div className="rounded-md border border-dashed bg-muted/20 px-4 py-6 text-center" data-testid="shared-catalog-list">
              <p className="text-sm font-medium">No shared catalogs yet</p>
              <p className="mt-1 text-xs text-muted-foreground">Add the first approved wire specification using the form above.</p>
            </div>
          ) : (
            <div className="space-y-2" data-testid="shared-catalog-list" role="list" aria-label="Shared wire catalog entries">
              {catalogs.map((item) => (
                <article key={item.id} className="rounded-md border bg-card px-3 py-2.5" role="listitem">
                  <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-semibold">
                        {item.catalog} <span className="font-normal text-muted-foreground">· {item.vendor}</span>
                      </p>
                      {item.description && <p className="mt-0.5 break-words text-xs text-muted-foreground">{item.description}</p>}
                    </div>
                    <span className="shrink-0 font-mono text-sm font-medium tabular-nums">
                      {toDisplayUnit(Number(item.reelLength), currentUnit).toLocaleString()} {unitLabel(currentUnit)}
                    </span>
                  </div>
                  {(item.wireType || item.color || item.jacketType || item.conductors || item.groundSize) && (
                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      {[
                        item.wireType && `Type: ${item.wireType}`,
                        item.color && `Color: ${item.color}`,
                        item.jacketType && `Jacket: ${item.jacketType}`,
                        item.conductors && `Conductors: ${item.conductors}`,
                        item.groundSize && `Ground: ${item.groundSize}`,
                      ].filter((detail): detail is string => typeof detail === "string").map((detail) => <span key={detail}>{detail}</span>)}
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
