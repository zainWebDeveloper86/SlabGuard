const ALIASES = {
  "/home": "weather city temperature saving assistant overview",
  "/usage": "units consumption hourly daily electricity",
  "/predict": "forecast bill budget goal prediction",
  "/history": "past bills billing history",
  "/alerts": "notifications reminders peak",
  "/tariff": "rates slabs taxes electricity",
  "/tips": "saving energy advice",
  "/support": "help tickets problems",
  "/admin": "dashboard overview statistics",
  "/admin/manage-users": "users accounts consumers",
  "/admin/tariff-rates": "tariff slabs rates taxes peak schedule",
  "/admin/ai-performance": "ai model forecast performance accuracy",
  "/admin/ocr": "ocr scans validation",
  "/admin/broadcast": "broadcast announcements notifications",
  "/admin/support": "help support tickets issues",
  "/admin/logs": "system logs events health",
  "/settings": "account profile appliance appliances password device reading settings",
};

export function getSearchPages(role, menus, settingsIcon) {
  if (!["user", "admin"].includes(role)) return [];
  const items = (menus[role] || []).flatMap((section) => section.items);
  const pages = [...items, { name: "Account Settings", path: "/settings", icon: settingsIcon }];
  return pages.filter((page, index) => pages.findIndex((item) => item.path === page.path) === index);
}

export function searchPages(pages, query) {
  const normalized = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (!normalized) return [];
  const words = normalized.split(" ");
  return pages.filter((page) => {
    const text = `${page.name} ${ALIASES[page.path] || ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  }).sort((a, b) => Number(b.name.toLowerCase().startsWith(normalized)) -
    Number(a.name.toLowerCase().startsWith(normalized)));
}
