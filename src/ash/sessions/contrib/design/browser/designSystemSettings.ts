import type { IAction } from '../../../../base/common/actions.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService, IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import type { SettingsSectionContext } from '../../../../workbench/contrib/preferences/browser/settingsTree.js';
import type { ManagementFormField, ManagementFormListRow, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';
import { checkDesignSystemVersion, IDesignSystemService, type DesignSystem } from '../../designSystem/common/designSystem.js';
import { designSystemArchive, readDesignSystemSource } from '../../designSystem/browser/designSystemService.js';
import { extractDesignSystem } from './designSystemExtraction.js';
import { reviewDesignSystem, systemDescription } from './designSystemReview.js';

export class DesignSystemSettings extends Disposable implements ManagementFormModel {
	readonly itemId = 'design.systems';
	readonly categoryId = 'design';
	readonly groupId = null;
	readonly loadForSearch = true;
	readonly keywords = ['tokens.json', 'brand', 'typography', 'color'];
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private active?: AbortController;
	private visible = false;
	private error = '';
	private query = '';

	constructor(
		private readonly runAfterClose: SettingsSectionContext['runAfterClose'],
		@IDesignSystemService private readonly systems: IDesignSystemService,
		@IInstantiationService private readonly services: IInstantiationService,
		@IFileDialogService private readonly fileDialogs: IFileDialogService,
		@IFileService private readonly files: IFileService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super();
		this._register(systems.catalog.onDidChange(() => this.changed.fire()));
		this._register(toDisposable(() => this.active?.abort()));
	}

	get title() { return localize('sessions.design.chooseSystem', 'Design systems'); }
	get description() { return localize('sessions.design.systemsDescription', 'Reuse colors, text styles and measurements across projects. The default is suggested for new designs.'); }
	get help() { return localize('sessions.design.systemsHelp', 'Import a tokens.json file, or a folder or ZIP with tokens.json and an optional README.md. Open a system to inspect its themes and tokens. Existing documents keep their saved versions.'); }

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		if (visible) void this.run(() => this.systems.load(true));
		else this.active?.abort();
	}

	get fields(): readonly ManagementFormField[] {
		const catalog = this.systems.catalog.get();
		const enabled = !this.active;
		const all = catalog?.systems.map(item => this.row(item, item.library.id === catalog.defaultId)) ?? [];
		const query = this.query.trim().toLowerCase();
		const rows = query ? all.filter(row => [row.label, row.description].join(' ').toLowerCase().includes(query)) : all;
		return [
			{
				id: 'extract', kind: 'action', presentation: 'heading', label: localize('sessions.design.extractSystem', 'Extract with agent…'),
				icon: Lxicon.chat, enabled, hidden: this.services.get(IConfigurationService).getValue<boolean>(ChatAIDisabledSettingId),
				run: () => this.run(signal => extractDesignSystem(this.services, signal, this.runAfterClose)),
			},
			{
				id: 'import', kind: 'action', presentation: 'heading', label: localize('sessions.design.importTokens', 'Import file'),
				icon: Lxicon.add, enabled, run: () => this.import(false),
			},
			{
				id: 'folder', kind: 'action', presentation: 'heading', label: localize('sessions.design.importFolder', 'Import folder'),
				icon: Lxicon.folder, enabled, run: () => this.import(true),
			},
			{
				id: 'search', nodeId: 'design.systems.search', kind: 'text', inputType: 'search',
				label: localize('sessions.design.personalSystems', 'Personal library'), description: this.description, enabled: true,
				value: this.query, placeholder: localize('sessions.design.searchSystems', 'Search design systems'),
				setValue: value => { this.query = value; this.changed.fire(); },
			},
			{
				id: 'status', kind: 'status', error: !!this.error,
				text: this.error || (!catalog ? localize('sessions.design.loadingSystems', 'Loading design systems…') :
					!all.length ? this.help : !rows.length ? localize('sessions.design.noMatchingSystems', 'No matching design systems.') : ''),
			},
			{ id: 'systems', kind: 'list', projectRows: true, label: this.title, rows, searchRows: all, actionsEnabled: enabled },
		];
	}

	private row(item: DesignSystem, pinned: boolean): ManagementFormListRow {
		const { library, source } = item;
		const { id, name } = library;
		const action = (id: string, label: string, run: () => Promise<void>): IAction => ({ id, label, tooltip: label, enabled: !this.active, run });
		const toggle = action('default', pinned ? localize('sessions.design.unsetDefault', 'Clear default') : localize('sessions.design.setDefault', 'Set as default'),
			() => this.run(() => this.systems.setDefault(pinned ? undefined : library)));
		const inspect = () => this.run(signal => reviewDesignSystem(this.services, { source, mode: 'inspect', signal }));
		const exportTitle = localize('sessions.design.exportSystem', 'Export ZIP');
		const download = action('export', exportTitle, () => this.run(async signal => {
			const archive = designSystemArchive(source);
			const target = await this.fileDialogs.showSaveDialog({
				title: exportTitle,
				defaultUri: this.services.get(IWorkspaceContextService).getWorkspace().folders[0]?.uri.joinPathSegment(archive.filename),
				filters: [{ name: 'ZIP', extensions: ['zip'] }],
			});
			if (!target || signal.aborted) return;
			checkDesignSystemVersion(await this.systems.load(true), library);
			signal.throwIfAborted();
			await this.files.writeFileBytes(target, archive.bytes, { create: true, overwrite: true }, signal);
		}));
		const edit = action('edit', localize('sessions.design.editDetails', 'Edit name and notes'), () => this.run(signal =>
			reviewDesignSystem(this.services, { source, replacing: library, mode: 'edit', signal })));
		const remove = action('remove', localize('sessions.design.removeSystem', 'Remove'), () => this.run(async signal => {
			const decision = await this.dialogs.confirm({
				message: localize('sessions.design.removeSystemConfirm', 'Remove “{0}” from design systems?', name),
				detail: localize('sessions.design.removeSystemDetail', 'Saved documents keep their copies. The original source files stay in place.'),
				primaryButton: localize('sessions.design.removeSystem', 'Remove'), destructive: true,
			});
			if (!signal.aborted && decision.confirmed) await this.systems.remove(library);
		}));
		return {
			id, nodeId: 'design.systems.' + id, label: name,
			description: [pinned && localize('sessions.design.defaultSystem', 'Default'), systemDescription(library)].filter(Boolean).join(' · '),
			open: { ariaLabel: localize('sessions.design.inspectSystem', 'Preview {0}', name), run: inspect },
			actions: [],
			toolbar: {
				primary: [{ ...toggle, icon: pinned ? Lxicon.pinFilled : Lxicon.pin }],
				moreLabel: localize('sessions.design.systemMore', 'More actions for {0}', name),
				menu: [toggle, edit, download,
					action('file', localize('sessions.design.replaceFile', 'Replace from file'), () => this.import(false, item)),
					action('folder', localize('sessions.design.replaceFolder', 'Replace from folder'), () => this.import(true, item)),
					{ ...remove, destructive: true }],
			},
		};
	}

	private import(folder: boolean, replacing?: DesignSystem): Promise<void> {
		return this.run(async signal => {
			const paths = await this.fileDialogs.showOpenDialog({
				title: localize('sessions.design.importSystem', 'Import design system'),
				canSelectFiles: !folder, canSelectFolders: folder, canSelectMany: false,
				filters: folder ? undefined : [{ name: this.title, extensions: ['json', 'zip'] }],
			});
			if (signal.aborted || !paths?.length) return;
			const source = await readDesignSystemSource(this.files, paths[0], signal);
			if (signal.aborted) return;
			const saved = await reviewDesignSystem(this.services, { source, replacing: replacing?.library, signal });
			if (saved) this.query = '';
		});
	}

	private async run(task: (signal: AbortSignal) => Promise<unknown>): Promise<void> {
		if (this.active || !this.visible || this.isDisposed) return;
		const request = this.active = new AbortController();
		this.error = '';
		this.changed.fire();
		try { await task(request.signal); }
		catch (error) { if (!request.signal.aborted) this.error = toErrorMessage(error); }
		finally {
			this.active = undefined;
			if (!this.isDisposed) this.changed.fire();
		}
	}
}
