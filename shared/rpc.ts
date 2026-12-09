import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { TeamSchema } from "./team";

const ProviderInfoSchema = z.object({
  id: z.string(),
  ready: z.boolean(),
  status: z.string(),
  models: z.array(z.object({ id: z.string(), label: z.string(), efforts: z.array(z.object({ id: z.string(), label: z.string() })).optional(), defaultEffort: z.string().optional() })),
});

const TeamErrorSchema = z.object({ target: z.string(), message: z.string() });

const ProjectSchema = z.object({ id: z.string(), name: z.string(), root: z.string() });

/** A workspace of the project, or the project itself when no workspace is open. */
const TargetSchema = z.union([z.object({ workspaceId: z.string() }), z.object({ projectId: z.string() })]);

/** Every project on this host with its teams, orchestrator workspaces and team-file parse errors. */
export const teamProjectsRpc = defineRpc({
  name: "tower.team.projects",
  input: z.object({}),
  output: z.array(ProjectSchema.extend({
    workspaces: z.array(z.object({ id: z.string(), title: z.string() })),
    teams: z.array(z.object({
      file: z.string(),
      goal: z.string(),
      orchestratorWorkspace: z.string(),
      /** Titles of the workspaces the team is shared with, besides its home. */
      sharedWorkspaces: z.array(z.string()),
      workspaceId: z.string().nullable(),
      roles: z.number(),
    })),
    errors: z.array(z.string()),
  })),
});

/**
 * Archives the team's agents in its home and shared workspaces that no other team uses, then deletes its files (including an old `.agents/team.json`).
 * Agent failures prevent file deletion; file failures are reported separately.
 */
export const teamDeleteRpc = defineRpc({
  name: "tower.team.delete",
  input: z.object({ projectId: z.string(), file: z.string() }),
  output: z.object({ files: z.array(z.string()), archived: z.number(), failures: z.array(z.string()), fileFailures: z.array(z.string()) }),
});

/** Reconnects a team's files to an existing workspace by its current title, without changing agents. */
export const teamReconnectRpc = defineRpc({
  name: "tower.team.reconnect",
  input: z.object({ projectId: z.string(), file: z.string(), workspaceId: z.string() }),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(false), errors: z.array(z.string()) }),
    z.object({ ok: z.literal(true), files: z.array(z.string()) }),
  ]),
});

/** For the agent dashboard: the teams of a workspace's project, with their team workspace resolved to an id. */
export const teamRosterRpc = defineRpc({
  name: "tower.team.roster",
  input: z.object({ workspaceId: z.string() }),
  output: z.object({
    /** One entry per team workspace (home and shared), each with its own orchestrator. */
    teams: z.array(z.object({
      /** Null when the orchestrator's workspace doesn't exist. */
      orchestratorWorkspaceId: z.string().nullable(),
      /** Every role uses the orchestrator workspace id. */
      roles: z.array(z.object({ name: z.string(), provider: z.string(), model: z.string(), workspaceId: z.string().nullable() })),
    })),
    /** Problems reading or parsing the project's team files. */
    errors: z.array(z.string()),
  }),
});

/** The project (or a workspace's project), the team that runs in the workspace (if any) and what this host can run. */
export const teamReadRpc = defineRpc({
  name: "tower.team.read",
  input: TargetSchema,
  output: z.object({
    project: ProjectSchema,
    /** The target workspace's title, or null when the target is the project. */
    workspace: z.string().nullable(),
    /** The project-relative file of the team that runs in the workspace, or null when it has none. */
    file: z.string().nullable(),
    team: TeamSchema.nullable(),
    /** The workspace is the team's home (delete there); false for a shared workspace or when there is no team. */
    home: z.boolean(),
    /** Titles of the workspaces the team is shared with, besides its home; empty when there is no team. */
    sharedWorkspaces: z.array(z.string()),
    /** Workspace titles the project's other teams use; a team can't use them too. */
    takenWorkspaces: z.array(z.string()),
    /** Titles of the project's workspaces; a new draft gets workspace names that aren't among them. */
    projectWorkspaces: z.array(z.string()),
    /** The project's other teams, one per orchestrator workspace and sorted by its title, for a team copy. */
    projectTeams: z.array(z.object({ file: z.string(), workspace: z.string(), goal: z.string(), team: TeamSchema })),
    /** Problems reading or parsing the project's team files. */
    errors: z.array(z.string()),
    /** Providers or models in the team file this host can't run. */
    validation: z.array(TeamErrorSchema),
    catalog: z.array(ProviderInfoSchema),
  }),
});

/** Starts a planner agent that proposes a team for the goal. */
export const teamProposeRpc = defineRpc({
  name: "tower.team.propose",
  input: TargetSchema.and(z.object({ goal: z.string().trim().min(1) })),
  output: z.object({ agentId: z.string() }),
});

/** The planner's proposal once it has finished. */
export const teamProposalRpc = defineRpc({
  name: "tower.team.proposal",
  input: z.object({ agentId: z.string() }),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("running") }),
    z.object({ status: z.literal("done"), team: TeamSchema, validation: z.array(TeamErrorSchema) }),
    z.object({ status: z.literal("failed"), errors: z.array(z.string()) }),
  ]),
});

/** The newest team planner still proposing for the target, so a reopened screen picks its proposal back up. */
export const teamPendingProposalRpc = defineRpc({
  name: "tower.team.proposal.pending",
  input: TargetSchema,
  output: z.object({ agentId: z.string().nullable() }),
});

/** Archives the target's team planners, so a cancelled proposal does not come back. */
export const teamProposalCancelRpc = defineRpc({
  name: "tower.team.proposal.cancel",
  input: TargetSchema,
  output: z.object({}),
});

const TeamOutlineSchema = z.object({
  orchestratorWorkspace: z.string(),
  roles: z.array(z.object({ name: z.string(), folders: z.array(z.string()) })),
});

/** Starts a planner that revises the whole team draft, including incomplete editor fields. */
export const teamEditProposeRpc = defineRpc({
  name: "tower.team.edit.propose",
  input: TargetSchema.and(z.object({
    request: z.string().trim().min(1),
    team: z.object({
      version: z.literal(1),
      goal: z.string(),
      orchestrator: z.object({ workspace: z.string(), provider: z.string(), model: z.string(), effort: z.string().optional() }),
      roles: z.array(z.object({ name: z.string(), provider: z.string(), model: z.string(), effort: z.string().optional(), folders: z.array(z.string()), instructions: z.string() })),
    }),
  })),
  output: z.object({ agentId: z.string() }),
});

/** The team editor's proposal once it has finished. */
export const teamEditProposalRpc = defineRpc({
  name: "tower.team.edit.proposal",
  input: z.object({ agentId: z.string() }),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("running") }),
    z.object({ status: z.literal("done"), team: TeamSchema, validation: z.array(TeamErrorSchema) }),
    z.object({ status: z.literal("failed"), errors: z.array(z.string()) }),
  ]),
});

/** Starts a planner that improves instructions for a role in the current draft. */
export const teamInstructionsImproveRpc = defineRpc({
  name: "tower.team.instructions.improve",
  input: TargetSchema.and(z.object({
    role: z.object({ name: z.string(), folders: z.array(z.string()), instructions: z.string() }),
    request: z.string(),
    team: TeamOutlineSchema.extend({ goal: z.string() }),
  })),
  output: z.object({ agentId: z.string() }),
});

/** The instructions planner's proposal once it has finished. */
export const teamInstructionsProposalRpc = defineRpc({
  name: "tower.team.instructions.proposal",
  input: z.object({ agentId: z.string() }),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("running") }),
    z.object({ status: z.literal("done"), instructions: z.string() }),
    z.object({ status: z.literal("failed"), errors: z.array(z.string()) }),
  ]),
});

const AppliedWorkspaceSchema = z.object({ target: z.string(), workspace: z.string(), id: z.string(), created: z.boolean() });

/** Writes the team file, creates missing workspaces, starts the orchestrator and archives the planners. */
export const teamApplyRpc = defineRpc({
  name: "tower.team.apply",
  input: TargetSchema.and(z.object({ team: z.unknown() })),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(false), errors: z.array(z.string()) }),
    z.object({
      ok: z.literal(true),
      file: z.string(),
      workspaces: z.array(AppliedWorkspaceSchema),
      orchestratorAgentId: z.string(),
      /** Planners, planner workspaces or other workspaces' orchestrators that could not be archived or notified; the team itself was applied. */
      cleanup: z.array(z.string()),
      /** The Claude settings file the orchestrator's `paseo run` allow rule was added to, or null when none was added. */
      permission: z.string().nullable(),
    }),
  ]),
});

/** Applies a saved team, matching or creating its orchestrator workspace. */
export const teamRestoreRpc = defineRpc({
  name: "tower.team.restore",
  input: z.object({ projectId: z.string(), file: z.string() }),
  output: teamApplyRpc.output,
});

/** Archives the workspace's orchestrators and starts a new one from the team file on disk; role sessions are kept. */
export const teamRestartOrchestratorRpc = defineRpc({
  name: "tower.team.restart-orchestrator",
  input: TargetSchema,
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(false), errors: z.array(z.string()) }),
    z.object({ ok: z.literal(true), orchestratorAgentId: z.string(), archived: z.array(z.string()) }),
  ]),
});

/** Adds the workspace to the team's shared workspaces, writes the file, starts the team's orchestrator there and notifies the other orchestrators (failures in cleanup). */
export const teamShareRpc = defineRpc({
  name: "tower.team.share",
  input: z.object({ projectId: z.string(), file: z.string(), workspaceId: z.string() }),
  output: teamApplyRpc.output,
});

/** Removes the workspace from the team's shared workspaces, writes the file, archives the orchestrators in that workspace only and notifies the other orchestrators (failures in failures). */
export const teamUnshareRpc = defineRpc({
  name: "tower.team.unshare",
  input: z.object({ projectId: z.string(), file: z.string(), workspaceId: z.string() }),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(false), errors: z.array(z.string()) }),
    z.object({ ok: z.literal(true), files: z.array(z.string()), archived: z.array(z.string()), failures: z.array(z.string()) }),
  ]),
});
