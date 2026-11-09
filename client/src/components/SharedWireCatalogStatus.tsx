import { Button } from "@/components/ui/button";

export function SharedWireCatalogStatus({ error, retry }: { error: unknown; retry: () => unknown }) {
  if (!error) return null;
  return (
    <div role="alert" className="rounded-md border border-amber-500/40 p-2 text-sm" data-testid="shared-lookup-error">
      Shared Wire Catalogs could not be loaded. Personal and built-in catalogs are still available.
      <Button type="button" variant="ghost" size="sm" onClick={() => { void retry(); }} data-testid="button-retry-shared-lookup">Retry</Button>
    </div>
  );
}
