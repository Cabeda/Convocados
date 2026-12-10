/**
 * Minimal YAML subset parser for factory.yaml — deliberately dependency-free:
 * several factory jobs run `node scripts/factory/*.ts` with no install step,
 * so the config loader cannot rely on the `yaml` package being present.
 *
 * Supported: nested maps by indentation, scalar lists (`- item`),
 * inline lists/maps (`[a, b]`, `{k: v}`), plain/single-/double-quoted scalars,
 * integers, floats, booleans, null, and comments. Not supported (by design,
 * with loud errors instead of silent misreads): anchors/aliases, block
 * scalars (`|`, `>`), tabs in indentation, lists of maps, duplicate keys.
 * factory.yaml only needs the supported subset; anything fancier belongs in
 * factory.json (still accepted by the loader as the legacy fallback).
 */

function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote === '"') {
      if (char === "\\") i++;
      else if (char === '"') quote = null;
    } else if (quote === "'") {
      if (char === "'") quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

function splitTopLevel(text) {
  const parts = [];
  let quote = null;
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote === '"') {
      if (char === "\\") i++;
      else if (char === '"') quote = null;
    } else if (quote === "'") {
      if (char === "'") quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "[" || char === "{") {
      depth++;
    } else if (char === "]" || char === "}") {
      depth--;
    } else if (char === "," && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter((part) => part !== "");
}

function parseScalar(text) {
  const value = text.trim();
  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    return inner === "" ? [] : splitTopLevel(inner).map(parseScalar);
  }
  if (value.startsWith("{") && value.endsWith("}")) {
    const inner = value.slice(1, -1).trim();
    const map = {};
    if (inner !== "") {
      for (const pair of splitTopLevel(inner)) {
        const colon = pair.indexOf(":");
        if (colon < 0) throw new Error(`Invalid inline map entry (want key: value): ${pair}`);
        map[pair.slice(0, colon).trim()] = parseScalar(pair.slice(colon + 1));
      }
    }
    return map;
  }
  if (value.startsWith('"')) {
    try {
      return JSON.parse(value);
    } catch {
      throw new Error(`Invalid double-quoted string: ${value}`);
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null" || value === "~") return null;
  if (/^-?\d+$/.test(value)) return Number.parseInt(value, 10);
  if (/^-?\d+\.\d+([eE][+-]?\d+)?$/.test(value)) return Number.parseFloat(value);
  return value;
}

export function parseSimpleYaml(text) {
  const lines = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    if (/^\s*\t/.test(raw)) throw new Error(`tab indentation is not supported (line ${index + 1})`);
    const stripped = stripComment(raw);
    if (stripped.trim() === "") return;
    const indent = stripped.length - stripped.trimStart().length;
    lines.push({ indent, content: stripped.trim(), number: index + 1 });
  });

  const parseBlock = (start, indent) => {
    if (start >= lines.length || lines[start].indent < indent) return [null, start];
    if (lines[start].content === "-" || lines[start].content.startsWith("- ")) {
      const items = [];
      let i = start;
      while (i < lines.length && lines[i].indent === indent && (lines[i].content === "-" || lines[i].content.startsWith("- "))) {
        const itemText = lines[i].content.slice(1).trim();
        if (itemText === "") throw new Error(`lists of maps/blocks are not supported (line ${lines[i].number})`);
        items.push(parseScalar(itemText));
        i++;
        if (i < lines.length && lines[i].indent > indent) {
          throw new Error(`nested content under a list item is not supported (line ${lines[i].number})`);
        }
      }
      return [items, i];
    }
    const map = {};
    let i = start;
    while (i < lines.length && lines[i].indent === indent && !(lines[i].content === "-" || lines[i].content.startsWith("- "))) {
      const { content, number } = lines[i];
      const colon = content.indexOf(":");
      const key = colon > 0 ? content.slice(0, colon).trim() : "";
      if (!key || !/^[A-Za-z0-9_-]+$/.test(key)) {
        throw new Error(`Expected a key: value line (line ${number}): ${content}`);
      }
      if (Object.hasOwn(map, key)) throw new Error(`duplicate key: ${key} (line ${number})`);
      const inline = colon + 1 < content.length ? content.slice(colon + 1).trim() : "";
      if (inline !== "") {
        map[key] = parseScalar(inline);
        i++;
      } else if (i + 1 < lines.length && lines[i + 1].indent > indent) {
        const [value, next] = parseBlock(i + 1, lines[i + 1].indent);
        map[key] = value;
        i = next;
      } else if (i + 1 < lines.length && lines[i + 1].indent === indent && (lines[i + 1].content === "-" || lines[i + 1].content.startsWith("- "))) {
        const [value, next] = parseBlock(i + 1, indent);
        map[key] = value;
        i = next;
      } else {
        map[key] = null;
        i++;
      }
    }
    return [map, i];
  };

  if (lines.length === 0) return {};
  const [value, next] = parseBlock(0, lines[0].indent);
  if (next < lines.length) throw new Error(`Unexpected indentation (line ${lines[next].number}): ${lines[next].content}`);
  return value;
}
