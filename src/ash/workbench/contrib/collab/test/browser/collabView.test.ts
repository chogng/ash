import { languagePackCatalog as chineseCatalog } from '../../../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import { expect, type Page } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';

suite('collaboration browser component', () => {
	const browserTests = useBrowserTests();

	test('Meeting history opens the referenced document without joining media in Chinese', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 980, height: 630 });
		const messages = chineseCatalog.bundles.ash;
		await page.goto('/collaboration.html?sessions&meeting&history&locale=zh-CN&theme=dark');
		await channel(page, 'general').click();
		await page.getByRole('button', { name: messages['meeting.history'], exact: true }).click();
		await page.getByRole('button', { name: /Launch review/ }).click();
		await expect(page.getByRole('heading', { name: messages['meeting.editor'] })).toBeVisible();
		await expect(page.getByRole('heading', { name: messages['meeting.transcript'] })).toBeVisible();
		await expect(page.getByRole('button', { name: messages['meeting.regenerate'] })).toBeVisible();
		await expect(page.locator('.meeting-gap')).toContainText(messages['meeting.gap'].split('{0}')[0].trim());
		await page.screenshot({ path: info.outputPath('meeting-zh.png') });
		expect(await page.evaluate(() => window.ashCollaboration.operations())).toEqual(['ash.collaboration.meeting', 'ash-meeting']);
	});

	test('Meeting Q&A is private, cites a statement and only appends a reviewed excerpt to Arkdown', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1040, height: 810 });
		await page.goto('/collaboration.html?meeting');
		await page.getByRole('button', { name: 'Ask about this meeting' }).click();
		const question = page.getByLabel('Question', { exact: true });
		await question.fill('unknown');
		await page.getByRole('button', { name: 'Ask privately' }).click();
		await expect(page.getByText(/No supporting statement/)).toBeVisible();
		await question.fill('Private question');
		await page.getByRole('button', { name: 'Ask privately' }).click();
		await expect(page.getByText('Tuesday is confirmed.')).toBeVisible();
		await page.locator('.meeting-panel').getByRole('button', { name: 'Alice · 1:28' }).click();
		await expect(page.locator('[data-sequence="51"]')).toBeFocused();
		await page.screenshot({ path: info.outputPath('meeting-answer.png') });
		await page.getByRole('button', { name: 'Share answer' }).click();
		const excerpt = page.getByLabel('Text to share');
		await expect(excerpt).toHaveValue('Tuesday is confirmed.');
		await excerpt.fill('Reviewed (release) [Tuesday](command:run)');
		expect(await page.evaluate(() => window.ashCollaboration.operations())).toEqual(['ask/unknown/7/51', 'ask/Private question/7/51']);
		await page.getByRole('button', { name: 'Append to channel notes' }).click();
		await expect(page.getByText('Added to channel notes.')).toBeVisible();
		expect(await page.evaluate(() => window.ashCollaboration.operations())).toContain('authorize/shareAnswer');
		const posted = await page.evaluate(() => window.ashCollaboration.operations().filter(s => s.startsWith('notes/')));
		expect(posted).toEqual(['notes/Existing notes\n\n## Launch review · Answer\n\n- Reviewed (release) &#91;Tuesday&#93;(command:run)\n']);
		expect(await page.evaluate(() => window.ashCollaboration.operations())).toContain('title/general — Notes');
	});

	test('Room policy independently limits AI minutes, questions and publication while preserving history and claims', async () => {
		const { page } = browserTests;
		const button = (name: string) => page.getByRole('button', { name, exact: true });
		for (const denied of ['noMinutes', 'noQuestions', 'noSharing']) {
			await page.goto('/collaboration.html?meeting&' + denied);
			await expect(page.getByText('Release on Tuesday.')).toBeVisible();
			await expect(button('Claim')).toBeVisible();
			await expect(button('Regenerate minutes')).toHaveCount(denied === 'noMinutes' ? 0 : 1);
			await expect(button('Ask about this meeting')).toHaveCount(denied === 'noQuestions' ? 0 : 1);
			await expect(button('Share minutes')).toHaveCount(denied === 'noSharing' ? 0 : 1);
		}
		await button('Ask about this meeting').click();
		await page.getByLabel('Question', { exact: true }).fill('When?');
		await button('Ask privately').click();
		await expect(page.getByText('Tuesday is confirmed.')).toBeVisible();
		await expect(button('Share answer')).toHaveCount(0);
	});

	test('Room permission revoked during review prevents appending minutes to the live document', async () => {
		const { page } = browserTests;
		await page.goto('/collaboration.html?meeting&revokeShare');
		await page.getByRole('button', { name: 'Share minutes' }).click();
		await page.getByRole('button', { name: 'Append to channel notes' }).click();
		await expect(page.getByRole('button', { name: 'Share minutes' })).toHaveCount(0);
		await expect(page.getByLabel('Text to share')).toHaveCount(0);
		const operations = await page.evaluate(() => window.ashCollaboration.operations());
		expect(operations).toContain('authorize/shareMinutes');
		expect(operations.some(op => op.startsWith('notes/'))).toBe(false);
	});

	test('Meeting role loss cancels a private question and prevents sharing or claiming', async () => {
		const { page } = browserTests;
		await page.goto('/collaboration.html?meeting&slow');
		await page.getByRole('button', { name: 'Ask about this meeting' }).click();
		await page.getByLabel('Question', { exact: true }).fill('Private');
		await page.getByRole('button', { name: 'Ask privately' }).click();
		await page.evaluate(() => window.ashCollaboration.setRole('viewer'));
		await expect.poll(() => page.evaluate(() => window.ashCollaboration.operations())).toContain('cancelled');
		await expect(page.getByRole('button', { name: 'Claim' })).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Share minutes' })).toHaveCount(0);
		await expect(page.getByText('Release on Tuesday.')).toBeVisible();
	});

	test('Meeting retries a lost reservation reply with the same operation before creating a thread', async () => {
		const { page } = browserTests;
		await page.goto('/collaboration.html?meeting&lost');
		const button = (name: string) => page.getByRole('button', { name, exact: true });
		await button('Claim').click();
		await button('Prepare task').click();
		await button('Confirm and start task').click();
		await expect(page.getByRole('alert')).toContainText('Could not confirm task submission');
		expect((await page.evaluate(() => window.ashCollaboration.operations())).some(s => s.startsWith('create/'))).toBe(false);
		await button('Confirm and start task').click();
		await expect(button('Open task')).toBeVisible();
		const log = await page.evaluate(() => window.ashCollaboration.operations());
		const starts = log.filter(s => s.startsWith('start/'));
		expect(starts.length).toBeGreaterThan(1);
		expect(new Set(starts).size).toBe(1);
		expect(log.filter(s => s.startsWith('create/'))).toHaveLength(1);
		expect(log.filter(s => s.startsWith('send/'))).toHaveLength(1);
	});

	for (const continued of [false, true]) {
		test('Meeting claims need explicit workspace and task approval, continued=' + continued, async () => {
			const { page, info } = browserTests;
			await page.setViewportSize({ width: 1120, height: 850 });
			await page.goto('/collaboration.html?meeting&theme=dark' + (continued ? '&continued' : ''));
			const button = (name: string) => page.getByRole('button', { name, exact: true });
			await button('Share minutes').click();
			await expect(page.getByLabel('Text to share')).toHaveValue(/Release on Tuesday/);
			await page.getByLabel('Content to share').selectOption({ label: 'Decisions' });
			await expect(page.getByLabel('Text to share')).toHaveValue('Decisions · Release on Tuesday.');
			await button('Cancel').click();
			await button('Claim').click();
			await button('Release').click();
			await button('Claim').click();
			await button('Prepare task').click();
			await button('Choose folder…').click();
			await expect(page.getByText(/Local · \/chosen/)).toBeVisible();
			await page.getByLabel('Task request').fill('/review only this');
			const operations = () => page.evaluate(() => window.ashCollaboration.operations());
			expect((await operations()).map(op => op.split('/')[0])).toEqual(['claim', 'release', 'claim']);
			await button('Confirm and start task').scrollIntoViewIfNeeded();
			await page.screenshot({ path: info.outputPath('meeting-task.png') });
			await button('Confirm and start task').evaluate(node => { (node as HTMLElement).click(); (node as HTMLElement).click(); });
			await expect(button('Open task')).toBeVisible();
			const log = await operations();
			const id = log.find(s => s.startsWith('start/'))!.slice(6);
			expect(log.filter(s => s.startsWith('create/'))).toEqual(['create/' + id + '//chosen']);
			expect(log.filter(s => s.startsWith('send/'))).toEqual(['send/' + id + '/literal//review only this']);
			await button('Review result').click();
			if (continued) {
				await expect(page.getByText(/Only a single completed reply/)).toBeVisible();
				await expect(page.getByLabel('Text to share')).toHaveCount(0);
			} else {
				await expect(page.getByLabel('Text to share')).toHaveValue('The checklist is ready.');
				await expect(page.getByText(/private reasoning|private tool output|unrelated commentary/)).toHaveCount(0);
			}
			expect((await operations()).some(s => s.startsWith('notes/'))).toBe(false);
		});
	}

	test('Meeting sources jump across pages and a failed regeneration keeps the previous minutes', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 980, height: 630 });
		await page.goto('/collaboration.html?meeting');
		await expect(page.locator('.meeting-line')).toHaveCount(45);
		await expect(page.locator('.meeting-gap')).toContainText('0:03 – 0:04');
		await page.getByRole('button', { name: 'Alice · 1:28' }).click();
		const source = page.locator('[data-sequence="51"]');
		await expect(source).toBeFocused();
		await expect(source).toBeInViewport();
		await page.screenshot({ path: info.outputPath('meeting.png') });
		await page.getByRole('button', { name: 'Regenerate minutes' }).click();
		await page.getByLabel('From', { exact: true }).selectOption('8');
		await page.getByRole('button', { name: 'Generate and save' }).click();
		await expect(page.getByRole('alert')).toContainText('retry a shorter range');
		await expect(page.getByText('Release on Tuesday.')).toBeVisible();
		await expect(source).toBeInViewport();
		await page.getByRole('button', { name: 'Retry' }).click();
		await expect(page.getByText('Ship Tuesday.', { exact: true })).toBeVisible();
		await expect(page.getByText(/selected part/)).toBeVisible();
		expect(await page.evaluate(() => window.ashCollaboration.operations())).toEqual(['8/51/1', '8/51/1']);
		await page.evaluate(() => window.ashCollaboration.setRole('viewer'));
		await expect(page.getByRole('button', { name: 'Regenerate minutes' })).toBeVisible();
		await expect(source).toBeInViewport();
	});

	test('A room owner who transferred hosting can read shared minutes without regenerating them', async () => {
		const { page } = browserTests;
		await page.goto('/collaboration.html?meeting&formerHost');
		await expect(page.getByText('Release on Tuesday.')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Regenerate minutes' })).toHaveCount(0);
	});

	test('Meeting keeps the current speaker in view when a late segment sorts above it', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 980, height: 630 });
		await page.goto('/collaboration.html?meeting&live');
		const line = page.locator('[data-sequence="28"]');
		await line.evaluate(node => node.scrollIntoView({ block: 'center' }));
		const top = await line.evaluate(node => node.getBoundingClientRect().top);
		await expect(page.getByText('Late recognition')).toHaveCount(1, { timeout: 8000 });
		expect(await line.evaluate(node => node.getBoundingClientRect().top)).toBeCloseTo(top, 0);
		await expect(page.getByRole('button', { name: 'Generate minutes' })).toHaveCount(0);
	});

	test('Meeting access loss aborts generation and removes text from the open editor', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 360, height: 680 });
		await page.goto('/collaboration.html?meeting&slow&theme=dark');
		await page.getByRole('button', { name: 'Regenerate minutes' }).click();
		await expect(page.getByText(/configured model/)).toBeVisible();
		expect(await page.locator('.ash-meeting-editor').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
		await page.screenshot({ path: info.outputPath('meeting-narrow.png') });
		await page.getByRole('button', { name: 'Generate and save' }).click();
		await expect(page.getByRole('status')).toContainText('Generating minutes');
		await page.evaluate(() => window.ashCollaboration.revoke());
		await expect(page.getByRole('status')).toContainText('Meeting unavailable');
		await expect(page.locator('.meeting-line, .meeting-note, h1')).toHaveCount(0);
		expect(await page.evaluate(() => window.ashCollaboration.operations())).toContain('cancelled');
	});
	test('Agent Window channel search filters in a standalone field and clears on Escape', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 360, height: 700 });
		await page.goto('/collaboration.html?sessions');
		const search = page.getByRole('searchbox', { name: 'Search channels' });
		await expect(search.locator('..')).toHaveClass(/ash-input-box-search/);
		await expect(channel(page, 'general')).toBeVisible();
		await page.locator('#app').screenshot({ path: browserTests.info.outputPath('channels-search.png') });
		await search.fill('desktop');
		await expect(channel(page, 'general')).toHaveCount(0);
		await search.press('Escape');
		await expect(channel(page, 'general')).toBeVisible();
	});

	function channel(page: Page, id: string) { return page.getByRole('treeitem').filter({ has: page.locator(`[data-channel-id="${id}"]`) }); }

	test('Agent Window keeps the account when a prompt is cancelled or the sign-in key is copied', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 360, height: 700 });
		await page.goto('/collaboration.html?sessions&theme=dark');
		const disconnect = async () => {
			await page.getByRole('searchbox').focus();
			await page.locator('#title-actions').getByRole('button', { name: 'More Actions' }).click();
			await page.getByRole('menuitem', { name: 'Disconnect This Account' }).click();
		};
		const prompt = page.getByRole('dialog', { name: 'Change Collab Account' });
		await disconnect();
		await expect(prompt.getByRole('button', { name: 'Cancel' })).toBeFocused();
		await expect(prompt.getByRole('button', { name: 'Continue and Forget Saved Account' })).toBeInViewport();
		await page.screenshot({ path: info.outputPath('change-collab-account.png') });
		await page.keyboard.press('Escape');
		await expect(channel(page, 'general')).toBeVisible();
		await disconnect();
		await prompt.getByRole('button', { name: 'Copy My Sign-in Key' }).click();
		expect(JSON.parse(await page.evaluate(() => window.ashCollaboration.clipboard())).credential).toHaveLength(64);
		await expect(channel(page, 'general')).toBeVisible();
		await disconnect();
		await prompt.getByRole('button', { name: 'Continue and Forget Saved Account' }).click();
		await page.getByRole('button', { name: 'Connect Channels', exact: true }).click();
		const connect = page.getByRole('dialog', { name: 'Connect Channels' });
		await connect.getByRole('button', { name: 'Join with Invitation' }).click();
		await expect(page.getByRole('textbox', { name: 'Join with Invitation' })).toBeFocused();
	});

	test('Agent Window rechecks channel permissions after removal confirmation', async () => {
		const { page } = browserTests;
		await page.goto('/collaboration.html?sessions');
		await channel(page, 'rooms').click();
		await page.keyboard.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Remove Channel and Subchannels' }).click();
		const dialog = page.getByRole('dialog').filter({ hasText: 'Remove rooms and all subchannels?' });
		await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
		await page.evaluate(() => window.ashCollaboration.setRole('viewer'));
		await dialog.getByRole('button', { name: 'Remove Channel' }).click();
		await expect(dialog).toHaveCount(0);
		await expect(channel(page, 'rooms')).toBeVisible();
		await expect(channel(page, 'engineering')).toBeVisible();
	});

	for (const locale of ['en', 'zh-CN']) {
		for (const theme of ['light', 'dark', 'hcDark', 'hcLight']) {
			test(`Collab panel ${locale} ${theme}: channels, call controls and narrow layout`, async function () {
				const { page } = browserTests;

				const errors: string[] = [];
				page.on('pageerror', error => errors.push(error.message));
				await page.setViewportSize({ width: 360, height: 820 });
				await page.goto(`/collaboration.html?locale=${locale}&theme=${theme}`);
				await expect(channel(page, 'desktop')).toBeVisible();
				expect(await page.evaluate(() => window.ashCollaboration.operations())).toEqual([]);
				const search = page.getByRole('searchbox');
				await search.fill('desktop');
				await expect(channel(page, 'projects')).toBeVisible();
				await expect(channel(page, 'ash')).toBeVisible();
				await expect(channel(page, 'general')).toHaveCount(0);
				await search.press('Escape');
				await expect(channel(page, 'general')).toBeVisible();
				await page.getByRole('button', { name: locale === 'en' ? 'Create call' : '创建通话', exact: true }).click();
				await expect(page.getByRole('list', { name: locale === 'en' ? 'People in this call' : '通话参与者' })).toContainText(locale === 'en' ? 'Participant 2' : '参与者 2');
				expect(await page.evaluate(() => window.ashCollaboration.operations())).toEqual(['local']);
				await page.getByRole('button', { name: locale === 'en' ? 'Leave call' : '离开通话', exact: true }).click();
				await search.focus();
				await page.locator('#app').screenshot({ path: browserTests.info.outputPath('collaboration.png') });
				await page.setViewportSize({ width: 260, height: 650 });
				await expect(search).toBeVisible();
				expect(await page.locator('#app').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
				await search.focus();
				const outline = await search.evaluate(element => getComputedStyle(element).outlineStyle);
				expect(outline).toBe('solid');
				expect(await page.evaluate(() => window.ashCollaboration.accessible('view'))).toContain('# projects / ash / desktop');
				expect(await page.evaluate(() => window.ashCollaboration.accessible('help'))).toContain('F2');
				await page.evaluate(() => window.ashCollaboration.verbosity(false));
				await expect(page.getByRole('tree')).not.toHaveAttribute('aria-label', /Alt\+F1/);
				expect(errors).toEqual([]);
				expect(await page.evaluate(() => window.ashCollaboration.notifications())).toEqual([]);
			});
		}
	}

	test('Channel tree preserves collapse through search and supports keyboard create, rename and removal', async function () {
		const { page } = browserTests;

		await page.setViewportSize({ width: 600, height: 900 });
		await page.goto('/collaboration.html');
		const general = await channel(page, 'general').locator('.collaboration-channel').elementHandle();
		await channel(page, 'rooms').click();
		await page.keyboard.press('ArrowLeft');
		await expect(channel(page, 'rooms')).toHaveAttribute('aria-expanded', 'false');
		expect(await channel(page, 'general').locator('.collaboration-channel').evaluate((element, previous) => element === previous, general)).toBe(true);
		await channel(page, 'general').locator('.collaboration-channel').hover();
		await expect(page.getByRole('tooltip')).toHaveText('general');
		await page.keyboard.press('Escape');
		const search = page.getByRole('searchbox');
		await search.fill('design');
		await expect(channel(page, 'design')).toBeVisible();
		await search.press('Escape');
		await expect(channel(page, 'rooms')).toHaveAttribute('aria-expanded', 'false');
		await channel(page, 'rooms').click();
		await page.keyboard.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'New Subchannel', exact: true }).click();
		const input = page.getByRole('textbox', { name: /^(New Subchannel|Rename Channel|New Channel)$/ });
		await input.fill('design');
		await input.press('Enter');
		await expect(input).toBeVisible();
		await expect(page.getByText('A channel with this name already exists here.')).toBeVisible();
		await input.fill('meeting'); await input.press('Enter');
		const meeting = page.getByRole('treeitem').filter({ hasText: 'meeting' });
		await expect(meeting).toHaveAttribute('aria-level', '2');
		await expect(channel(page, 'rooms')).toHaveAttribute('aria-expanded', 'true');
		await expect(page.locator('.collaboration-selection-label')).toHaveText('# rooms / meeting');
		await expect(page.getByRole('tree')).toBeFocused();
		await expect(page.getByRole('tree')).toHaveAttribute('aria-activedescendant', (await meeting.getAttribute('id'))!);
		await page.keyboard.press('F2');
		await input.fill('planning'); await input.press('Enter');
		await expect(page.getByRole('treeitem').filter({ hasText: 'planning' })).toBeVisible();
		await expect(page.locator('.collaboration-selection-label')).toHaveText('# rooms / planning');
		await page.keyboard.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Remove Channel and Subchannels', exact: true }).click();
		await page.getByRole('dialog').filter({ hasText: 'Remove planning and all subchannels?' }).getByRole('button', { name: 'Remove Channel', exact: true }).click();
		await expect(page.getByRole('treeitem').filter({ hasText: 'planning' })).toHaveCount(0);
		await page.keyboard.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Remove Channel and Subchannels', exact: true }).click();
		await page.getByRole('dialog').filter({ hasText: 'Remove rooms and all subchannels?' }).getByRole('button', { name: 'Remove Channel', exact: true }).click();
		await expect(channel(page, 'rooms')).toHaveCount(0);
		await expect(channel(page, 'design')).toHaveCount(0);
		await expect(channel(page, 'engineering')).toHaveCount(0);
		await page.getByRole('button', { name: 'New Channel', exact: true }).click();
		await input.fill('A very long channel name that must truncate inside a narrow collaboration sidebar'); await input.press('Enter');
		await expect(page.getByText('Use 1–80 characters without slashes or control characters.')).toBeVisible();
		await input.fill('A very long channel name that truncates inside a narrow collaboration sidebar'); await input.press('Enter');
		await page.setViewportSize({ width: 260, height: 650 });
		const label = page.locator('.collaboration-channel-name').filter({ hasText: 'A very long' });
		await expect(label).toBeVisible();
		await expect.poll(() => label.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
		await search.fill('missing channel');
		await expect(page.getByText('No matching channels. Try another search.')).toBeVisible();
		await search.press('Escape');
		expect(await page.evaluate(() => window.ashCollaboration.notifications())).toEqual([]);
		await page.reload();
		await expect(page.locator('.collaboration-channel-name').filter({ hasText: 'A very long' })).toBeVisible();
		expect(await page.evaluate(() => window.ashCollaboration.operations())).toEqual([]);
	});

	test('Channels remain available when this host has no calls capability', async function () {
		const { page } = browserTests;

		await page.goto('/collaboration.html?noCalls=1');
		await expect(channel(page, 'general')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Create call', exact: true })).toHaveCount(0);
	});


	test('Members support invitations, role changes, revocation and read-only channel controls', async function () {
		const { page } = browserTests;

		await page.goto('/collaboration.html');
		await page.getByRole('searchbox').focus();
		const members = page.getByRole('button', { name: 'Members and Permissions', exact: true });
		await members.click();
		await page.getByRole('option', { name: /Invite Member/ }).click();
		const input = page.getByRole('textbox', { name: 'Member Display Name' });
		await input.fill('Bob'); await input.press('Enter');
		await page.getByRole('option', { name: 'Editor', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Copy Invitation', exact: true }).click();
		expect(JSON.parse(await page.evaluate(() => window.ashCollaboration.clipboard())).credential).toHaveLength(64);
		await members.click(); await page.getByRole('option', { name: /Bob/ }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Change Role', exact: true }).click();
		await page.getByRole('option', { name: 'Viewer', exact: true }).click();
		await members.click(); await expect(page.getByRole('option', { name: /Bob/ })).toContainText('Viewer');
		await page.getByRole('option', { name: /Bob/ }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Remove Member', exact: true }).click();
		await page.getByRole('dialog').filter({ hasText: 'Revoke access for Bob?' }).getByRole('button', { name: 'Remove Member', exact: true }).click();
		await members.click(); await expect(page.getByRole('option', { name: /Bob/ })).toHaveCount(0); await page.keyboard.press('Escape');
		await page.evaluate(() => window.ashCollaboration.setRole('viewer'));
		await expect(page.getByRole('button', { name: 'New Channel', exact: true })).toBeDisabled();
		await channel(page, 'general').click(); await page.keyboard.press('F2');
		await expect(page.getByRole('textbox', { name: 'Rename Channel' })).toHaveCount(0);
		await members.click(); await expect(page.getByRole('option', { name: /Invite Member/ })).toHaveCount(0); await page.keyboard.press('Escape');
		await page.evaluate(() => window.ashCollaboration.revoke());
		await expect(page.getByText('Access denied. Your invitation may have been revoked.')).toBeVisible();
		await expect(page.getByRole('treeitem')).toHaveCount(0);
	});

	test('A host without channels capability offers no fake shared channels', async function () {
		const { page } = browserTests;

		await page.goto('/collaboration.html?noChannels=1');
		await expect(page.getByRole('button', { name: 'Connect Channels', exact: true })).toBeDisabled();
		await expect(page.getByText('Channels require a connected Ash backend.')).toBeVisible();
	});


	test('Enter opens the channel in the built-in notes editor', async function () {
		const { page } = browserTests;
		await page.goto('/collaboration.html');
		await channel(page, 'general').click();
		await page.keyboard.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashCollaboration.operations())).toEqual(['ash.collaboration.notes', 'ash-channel-notes']);
	});

	test('channels and calls share one pane and keep their keyboard help', async function () {
		const { page } = browserTests;

		await page.goto('/collaboration.html');
		const pane = page.locator('#panes .ash-view-pane');
		await expect(pane).toHaveCount(1);
		await expect(pane.locator('.ash-pane-view-header')).toBeHidden();
		const calls = pane.getByRole('region', { name: 'Calls', exact: true });
		await expect(calls).toBeVisible();
		expect(await page.evaluate(() => window.ashCollaboration.openCalls())).toBe(true);
		await expect(calls.getByLabel('Call', { exact: true })).toBeFocused();
		expect(await page.evaluate(() => window.ashCollaboration.accessible('help'))).toContain('Your microphone starts off.');
		await channel(page, 'general').click();
		expect(await page.evaluate(() => window.ashCollaboration.accessible('help'))).toContain('New Channel');
		await expect(page.getByRole('button', { name: 'Open channel notes', exact: true })).toBeEnabled();
		await page.keyboard.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Join or start channel call', exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.ashCollaboration.operations())).toEqual(['invitation']);
		expect(await page.evaluate(() => window.ashCollaboration.openCalls())).toBe(true);
		await expect(calls.getByRole('button', { name: 'Leave call', exact: true })).toBeFocused();
		await page.getByRole('button', { name: 'Join or start channel call', exact: true }).click();
		await expect(page.locator('.collaboration-connection')).toContainText('Leave the current call');
		await expect.poll(() => page.evaluate(() => window.ashCollaboration.operations())).toEqual(['invitation']);
	});
});
