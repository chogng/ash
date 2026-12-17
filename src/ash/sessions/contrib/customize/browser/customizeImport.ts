import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { pickFiles } from '../../../../base/browser/fileAccess.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { DisposableStore, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { identifyImportFolder, type ImportFile, packPluginFolder, readDroppedFolder } from './customizeImportFolder.js';
import type { CustomizeAddAction } from './customizeSectionRegistry.js';

interface PluginImporter {
	readonly kind: 'plugin';
	importFiles(files: readonly File[], signal: AbortSignal): Promise<void>;
	installFromGit(): Promise<void>;
}

interface SkillImporter {
	readonly kind: 'skill';
	readonly enabled: boolean;
	importFiles(files: readonly ImportFile[], signal: AbortSignal): Promise<void>;
}

export type CustomizeImporter = PluginImporter | SkillImporter;

export function createImportAction(
	importers: readonly CustomizeImporter[], menus: IContextMenuProvider,
	open: (mount: (container: HTMLElement, signal: AbortSignal) => IDisposable) => void,
): CustomizeAddAction {
	const plugin = importers.find(source => source.kind === 'plugin');
	const skills = importers.find(source => source.kind === 'skill');
	const skill = skills?.enabled ? skills : undefined;
	const label = () => plugin && skill ? localize('customize.importBoth', 'Import plugin or skill')
		: plugin ? localize('customize.importPlugin', 'Import plugin') : localize('customize.importSkill', 'Import skill');
	return {
		id: 'import', label: label(), icon: Lxicon.exportTray, enabled: !!(plugin || skill),
		run: () => open((container, signal) => mountImport(container, signal, label, menus, plugin, skill)),
	};
}

function mountImport(
	container: HTMLElement, signal: AbortSignal, label: () => string,
	menus: IContextMenuProvider, plugin: PluginImporter | undefined, skill: SkillImporter | undefined,
): IDisposable {
	const resources = new DisposableStore();
	const document = container.ownerDocument;
	const scroll = resources.add(new ScrollableElement(container, { direction: 'vertical', tabIndex: -1 }));
	scroll.element.classList.add('ash-customize-import-scroll');
	const page = h(document, 'section', { className: 'ash-customize-import ash-catalog-content' });
	const notice = h(document, 'div', { className: 'ash-customize-import-notice' });
	appendIcon(Lxicon.info, notice);
	const trust = h(document, 'span');
	notice.append(trust);
	const trustLabel = () => plugin
		? localize('customize.importTrust', 'Only import from sources you trust. Plugins are installed immediately. Review permissions and enable them after installation.')
		: localize('customize.skillTrust', 'Only import skills from sources you trust. Imported skills are saved as personal skills.');
	const drop = h(document, 'button', { className: 'ash-customize-import-drop', attributes: { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' } });
	appendIcon(Lxicon.exportTray, drop);
	const prompt = h(document, 'span');
	drop.append(prompt);
	const formats = () => plugin && skill ? localize('customize.importFormats', 'Choose one .zip, .plugin or SKILL.md file, or select a plugin or skill folder.')
		: plugin ? localize('customize.pluginArchive', 'Choose a .zip or .plugin archive or select a plugin folder.')
			: localize('customize.skillFile', 'Choose a SKILL.md file or select a skill folder to include its resources.');
	const actions = h(document, 'div', { className: 'ash-customize-import-actions' });
	const status = h(document, 'p', { attributes: { role: 'status' } });
	const heading = h(document, 'h1');
	const instructions = h(document, 'p');
	const manifest = plugin ? h(document, 'p') : undefined;
	page.append(heading, instructions, notice, drop);
	if (manifest) page.append(manifest);
	page.append(actions, status);
	scroll.append(page);

	let git: Button | undefined;
	const updateLabels = () => {
		heading.textContent = label();
		instructions.textContent = formats();
		trust.textContent = trustLabel();
		prompt.textContent = localize('customize.importDrop', 'Drop a file or folder here, or click to browse');
		if (manifest) manifest.textContent = localize('customize.pluginManifest', 'Plugin archives can be up to 64 MB. Plugin folders require an Agent Plugins 1.1.0 manifest (plugin.json) at the root.');
		if (git) git.label = localize('customize.installGit', 'Install plugin from Git repository');
	};
	const run = async (trigger: HTMLElement, action: () => Promise<void>) => {
		if (drop.disabled || signal.aborted) { return; }
		drop.disabled = true;
		if (git) { git.enabled = false; }
		status.textContent = '';
		status.classList.remove('error');
		try {
			await action();
		} catch (error) {
			if (signal.aborted) { return; }
			status.classList.add('error');
			status.textContent = error instanceof Error ? error.message : String(error);
		} finally {
			if (!signal.aborted) {
				drop.disabled = false;
				if (git) { git.enabled = true; }
				trigger.focus();
			}
		}
	};

	const importFiles = async (dropped?: readonly File[]) => {
		const files = dropped ?? await pickFiles({
			ownerDocument: document, signal, ariaLabel: label(),
			accept: [...(plugin ? ['.zip', '.plugin'] : []), ...(skill ? ['.md'] : [])],
		});
		if (!files?.length || signal.aborted) { return; }
		const file = files[0];
		if (files.length !== 1 || !file) { throw new Error(formats()); }
		const source = file.name === 'SKILL.md' ? skill : /\.(zip|plugin)$/iu.test(file.name) ? plugin : undefined;
		if (!source) { throw new Error(formats()); }
		status.textContent = localize('customize.importing', 'Importing {0}…', file.name);
		await source.importFiles(files, signal);
	};
	const importFolder = async (directory?: FileSystemDirectoryEntry) => {
		if (directory) { status.textContent = localize('customize.readingFolder', 'Reading {0}…', directory.name); }
		const selected = directory ? await readDroppedFolder(directory, signal) : await pickFiles({
			ownerDocument: document, signal, directory: true, selection: 'multiple', ariaLabel: label(),
		});
		if (!selected || signal.aborted) { return; }
		const folder = identifyImportFolder(selected);
		status.textContent = localize('customize.importing', 'Importing {0}…', folder.name);
		if (folder.kind === 'plugin') {
			if (!plugin) { throw new Error(localize('customize.chooseSkill', 'Choose SKILL.md or a folder containing SKILL.md.')); }
			const archive = await packPluginFolder(folder, signal);
			if (!signal.aborted) { await plugin.importFiles([archive], signal); }
		} else {
			if (!skill) { throw new Error(localize('customize.choosePluginFolder', 'Choose a plugin folder with plugin.json at its root.')); }
			await skill.importFiles(folder.files, signal);
		}
	};
	if (plugin) {
		const button = resources.add(new Button(actions, {
			...defaultButtonStyles, presentation: 'secondary', label: '',
			onClick: () => { void run(button.element, () => plugin.installFromGit()); },
		}));
		git = button;
	}
	updateLabels();
	resources.add(onDidChangeLanguage(updateLabels));
	resources.add(addDisposableListener(drop, 'click', () => {
		menus.showContextMenu({
			getAnchor: () => prompt,
			menuTarget: { element: drop, getExpandedTrigger: () => drop },
			autoSelectFirstItem: true, menuWidth: 'content', gap: 8,
			getActions: () => [
				{ id: 'chooseFile', label: localize('customize.chooseFile', 'Choose File...'), tooltip: '', enabled: true, run: () => run(drop, importFiles) },
				{ id: 'chooseFolder', label: localize('customize.chooseFolder', 'Choose Folder...'), tooltip: '', enabled: true, run: () => run(drop, importFolder) },
			],
		});
	}));
	resources.add(addDisposableListener(drop, 'dragover', event => {
		event.preventDefault();
		event.stopPropagation();
		if (!event.dataTransfer?.types.includes('Files') || drop.disabled) { return; }
		event.dataTransfer.dropEffect = 'copy';
		drop.classList.add('dragging');
	}));
	resources.add(addDisposableListener(drop, 'dragleave', () => drop.classList.remove('dragging')));
	resources.add(addDisposableListener(drop, 'drop', event => {
		event.preventDefault();
		event.stopPropagation();
		drop.classList.remove('dragging');
		const transfer = event.dataTransfer;
		if (!transfer) { return; }
		const items = [...transfer.items].filter(item => item.kind === 'file');
		const entry = items.length === 1 ? items[0].webkitGetAsEntry?.() : undefined;
		if (entry?.isDirectory) {
			void run(drop, () => importFolder(entry as FileSystemDirectoryEntry));
		} else if (transfer.files.length) {
			const files = [...transfer.files];
			void run(drop, () => importFiles(files));
		}
	}));
	return resources;
}
