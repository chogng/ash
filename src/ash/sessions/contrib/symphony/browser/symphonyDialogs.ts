import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { equals } from '../../../../base/common/arrays.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IGitHubService } from '../../../../platform/github/common/githubService.js';
import type { SymphonyAutomation, SymphonyProjectDetails, SymphonyProjectRecord, SymphonySubmitMode, SymphonyTaskTarget, SymphonyWorkflow } from '../../../../platform/symphony/common/symphonyService.js';
import { defaultButtonStyles, defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { ITeamsManagementService } from '../../../../workbench/services/teams/common/teamsManagement.js';
import { SymphonyLabelPicker } from './symphonyLabelPicker.js';
import { githubRepository, ISymphonyService } from './symphonyService.js';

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
	) { super(); }

	public newProject(host: HTMLElement, create: (id: string, details: SymphonyProjectDetails) => Promise<boolean>): Promise<boolean> {
		const label = localize('symphony.newProject', 'New project');
		const id = generateUuid();
		return this.projectForm(host, label, undefined, label, details => create(id, details));
	}

	public editProject(host: HTMLElement, project: SymphonyProjectRecord, firstField: 'name' | 'team' = 'name'): Promise<boolean> {
		return this.projectForm(host, localize('symphony.editProjectTitle', 'Edit project'), project,
			localize('symphony.saveProject', 'Save changes'), details => this.symphony.editProject(project, details), firstField);
	}

	private projectForm(host: HTMLElement, title: string, initial: SymphonyProjectRecord | undefined, submitLabel: string, submit: (details: SymphonyProjectDetails) => Promise<boolean>, firstField: 'name' | 'team' = 'name'): Promise<boolean> {
		return this.show(host, title, (form, resources, effects) => {
			const document = form.ownerDocument;
			form.classList.add('ash-symphony-project-form');
			const name = resources.add(new InputBox(this.field(form, localize('symphony.projectName', 'Project name')), {
				inputBoxStyles: defaultInputBoxStyles, presentation: 'form',
			}));
			name.value = initial?.name ?? '';
			name.inputElement.maxLength = 200;
			const description = resources.add(new InputBox<true>(this.field(form, localize('symphony.projectDescription', 'Project description')), {
				inputBoxStyles: defaultInputBoxStyles, flexibleHeight: true, presentation: 'form',
			}));
			description.inputElement.classList.add('ash-symphony-project-description-input');
			description.value = initial?.description ?? '';

			const teamLabel = localize('symphony.issueTeam', 'Issue team');
			const teamField = h(document, 'div', { className: 'ash-symphony-field' }, h(document, 'span', {}, teamLabel));
			if (firstField === 'team') form.prepend(teamField);
			else form.append(teamField);
			const initialTeam = initial?.issueTeamId ?? '';
			const options = () => {
				const teams = this.teams.teams.get().filter(team => team.status === 'active' && team.teamId !== initial?.defaultTeamId)
					.map(team => ({ value: team.teamId, label: team.name }));
				if (initialTeam && !teams.some(team => team.value === initialTeam)) {
					teams.push({ value: initialTeam, label: localize('symphony.teamUnavailable', 'Unavailable team') });
				}
				const label = initial?.defaultTeamId ? localize('symphony.projectBots', 'Project Bots') : localize('symphony.followSettings', 'Use Symphony settings');
				return [{ value: '', label }, ...teams];
			};
			const team = resources.add(new SelectBox(teamField, {
				ariaLabel: teamLabel, presentation: 'field', options: options(),
			}, defaultSelectBoxStyles));
			team.value = initialTeam;
			resources.add(team.onDidSelect(() => effects.changed()));
			void this.teams.refresh().then(() => {
				if (!resources.isDisposed) team.setOptions(options());
			}, () => {
				if (!resources.isDisposed) teamField.append(h(document, 'span', { attributes: { role: 'status' } }, localize('symphony.teamsUnavailable', 'Could not refresh teams.')));
			});

			const initialRepositoryUrls = initial?.repositoryUrls ?? [];
			const repositories = this.repositoryFields(form, resources, initialRepositoryUrls, effects.changed);

			const { group: folderField, header: folderHeader } = this.projectFormGroup(form, localize('symphony.workingDirectories', 'Local working directories'));
			const removeButtons = resources.add(new DisposableMap<string, Button>());
			const folders = new Map((initial?.sourceFolders ?? []).map(folder => [extUriBiasedIgnorePathCase.getComparisonKey(folder), folder]));
			const folderList = h(document, 'ul', { className: 'ash-symphony-project-folders' });
			folderField.append(folderList);
			const chooseFolders = localize('symphony.chooseFolders', 'Choose folders');
			const addFolders = localize('symphony.addFolders', 'Add folders');
			const browse = resources.add(new Button(folderHeader, {
				...defaultButtonStyles, label: addFolders, title: addFolders, icon: Lxicon.add, iconOnly: true, presentation: 'quiet',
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
						...defaultButtonStyles, label, title: label, icon: Lxicon.close, iconOnly: true, presentation: 'quiet',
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
			const details = (): SymphonyProjectDetails => ({
				name: name.value.trim(), description: description.value.trim(), sourceFolders: [...folders.values()],
				repositoryUrls: repositories.urls(), issueTeamId: team.value || undefined,
			});
			const changedDetails = () => name.value !== (initial?.name ?? '') || description.value !== (initial?.description ?? '')
				|| team.value !== initialTeam || !equals(repositories.urls(), initialRepositoryUrls)
				|| !equals([...folders.values()], initial?.sourceFolders ?? [], (left, right) => extUriBiasedIgnorePathCase.isEqual(left, right));

			return {
				valid: () => !!name.value.trim() && changedDetails(), dirty: changedDetails,
				primary: { label: submitLabel, run: () => submit(details()) },
				onBusyChange: (busy, browsing) => {
					name.enabled = description.enabled = team.enabled = !busy;
					repositories.setEnabled(!busy);
					browse.enabled = !busy || browsing;
					for (const [, button] of removeButtons) button.enabled = !busy;
				},
			};
		}, { modal: false, closeOnBackdropClick: true });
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
			icon: Lxicon.question, iconOnly: true, presentation: 'quiet', onClick: () => helpHover.show(),
		}));
		help.element.setAttribute('aria-description', hintText);
		const helpHover = resources.add(getHoverDelegate().setupHover({
			target: help.element, content: hintText, anchorAlignment: AnchorAlignment.Left,
		}));

		const rows: { input: InputBox; remove: Button; }[] = [];
		const addLabel = localize('symphony.addRepositoryUrl', 'Add repository URL');
		const add = resources.add(new Button(header, {
			...defaultButtonStyles, label: addLabel, title: addLabel, icon: Lxicon.add, iconOnly: true, presentation: 'quiet',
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
				...defaultButtonStyles, label: '', icon: Lxicon.close, iconOnly: true, presentation: 'quiet',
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
				form.append(h(form.ownerDocument, 'p', { className: 'ash-symphony-muted' }, localize('symphony.autoHint', 'Automatic dispatch starts work on matching issues, including those already in To do.')));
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

	public addWorkflow(host: HTMLElement, project: SymphonyProjectRecord): Promise<boolean> {
		const title = localize('symphony.addWorkflow', 'Add workflow file');
		return this.show(host, title, (form, resources, effects) => {
			const path = resources.add(new InputBox(this.field(form, localize('symphony.workflowPath', 'Markdown file')), {
				inputBoxStyles: defaultInputBoxStyles, presentation: 'field', placeholder: 'WORKFLOW.md',
			}));
			const browse = resources.add(new Button(form, {
				...defaultButtonStyles, label: localize('symphony.chooseWorkflow', 'Choose file'), presentation: 'secondary',
				onClick: () => effects.browse(async () => {
					const selected = await this.files.showOpenDialog({
						title, canSelectFiles: true, canSelectFolders: false, canSelectMany: false, availableFileSystems: ['file'],
						defaultUri: project.sourceFolders[0], filters: [{ name: 'Markdown', extensions: ['md'] }],
					});
					if (form.isConnected && selected?.[0]) path.value = selected[0].fsPath;
				}),
			}));
			form.append(h(form.ownerDocument, 'p', { className: 'ash-symphony-muted' },
				localize('symphony.workflowHint', 'The folder containing this file is the working directory. Adding the file activates its sync, dispatch and hook settings. Saved edits apply to future runs.')));
			return {
				valid: () => /\.md$/i.test(path.value.trim()), dirty: () => !!path.value,
				primary: { label: localize('symphony.activateWorkflow', 'Add and activate'), run: () => this.symphony.configure(project.id, path.value.trim()) },
				onBusyChange: busy => { browse.enabled = path.enabled = !busy; },
			};
		});
	}

	public workflowSettings(host: HTMLElement, project: SymphonyProjectRecord, source: SymphonyWorkflow): Promise<boolean> {
		const initial = source.automation;
		return this.show(host, localize('symphony.workflowSettings', 'Workflow settings'), (form, resources, effects) => {
			const document = form.ownerDocument;
			form.append(h(document, 'p', {}, source.repository ?? source.path));
			if (source.repository) form.append(h(document, 'p', { className: 'ash-symphony-muted' }, source.path));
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
			if (!initial || source.projectId !== project.id) {
				form.append(h(document, 'p', { className: 'ash-symphony-muted' }, localize('symphony.fileSettings', 'Edit the Markdown file to change the workflow instructions and scheduling rules.')));
				const changed = () => active() !== source.enabled;
				return { valid: changed, dirty: changed, primary: { label: save, run: () => this.symphony.enable(source.id, active()) }, onBusyChange: busy => { enabled.enabled = !busy; } };
			}
			const scope = select(localize('symphony.schedule', 'Sync and dispatch'), [
				{ value: 'default', label: localize('symphony.followSettings', 'Use Symphony settings') },
				{ value: 'custom', label: localize('symphony.customSettings', 'Customize for this source') },
			], source.customAutomation ? 'custom' : 'default');
			const customStart = form.childElementCount;
			const interval = select(localize('symphony.syncIssues', 'Sync issues'), [
				{ value: '', label: localize('symphony.manualSync', 'On demand') },
				...[...new Set([5, 15, 30, 60, ...(initial.intervalMinutes ? [initial.intervalMinutes] : [])])].map(minutes => ({
					value: String(minutes), label: localize('symphony.syncMinutes', 'Every {0} minutes', minutes),
				})),
			], initial.intervalMinutes?.toString() ?? '');
			const dispatch = select(localize('symphony.afterSync', 'After sync'), [
				{ value: 'manual', label: localize('symphony.keepTodo', 'Keep in To do') },
				{ value: 'auto', label: localize('symphony.autoDispatch', 'Dispatch automatically') },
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
				primary: { label: save, run: () => this.symphony.enable(source.id, active(), { projectId: project.id, automation: custom() ? settings() : undefined }) },
				onBusyChange: setBusy,
			};
		});
	}

	public newIssue(host: HTMLElement, project: SymphonyProjectRecord, fallback: string): Promise<boolean> {
		return this.show(host, localize('symphony.newIssue', 'New issue'), (form, resources, effects) => {
			const title = resources.add(new InputBox(this.field(form, localize('symphony.issueTitle', 'Issue title')), {
				inputBoxStyles: defaultInputBoxStyles, presentation: 'field',
			}));
			const instructions = resources.add(new InputBox<true>(this.field(form, localize('symphony.issueDescription', 'Issue description')), {
				inputBoxStyles: defaultInputBoxStyles, flexibleHeight: true, presentation: 'field',
			}));
			const document = form.ownerDocument;
			const label = localize('symphony.workflow', 'Workflow');
			const field = h(document, 'div', { className: 'ash-symphony-field' }, h(document, 'span', {}, label));
			const hint = h(document, 'p', { className: 'ash-symphony-muted', attributes: { role: 'status' } });
			const location = h(document, 'div', { className: 'ash-symphony-field' });
			form.append(field, hint, location);
			const files = this.symphony.state.get().projects.find(p => p.projectRecord.id === project.id)?.workflows.filter(w => !w.builtin) ?? [];
			const initialWorkflow = 'maintenance';
			const workflow = resources.add(new SelectBox(field, {
				ariaLabel: label, presentation: 'field', selectedValue: initialWorkflow,
				options: [
					{ value: 'maintenance', label: localize('symphony.maintenance', 'Project maintenance') },
					{ value: 'development', label: localize('symphony.development', 'Feature development') },
					...files.map(file => ({ value: file.id, label: file.path, disabled: !file.enabled })),
				],
			}, defaultSelectBoxStyles));
			const folder = this.executionFolder(location, resources, effects, project, fallback);
			const initial = folder.value();
			const file = () => files.find(file => file.id === workflow.value);
			const target = (): SymphonyTaskTarget => {
				const selected = file();
				return selected ? { workflowId: selected.id } : { directory: folder.value(), template: workflow.value === 'development' ? 'development' : 'maintenance' };
			};
			const updateWorkflow = () => {
				const selected = file();
				location.hidden = !!selected || project.sourceFolders.length === 1;
				hint.textContent = (selected?.planFirst ?? workflow.value === 'development')
					? localize('symphony.planFirst', 'The agent proposes tasks and acceptance criteria. Implementation waits for plan approval.')
					: localize('symphony.directWork', 'Dispatch starts implementation. Review the result before accepting it.');
			};
			updateWorkflow();
			resources.add(workflow.onDidSelect(() => { updateWorkflow(); effects.changed(); }));
			const projectTeamId = project.issueTeamId ?? project.defaultTeamId;
			const teamId = projectTeamId ?? this.symphony.state.get().issueSettings?.teamId;
			if (teamId) {
				const assignment = h(form.ownerDocument, 'p', { className: 'ash-symphony-muted', attributes: { role: 'status' } });
				form.append(assignment);
				if (!projectTeamId) {
					const updateTeam = () => { assignment.hidden = !!file(); };
					updateTeam();
					resources.add(workflow.onDidSelect(updateTeam));
				}
				void this.teams.read(teamId).then(team => {
					if (resources.isDisposed) return;
					assignment.textContent = team.status === 'active'
						? localize('symphony.willDispatchToTeam', 'Assigned to {0} on dispatch.', team.name)
						: localize('symphony.archivedIssueTeam', 'This team is archived. Choose an active team in Edit project before dispatching.');
				}, () => {
					if (!resources.isDisposed) assignment.textContent = localize('symphony.teamUnavailable', 'Unavailable team');
				});
			}
			const submit = (mode: SymphonySubmitMode) => this.symphony.submit(target(), title.value.trim(), instructions.value, mode, project.id);
			return {
				valid: () => !!title.value.trim() && (!!file() || !!folder.value()),
				dirty: () => !!title.value || !!instructions.value || workflow.value !== initialWorkflow || folder.value() !== initial,
				primary: { label: localize('symphony.addToBacklog', 'Add to backlog'), run: () => submit('backlog') },
				secondary: { label: localize('symphony.createAndDispatch', 'Create and dispatch'), run: () => submit('queue') },
				onBusyChange: busy => { workflow.enabled = title.enabled = instructions.enabled = !busy; folder.setBusy?.(busy); },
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
	}, options?: { modal: false; closeOnBackdropClick: true; }): Promise<boolean> {
		if (this.isDisposed || this.active.value || this.symphony.state.get().loading) return false;
		const resources = new DisposableStore();
		this.active.value = resources;
		const document = host.ownerDocument;
		const symphony = this.symphony;
		const form = h(document, 'form', { className: 'ash-symphony-form', attributes: { id: generateUuid() } });
		const actions = h(document, 'div', { className: 'ash-sessions-form-actions' });
		const error = h(document, 'p', { className: 'ash-symphony-error', attributes: { role: 'status' } });
		let busy: 'browse' | 'submit' | undefined;
		let saved = false;
		const content = render(form, resources, {
			browse: action => perform(async () => { await action(); return false; }, false),
			changed: () => update(),
		});
		form.append(error);
		const dialog = resources.add(new Dialog(host, title, [], createWorkbenchDialogOptions({
			extraClasses: ['ash-symphony-dialog'], layout: 'form', disableDefaultAction: true,
			...options,
			canClose: () => !busy, shouldConfirmDiscard: () => !saved && content.dirty(),
			renderBody: body => body.append(form), renderFooter: footer => footer.append(actions),
		})));
		const cancel = resources.add(new Button(actions, {
			...defaultButtonStyles, label: localize('symphony.cancel', 'Cancel'), presentation: 'secondary', onClick: () => dialog.requestClose(),
		}));
		const secondary = content.secondary;
		const dispatch = secondary && resources.add(new Button(actions, {
			...defaultButtonStyles, label: secondary.label, presentation: 'secondary', onClick: () => perform(secondary.run),
		}));
		const primary = resources.add(new Button(actions, { ...defaultButtonStyles, label: content.primary.label, type: 'submit', presentation: 'primary' }));
		primary.element.setAttribute('form', form.id);
		const update = () => {
			cancel.enabled = !busy;
			primary.enabled = !busy && content.valid();
			if (dispatch) dispatch.enabled = primary.enabled;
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
