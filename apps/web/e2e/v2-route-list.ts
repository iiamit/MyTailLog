// The new-design screens that render for an empty, owned aircraft, plus the account and hangar screens.
// Shared by the route-render smoke test (v2-routes.spec.ts) and the axe run (v2-a11y.spec.ts), so a new
// screen added here gets both. Detail screens that need an entry, page or tracked-item ID have their own tests.
export const aircraftRoutes = [
  "", "status", "status/plan", "logbooks", "logbooks/map", "logbooks/list", "logbooks/pages",
  "logbooks/add", "logbooks/review", "logbooks/entries/new", "maintenance",
  "maintenance/items", "maintenance/ads", "maintenance/ads/find", "maintenance/squawks",
  "maintenance/annual", "maintenance/records-check", "hours", "oil", "equipment",
  "weight-balance", "details", "documents", "share", "share/summary", "share/dossier", "ask", "setup",
];

export const accountRoutes = ["hangar", "account", "account/settings", "account/data", "aircraft/new"];
