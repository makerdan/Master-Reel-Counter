export interface HelpArticle {
  id: string;
  title: string;
  summary: string;
  keywords: string[];
  body: string;
  guideSectionId: string;
}

/**
 * The reviewed, app-only help source used by both the searchable guide and
 * the grounded assistant. Keep this list concise and update the version when
 * a workflow meaningfully changes.
 */
export const HELP_CONTENT_VERSION = 1;

export const HELP_ARTICLES: HelpArticle[] = [
  {
    id: "dashboard",
    title: "Use the Sessions Dashboard",
    summary: "Create, find, organize, and manage Sessions.",
    keywords: ["dashboard", "sessions dashboard", "session", "folder", "search", "sort"],
    body: "On the Sessions Dashboard, use + to create a Session, search by name or location, sort by date, name, reels, or footage, and organize sessions in folders. Open a session card's menu for actions such as rename, duplicate, move, lock, Activity Log, Trash, and PDF or Excel export.",
    guideSectionId: "help-section-dash-creating-sessions",
  },
  {
    id: "dashboard-trash",
    title: "Restore Sessions from Trash",
    summary: "Find trashed Sessions, restore them, or permanently delete them.",
    keywords: ["trash", "restore", "recover", "deleted session", "permanent delete", "purge"],
    body: "On the Sessions Dashboard, open Trash with the trash button. Restore a Session to return it to your active list; permanently deleting it removes its data and cannot be undone. Sessions left in Trash are automatically purged after 30 days.",
    guideSectionId: "help-section-dash-trash",
  },
  {
    id: "dashboard-bulk-actions",
    title: "Manage Sessions with Bulk Actions",
    summary: "Select several Sessions to update or move them together.",
    keywords: ["bulk actions", "select sessions", "complete", "reopen", "move folder", "bulk delete"],
    body: "Select Sessions with the checkbox on each card. Use the action bar to mark selected Sessions complete, reopen them, move them to a folder, or move them to Trash. Bulk delete means moving to Trash; restore or permanently delete items from the Trash view.",
    guideSectionId: "help-section-dash-bulk-actions",
  },
  {
    id: "summary-stats",
    title: "Read Summary Stats",
    summary: "Review totals, trends, records, and collaboration metrics.",
    keywords: ["summary stats", "stats", "statistics", "averages", "weekly activity", "role comparison", "bar chart"],
    body: "Open Summary Stats from the Dashboard. It summarizes Sessions, reels, footage, entries, and photos, with averages, records, activity, catalog and wire breakdowns, and shared-session contributions. Role Comparison shows entries, footage, reels, and photos by Owner, Editor, and Viewer using horizontal bars.",
    guideSectionId: "help-section-dash-stats",
  },
  {
    id: "full-mode",
    title: "Count Reels in Full Mode",
    summary: "Annotate photos, place pins, enter reel details, review results, and export.",
    keywords: ["full mode", "photos reel", "reel ids", "pin", "entry", "flagged", "review", "final results"],
    body: "In a Session, use Reel IDs to place pins on photos and enter catalog and footage details. Use Flagged and Review to resolve uncertain or incomplete work, then check Final Results for the session tally and optional inventory comparison. Export session data as PDF or Excel.",
    guideSectionId: "help-section-session-photos-reel",
  },
  {
    id: "label-scanning",
    title: "Scan Reel Labels",
    summary: "Review AI label-reading suggestions in the Reel IDs tab.",
    keywords: ["label scanning", "label scanner", "ai scanner", "scan labels", "reel labels", "read labels"],
    body: "Open AI Label Scanner from Reel IDs, choose one photo or All Remaining Photos, and review the cropped pin-label cards. Analyze the labels, check the suggested catalog and footage, correct fields when needed, and apply the results as entries. Treat scan results as suggestions and verify them before applying.",
    guideSectionId: "help-section-session-photo-mode",
  },
  {
    id: "inventory-comparison",
    title: "Compare a Session with Inventory",
    summary: "Compare the Final Results tally with a local inventory spreadsheet.",
    keywords: ["inventory comparison", "inventory spreadsheet", "stock", "footage", "catalog", "vendor", "reel count", "xlsx", "ods", "csv", "tsv", "txt"],
    body: "In Final Results, upload an .xlsx, .ods, .csv, .tsv, or .txt inventory file. The first sheet is parsed locally and is not saved. Catalog and Vendor identify rows; Stock or Footage supplies expected footage. Reel Count is optional: when the file omits it, comparison checks footage only. Review Match, Discrepancy, and Unmatched results, then use Clear to remove the loaded file.",
    guideSectionId: "help-section-session-final-results",
  },
  {
    id: "comments",
    title: "Use Session Comments",
    summary: "Keep discussion attached to a Session, entry, or photo.",
    keywords: ["comments", "comment thread", "reply", "discussion", "viewer"],
    body: "Comments are organized by context: Session, entry, or photo. Open the relevant thread to read and reply. Session owners and Editors can post and manage their own comments; Viewers can read comments but cannot post or modify them.",
    guideSectionId: "help-section-session-comments",
  },
  {
    id: "activity-log",
    title: "Review the Activity Log",
    summary: "See a timestamped history of Session changes.",
    keywords: ["activity log", "history", "changes", "filter by user", "audit trail"],
    body: "Open Activity Log from the Session header or a Dashboard session-card menu to review timestamped changes, including entry, photo, pin, collaboration, and export activity. Use the user filter to narrow the list.",
    guideSectionId: "help-section-session-header",
  },
  {
    id: "exports",
    title: "Export Session Data",
    summary: "Download a PDF report or Excel workbook.",
    keywords: ["export", "exports", "pdf", "excel", "xlsx", "default export format", "settings"],
    body: "Export a Session as a PDF report or Excel (.xlsx) workbook from the Session header or its Dashboard card menu. In Settings, choose PDF or Excel as the default export format. The inventory comparison upload is separate and is parsed locally.",
    guideSectionId: "help-section-session-export",
  },
  {
    id: "mobile-flow",
    title: "Capture with Mobile Flow",
    summary: "Capture and review warehouse photos from a phone.",
    keywords: ["mobile flow", "mobile", "phone", "capture", "camera", "gallery", "offline", "upload"],
    body: "In Mobile Flow, set the aisle and section, then take a photo or select photos from your gallery. Photos can wait in the upload queue while offline and sync when connectivity returns. Use the network status indicator to check pending work; offline entries sync when the connection returns.",
    guideSectionId: "help-section-mobile-capture",
  },
  {
    id: "collaboration",
    title: "Collaborate on a Session",
    summary: "Share Sessions with Editors and Viewers.",
    keywords: ["team", "share", "editor", "viewer", "collaboration", "permissions"],
    body: "Session owners can invite collaborators and choose Editor or Viewer access. Editors can make changes; Viewers can read the Session but cannot edit it. Use the Team controls to manage collaborators.",
    guideSectionId: "help-section-session-collaboration",
  },
  {
    id: "settings",
    title: "Use Settings",
    summary: "Manage your profile, preferences, catalog entries, and support.",
    keywords: ["settings", "theme", "accessibility", "feedback", "help", "export format", "pdf", "excel"],
    body: "Settings includes profile, display and accessibility preferences, PDF-or-Excel export preference, wire catalog entries, storage information, feedback, and a way to replay the welcome guide.",
    guideSectionId: "help-section-dash-settings",
  },
];

export const HELP_SOURCE_TEXT = HELP_ARTICLES
  .map((article) => `## ${article.title}\n${article.body}`)
  .join("\n\n");
