use super::RpcError;
use super::team_operations::team_error;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_protocol::AgentId;
use ash_protocol::AgentRoleSelection;
use ash_protocol::AgentRoleSource;
use ash_protocol::CommandId;
use ash_protocol::TeamId;
use ash_teams::Team;
use ash_teams::TeamCommand;
use ash_teams::TeamCommandRequest;
use ash_teams::TeamCoordinator;
use ash_teams::TeamError;
use ash_teams::TeamMember;
use ash_teams::TeamStatus;
use sha2::Digest;
use sha2::Sha256;

pub(super) enum Kind {
    Code,
    Symphony,
}

/// Shared Team operations for independently owned project catalogs.
pub(super) struct Roster {
    namespace: &'static str,
    digest: String,
}

impl Roster {
    pub(super) fn new(kind: Kind, id: &str) -> Self {
        Self {
            namespace: match kind {
                Kind::Code => "project",
                Kind::Symphony => "symphony-project",
            },
            digest: format!("{:x}", Sha256::digest(id.as_bytes())),
        }
    }

    pub(super) fn link_command(&self) -> CommandId {
        CommandId::new(self.id("team-link")).expect("valid roster command ID")
    }

    pub(super) fn ensure(
        &self,
        teams: &TeamCoordinator,
        name: String,
        responsibility: String,
    ) -> Result<TeamId, RpcError> {
        let team_id = TeamId::new(self.id("team")).expect("valid roster Team ID");
        match teams.read(&team_id) {
            Ok(_) => {}
            Err(TeamError::NotFound(_)) => {
                let ash = self.ash_member(responsibility);
                teams
                    .apply(&TeamCommandRequest {
                        command_id: CommandId::new(self.id("team-create"))
                            .expect("valid roster command ID"),
                        team_id: team_id.clone(),
                        expected_revision: 0,
                        command: TeamCommand::Create {
                            name,
                            description: String::new(),
                            coordinator_id: ash.agent_id.clone(),
                            members: vec![ash],
                        },
                    })
                    .map_err(team_error)?;
            }
            Err(error) => return Err(team_error(error)),
        }
        Ok(team_id)
    }

    pub(super) fn remove_member(
        &self,
        teams: &TeamCoordinator,
        team_id: &TeamId,
        member_id: AgentId,
        expected_revision: u64,
        command_id: CommandId,
        responsibility: String,
    ) -> Result<(), RpcError> {
        let team = teams.read(team_id).map_err(team_error)?;
        if team.revision != expected_revision {
            return Err(team_error(TeamError::RevisionConflict));
        }
        let Some(member) = team.members.get(&member_id) else {
            return Ok(());
        };
        if team.status != TeamStatus::Active || member.role == AgentRoleSelection::Default {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        self.remove_members(teams, team, vec![member_id], command_id, responsibility)
    }

    pub(super) fn remove_user_definition(
        &self,
        teams: &TeamCoordinator,
        team_id: &TeamId,
        name: &str,
        responsibility: &str,
    ) -> Result<(), RpcError> {
        let team = match teams.read(team_id) {
            Ok(team) => team,
            Err(TeamError::NotFound(_)) => return Ok(()),
            Err(error) => return Err(team_error(error)),
        };
        let role = AgentRoleSelection::Exact {
            source: AgentRoleSource::User,
            name: name.to_owned(),
        };
        let members: Vec<_> = team
            .members
            .values()
            .filter(|member| member.role == role)
            .map(|member| member.agent_id.clone())
            .collect();
        if members.is_empty() {
            return Ok(());
        }
        let command_id = CommandId::new(format!("{}:{}", self.id("bot-delete"), team.revision))
            .expect("valid roster command ID");
        self.remove_members(teams, team, members, command_id, responsibility.to_owned())
    }

    fn remove_members(
        &self,
        teams: &TeamCoordinator,
        team: Team,
        agent_ids: Vec<AgentId>,
        command_id: CommandId,
        responsibility: String,
    ) -> Result<(), RpcError> {
        let ash = self.ash_member(responsibility);
        let fallback = team
            .members
            .get(&ash.agent_id)
            .filter(|member| member.role == AgentRoleSelection::Default)
            .cloned()
            .unwrap_or(ash);
        teams
            .apply(&TeamCommandRequest {
                command_id,
                team_id: team.team_id,
                expected_revision: team.revision,
                command: TeamCommand::RemoveMembersWithFallback {
                    agent_ids,
                    fallback,
                },
            })
            .map_err(team_error)?;
        Ok(())
    }

    fn ash_member(&self, responsibility: String) -> TeamMember {
        TeamMember {
            agent_id: AgentId::new(self.id("coordinator")).expect("valid roster coordinator ID"),
            name: "Ash".into(),
            responsibility,
            role: AgentRoleSelection::Default,
        }
    }

    fn id(&self, role: &str) -> String {
        format!("{}-{role}:{}", self.namespace, self.digest)
    }
}
