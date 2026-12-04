import { createHash } from "node:crypto";

export type ContractKind = "env" | "script";

export const CONTRACT_KINDS: readonly ContractKind[] = ["env", "script"];

export interface Evidence {
  /** POSIX-style path relative to the scan root. */
  file: string;
  /** 1-based line number of the mention. */
  line: number;
  /** 1-based column of the mention. */
  column: number;
  /** Trimmed source line, capped at 160 characters. */
  excerpt: string;
}

export interface Claim {
  kind: ContractKind;
  /** The env var name or script name promised by the docs. */
  claim: string;
  /** Every current mention, sorted by file/line/column. */
  evidence: Evidence[];
}

export interface Truth {
  /** Env names referenced by code, .env.example files, or workflow secrets/vars. */
  env: ReadonlySet<string>;
  /** Script names defined in any package.json under the root. */
  scripts: ReadonlySet<string>;
}

export interface DriftItem {
  /** Stable identity: hash of kind + claim. */
  id: string;
  kind: ContractKind;
  claim: string;
  /** Primary (first) evidence for the claim. */
  evidence: Evidence[];
}

export interface ScanResult {
  /** All claims found in docs, sorted. */
  claims: Claim[];
  truth: Truth;
  /** Claims with no matching truth, sorted (the gate's decision input). */
  drift: DriftItem[];
  filesScanned: number;
}

export function claimId(kind: ContractKind, claim: string): string {
  return createHash("sha1").update(`${kind}\u0000${claim}`).digest("hex");
}
