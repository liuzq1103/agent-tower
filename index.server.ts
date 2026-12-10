import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createUsageReader } from "./server/tower-usage";
import { defaultTowerSettings, towerSettings } from "./shared/tower-settings";
import { towerUsageRpc } from "./shared/tower-usage";
import { archiveAgent, listArchives } from "./server/tower-archive";
import { towerArchiveRpc, towerArchivesRpc } from "./shared/tower-archive";
import { applyTeam, cancelProposal, deleteTeam, improveInstructions, instructionsProposal, pendingProposal, projectTeamsList, proposeTeamEdit, proposeTeam, readTeam, reconnectTeam, restartOrchestrator, restoreTeam, shareWorkspace, teamEditProposal, teamProposal, teamRoster, unshareWorkspace } from "./server/team";
import { teamApplyRpc, teamDeleteRpc, teamInstructionsImproveRpc, teamInstructionsProposalRpc, teamPendingProposalRpc, teamProjectsRpc, teamProposalCancelRpc, teamProposalRpc, teamProposeRpc, teamReadRpc, teamReconnectRpc, teamRestartOrchestratorRpc, teamRestoreRpc, teamEditProposalRpc, teamEditProposeRpc, teamRosterRpc, teamShareRpc, teamUnshareRpc } from "./shared/rpc";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(towerSettings);
  const readUsage = createUsageReader();
  server.handle(towerUsageRpc, async (_input, { paseo }) => {
    const state = await settings.read();
    return readUsage(paseo, state.status === "ready" ? state.values : defaultTowerSettings);
  });
  server.handle(towerArchiveRpc, archiveAgent);
  server.handle(towerArchivesRpc, listArchives);
  server.handle(teamProjectsRpc, projectTeamsList);
  server.handle(teamDeleteRpc, deleteTeam);
  server.handle(teamReconnectRpc, reconnectTeam);
  server.handle(teamReadRpc, readTeam);
  server.handle(teamProposeRpc, proposeTeam);
  server.handle(teamProposalRpc, teamProposal);
  server.handle(teamPendingProposalRpc, pendingProposal);
  server.handle(teamProposalCancelRpc, cancelProposal);
  server.handle(teamEditProposeRpc, proposeTeamEdit);
  server.handle(teamEditProposalRpc, teamEditProposal);
  server.handle(teamInstructionsImproveRpc, improveInstructions);
  server.handle(teamInstructionsProposalRpc, instructionsProposal);
  server.handle(teamApplyRpc, applyTeam);
  server.handle(teamRestoreRpc, restoreTeam);
  server.handle(teamRestartOrchestratorRpc, restartOrchestrator);
  server.handle(teamRosterRpc, teamRoster);
  server.handle(teamShareRpc, shareWorkspace);
  server.handle(teamUnshareRpc, unshareWorkspace);
  return () => {};
}
