import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The event page has one type scale (`typeScale.ts`): a story component picks a ROLE, never a size. A raw `fontSize` (or a
 * fontWeight outside 400/700) in a story component is how two greys and three body sizes crept in, so it fails here.
 */
const dir = resolve(import.meta.dirname, "../components/event/story");
const files = readdirSync(dir).filter((f) => f.endsWith(".tsx"));
// The pitch is a story surface too (the Teams stage), though it lives one folder up.
const pitch = resolve(import.meta.dirname, "../components/TeamField.tsx");

describe("the story components use the type scale", () => {
  it("has components to check", () => expect(files.length).toBeGreaterThan(20));

  const targets = [...files.map((f) => [f, resolve(dir, f)] as const), ["TeamField.tsx (the pitch)", pitch] as const];
  for (const [file, path] of targets) {
    it(`${file}: no raw fontSize, no weight but 400 and 700`, () => {
      const source = readFileSync(path, "utf8");
      expect(source.match(/fontSize:\s*(?!\{|icon|"inherit")["'\d]/g) ?? [], "raw fontSize").toEqual([]);
      expect(source.match(/fontWeight:\s*(?!400|700|me\b|pick|selected|\w+ \?)\d+/g) ?? [], "off-scale weight").toEqual([]);
    });
  }
});
