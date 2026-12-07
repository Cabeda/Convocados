import { isTwoWayDoor } from "./automerge-eligibility.ts";

interface Finding {
  confidence?: string;
  cost?: string;
  files?: string[];
  repro?: string[];
  autonomy?: { door?: string; rollback?: string; effects?: string; decisions?: string[] };
}

/** A proposal needs explicit reversibility evidence before entering the ready queue. */
export function canPromote(finding: Finding): boolean {
  const { autonomy, files } = finding;
  return finding.confidence === "high" && finding.cost === "S" &&
    !!finding.repro?.length && !!files?.length &&
    files.every((file) => !file.startsWith("/") && !file.split("/").some((part) => [".", "..", ""].includes(part))) &&
    isTwoWayDoor(files).eligible && autonomy?.door === "two-way" &&
    !!autonomy.rollback?.trim() && autonomy.effects === "none" &&
    Array.isArray(autonomy.decisions) && autonomy.decisions.length === 0;
}
