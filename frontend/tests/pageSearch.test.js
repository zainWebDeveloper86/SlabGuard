import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { transformWithOxc } from "vite";
import { getSearchPages, searchPages } from "../src/utils/pageSearch.js";

// Use actual menu definitions without importing JSX/icon dependencies into Node.
const menuSource = await readFile(new URL("../src/constants/sidebarMenuItems.js", import.meta.url), "utf8");
const iconNames = [...new Set(menuSource.match(/Lu\w+/g))];
const menus = new Function(...iconNames, menuSource.replace(/^import[\s\S]*?from "[^"]+";\s*/gm, "")
  .replace("export const", "const") + "; return sidebarMenuItems;")(...iconNames);
const paths = (role, query) => searchPages(getSearchPages(role, menus, "settings"), query).map((page) => page.path);

test("actual role menus stay isolated and shared settings is present", () => {
  assert.deepEqual(paths("user", "users"), []);
  assert.deepEqual(paths("user", "logs"), []);
  assert.deepEqual(paths("admin", "budget"), []);
  assert.deepEqual(paths("admin", "users"), ["/admin/manage-users"]);
  for (const role of ["user", "admin"]) assert.deepEqual(paths(role, "settings"), ["/settings"]);
  for (const role of [undefined, null, "guest", "__proto__"]) assert.deepEqual(getSearchPages(role, menus), []);
});

test("matching handles names, aliases, whitespace and AND words without searching records", () => {
  assert.deepEqual(paths("user", "  BILL   FORECAST "), ["/predict"]);
  assert.deepEqual(paths("user", "appliances"), ["/settings"]);
  assert.deepEqual(paths("user", "weather"), ["/home"]);
  assert.deepEqual(paths("admin", "support tickets"), ["/admin/support"]);
  assert.deepEqual(paths("user", ""), []);
  assert.deepEqual(paths("user", "   "), []);
  assert.deepEqual(paths("user", "99999999999999"), []);
  assert.deepEqual(paths("user", "zain@example.com"), []);
  assert.deepEqual(paths("user", "forecast logs"), []);
});

test("paths are deduplicated, prefix matches rank first and input order is unchanged", () => {
  const fixture = { user: [{ items: [
    { name: "Billing History", path: "/history" }, { name: "History", path: "/past" },
    { name: "History copy", path: "/past" }, { name: "Account Settings", path: "/settings" },
  ] }] };
  const original = structuredClone(fixture);
  const pages = getSearchPages("user", fixture);
  assert.equal(pages.filter((page) => page.path === "/settings").length, 1);
  assert.deepEqual(searchPages(pages, "history").map((page) => page.path), ["/past", "/history"]);
  assert.deepEqual(fixture, original);
});

const componentSource = await readFile(new URL("../src/components/Common/PageSearch.jsx", import.meta.url), "utf8");
const { code } = await transformWithOxc(componentSource.replace(/^import[\s\S]*?from "[^"]+";\s*/gm, ""),
  "PageSearch.jsx", { jsx: { runtime: "classic" } });
const nodes = (node) => !node || typeof node !== "object" ? [] : [node, ...node.children.flat(Infinity).flatMap(nodes)];
const text = (node) => typeof node === "string" ? node : !node || typeof node !== "object" ? ""
  : node.children.flat(Infinity).map(text).join(" ");

function mount(role = "user") {
  let tree, cursor, refCursor, effectCursor, dirty = false, disposed = false, opened = 0, scrolled = 0;
  const states = [], refs = [], effects = [], queue = [], listeners = new Map(), navigations = [];
  const inside = {};
  const root = { contains: (target) => target === inside,
    querySelector: () => ({ scrollIntoView: () => scrolled++ }) };
  const deps = {
    React: { createElement: (type, props, ...children) => ({ type, props: props || {}, children }) },
    LuSearch: "search", LuSettings: "settings", sidebarMenuItems: menus, getSearchPages, searchPages,
    useId: () => "search-list",
    useRef() { const index = refCursor++; if (!refs[index]) refs[index] = { current: root }; return refs[index]; },
    useState(initial) {
      const index = cursor++; if (!(index in states)) states[index] = initial;
      return [states[index], (value) => { assert.ok(!disposed, "No writes after unmount");
        states[index] = typeof value === "function" ? value(states[index]) : value; dirty = true; }];
    },
    useEffect(callback, dependencies) {
      const index = effectCursor++;
      if (!effects[index] || dependencies.some((value, i) => value !== effects[index].deps[i])) {
        queue.push(() => { effects[index]?.cleanup?.(); effects[index] = { deps: dependencies, cleanup: callback() }; });
      }
    },
    document: { addEventListener: (event, handler) => listeners.set(event, handler),
      removeEventListener: (event) => listeners.delete(event) },
  };
  const Component = new Function(...Object.keys(deps), code.replace(/^export default /gm, "")
    .replace(/^export\s*\{[^}]*\};?/gm, "") + "; return PageSearch;")(...Object.values(deps));
  function render() {
    let count = 0;
    do { dirty = false; cursor = refCursor = effectCursor = 0;
      tree = Component({ role, onNavigate: (path) => navigations.push(path), onOpen: () => opened++ });
      while (queue.length) queue.shift()(); assert.ok(++count < 20);
    } while (dirty);
  }
  const input = () => nodes(tree).find((node) => node.type === "input");
  render();
  return {
    get tree() { return tree; }, get input() { return input().props; }, get text() { return text(tree); },
    get options() { return nodes(tree).filter((node) => node.props.role === "option"); },
    get opened() { return opened; }, get scrolled() { return scrolled; }, navigations, listeners,
    type(value) { input().props.onChange({ target: { value } }); render(); },
    focus() { input().props.onFocus(); render(); }, blur() { input().props.onBlur(); render(); },
    key(key) { let prevented = false; input().props.onKeyDown({ key, preventDefault() { prevented = true; } }); render(); return prevented; },
    click(index) { this.options[index].props.onClick(); render(); },
    outside() { listeners.get("mousedown")?.({ target: {} }); render(); },
    inside() { listeners.get("mousedown")?.({ target: inside }); render(); },
    unmount() { effects.forEach((effect) => effect.cleanup?.()); disposed = true; },
  };
}

test("typing shows role results, empty queries close results, and no-match is explicit", () => {
  const h = mount(); h.focus(); assert.equal(h.opened, 1); assert.equal(h.input["aria-expanded"], false);
  h.type("forecast"); assert.match(h.text, /Bill Prediction/); assert.equal(h.input["aria-expanded"], true);
  h.type("no-such-page"); assert.match(h.text, /No pages found/); assert.equal(h.options.length, 0);
  assert.equal(h.key("Enter"), true); assert.equal(h.navigations.length, 0);
  h.type("  "); assert.equal(h.input["aria-expanded"], false); h.unmount();
});

test("mouse and Enter navigate once, clear query, and close dropdown", () => {
  const h = mount("admin"); h.type("users"); h.click(0);
  assert.deepEqual(h.navigations, ["/admin/manage-users"]); assert.equal(h.input.value, "");
  assert.equal(h.input["aria-expanded"], false);
  h.type("settings"); h.key("Enter"); assert.equal(h.navigations[1], "/settings"); h.unmount();
});

test("keyboard highlight wraps; Escape/outside click/blur close without navigation", () => {
  const h = mount(); h.type("a"); assert.ok(h.options.length > 1);
  const first = h.input["aria-activedescendant"];
  h.key("ArrowDown"); assert.notEqual(h.input["aria-activedescendant"], first);
  h.key("ArrowUp"); assert.equal(h.input["aria-activedescendant"], first);
  h.key("ArrowUp"); assert.equal(h.options.at(-1).props["aria-selected"], true);
  assert.ok(h.scrolled > 0);
  h.key("Escape"); assert.equal(h.input["aria-expanded"], false);
  h.key("Enter"); assert.equal(h.navigations.length, 0);
  h.focus(); h.inside(); assert.equal(h.input["aria-expanded"], true);
  h.outside(); assert.equal(h.input["aria-expanded"], false);
  h.focus(); h.blur(); assert.equal(h.input["aria-expanded"], false);
  h.unmount(); assert.equal(h.listeners.size, 0);
});

test("unknown role disables search; account/route remount starts with no previous query", () => {
  const old = mount("admin"); old.type("logs"); assert.match(old.text, /System Logs/); old.unmount();
  const next = mount("user"); assert.equal(next.input.value, "");
  next.type("logs"); assert.match(next.text, /No pages found/); next.unmount();
  const loggedOut = mount("guest"); assert.equal(loggedOut.input.disabled, true); loggedOut.unmount();
});

test("Topbar keys search by account, role and navigation and closes profile on search focus", async () => {
  const source = await readFile(new URL("../src/components/Common/Topbar.jsx", import.meta.url), "utf8");
  const { code } = await transformWithOxc(source.replace(/^import[\s\S]*?from "[^"]+";\s*/gm, ""),
    "Topbar.jsx", { jsx: { runtime: "classic" } });
  let user = { _id: "a", role: "user", avatar: "" };
  let location = { key: "first", pathname: "/home" };
  const writes = [], navigate = () => {};
  const deps = {
    React: { createElement: (type, props, ...children) => ({ type, props: props || {}, children }) },
    useState: () => [false, (value) => writes.push(value)], useRef: () => ({ current: null }), useEffect() {},
    useAuth: () => ({ user, logout() {}, loading: false }), useTheme: () => ({ dark: false, toggleTheme() {} }),
    useLocation: () => location, useNavigate: () => navigate, sidebarMenuItems: menus,
    backend_url: "", PageSearch: "PageSearch", RiMenu4Fill: "menu",
  };
  for (const icon of new Set(source.match(/Lu\w+/g))) deps[icon] = icon;
  const Topbar = new Function(...Object.keys(deps), code.replace(/^export default /gm, "")
    .replace(/^export\s*\{[^}]*\};?/gm, "") + "; return Topbar;")(...Object.values(deps));
  const search = () => nodes(Topbar({ setMobileOpen() {} })).find((node) => node.type === "PageSearch").props;
  const first = search(); assert.equal(first.role, "user"); assert.equal(first.onNavigate, navigate);
  first.onOpen(); assert.deepEqual(writes, [false]);
  user = { ...user, _id: "b" }; const second = search(); assert.notEqual(second.key, first.key);
  user = { ...user, role: "admin" }; const admin = search();
  assert.equal(admin.role, "admin"); assert.notEqual(admin.key, second.key);
  location = { key: "next", pathname: "/settings" }; assert.notEqual(search().key, admin.key);
});
