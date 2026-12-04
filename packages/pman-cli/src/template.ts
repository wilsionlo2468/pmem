import type { GitInfo } from "./git.js";
import { defaultStartDate } from "./git.js";

export interface ProjectTemplate {
  name: string;
  description: string;
  start_date: string;
  status: string;
}

export const DEFAULT_TEMPLATE: ProjectTemplate = {
  name: "<repo-name>",
  description: "",
  start_date: "<first-commit-date>",
  status: "active",
};

/** Fill the default template for a directory. Flags override individual fields. */
export function templateFor(
  gitInfo: GitInfo,
  overrides: Partial<Pick<ProjectTemplate, "name" | "description" | "start_date" | "status">> = {},
): ProjectTemplate {
  return {
    name: overrides.name ?? gitInfo.suggestedName,
    description: overrides.description ?? DEFAULT_TEMPLATE.description,
    start_date: overrides.start_date ?? defaultStartDate(gitInfo),
    status: overrides.status ?? DEFAULT_TEMPLATE.status,
  };
}

export function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
