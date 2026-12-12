import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { formatNlsMessage, resetNlsResolver, setNlsResolver } from '../../../../../nls.js';
import { productLanguagePackCatalogs } from '../../../../../workbench/services/localization/common/localizationCatalogs.js';
import type { Team } from '../../../../../workbench/services/teams/common/team.js';
import { TeamsManagementService } from '../../browser/teamsManagementService.js';
import type { ITeamsProvider } from '../../common/teamsProvider.js';

function catalog() {
	const records = new Map<string, Team>();
	const provider: Pick<ITeamsProvider, 'list' | 'apply'> = {
		list: async () => [...records.values()],
		apply: async (_commandId, teamId, revision, command) => {
			assert.equal(command.type, 'create');
			assert.equal(revision, 0);
			if (records.has(teamId)) { throw new Error('Team already exists'); }
			const { name, description, coordinatorId, members } = command;
			const created: Team = { teamId, name, description, coordinatorId, members, status: 'active', revision: 1 };
			records.set(teamId, created);
			return created;
		},
	};
	return { records, provider: provider as ITeamsProvider };
}

test('A single editable software team is created atomically across two windows', async () => {
	const { records, provider } = catalog();
	const first = new TeamsManagementService(provider);
	const second = new TeamsManagementService(provider);
	await Promise.all([first.refresh(), second.refresh()]);
	assert.equal(records.size, 1);
	assert.deepEqual(first.teams.get(), second.teams.get());
	const [team] = first.teams.get();
	assert.equal(team.name, 'Software development team');
	assert.deepEqual(team.members.map(member => member.name), [
		'Project manager', 'Product manager', 'Software architect', 'Software engineer', 'Test engineer', 'Code reviewer',
	]);
	assert.equal(team.coordinatorId, team.members[0].agentId);
	assert.equal(new Set(team.members.map(member => member.agentId)).size, 6);
	assert.equal(new Set(team.members.map(member => member.responsibility)).size, 6);
	const edited: Team = { ...team, name: 'Platform', members: team.members.slice(0, 4), status: 'archived', revision: 5 };
	records.set(team.teamId, edited);
	provider.apply = async () => assert.fail('Archived teams must not be seeded again');
	const reopened = new TeamsManagementService(provider);
	await reopened.refresh();
	assert.deepEqual(reopened.teams.get(), [edited]);
});

test('An older catalog read cannot overwrite a newer roster or trigger a second creation', async () => {
	const { provider } = catalog();
	const service = new TeamsManagementService(provider);
	const pending = new DeferredPromise<readonly Team[]>();
	const list = provider.list;
	provider.list = () => pending.p;
	const stale = service.refresh();
	provider.list = list;
	await service.refresh();
	const current = service.teams.get();
	provider.apply = async () => assert.fail('A stale refresh cannot write to the catalog');
	await pending.complete([]);
	await stale;
	assert.equal(service.teams.get(), current);
});

test('Software team names and responsibilities use the locale at creation and survive language changes', async () => {
	const { provider } = catalog();
	const chinese = productLanguagePackCatalogs.find(pack => pack.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, args) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, args));
	const service = new TeamsManagementService(provider);
	try {
		await service.refresh();
	} finally { resetNlsResolver(); }
	const [team] = service.teams.get();
	assert.equal(team.name, '软件开发团队');
	assert.deepEqual(team.members.map(member => member.name), ['项目经理', '产品经理', '架构师', '开发工程师', '测试工程师', '代码审查员']);
	for (const member of team.members) { assert.match(member.responsibility, /\p{Script=Han}/u); }
	await service.refresh();
	assert.deepEqual(service.teams.get(), [team]);
});

test('A failed setup keeps existing teams visible and reports the error', async () => {
	const { provider } = catalog();
	const service = new TeamsManagementService(provider);
	const existing = await service.create('Software development team', '', 'Lead', 'Guide the project');
	provider.list = async () => [existing];
	provider.apply = async () => { throw new Error('Unavailable'); };
	await assert.rejects(service.refresh(), /Unavailable/);
	assert.deepEqual(service.teams.get(), [existing]);
});
