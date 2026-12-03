import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { transformWithOxc } from "vite";
import { createMemoryRouter } from "react-router-dom";

const components = {};
for (const [name, path] of Object.entries({ Startup: "pages/common/Startup",
  Unauthorized: "pages/common/Unauthorized", ProtectedRoute: "components/ProtectedRoute" })) {
  const source = await readFile(new URL(`../src/${path}.jsx`, import.meta.url), "utf8");
  const { code } = await transformWithOxc(source.replace(/^import[\s\S]*?from "[^"]+";\s*/gm, ""),
    `${name}.jsx`, { jsx: { runtime: "classic" } });
  components[name] = { source, code: code.replace(/^export default /gm, "").replace(/^export\s*\{[^}]*\};?/gm, "") };
}
const admin = { isLogin: true, role: "admin", applicationCompleted: true };
const user = { ...admin, role: "user" };
function render(name, account, location = { pathname: "/" }, loading = false, props = {}) {
  const deps = { React: { createElement: (type, props, ...children) => ({ type, props: props || {}, children }) },
    Navigate: "Navigate", Link: "Link", Outlet: "Outlet", useLocation: () => location,
    useAuth: () => ({ user: account, loading }) };
  for (const icon of new Set(components[name].source.match(/Lu\w+/g) || [])) deps[icon] = icon;
  return new Function(...Object.keys(deps), components[name].code + `; return ${name};`)(...Object.values(deps))(props);
}
const nodes = (node) => !node || typeof node !== "object" ? [] : [node, ...node.children.flat(Infinity).flatMap(nodes)];
const guard = (account, path, role) => render("ProtectedRoute", account, { pathname: path }, false, { allowedRole: role });
function redirect(node, target) {
  assert.equal(node.type, "Navigate"); assert.equal(node.props.to, target); assert.equal(node.props.replace, true);
}

test("root sends admin/user to their own dashboard; guest keeps landing page", () => {
  redirect(render("Startup", admin), "/admin"); redirect(render("Startup", user), "/home");
  assert.notEqual(render("Startup", null).type, "Navigate");
});

test("auth loading does not render landing/denied content or redirect", () => {
  for (const name of ["Startup", "Unauthorized", "ProtectedRoute"]) {
    assert.equal(render(name, admin, { pathname: "/" }, true), null);
  }
});

test("guest Unauthorized redirects only to login, including a stale account object", () => {
  for (const account of [null, { ...admin, isLogin: false }]) {
    redirect(render("Unauthorized", account, { pathname: "/unauthorized" }), "/login");
  }
});

test("direct Unauthorized visits recover without redirecting through root", () => {
  redirect(render("Unauthorized", admin, { pathname: "/unauthorized" }), "/admin");
  redirect(render("Unauthorized", user, { pathname: "/unauthorized" }), "/home");
});

test("incomplete application flow remains enforced for both roles", () => {
  for (const account of [admin, user].map((value) => ({ ...value, applicationCompleted: false }))) {
    redirect(render("Startup", account), "/application-form");
    redirect(render("Unauthorized", account, { pathname: "/unauthorized" }), "/application-form");
    redirect(guard(account, "/settings"), "/application-form");
    assert.equal(guard(account, "/application-form").type, "Outlet");
  }
});

const routerSource = await readFile(new URL("../src/router.jsx", import.meta.url), "utf8");
for (const match of routerSource.matchAll(/<Route element=\{<ProtectedRoute allowedRole="(user|admin)" \/>\}>/g)) {
  const block = routerSource.slice(match.index + match[0].length).split("</Route>")[0];
  const role = match[1], owner = role === "user" ? user : admin, other = role === "user" ? admin : user;
  for (const route of block.matchAll(/<Route path="([^"]+)"/g)) {
    const path = "/" + route[1];
    test(`role restriction and safe recovery: ${path}`, async (t) => {
      assert.equal(guard(owner, path, role).type, "Outlet");
      redirect(guard(null, path, role), "/login");
      const denied = guard(other, path, role); redirect(denied, "/unauthorized");
      const errorPage = render("Unauthorized", other, { pathname: "/unauthorized", state: denied.props.state });
      const link = nodes(errorPage).find((node) => node.type === "Link");
      const safePath = other.role === "admin" ? "/admin" : "/home";
      assert.equal(link.props.to, safePath); assert.equal(link.props.replace, true);
      assert.deepEqual(link.children, ["Go to Dashboard"]);
      assert.equal(guard(other, safePath, other.role).type, "Outlet");
      // Replace the denied entry: Back leads to the previous allowed page, not the denied route.
      const router = createMemoryRouter([{ path: "*", element: null }], { initialEntries: [safePath, path] });
      t.after(() => router.dispose());
      await router.navigate(denied.props.to, { replace: denied.props.replace, state: denied.props.state });
      await router.navigate(link.props.to, { replace: link.props.replace });
      assert.equal(router.state.location.pathname, safePath);
      await router.navigate(-1);
      assert.equal(router.state.location.pathname, safePath);
    });
  }
}

test("shared Settings/Tariff stay accessible and recovery ignores unsafe from paths", () => {
  for (const account of [admin, user]) {
    for (const path of ["/settings", "/tariff"]) assert.equal(guard(account, path).type, "Outlet");
    const page = render("Unauthorized", account, { pathname: "/unauthorized",
      state: { from: { pathname: "https://example.com/untrusted" } } });
    assert.equal(nodes(page).find((node) => node.type === "Link").props.to,
      account.role === "admin" ? "/admin" : "/home");
  }
});
