import { h } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import type { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { basename, extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { isHighSurrogate } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IProjectService, type Project, type ProjectScope, type ProjectSummary } from '../../../../platform/projects/common/projectService.js';
import { IProjectFolderService } from '../../../../platform/storage/common/profileStorageService.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { maxProjectNameLength } from '../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import { ISessionFolderAuthorizationService } from '../../../../workbench/services/sessions/common/sessionFolderAuthorizationService.js';

const defaultName = 'New project';

function nextProjectNumber(projects: readonly ProjectSummary[]): number {
	let next = 1;
	for (const project of projects) {
		const match = /^New project(?: ([1-9]\d{0,8}))?$/iu.exec(project.name);
		if (match) next = Math.max(next, Number(match[1] ?? 1) + 1);
	}
	return next;
}

/** Shared by the local Chat and Code forms. Only submitting a new project allocates a folder. */
export function createProjectFoldersField(
	services: IInstantiationService, store: DisposableStore, name: InputBox, feedback: HTMLElement, scope: ProjectScope, changed: () => void, base?: Project,
) {
	const document = feedback.ownerDocument;
	const files = services.get(IFileDialogService);
	const storage = services.getOptional(IProjectFolderService);
	const projects = services.get(IProjectService);
	const editing = !!base;
	const initialMaterials = base?.materials.filter(material => material.kind === 'folder') ?? [];
	const folderKey = (resource: URI) => extUriBiasedIgnorePathCase.getComparisonKey(resource);
	const materials = new Map(initialMaterials.map(material => [folderKey(material.resource), material]));
	const roots = new Map(base?.roots?.map(resource => [folderKey(resource), {
		resource, name: basename(resource) || resource.fsPath,
	}]));
	const sourceFolders = () => new Map<string, { resource: URI; name: string; }>([...materials, ...roots]);
	let primaryKey = base?.primaryFolder ? folderKey(base.primaryFolder) : sourceFolders().keys().next().value;
	const rows = store.add(new DisposableStore());
	const sourceLabel = localize('projects.code.sourceFolders', 'Source folders');
	const list = h(document, 'ul', { className: 'ash-code-project-folder-list', attributes: { 'aria-label': sourceLabel }, properties: { hidden: true } });
	const panel = h(document, 'div', { className: 'ash-code-project-folder-panel' }, list);
	const source = h(document, 'fieldset', { className: 'ash-code-project-source' },
		h(document, 'legend', sourceLabel), panel);
	const preview = h(document, 'div', { className: 'ash-project-folder-preview', properties: { hidden: true } });
	source.append(preview);
	let picking = false;

	const add = store.add(new Button(panel, {
		...defaultButtonStyles,
		label: localize('projects.code.addFolder', 'Add folder'),
		icon: Lxicon.newFolder,
		presentation: 'secondary',
		onClick: async () => {
			if (picking || source.disabled) return;
			picking = true;
			feedback.textContent = '';
			changed();
			try {
				const folders = await files.showOpenDialog({
					title: localize('sessions.workspace.browseTitle', 'Choose a folder'),
					canSelectFiles: false, canSelectFolders: true, canSelectMany: true, availableFileSystems: ['file'],
				});
				if (store.isDisposed) return;
				for (const resource of folders ?? []) {
					if (resource.scheme !== 'file' || resource.authority) continue;
					const folderName = basename(resource);
					const key = folderKey(resource);
					if (roots.has(key)) continue;
					materials.set(key, {
						kind: 'folder', resource, name: folderName.trim() ? folderName : resource.fsPath,
					});
				}
				primaryKey ??= sourceFolders().keys().next().value;
				renderFolders();
			} catch {
				if (!store.isDisposed) feedback.textContent = localize('projects.code.pickFailed', 'Could not add folders. Try again.');
			} finally {
				picking = false;
				if (!store.isDisposed) {
					changed();
					add.focus();
				}
			}
		},
	}));
	function firstFolderName(): string | undefined {
		const title = materials.values().next().value?.name.trim();
		if (!title) return undefined;
		return title.slice(0, isHighSurrogate(title.charCodeAt(maxProjectNameLength - 1)) ? maxProjectNameLength - 1 : maxProjectNameLength);
	}

	let version = 0;
	let allocated: URI | undefined;
	const scheduler = store.add(new RunOnceScheduler(() => {
		const request = version;
		const typed = name.value.trim();
		void (async () => {
			const start = typed ? 1 : nextProjectNumber(await projects.list(scope));
			if (store.isDisposed || request !== version) return;
			const path = allocated?.fsPath ?? await storage?.preview(typed || defaultName, start);
			if (store.isDisposed || request !== version) return;
			if (!typed) name.placeholder = path ? basename(URI.file(path)) : start === 1 ? defaultName : `${defaultName} ${start}`;
			if (path) {
				preview.textContent = localize('projects.folderPreview', 'Ash will create {0}', path);
				preview.hidden = false;
			}
		})().catch(() => { /* Submission reports any catalog or storage failure. */ });
	}, 120));

	function refreshPreview(): void {
		version++;
		scheduler.cancel();
		if (source.hidden) return;
		const first = firstFolderName();
		name.placeholder = first || (editing ? localize('projects.namePlaceholder', 'Name your project') : defaultName);
		preview.hidden = editing || !!first || !storage;
		preview.textContent = '';
		if (!editing && !first) scheduler.schedule();
	}

	function renderFolders(focusPrimary = false): void {
		rows.clear();
		list.replaceChildren();
		const folders = sourceFolders();
		list.hidden = folders.size === 0;
		refreshPreview();
		for (const [key, folder] of folders) {
			const path = folder.resource.fsPath;
			const row = h(document, 'li');
			appendIcon(Lxicon.folder, row);
			const nameLabelElement = h(document, 'span', { className: 'ash-code-project-folder-name' }, folder.name);
			row.append(nameLabelElement);
			rows.add(getHoverDelegate().setupDelayedHover(nameLabelElement, { content: path }));
			const actions = h(document, 'div', { className: 'ash-code-project-folder-actions' });
			row.append(actions);
			list.append(row);
			if (editing && key === primaryKey) {
				actions.append(h(document, 'span', { className: 'ash-code-project-primary-label' }, localize('projects.code.primaryFolder', 'Primary')));
				if (focusPrimary) {
					row.tabIndex = -1;
					row.focus();
				}
			} else if (editing) {
				const makePrimary = rows.add(new Button(actions, {
					...defaultButtonStyles,
					label: localize('projects.code.setPrimaryFolder', 'Make primary'),
					ariaLabel: localize('projects.code.setPrimaryFolderAria', 'Make {0} primary', path),
					presentation: 'secondary',
					onClick: () => {
						primaryKey = key;
						renderFolders(true);
						status(localize('projects.code.primaryFolderSelected', '{0} is the primary folder.', folder.name));
					},
				}));
				makePrimary.element.classList.add('ash-code-project-set-primary');
			}
			if (!materials.has(key) || roots.has(key)) continue;
			const label = localize('projects.code.removeFolder', 'Remove {0}', path);
			rows.add(new Button(actions, {
				...defaultButtonStyles,
				label,
				title: label,
				icon: Lxicon.closeLarge,
				iconOnly: true,
				presentation: 'secondary',
				onClick: () => {
					materials.delete(key);
					if (primaryKey === key) {
						primaryKey = sourceFolders().keys().next().value;
					}
					renderFolders();
					changed();
					add.focus();
				},
			}));
		}
	}
	store.add(name.onDidChange(refreshPreview));
	renderFolders();

	return {
		element: source,
		get picking() { return picking; },
		get materials() { return [...materials.values()]; },
		get primary() { return primaryKey === undefined ? undefined : sourceFolders().get(primaryKey)?.resource; },
		changedSince(saved?: Project) {
			const savedFolders = saved?.materials.filter(material => material.kind === 'folder') ?? [];
			const primary = saved?.primaryFolder ?? savedFolders[0]?.resource ?? saved?.roots?.[0];
			return materials.size !== savedFolders.length || savedFolders.some(item => !materials.has(folderKey(item.resource)))
				|| primaryKey !== (primary && folderKey(primary));
		},
		setVisible(visible: boolean) {
			source.hidden = !visible;
			refreshPreview();
		},
		async prepare(id: string, signal: AbortSignal) {
			const typed = name.value.trim();
			const selected = [...materials.values()];
			if (selected.length) {
				const paths = selected.map(folder => folder.resource.fsPath);
				const accepted = await services.get(ISessionFolderAuthorizationService).authorize(paths, signal, { explicitGrant: true });
				if (!accepted || signal.aborted) return;
				return { name: typed || firstFolderName() || defaultName, materials: selected };
			}
			const start = typed ? 1 : nextProjectNumber(await projects.list(scope));
			if (signal.aborted) return;
			if (!storage) return { name: typed || (start === 1 ? defaultName : `${defaultName} ${start}`), materials: selected };
			const resource = URI.file(await storage.ensure(id, typed || defaultName, start).catch(cause => {
				throw new Error(localize('projects.folderFailed', 'Ash could not prepare the project folder. Choose a folder or check the default working directory in Storage settings.'), { cause });
			}));
			if (signal.aborted) return;
			allocated = resource;
			const folderName = basename(resource);
			return { name: typed || folderName, materials: [{ kind: 'folder' as const, resource, name: folderName }] };
		},
	};
}
