/** Catalog matching ignores punctuation and case in vendor/catalog codes. */
export function normalizeWireCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function wireCatalogIdentity(entry: { vendor: string; catalog: string }): string {
  return `${normalizeWireCode(entry.vendor)}|${normalizeWireCode(entry.catalog)}`;
}
