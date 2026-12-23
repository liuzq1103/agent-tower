import { describe, expect, it } from "vitest";
import { projectPage, resumeProjects, type ProjectSection } from "../client/resume-projects";

const sections: [string, ProjectSection][] = Array.from({ length: 123 }, (_, index) =>
  ["workspace-project-" + index, { name: "Project " + index, agents: [] }]);
const rule = { projectId: "workspace-project-120", enabled: true, prompt: "", delayMinutes: 10, revision: 1 };
const projects = resumeProjects(sections, new Map([[rule.projectId, rule]]));

describe("resume settings project list", () => {
  it("filters auto-allow independently of recovery and keeps orphaned grants removable", () => {
    const choices = resumeProjects(sections, new Map([[rule.projectId, rule]]), ["missing", sections[100][0]]);
    const enabled = projectPage(choices, "", "enabled", 1);
    expect(enabled.items.map(project => project.id)).toEqual([sections[100][0], "missing"]);
    expect(enabled.items.every(project => !project.rule)).toBe(true);
    expect(projectPage(choices, rule.projectId, "disabled", 1).items).toHaveLength(1);
  });

  it("prioritizes enabled projects, limits each page and keeps every project reachable", () => {
    const first = projectPage(projects, "", "all", 1);
    expect(first.items[0].id).toBe(rule.projectId);
    expect(first.counts).toEqual({ all: 123, enabled: 1, disabled: 122 });
    expect(first.items).toHaveLength(6);
    expect(first.pages).toBe(21);
    const ids = Array.from({ length: first.pages }, (_, index) =>
      projectPage(projects, "", "all", index + 1).items.map(project => project.id)).flat();
    expect(ids).toHaveLength(123);
    expect(new Set(ids)).toEqual(new Set(sections.map(([id]) => id)));
  });

  it("searches names and IDs before filtering and clamps pages after changes", () => {
    const result = projectPage(projects, "  PROJECT 12 ", "enabled", 21);
    expect(result.counts).toEqual({ all: 4, enabled: 1, disabled: 3 });
    expect(result.current).toBe(1);
    expect(result.items.map(project => project.id)).toEqual([rule.projectId]);
    expect(projectPage(projects, "workspace-project-120", "disabled", 1).items).toEqual([]);
    expect(projectPage(projects, "unmatched", "all", 1).items).toEqual([]);
  });

  it("distinguishes duplicate names and keeps orphaned enabled rules accessible", () => {
    const duplicate = { name: "Same", agents: [] };
    const choices = resumeProjects([["one", duplicate], ["two", duplicate]], new Map([
      [rule.projectId, rule], ["hidden", { ...rule, projectId: "hidden", enabled: false }],
    ]));
    expect(choices.map(project => project.id)).toEqual([rule.projectId, "one", "two"]);
    expect(choices.map(project => project.duplicate)).toEqual([false, true, true]);
  });
});
