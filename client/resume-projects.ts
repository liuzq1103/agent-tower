import type { DashboardAgent } from "../shared/agent-tree";
import type { ProjectRule } from "../shared/tower-resume";

export type ProjectSection = { name: string; agents: DashboardAgent[] };
export type ResumeFilter = "all" | "enabled" | "disabled";

export function resumeProjects(sections: [string, ProjectSection][], rules: Map<string, ProjectRule>,
  autoAllowProjects?: readonly string[]) {
  const projects = new Map(sections);
  const enabled = new Set(autoAllowProjects ?? [...rules.values()].filter(rule => rule.enabled).map(rule => rule.projectId));
  for (const id of enabled) {
    if (!projects.has(id)) projects.set(id, { name: id, agents: [] });
  }
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of projects.values()) {
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }
  return [...projects].map(([id, section]) => ({
    ...section, id, rule: autoAllowProjects ? undefined : rules.get(id), enabled: enabled.has(id), duplicate: duplicates.has(section.name),
  })).sort((left, right) => Number(right.enabled) - Number(left.enabled));
}

export function projectPage(projects: ReturnType<typeof resumeProjects>, search: string, filter: ResumeFilter, page: number) {
  const query = search.trim().toLowerCase();
  const matches = projects.filter(project => project.name.toLowerCase().includes(query) || project.id.toLowerCase().includes(query));
  const enabled = matches.filter(project => project.enabled).length;
  const counts = { all: matches.length, enabled, disabled: matches.length - enabled };
  const filtered = filter === "all" ? matches : matches.filter(project => project.enabled === (filter === "enabled"));
  const size = 6;
  const pages = Math.max(1, Math.ceil(filtered.length / size));
  const current = Math.min(page, pages);
  return { counts, current, pages, items: filtered.slice((current - 1) * size, current * size) };
}
