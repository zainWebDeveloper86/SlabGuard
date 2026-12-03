import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { transformWithOxc } from "vite";

const components = {};
for (const name of ["Bottombar", "MobileBottombar", "DesktopBottombar"]) {
  const source = await readFile(new URL(`../src/components/Common/${name}.jsx`, import.meta.url), "utf8");
  const { code } = await transformWithOxc(source.replace(/^import[\s\S]*?from "[^"]+";\s*/gm, ""),
    `${name}.jsx`, { jsx: { runtime: "classic" } });
  components[name] = code.replace(/^export default /gm, "").replace(/^export\s*\{[^}]*\};?/gm, "");
}
const nodes = (node) => !node || typeof node !== "object" ? [] : [node, ...node.children.flat(Infinity).flatMap(nodes)];
function render(name, user, props = {}) {
  const deps = {
    React: { Fragment: "fragment", createElement: (type, props, ...children) => ({ type, props: props || {}, children }) },
    useAuth: () => ({ user }), Link: "Link", LogoIcon: "logo.svg",
    MobileBottombar: "MobileBottombar", DesktopBottombar: "DesktopBottombar",
    FaXTwitter: "Twitter", FaGithub: "Github", FaLinkedin: "Linkedin",
  };
  delete deps[name];
  return new Function(...Object.keys(deps), components[name] + `; return ${name};`)(...Object.values(deps))(props);
}

for (const [label, account, expected] of [
  ["admin", { isLogin: true, role: "admin", applicationCompleted: true }, "/admin"],
  ["user", { isLogin: true, role: "user", applicationCompleted: true }, "/home"],
  ["incomplete user", { isLogin: true, role: "user", applicationCompleted: false }, "/application-form"],
  ["incomplete admin", { isLogin: true, role: "admin", applicationCompleted: false }, "/application-form"],
  ["guest", null, "/"],
  ["logged-out stale account", { isLogin: false, role: "admin" }, "/"],
]) {
  test(`both bottom-bar logos route correctly for ${label}`, () => {
    const parent = render("Bottombar", account);
    for (const name of ["MobileBottombar", "DesktopBottombar"]) {
      const child = nodes(parent).find((node) => node.type === name);
      assert.equal(child.props.homePath, expected);
      const footer = render(name, account, child.props);
      const link = nodes(footer).find((node) => node.type === "Link" && node.props["aria-label"] === "SlabGuard home");
      assert.equal(link.props.to, expected);
      assert.equal(nodes(link).find((node) => node.type === "img").props.alt, "SlabGuard");
      assert.equal(nodes(footer).filter((node) => node.type === "Link" && node.props.to.startsWith("https:")).length, 3);
    }
  });
}

test("standalone footer defaults safely to root without a homePath", () => {
  for (const name of ["MobileBottombar", "DesktopBottombar"]) {
    const link = nodes(render(name, null)).find((node) => node.props["aria-label"] === "SlabGuard home");
    assert.equal(link.props.to, "/");
  }
});
