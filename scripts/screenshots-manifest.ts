export function captureExitCode(results: boolean[]): 0 | 1 {
  return results.every(Boolean) ? 0 : 1;
}

export interface ScreenshotManifestEntry {
  name: string;
  url: string;
  screenshot?: string;
  status?: number;
  rendered?: string;
  pageErrors?: string[];
  hasVisibleContent?: boolean;
  loading?: boolean;
  mapMarkers?: number;
  horizontalOverflow?: number;
  error?: string;
}

export function captureSucceeded(entry: ScreenshotManifestEntry, base: URL): boolean {
  return typeof entry.screenshot === "string" &&
    entry.status === 200 &&
    (entry.pageErrors?.length ?? 0) === 0 &&
    entry.hasVisibleContent === true &&
    entry.loading === false &&
    entry.horizontalOverflow !== undefined &&
    entry.horizontalOverflow <= 0 &&
    (entry.name !== "public-map" || (entry.mapMarkers ?? 0) > 0) &&
    !!entry.rendered &&
    new URL(entry.rendered).pathname === new URL(entry.url, base).pathname;
}
