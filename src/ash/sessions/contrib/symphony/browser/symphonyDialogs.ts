import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { equals } from '../../../../base/common/arrays.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IGitHubService } from '../../../../platform/github/common/githubService.js';
import type { SymphonyAutomation, SymphonyConversation, SymphonyIssueEditor, SymphonyIssueTarget, SymphonyProjectDetails, SymphonyProjectRecord, SymphonySubmitMode, SymphonyTaskTarget, SymphonyWorkflow } from '../../../../platform/symphony/common/symphonyService.js';
import { defaultButtonStyles, defaultCheckboxStyles, defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { createWorkbenchFormDialog, FormDialogButton } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { ITeamsManagementService } from '../../../../workbench/services/teams/common/teamsManagement.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { createProjectFormDialog } from '../../projects/browser/projectFormDialog.js';
import { maxProjectNameLength } from '../../projects/browser/projectName.js';
import { displayPropertyLabels, symphonyIcon } from './symphonyDisplay.js';
import { SymphonyProjectAssignment } from './symphonyProjectAssignment.js';
import { SessionsSearchBox } from '../../../browser/ui/sessionsSearchBox.js';
import { issueTextChanges } from './symphonyIssueActions.js';
import { labelFetchError, SymphonyLabelPicker } from './symphonyLabelPicker.js';
import { githubRepositories, githubRepository, ISymphonyService, projectIssues, type SymphonyRepositorySource, syncIntervals } from './symphonyService.js';

interface FormEffects {
	browse(action: () => Promise<void>): Promise<void>;
	changed(): void;
}

export class SymphonyDialogs extends Disposable {
	private readonly active = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		@ISymphonyService private readonly symphony: ISymphonyService,
		@IFileDialogService private readonly files: IFileDialogService,
		@IGitHubService private readonly github: IGitHubService,
		@ITeamsManagementService private readonly teams: ITeamsManagementService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IHostService private readonly hostService: IHostService,
	) { super(); }

	public newProject(host: HTMLElement): Promise<boolean> {
		return this.projectForm(host, localize('symphony.newProject', 'New project'));
	}

	public editProject(host: HTMLElement, project: SymphonyProjectRecord, firstField: 'name' | 'team' = 'name'): Promise<boolean> {
		return this.projectForm(host, localize('symphony.editProjectTitle', 'Edit project'), project, firstField);
	}

	private projectForm(host: HTMLElement, title: string, initial?: SymphonyProjectRecord, firstField: 'name' | 'team' = 'name'): Promise<boolean> {
		const id = initial?.id ?? generateUuid();
		return this.show(host, title, (form, resources, effects) => {
			const document = form.ownerDocument;
			form.classList.add('ash-symphony-project-form');
			resources.add(this.contextKeys.createScoped(form)).createKey('sessionsSymphonyFocused', true);
			const nameLabel = h(document, 'label', {}, localize('symphony.projectName', 'Project name'));
			const name = h(document, 'input', {
				properties: {
					type: 'text', maxLength: maxProjectNameLength, value: initial?.name ?? '',
					placeholder: localize('projects.namePlaceholder', 'Name your project'),
				},
			});
			name.id = generateUuid();
			nameLabel.htmlFor = name.id;
			const leadingIcon = h(document, 'span');
			appendIcon(symphonyIcon, leadingIcon);
			const nameField = h(document, 'div', { className: 'ash-project-name ash-sessions-text-field' }, leadingIcon, name);
			form.append(h(document, 'div', { className: 'ash-symphony-field ash-projects-form' }, nameLabel, nameField));
			const assignmentField = h(document, 'div', { className: 'ash-symphony-assignment' });
			const assignment = !initial ? resources.add(this.instantiation.createInstance(SymphonyProjectAssignment, assignmentField)) : undefined;
			if (assignment) form.append(assignmentField);
			const description = resources.add(new InputBox<true>(this.field(form, localize('symphony.projectDescription', 'Project description')), {
				inputBoxStyles: defaultInputBoxStyles, flexibleHeight: true, presentation: 'form',
			}));
			description.inputElement.classList.add('ash-symphony-project-description-input');
			description.value = initial?.description ?? '';

			const team = initial && this.editTeam(form, resources, initial, firstField, effects.changed);
			const initialRepositoryUrls = initial?.repositoryUrls ?? [];
			const repositories = this.repositoryFields(form, resources, initialRepositoryUrls, effects.changed);

			const { group: folderField, header: folderHeader } = this.projectFormGroup(form, localize('symphony.workingDirectories', 'Local working directories (required)'));
			const removeButtons = resources.add(new DisposableMap<string, Button>());
			const folders = new Map((initial?.sourceFolders ?? []).map(folder => [extUriBiasedIgnorePathCase.getComparisonKey(folder), folder]));
			const folderList = h(document, 'ul', { className: 'ash-symphony-project-folders' });
			folderField.append(folderList);
			const chooseFolders = localize('symphony.chooseFolders', 'Choose folders');
			const addFolders = localize('symphony.addFolders', 'Add folders');
			const browse = resources.add(new Button(folderHeader, {
				...defaultButtonStyles, label: addFolders, title: addFolders, icon: Lxicon.add, iconOnly: true, presentation: 'secondary',
				onClick: async () => {
					// Browser Quick Input mounts in the dialog containing the focused control.
					browse.focus();
					await effects.browse(async () => {
						const selected = await this.files.showOpenDialog({
							title: chooseFolders, canSelectFiles: false, canSelectFolders: true, canSelectMany: true, availableFileSystems: ['file'],
						});
						if (!form.isConnected || !selected) return;
						for (const folder of selected) folders.set(extUriBiasedIgnorePathCase.getComparisonKey(folder), folder);
						renderFolders();
					});
					if (form.isConnected) browse.focus();
				},
			}));
			function renderFolders(): void {
				removeButtons.clearAndDisposeAll();
				folderList.replaceChildren();
				folderList.hidden = folders.size === 0;
				for (const [key, folder] of folders) {
					const row = h(document, 'li', { className: 'ash-dialog-resource' }, h(document, 'span', folder.fsPath));
					const label = localize('symphony.removeFolder', 'Remove {0}', folder.fsPath);
					removeButtons.set(key, new Button(row, {
						...defaultButtonStyles, label, title: label, icon: Lxicon.close, iconOnly: true, presentation: 'secondary',
						onClick: () => {
							folders.delete(key);
							renderFolders();
							effects.changed();
							browse.focus();
						},
					}));
					folderList.append(row);
				}
			}
			renderFolders();
			const pinByDefault = !this.symphony.state.get().projects.length;
			const pin = !initial ? resources.add(new Checkbox(form, {
				...defaultCheckboxStyles, label: localize('symphony.pinToSidebar', 'Pin to sidebar'), checked: pinByDefault,
			})) : undefined;
			const details = (): SymphonyProjectDetails => ({
				name: name.value.trim(), description: description.value.trim(), sourceFolders: [...folders.values()],
				repositoryUrls: repositories.urls(), issueTeamId: team?.value || assignment?.teamId,
			});
			const changedDetails = () => name.value !== (initial?.name ?? '') || description.value !== (initial?.description ?? '')
				|| !!assignment?.dirty || (!!pin && pin.checked !== pinByDefault)
				|| (team?.value || undefined) !== initial?.issueTeamId || !equals(repositories.urls(), initialRepositoryUrls)
				|| !equals([...folders.values()], initial?.sourceFolders ?? [], (left, right) => extUriBiasedIgnorePathCase.isEqual(left, right));

			return {
				valid: () => !!name.value.trim() && folders.size > 0 && changedDetails(), dirty: changedDetails,
				primary: {
					label: initial ? localize('symphony.saveProject', 'Save changes') : title,
					run: async () => {
						if (initial) return this.symphony.editProject(initial, details());
						const project = await this.symphony.createProject(id, details());
						if (!project) return false;
						if (pin?.checked) this.symphony.setProjectPinned('project:' + project.id, true);
						await assignment?.addBots(project.id);
						return true;
					},
				},
				onBusyChange: (busy, browsing) => {
					name.disabled = assignmentField.inert = busy;
					description.enabled = !busy;
					if (team) team.enabled = !busy;
					if (pin) pin.enabled = !busy;
					repositories.setEnabled(!busy);
					browse.enabled = !busy || browsing;
					for (const [, button] of removeButtons) button.enabled = !busy;
				},
			};
		}, createProjectFormDialog);
	}

	private editTeam(form: HTMLFormElement, resources: DisposableStore, initial: SymphonyProjectRecord, firstField: 'name' | 'team', changed: () => void) {
		const document = form.ownerDocument;
		const teamLabel = localize('symphony.issueTeam', 'Issue team');
		const teamField = h(document, 'div', { className: 'ash-symphony-field' }, h(document, 'span', {}, teamLabel));
		if (firstField === 'team') form.prepend(teamField);
		else form.append(teamField);
		const initialTeam = initial.issueTeamId ?? '';
		const options = () => {
			const teams = this.teams.teams.get().filter(team => team.status === 'active' && team.teamId !== initial.defaultTeamId)
				.map(team => ({ value: team.teamId, label: team.name }));
			if (initialTeam && !teams.some(team => team.value === initialTeam)) {
				teams.push({ value: initialTeam, label: localize('symphony.teamUnavailable', 'Unavailable team') });
			}
			const label = initial.defaultTeamId ? localize('symphony.projectBots', 'Project Bots') : localize('symphony.followSettings', 'Use Symphony settings');
			return [{ value: '', label }, ...teams];
		};
		const team = resources.add(new SelectBox(teamField, {
			ariaLabel: teamLabel, presentation: 'field', options: options(),
		}, defaultSelectBoxStyles));
		team.value = initialTeam;
		resources.add(team.onDidSelect(changed));
		void this.teams.refresh().then(() => {
			if (!resources.isDisposed) team.setOptions(options());
		}, () => {
			if (!resources.isDisposed) teamField.append(h(document, 'span', { attributes: { role: 'status' } }, localize('symphony.teamsUnavailable', 'Could not refresh teams.')));
		});
		return team;
	}

	private projectFormGroup(form: HTMLFormElement, title: string) {
		const document = form.ownerDocument;
		const label = h(document, 'span', { attributes: { id: generateUuid() } }, title);
		const heading = h(document, 'div', { className: 'ash-symphony-field-heading' }, label);
		const header = h(document, 'div', { className: 'ash-symphony-field-header' }, heading);
		const group = h(document, 'div', { className: 'ash-symphony-field', attributes: { role: 'group', 'aria-labelledby': label.id } }, header);
		form.append(group);
		return { group, header, heading };
	}

	private repositoryFields(form: HTMLFormElement, resources: DisposableStore, initialUrls: readonly string[], changed: () => void) {
		const document = form.ownerDocument;
		const { group, header, heading } = this.projectFormGroup(form, localize('symphony.repositoryUrls', 'Repository URLs'));
		const fields = h(document, 'div', { className: 'ash-symphony-field' });
		const hintText = localize('symphony.repositoryUrlsHint', 'Ash saves these addresses without cloning the repositories.');
		const hint = h(document, 'span', { attributes: { id: generateUuid() }, properties: { hidden: true } }, hintText);
		group.append(fields, hint);
		const help = resources.add(new Button(heading, {
			...defaultButtonStyles, label: localize('symphony.repositoryUrlsHelp', 'About repository URLs'),
			icon: Lxicon.question, iconOnly: true, presentation: 'secondary', onClick: () => helpHover.show(),
		}));
		help.element.setAttribute('aria-description', hintText);
		const helpHover = resources.add(getHoverDelegate().setupHover({
			target: help.element, content: hintText, anchorAlignment: AnchorAlignment.Left,
		}));

		const rows: { input: InputBox; remove: Button; }[] = [];
		const addLabel = localize('symphony.addRepositoryUrl', 'Add repository URL');
		const add = resources.add(new Button(header, {
			...defaultButtonStyles, label: addLabel, title: addLabel, icon: Lxicon.add, iconOnly: true, presentation: 'secondary',
			onClick: () => {
				const input = appendRow('');
				updateRows();
				input.focus();
			},
		}));
		function updateRows(): void {
			rows.forEach(({ input, remove }, index) => {
				input.inputElement.setAttribute('aria-label', localize('symphony.repositoryUrlEntry', 'Repository URL {0}', index + 1));
				remove.label = localize('symphony.removeRepositoryUrl', 'Remove repository URL {0}', index + 1);
				remove.setTitle(remove.label);
				remove.hidden = rows.length === 1;
			});
		}
		function appendRow(value: string): InputBox {
			const store = resources.add(new DisposableStore());
			const row = h(document, 'div', { className: 'ash-symphony-repository-row' });
			fields.append(row);
			store.add(toDisposable(() => row.remove()));
			const input = store.add(new InputBox(row, {
				inputBoxStyles: defaultInputBoxStyles, placeholder: 'https://github.com/owner/repo', presentation: 'form',
			}));
			input.value = value;
			input.inputElement.spellcheck = false;
			input.inputElement.inputMode = 'url';
			input.inputElement.setAttribute('aria-describedby', hint.id);
			const remove = store.add(new Button(row, {
				...defaultButtonStyles, label: '', icon: Lxicon.close, iconOnly: true, presentation: 'secondary',
				onClick: () => {
					const index = rows.findIndex(entry => entry.input === input);
					rows.splice(index, 1);
					resources.delete(store);
					store.dispose();
					updateRows();
					changed();
					(rows[index] ?? rows.at(-1))?.input.focus();
				},
			}));
			rows.push({ input, remove });
			return input;
		}
		for (const url of initialUrls.length ? initialUrls : ['']) appendRow(url);
		updateRows();
		return {
			urls: () => [...new Set(rows.map(({ input }) => input.value.trim()).filter(Boolean))],
			setEnabled: (enabled: boolean) => {
				add.enabled = enabled;
				for (const { input, remove } of rows) input.enabled = remove.enabled = enabled;
			},
		};
	}

	private executionFolder(form: HTMLElement, resources: DisposableStore, effects: FormEffects, project: SymphonyProjectRecord, fallback: string) {
		const folders = project.sourceFolders;
		const label = localize('symphony.executionFolder', 'Execution folder');
		const document = form.ownerDocument;
		if (folders.length === 1) {
			return { value: () => folders[0].fsPath };
		}
		if (folders.length > 1) {
			const field = h(document, 'div', { className: 'ash-symphony-field' }, h(document, 'span', {}, label));
			form.append(field);
			const options = folders.map(folder => ({ value: folder.fsPath, label: folder.fsPath }));
			const select = resources.add(new SelectBox(field, { ariaLabel: label, presentation: 'field', options }, defaultSelectBoxStyles));
			resources.add(select.onDidSelect(() => effects.changed()));
			return { value: () => select.value ?? options[0].value, setBusy: (busy: boolean) => { select.enabled = !busy; } };
		}
		const directory = resources.add(new InputBox(this.field(form, label), { inputBoxStyles: defaultInputBoxStyles, presentation: 'field' }));
		directory.value = fallback;
		form.append(h(document, 'p', { className: 'ash-symphony-muted' },
			localize('symphony.projectFolderHint', 'The execution folder will be a source folder of {0}.', project.name)));
		const chooseFolder = localize('symphony.chooseFolder', 'Choose folder');
		const browse = resources.add(new Button(form, {
			...defaultButtonStyles, label: chooseFolder, presentation: 'secondary',
			onClick: () => effects.browse(async () => {
				const selected = await this.files.showOpenDialog({ title: chooseFolder, canSelectFiles: false, canSelectFolders: true, canSelectMany: false, availableFileSystems: ['file'] });
				if (form.isConnected && selected?.[0]) directory.value = selected[0].fsPath;
			}),
		}));
		return { value: () => directory.value.trim(), setBusy: (busy: boolean) => { browse.enabled = directory.enabled = !busy; } };
	}

	public pullIssues(host: HTMLElement, project: SymphonyProjectRecord, repository: string | undefined, fallback: string, workflow?: SymphonyWorkflow): Promise<boolean> {
		const title = localize('symphony.pullIssues', 'Pull issues');
		return this.show(host, title, (form, resources, effects) => {
			const input = repository ? undefined : resources.add(new InputBox(this.field(form, localize('symphony.githubRepository', 'GitHub repository')), {
				inputBoxStyles: defaultInputBoxStyles, placeholder: 'https://github.com/owner/repo', presentation: 'field',
			}));
			if (repository) form.append(h(form.ownerDocument, 'p', {}, repository));
			else form.append(h(form.ownerDocument, 'p', { className: 'ash-symphony-muted' },
				localize('symphony.pullRepositoryHint', 'Enter a GitHub URL or owner/repository. The project saves the repository for future pulls.')));
			const source = () => {
				if (repository) return repository;
				const value = input!.value.trim();
				return githubRepository(value) ?? githubRepository('https://github.com/' + value);
			};
			const settings = this.symphony.state.get().issueSettings;
			const labels = resources.add(new SymphonyLabelPicker(form, this.github, settings?.autoFetchLabels ?? false, workflow?.requiredLabels, effects.changed));
			labels.setRepository(source());
			if (input) resources.add(input.onDidChange(() => labels.setRepository(source())));
			if (workflow ? workflow.enabled && workflow.autoDispatch : settings?.autoDispatch) {
				form.append(h(form.ownerDocument, 'p', { className: 'ash-symphony-muted' }, localize('symphony.autoHint', 'Matching issues are automatically assigned to agents, including issues already in To do.')));
			}
			const folder = workflow ? undefined : this.executionFolder(form, resources, effects, project, fallback);
			const initial = folder?.value();
			return {
				valid: () => !!source() && (!!workflow || !!folder?.value()) && labels.valid,
				dirty: () => !!input?.value || folder?.value() !== initial || labels.dirty,
				primary: {
					label: title, run: () => this.symphony.pull(project, workflow
						? { workflowId: workflow.id, requiredLabels: labels.value }
						: { repository: source()!, directory: folder!.value(), requiredLabels: labels.value })
				},
				onBusyChange: busy => {
					if (input) input.enabled = !busy;
					labels.setBusy(busy);
					folder?.setBusy?.(busy);
				},
			};
		});
	}

	public sourceSettings(host: HTMLElement, source: SymphonyRepositorySource): Promise<boolean> {
		const initial = source.automation;
		return this.show(host, localize('symphony.repositorySettings', 'Repository settings'), (form, resources, effects) => {
			const document = form.ownerDocument;
			form.append(h(document, 'p', {}, source.repository));
			form.append(h(document, 'p', { className: 'ash-symphony-muted' }, source.directory));
			const select = (label: string, options: { value: string; label: string; }[], value: string) => {
				const field = h(document, 'div', { className: 'ash-symphony-field' }, h(document, 'span', {}, label));
				form.append(field);
				const input = resources.add(new SelectBox(field, { ariaLabel: label, presentation: 'field', options, selectedValue: value }, defaultSelectBoxStyles));
				resources.add(input.onDidSelect(() => effects.changed()));
				return input;
			};
			const enabled = select(localize('symphony.dispatch', 'Dispatch'), [
				{ value: 'enabled', label: localize('symphony.dispatchEnabled', 'Dispatch active') },
				{ value: 'paused', label: localize('symphony.dispatchPaused', 'Dispatch paused') },
			], source.enabled ? 'enabled' : 'paused');
			const active = () => enabled.value === 'enabled';
			const save = localize('symphony.saveProject', 'Save changes');
			const scope = select(localize('symphony.schedule', 'Sync and dispatch'), [
				{ value: 'default', label: localize('symphony.followSettings', 'Use Symphony settings') },
				{ value: 'custom', label: localize('symphony.customSettings', 'Customize for this source') },
			], source.customAutomation ? 'custom' : 'default');
			const customStart = form.childElementCount;
			const interval = select(localize('symphony.syncIssues', 'Sync issues'), [
				{ value: '', label: localize('symphony.manualSync', 'On demand') },
				...syncIntervals(initial.intervalMinutes).map(minutes => ({
					value: String(minutes), label: localize('symphony.syncMinutes', 'Every {0} minutes', minutes),
				})),
			], initial.intervalMinutes?.toString() ?? '');
			const dispatch = select(localize('symphony.afterSync', 'After sync'), [
				{ value: 'manual', label: localize('symphony.keepTodo', 'Keep in To do') },
				{ value: 'auto', label: localize('symphony.autoDispatch', 'Assign issues automatically') },
			], initial.autoDispatch ? 'auto' : 'manual');
			const limit = resources.add(new InputBox(this.field(form, localize('symphony.concurrency', 'Concurrent tasks (1–32)')), { inputBoxStyles: defaultInputBoxStyles, presentation: 'field' }));
			limit.inputElement.inputMode = 'numeric';
			limit.value = String(initial.maxConcurrentAgents);
			const settings = (): SymphonyAutomation => ({
				intervalMinutes: Number(interval.value) || undefined, autoDispatch: dispatch.value === 'auto',
				maxConcurrentAgents: Number(limit.value),
			});
			const customFields = Array.from(form.children).slice(customStart);
			const custom = () => scope.value === 'custom';
			const setBusy = (busy: boolean) => {
				enabled.enabled = scope.enabled = !busy;
				for (const field of customFields) field.toggleAttribute('hidden', !custom());
				interval.enabled = dispatch.enabled = limit.enabled = !busy && custom();
			};
			setBusy(false);
			resources.add(scope.onDidSelect(() => setBusy(false)));
			const changed = () => {
				if (active() !== source.enabled || custom() !== source.customAutomation) return true;
				if (!custom()) return false;
				const value = settings();
				return value.intervalMinutes !== initial.intervalMinutes || value.autoDispatch !== initial.autoDispatch
					|| value.maxConcurrentAgents !== initial.maxConcurrentAgents;
			};
			return {
				valid: () => changed() && (!custom() || /^[0-9]+$/.test(limit.value) && Number(limit.value) >= 1 && Number(limit.value) <= 32),
				dirty: changed,
				primary: { label: save, run: () => this.symphony.enable(source.id, active(), { projectId: source.projectId, automation: custom() ? settings() : undefined }) },
				onBusyChange: setBusy,
			};
		});
	}

	public publishIssues(host: HTMLElement, project: SymphonyProjectRecord, issues: readonly SymphonyConversation[]): Promise<boolean> {
		const repositories = githubRepositories(project);
		if (!repositories.length || !issues.length) return Promise.resolve(false);
		const title = localize('symphony.publishToGitHub', 'Publish to GitHub');
		return this.show(host, title, (form, resources, effects) => {
			const document = form.ownerDocument;
			const name = localize('symphony.githubRepository', 'GitHub repository');
			const field = h(document, 'div', { className: 'ash-symphony-field' }, h(document, 'span', {}, name));
			form.append(field, h(document, 'p', { className: 'ash-symphony-muted' },
				localize('symphony.publishLocalNotice', 'Only titles and descriptions will be published. Conversations and execution history stay local.')));
			const destination = resources.add(new SelectBox(field, {
				ariaLabel: name, presentation: 'field', selectedValue: repositories.length === 1 ? repositories[0] : '',
				options: [
					...(repositories.length > 1 ? [{ value: '', label: localize('symphony.chooseRepository', 'Choose a repository') }] : []),
					...repositories.map(repo => ({ value: repo, label: repo })),
				],
			}, defaultSelectBoxStyles));
			resources.add(destination.onDidSelect(effects.changed));
			const multiple = issues.length > 1;
			const all = multiple ? resources.add(new Checkbox(form, {
				...defaultCheckboxStyles, label: localize('symphony.selectAllLocal', 'Select all local issues'),
			})) : undefined;
			const list = h(document, 'div', { className: 'ash-symphony-publish-list' });
			const summary = h(document, 'p', { className: 'ash-symphony-muted', attributes: { role: 'status' } });
			form.append(list, summary);
			const rows = new Map(issues.map(issue => {
				const row = h(document, 'div', { className: 'ash-symphony-field' });
				const label = issue.identifier + ' · ' + issue.title;
				const check = multiple ? resources.add(new Checkbox(row, { ...defaultCheckboxStyles, label })) : undefined;
				if (!check) row.append(h(document, 'span', {}, label));
				const message = h(document, 'p', { className: 'ash-symphony-error', attributes: { role: 'status' } });
				row.append(message);
				list.append(row);
				const entry = { check, message, published: false };
				return [issue.id, entry] as const;
			}));
			const selected = () => [...rows].filter(([, row]) => !row.published && (row.check?.checked ?? true)).map(([id]) => id);
			// Apply the selection before the form's bubbling input handler recalculates the count.
			if (all) resources.add(addDisposableListener(all.input, 'input', () => {
				for (const row of rows.values()) if (row.check && !row.published) row.check.checked = all.checked;
			}));
			return {
				valid: () => !!destination.value && selected().length > 0,
				dirty: () => false,
				onBusyChange: busy => {
					destination.enabled = !busy;
					for (const row of rows.values()) if (row.check) row.check.enabled = !busy && !row.published;
					if (all) {
						const count = selected().length;
						const remaining = [...rows.values()].filter(row => !row.published).length;
						all.enabled = !busy && remaining > 0;
						all.checked = remaining > 0 && count === remaining;
						all.input.indeterminate = count > 0 && count < remaining;
						if (!busy) {
							const failed = [...rows.values()].filter(row => !row.published && row.message.textContent).length;
							summary.textContent = failed
								? localize('symphony.publishPartial', '{0} published, {1} failed, {2} selected', rows.size - remaining, failed, count)
								: localize('symphony.publishSelection', '{0} selected', count);
						}
					} else summary.hidden = true;
				},
				primary: {
					label: title,
					run: async () => {
						const ids = selected();
						let completed = 0;
						const progress = () => { summary.textContent = localize('symphony.publishProgress', 'Processed {0} of {1}', completed, ids.length); };
						progress();
						return this.symphony.publish(project.id, destination.value!, ids, result => {
							const row = rows.get(result.id)!;
							if ('error' in result) {
								row.message.textContent = result.error;
							} else {
								row.published = true;
								if (row.check) row.check.checked = false;
								row.message.className = 'ash-symphony-muted';
								row.message.textContent = result.identifier;
							}
							completed++;
							progress();
						});
					},
				},
			};
		});
	}

	public editIssue(host: HTMLElement, identifier: string, target: SymphonyIssueTarget, editor: SymphonyIssueEditor): Promise<boolean> {
		return this.show(host, localize('symphony.editIssue', 'Edit {0}', identifier), (form, resources) => {
			const title = resources.add(new InputBox(this.field(form, localize('symphony.issueTitle', 'Issue title')), {
				inputBoxStyles: defaultInputBoxStyles, presentation: 'field',
			}));
			const body = resources.add(new InputBox<true>(this.field(form, localize('symphony.issueDescription', 'Issue description')), {
				inputBoxStyles: defaultInputBoxStyles, flexibleHeight: true, presentation: 'field',
			}));
			title.value = editor.title;
			body.value = editor.body;
			const changes = () => issueTextChanges(editor, title.value, body.value);
			const dirty = () => Object.keys(changes()).length > 0;
			return {
				valid: () => !!title.value.trim() && dirty(), dirty,
				primary: {
					label: localize('symphony.saveOnGitHub', 'Save to GitHub'),
					run: () => this.symphony.updateIssue(target, editor.revision, changes()),
				},
				onBusyChange: busy => { title.enabled = body.enabled = !busy; },
			};
		});
	}

	public editIssueList(host: HTMLElement, identifier: string, target: SymphonyIssueTarget, editor: SymphonyIssueEditor, field: 'labels' | 'assignees'): Promise<boolean> {
		const labels = field === 'labels';
		const title = labels ? localize('symphony.issueLabels', 'Labels for {0}', identifier) : localize('symphony.issueAssignees', 'Assignees for {0}', identifier);
		return this.show(host, title, (form, resources, effects) => {
			const document = form.ownerDocument;
			const initial = editor[field];
			const selected = new Set(initial);
			const limit = labels ? 100 : 10;
			const token = cancelOnDispose(resources);
			const group = h(document, 'div', { className: 'ash-symphony-field ash-symphony-label-picker' });
			const searchLabel = labels ? localize('symphony.searchLabels', 'Search labels') : localize('symphony.searchAssignees', 'Search assignees');
			const search = resources.add(new SessionsSearchBox(group, searchLabel, { variant: 'embedded' }));
			const summary = h(document, 'p', { className: 'ash-symphony-muted', attributes: { role: 'status' } }, localize('symphony.loadingOptions', 'Loading from GitHub…'));
			const list = h(document, 'div', { className: 'ash-symphony-label-list' });
			const rows = resources.add(new DisposableStore());
			group.append(summary, list);
			form.append(group);
			let catalog: readonly string[] | undefined;
			const render = () => {
				if (!catalog) return;
				rows.clear();
				list.replaceChildren();
				const query = search.value.trim().toLocaleLowerCase();
				const matches = catalog.filter(name => name.toLocaleLowerCase().includes(query));
				// An exact name must stay reachable even when over 100 options contain it.
				const exact = matches.findIndex(name => name.toLocaleLowerCase() === query);
				if (exact > 0) matches.unshift(...matches.splice(exact, 1));
				const boxes = new Map<string, Checkbox>();
				const update = () => {
					summary.textContent = localize('symphony.selectedNames', '{0} selected, up to {1}', selected.size, limit);
					for (const [name, box] of boxes) box.enabled = selected.has(name) || selected.size < limit;
					effects.changed();
				};
				for (const name of matches.slice(0, 100)) {
					boxes.set(name, rows.add(new Checkbox(list, {
						...defaultCheckboxStyles, label: name, checked: selected.has(name),
						onChange: checked => {
							if (checked) selected.add(name);
							else selected.delete(name);
							update();
						},
					})));
				}
				if (matches.length > 100) list.append(localize('symphony.refineSearch', 'Search to narrow the results.'));
				if (!matches.length) list.append(localize('symphony.noOptions', 'No matches.'));
				update();
			};
			resources.add(search.onDidChange(render));
			resources.add(addDisposableListener(search.inputElement, 'keydown', event => {
				if (event.key === 'Enter') event.preventDefault();
			}));
			const options = labels
				? this.github.listLabels(target.repository, token).then(items => items.map(item => item.name))
				: this.github.listAssignees(target.repository, token);
			void options.then(items => {
				if (resources.isDisposed) return;
				// Keep assigned values even when the catalog no longer offers them.
				catalog = [...new Set([...initial, ...items])];
				render();
			}, error => {
				if (!resources.isDisposed) summary.textContent = labels ? labelFetchError(error) : localize('symphony.optionsFailed', 'Could not load options. Check GitHub access and try again.');
			});
			const dirty = () => selected.size !== initial.length || initial.some(name => !selected.has(name));
			return {
				valid: () => !!catalog && selected.size <= limit && dirty(), dirty,
				primary: {
					label: localize('symphony.saveOnGitHub', 'Save to GitHub'),
					run: () => this.symphony.updateIssue(target, editor.revision, labels ? { labels: [...selected] } : { assignees: [...selected] }),
				},
				onBusyChange: busy => { group.inert = busy; },
			};
		});
	}

	private issueLabels(fields: HTMLElement, resources: DisposableStore, destination: SelectBox | undefined, changed: () => void): Set<string> {
		const document = fields.ownerDocument;
		const selected = new Set<string>();
		const caption = displayPropertyLabels.labels.value;
		const field = h(document, 'div', { className: 'ash-symphony-field ash-symphony-issue-labels' }, h(document, 'span', {}, caption));
		const panel = h(document, 'div', { className: 'ash-symphony-field ash-symphony-label-picker' });
		panel.id = generateUuid();
		panel.hidden = true;
		fields.append(field, panel);
		const empty = localize('symphony.chooseLabels', 'Select labels');
		const toggle = resources.add(new Button(field, {
			...defaultButtonStyles, label: empty, presentation: 'secondary', size: 'small', icon: Lxicon.chevronDown,
			onClick: () => {
				panel.hidden = !panel.hidden;
				toggle.element.setAttribute('aria-expanded', String(!panel.hidden));
				if (!panel.hidden) {
					if (!loaded) load();
					search.focus();
				}
			},
		}));
		toggle.element.setAttribute('aria-controls', panel.id);
		toggle.element.setAttribute('aria-expanded', 'false');
		const search = resources.add(new SessionsSearchBox(panel, localize('symphony.searchLabels', 'Search labels')));
		const list = h(document, 'div', { className: 'ash-symphony-label-list' });
		panel.append(list);
		let loaded = false;
		const rows = resources.add(new DisposableStore());
		const request = resources.add(new MutableDisposable<DisposableStore>());
		let catalog: string[] = [];
		const update = () => {
			toggle.label = selected.size ? [...selected].join(' · ') : empty;
			toggle.element.title = toggle.label;
		};
		const render = () => {
			rows.clear();
			list.replaceChildren();
			const query = search.value.trim();
			const names = catalog.filter(name => name.toLowerCase().includes(query.toLowerCase()));
			const exact = names.findIndex(name => name.toLowerCase() === query.toLowerCase());
			if (exact > 0) names.unshift(...names.splice(exact, 1));
			if ((!destination || destination.value === 'local') && query && exact < 0) names.unshift(query);
			const boxes = new Map<string, Checkbox>();
			const limit = 100;
			const updateLimit = () => {
				for (const [name, box] of boxes) box.enabled = selected.has(name) || selected.size < limit;
			};
			for (const name of names.slice(0, 100)) {
				boxes.set(name, rows.add(new Checkbox(list, {
					...defaultCheckboxStyles, label: name, checked: selected.has(name),
					onChange: checked => {
						if (checked) {
							selected.add(name);
							if (!catalog.includes(name)) catalog.push(name);
						} else selected.delete(name);
						update();
						updateLimit();
						changed();
					},
				})));
			}
			updateLimit();
			if (!names.length) list.append(!query && (!destination || destination.value === 'local')
				? localize('symphony.newLabelHint', 'Type a name to add a label.') : localize('symphony.noOptions', 'No matches.'));
		};
		const load = () => {
			loaded = true;
			const repo = destination?.value;
			if (!repo || repo === 'local') {
				const state = this.symphony.state.get();
				catalog = [...new Set(projectIssues(state.conversations, state.project).flatMap(item => item.labels))];
				render();
				return;
			}
			const current = request.value = new DisposableStore();
			const [owner, name] = repo.split('/');
			list.textContent = localize('symphony.loadingOptions', 'Loading from GitHub…');
			void this.github.listLabels({ host: 'github.com', owner, name }, cancelOnDispose(current)).then(items => {
				if (current.isDisposed) return;
				// Priority labels are selected through the dedicated rank control.
				catalog = items.map(item => item.name).filter(name => !/^(?:priority\s*:\s*)?p[0-4]$/iu.test(name.trim()));
				render();
			}, error => {
				if (current.isDisposed) return;
				loaded = false;
				list.textContent = labelFetchError(error);
			});
		};
		resources.add(search.onDidChange(render));
		resources.add(addDisposableListener(search.inputElement, 'keydown', event => {
			if (event.key === 'Enter') event.preventDefault();
		}));
		if (destination) resources.add(destination.onDidSelect(() => {
			request.clear();
			selected.clear();
			update();
			catalog = [];
			loaded = false;
			search.value = '';
			if (!panel.hidden) load();
		}));
		return selected;
	}

	public newIssue(host: HTMLElement, project: SymphonyProjectRecord, initialMode: SymphonySubmitMode = 'backlog'): Promise<boolean> {
		return this.show(host, localize('symphony.newIssue', 'New issue'), (form, resources, effects) => {
			const title = resources.add(new InputBox(this.field(form, localize('symphony.issueTitle', 'Issue title')), {
				inputBoxStyles: defaultInputBoxStyles, presentation: 'field',
			}));
			const instructions = resources.add(new InputBox<true>(this.field(form, localize('symphony.issueDescription', 'Issue description')), {
				inputBoxStyles: defaultInputBoxStyles, flexibleHeight: true, presentation: 'field',
			}));
			const document = form.ownerDocument;
			const repositories = githubRepositories(project);
			const initialDestination = repositories.length === 1 ? repositories[0] : repositories.length ? '' : 'local';
			let destination: SelectBox | undefined;
			if (repositories.length) {
				const name = localize('symphony.issueDestination', 'Issue destination');
				const row = h(document, 'div', { className: 'ash-symphony-field' }, h(document, 'span', {}, name));
				const note = h(document, 'p', { className: 'ash-symphony-muted', attributes: { role: 'status' } });
				form.append(row, note);
				destination = resources.add(new SelectBox(row, {
					ariaLabel: name, presentation: 'field', selectedValue: initialDestination,
					options: [
						...(repositories.length > 1 ? [{ value: '', label: localize('symphony.chooseDestination', 'Choose a destination') }] : []),
						...repositories.map(repo => ({ value: repo, label: 'GitHub · ' + repo })),
						{ value: 'local', label: localize('symphony.localOnly', 'Local only') },
					],
				}, defaultSelectBoxStyles));
				const updateDestination = () => {
					note.hidden = !destination?.value || destination.value === 'local';
					note.textContent = note.hidden ? '' : localize('symphony.publishNotice', 'Both actions publish the issue to {0} immediately. Priority is sent as a label.', destination?.value);
				};
				updateDestination();
				resources.add(destination.onDidSelect(() => { updateDestination(); effects.changed(); }));
			}
			const folder = project.sourceFolders.length ? this.executionFolder(form, resources, effects, project, '') : undefined;
			const initial = folder?.value();
			const fields = h(document, 'div', { className: 'ash-symphony-issue-fields' });
			form.append(fields);
			const choice = (name: string, selectedValue: string, options: { value: string; label: string; }[]) => {
				const field = h(document, 'div', { className: 'ash-symphony-field' }, h(document, 'span', {}, name));
				fields.append(field);
				const select = resources.add(new SelectBox(field, { ariaLabel: name, presentation: 'field', selectedValue, options }, defaultSelectBoxStyles));
				resources.add(select.onDidSelect(effects.changed));
				return select;
			};
			const status = choice(displayPropertyLabels.status.value, initialMode, [
				{ value: 'backlog', label: localize('symphony.board.backlog', 'Backlog') },
				{ value: 'queue', label: localize('symphony.board.todo', 'To do') },
			]);
			const priority = choice(displayPropertyLabels.priority.value, '', [
				{ value: '', label: localize('symphony.display.noPriority', 'No priority') },
				...[0, 1, 2, 3, 4].map(value => ({ value: String(value), label: 'P' + value })),
			]);
			const labels = this.issueLabels(fields, resources, destination, effects.changed);
			const backlog = localize('symphony.addToBacklog', 'Add to backlog');
			const dispatch = localize('symphony.createAndDispatch', 'Create and dispatch');
			let previous: { draft: string; commandId: string; } | undefined;
			if (!folder) form.append(h(document, 'p', { className: 'ash-symphony-muted' },
				localize('symphony.chooseFolderOnSubmit', 'Choose a working folder for {0} on first submission.', project.name)));
			let chosenFolder: string | undefined;
			const submit = async (mode: SymphonySubmitMode) => {
				if (!folder && !chosenFolder) {
					const selected = await this.files.showOpenDialog({
						title: localize('symphony.chooseProjectFolder', 'Choose a working folder for {0}', project.name),
						canSelectFiles: false, canSelectFolders: true, canSelectMany: false, availableFileSystems: ['file'],
					});
					if (!form.isConnected || !selected?.[0]) return false;
					chosenFolder = selected[0].fsPath;
				}
				const directory = folder?.value() ?? chosenFolder;
				if (!directory) return false;
				const repository = destination?.value === 'local' ? undefined : destination?.value;
				const target: SymphonyTaskTarget = {
					directory, template: 'maintenance', repository,
					priority: priority.value ? Number(priority.value) : undefined, labels: [...labels],
				};
				const draft = JSON.stringify([target, title.value.trim(), instructions.value, mode]);
				if (previous?.draft !== draft) previous = { draft, commandId: generateUuid() };
				return this.symphony.submit({ ...target, commandId: previous.commandId }, title.value.trim(), instructions.value, mode, project.id);
			};
			return {
				valid: () => !!title.value.trim() && (!destination || !!destination.value),
				dirty: () => !!title.value || !!instructions.value || status.value !== initialMode || !!priority.value || !!labels.size
					|| folder?.value() !== initial || (!!destination && destination.value !== initialDestination),
				primary: {
					get label() { return status.value === 'queue' ? dispatch : backlog; },
					run: () => submit(status.value === 'queue' ? 'queue' : 'backlog'),
				},
				secondary: {
					get label() { return status.value === 'queue' ? backlog : dispatch; },
					run: () => submit(status.value === 'queue' ? 'backlog' : 'queue'),
				},
				onBusyChange: busy => {
					if (destination) destination.enabled = !busy;
					fields.inert = busy;
					title.enabled = instructions.enabled = !busy;
					folder?.setBusy?.(busy);
				},
			};
		});
	}

	private field(container: HTMLElement, title: string): HTMLLabelElement {
		const document = container.ownerDocument;
		const label = h(document, 'label', { className: 'ash-symphony-field' }, h(document, 'span', {}, title));
		container.append(label);
		return label;
	}

	private async show(host: HTMLElement, title: string, render: (form: HTMLFormElement, resources: DisposableStore, effects: FormEffects) => {
		valid(): boolean;
		dirty(): boolean;
		primary: { label: string; run(): Promise<boolean>; };
		secondary?: { label: string; run(): Promise<boolean>; };
		onBusyChange?(busy: boolean, browsing: boolean): void;
	}, createDialog = createWorkbenchFormDialog): Promise<boolean> {
		if (this.isDisposed || this.active.value || this.symphony.state.get().loading) return false;
		const resources = new DisposableStore();
		this.active.value = resources;
		const document = host.ownerDocument;
		const symphony = this.symphony;
		const form = h(document, 'form', { className: 'ash-symphony-form' });
		const error = h(document, 'p', { className: 'ash-symphony-error', attributes: { role: 'status' } });
		let busy: 'browse' | 'submit' | undefined;
		let saved = false;
		const content = render(form, resources, {
			browse: action => perform(async () => { await action(); return false; }, false),
			changed: () => update(),
		});
		form.append(error);
		const secondary = content.secondary;
		const dialog = resources.add(createDialog(host, title, form, {
			extraClasses: ['ash-symphony-dialog'],
			primaryButton: content.primary.label,
			secondaryButton: secondary && { label: secondary.label, run: () => void perform(secondary.run) },
			shouldConfirmDiscard: () => !saved && content.dirty(),
		}, this.hostService));
		const primary = dialog.getButton(FormDialogButton.Submit);
		const dispatch = secondary && dialog.getButton(FormDialogButton.Secondary);
		const update = () => {
			dialog.formBusy = !!busy;
			primary.enabled = content.valid();
			if (primary.label !== content.primary.label) primary.label = content.primary.label;
			if (dispatch && secondary) {
				dispatch.enabled = primary.enabled;
				if (dispatch.label !== secondary.label) dispatch.label = secondary.label;
			}
			content.onBusyChange?.(!!busy, busy === 'browse');
		};
		async function perform(action: () => Promise<boolean>, submit = true): Promise<void> {
			if (busy || (submit && !content.valid())) return;
			busy = submit ? 'submit' : 'browse';
			error.textContent = '';
			update();
			try {
				saved = await action();
				if (submit && !saved) error.textContent = symphony.state.get().error ?? '';
			}
			catch (cause) { error.textContent = String(cause); }
			finally { busy = undefined; }
			if (!form.isConnected) return;
			update();
			if (saved) await dialog.requestClose();
		}
		resources.add(addDisposableListener(form, 'input', update));
		resources.add(addDisposableListener(form, 'submit', event => { event.preventDefault(); void perform(content.primary.run); }));
		update();
		try { await dialog.show(); return saved; }
		finally { this.active.clear(); }
	}
}
