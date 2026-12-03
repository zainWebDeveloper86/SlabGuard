import { useEffect, useId, useRef, useState } from "react";
import { LuSearch, LuSettings } from "react-icons/lu";
import { sidebarMenuItems } from "../../constants/sidebarMenuItems.js";
import { getSearchPages, searchPages } from "../../utils/pageSearch.js";

export default function PageSearch({ role, onNavigate, onOpen }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const root = useRef(null);
  const listId = useId();
  const pages = getSearchPages(role, sidebarMenuItems, LuSettings);
  const results = searchPages(pages, query);
  const visible = open && !!query.trim() && pages.length > 0;
  const active = results.length ? Math.min(activeIndex, results.length - 1) : -1;

  useEffect(() => {
    if (!open) return;
    const outside = (event) => {
      if (root.current && !root.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);

  useEffect(() => {
    if (visible && active >= 0) {
      root.current?.querySelector(`[data-search-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
    }
  }, [visible, active, query]);

  const select = (page) => {
    setQuery(""); setOpen(false); setActiveIndex(0);
    onNavigate(page.path);
  };
  const keyDown = (event) => {
    if (event.key === "Escape") { setOpen(false); return; }
    if (["ArrowDown", "ArrowUp"].includes(event.key) && query.trim()) {
      event.preventDefault(); setOpen(true);
      if (results.length) {
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActiveIndex(open ? (active + step + results.length) % results.length
          : event.key === "ArrowUp" ? results.length - 1 : 0);
      }
    }
    if (event.key === "Enter" && visible) {
      event.preventDefault();
      if (active >= 0) select(results[active]);
    }
  };

  return (
    <div ref={root} className="relative hidden sm:block">
      <LuSearch className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
      <input type="search" role="combobox" aria-label="Search pages" autoComplete="off"
        aria-autocomplete="list" aria-expanded={visible} aria-controls={visible ? listId : undefined}
        aria-activedescendant={visible && active >= 0 ? `${listId}-${active}` : undefined}
        placeholder="Search pages..." value={query} disabled={!pages.length}
        onFocus={() => { setOpen(true); onOpen(); }} onKeyDown={keyDown}
        onBlur={() => setOpen(false)}
        onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); setOpen(true); }}
        className="w-44 md:w-64 pl-9 pr-3 py-1.5 rounded-full bg-gray-200/90 dark:bg-gray-800 border border-transparent text-sm text-gray-700 dark:text-gray-300 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-brand-blue/40" />
      {visible && (
        <ul id={listId} role="listbox" aria-label="Matching pages"
          className="absolute right-0 mt-2 w-72 max-h-72 overflow-y-auto rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-xl py-1 z-40">
          {results.length ? results.map((page, index) => {
            const Icon = page.icon;
            return <li key={page.path} id={`${listId}-${index}`} role="option"
              aria-selected={index === active} data-search-index={index}
              onMouseDown={(event) => event.preventDefault()} onClick={() => select(page)}
              onMouseEnter={() => setActiveIndex(index)}
              className={`flex items-center gap-3 px-4 py-3 text-sm cursor-pointer ${index === active
                ? "bg-blue-50 dark:bg-blue-500/15 text-brand-blue"
                : "text-gray-700 dark:text-gray-200"}`}>
              <Icon size={16} aria-hidden="true" /> {page.name}
            </li>;
          }) : <li role="presentation" className="px-4 py-3 text-sm text-gray-500 dark:text-gray-400">No pages found</li>}
        </ul>
      )}
    </div>
  );
}
