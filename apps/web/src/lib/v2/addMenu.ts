import type { Section } from "@/lib/uiV2";

/**
 * The Add menu (C6, 14-decisions.md; 02 §3.7; 03 §5.2): six items, this order, with their letter keys. Log a flight
 * and Add oil open the Log a flight dialog (W-ADD-01); `path` is where each lands without it. Uploading other
 * documents stays on Documents › Inbox.
 */
export const ADD_MENU: { key: string; label: string; detail: string; section: Section; path: string; dialog?: "flight" | "oil" }[] = [
  { key: "F", label: "Log a flight", detail: "Type the tach, add oil if you did", section: "aircraft", path: "hours?panel=reading", dialog: "flight" },
  { key: "O", label: "Add oil", detail: "Quarts added at the aircraft", section: "aircraft", path: "oil?panel=oil", dialog: "oil" },
  { key: "P", label: "Scan logbook pages", detail: "Drop scans, or scan with your phone", section: "books", path: "logbooks/add" },
  { key: "S", label: "Report a squawk", detail: "A photo first, then a few words", section: "maint", path: "maintenance/squawks?panel=new" },
  { key: "D", label: "Add a document", detail: "Insurance, registration, a Form 337", section: "docs", path: "documents?panel=new" },
  { key: "W", label: "Write a logbook entry", detail: "Sign it with a code sent by email", section: "books", path: "logbooks/entries/new" },
];
