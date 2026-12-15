import { readFileSync, writeFileSync } from "node:fs";

const source = new URL("../src/theme/design-system.json", import.meta.url);
const target = new URL("../android-app/design-system/src/main/java/dev/convocados/designsystem/DesignSystemCatalog.kt", import.meta.url);
const registry = JSON.parse(readFileSync(source, "utf8"));
const quote = (value) => `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "\\$")}"`;

function list(values, render, indent = "        ") {
  return values.length === 0 ? "emptyList()" : `listOf(\n${values.map((value) => indent + render(value)).join(",\n")},\n    )`;
}

const output = [
  "package dev.convocados.designsystem",
  "",
  "// Generated from src/theme/design-system.json by scripts/sync-design-system-catalog.mjs.",
  "object DesignSystemCatalog {",
  "    data class Page(val route: String, val source: String)",
  "    data class State(val name: String, val route: String, val source: String)",
  "    data class Redirect(val route: String, val source: String)",
  "    data class Surface(val name: String, val source: String)",
  "",
  "    val webPages: List<Page> = " + list(registry.web.pages, (p) => `Page(${quote(p.route)}, ${quote(p.source)})`) + "",
  "    val webStates: List<State> = " + list(registry.web.states, (s) => `State(${quote(s.name)}, ${quote(s.route)}, ${quote(s.source)})`) + "",
  "    val webRedirects: List<Redirect> = " + list(registry.web.redirects, (r) => `Redirect(${quote(r.route)}, ${quote(r.source)})`) + "",
  "    val webComponents: List<String> = " + list(registry.web.components, (c) => quote(c)) + "",
  "    val androidScreens: List<Surface> = " + list(registry.android.screens, (s) => `Surface(${quote(s.name)}, ${quote(s.source)})`) + "",
  "    val androidComponents: List<String> = " + list(registry.android.components, (c) => quote(c)) + "",
  "    val wearScreens: List<Surface> = " + list(registry.wear.screens, (s) => `Surface(${quote(s.name)}, ${quote(s.source)})`) + "",
  "    val wearComponents: List<String> = " + list(registry.wear.components, (c) => quote(c)) + "",
  "    val designSystemComponents: List<String> = " + list(registry.designSystem.components, (c) => quote(c)) + "",
  "}",
  "",
].join("\n");

if (process.argv.includes("--check")) {
  const current = readFileSync(target, "utf8");
  if (current !== output) {
    throw new Error("Design-system catalog is out of sync. Run node scripts/sync-design-system-catalog.mjs");
  }
} else {
  writeFileSync(target, output);
}
