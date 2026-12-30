import { ButtonActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, type IQuickPickItem, type QuickPickInput } from '../../../../platform/quickinput/common/quickInput.js';
import { canChangeChatContext, chatInputStateChanges } from '../../../../workbench/contrib/chat/browser/widget/input/chatInput.js';
import type { ChatInputPart } from '../../../../workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import { designSystemSelectionLimit, IDesignSystemContextService, selectedSystems, type DesignSystemTarget } from '../../canvasEditor/browser/designSystemContext.js';
import { checkDesignSystemVersion, IDesignSystemService } from '../../canvasEditor/browser/designSystemService.js';
import type { AshChatModel } from './ashChatModel.js';
import './media/designSystemComposer.css';

export function designSystemTarget(model: AshChatModel): DesignSystemTarget | undefined {
	const kind = model.creationKind;
	if ((kind !== 'design' && kind !== 'slides') || model.hasLocalArtifact || model.toolScope?.artifact?.type !== 'create') return undefined;
	if (model.untitledSessionId) return { kind, draftId: model.untitledSessionId };
	if (model.sessionId && model.threadId) return { kind, sessionId: model.sessionId, threadId: model.threadId };
	return undefined;
}

interface Item extends IQuickPickItem {
	readonly action: 'automatic' | 'none' | 'one' | 'multiple' | 'manage' | 'extract';
	readonly systemId?: string;
}

export class DesignSystemComposer extends ButtonActionViewItem {
	constructor(
		id: string,
		private readonly input: () => ChatInputPart | undefined,
		private readonly model: AshChatModel,
		@IDesignSystemService private readonly profiles: IDesignSystemService,
		@IDesignSystemContextService private readonly context: IDesignSystemContextService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@ICommandService private readonly commands: ICommandService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super({
			id, label: localize('sessions.design.chatSystem', 'Design system'), icon: Lxicon.layers, tooltip: '', enabled: true,
			run: () => this.choose().catch(error => { if (!this.isDisposed) notifications.error(toErrorMessage(error)); }),
		}, { buttonSize: 'small', buttonPresentation: 'quiet', iconOnly: false });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('ash-design-system-composer');
		const { model, context, profiles, button } = this;
		const none = () => localize('sessions.design.noSystem', 'No design system');
		const label = () => localize('sessions.design.chatSystem', 'Design system');
		const title = () => localize('sessions.design.chatSystems', 'Choose design systems for this chat');
		let requested = false;
		const update = () => {
			const target = designSystemTarget(model);
			if (!target) return;
			const catalog = profiles.catalog.get();
			const choice = context.choice(target);
			let caption = label();
			let names: string[] = [];
			try {
				names = catalog ? selectedSystems(catalog, choice).map(item => item.name) : [];
				if (choice?.length === 0) caption = none();
				else if (names.length > 1) caption = localize('sessions.design.selectedCount', '{0} systems', names.length);
				else if (names.length) caption = choice ? names[0] : localize('sessions.design.autoSelected', 'Default · {0}', names[0]);
			} catch { caption = localize('sessions.design.missingSystem', 'Design system unavailable'); }
			button.label = caption;
			const description = [title(), caption, names.length > 1 && names.join(', ')].filter(Boolean).join(' · ');
			button.setTitle(description);
			button.element.setAttribute('aria-label', description);
			button.enabled = canChangeChatContext(model.inputState);
			if (catalog) requested = false;
			if (!requested && !catalog && choice?.length !== 0) {
				requested = true;
				void profiles.load().catch(() => undefined);
			}
		};
		this._register(chatInputStateChanges(model)(update));
		this._register(context.onDidChangeChoice(update));
		this._register(profiles.catalog.onDidChange(update));
		this._register(onDidChangeLanguage(update));
		update();
	}

	private async choose(): Promise<void> {
		const { model, context, profiles, commands, quickInput } = this;
		const input = this.input();
		if (!input) return;
		const none = () => localize('sessions.design.noSystem', 'No design system');
		const automatic = () => localize('sessions.design.autoSystem', 'Automatic');
		const title = () => localize('sessions.design.chatSystems', 'Choose design systems for this chat');
		const target = designSystemTarget(model);
		if (!target || input.isSubmitting) return;
		const generation = model.composerGeneration;
		const current = () => !this.isDisposed && generation === model.composerGeneration && !input.isSubmitting
			&& canChangeChatContext(model.inputState) && JSON.stringify(target) === JSON.stringify(designSystemTarget(model));
		const catalog = await profiles.load(true);
		if (!current()) return;
		const select = async (selection: readonly string[]) => {
			const latest = await profiles.load(true);
			if (!current()) return;
			for (const system of selectedSystems(catalog, selection)) checkDesignSystemVersion(latest, system);
			context.select(target, selection);
		};
		const ids = context.choice(target);
		const systems = catalog.systems.map(({ library }) => ({
			label: library.name, systemId: library.id, picked: ids?.includes(library.id),
			description: library.document.resources?.collections.flatMap(item => item.modes.map(mode => mode.name)).join(' / '),
			action: 'one' as const,
		}));
		const defaultSystem = systems.find(item => item.systemId === catalog.defaultId);
		const choices: QuickPickInput<Item>[] = [
			{ action: 'automatic', label: automatic(), description: defaultSystem?.label ?? none() },
			{ action: 'none', label: none() },
		];
		if (systems.length) choices.push({ type: 'separator' }, ...systems);
		if (systems.length > 1) choices.push({ action: 'multiple', label: localize('sessions.design.multipleSystems', 'Choose multiple systems…') });
		choices.push({ type: 'separator' }, { action: 'extract', label: localize('sessions.design.extractSystem', 'Extract with agent…') },
			{ action: 'manage', label: localize('sessions.design.manageSystems', 'Manage design systems') });
		const picked = await quickInput.pick(choices, { placeHolder: title(), sortByLabel: false });
		if (!picked || !current()) return;
		switch (picked.action) {
			case 'manage': await commands.executeCommand('sessions.manage.design'); return;
			case 'extract': await commands.executeCommand('sessions.design.extractSystem'); return;
			case 'automatic': context.select(target, undefined); break;
			case 'none': context.select(target, []); break;
			case 'one': await select([picked.systemId!]); break;
			case 'multiple': {
				const selected = await quickInput.pick(systems, {
					canPickMany: true, sortByLabel: false,
					placeHolder: localize('sessions.design.multipleSystemsLimit', 'Select up to {0} design systems', designSystemSelectionLimit),
				});
				if (!selected || !current()) return;
				if (selected.length > designSystemSelectionLimit) {
					this.notifications.warn(localize('sessions.design.multipleSystemsLimit', 'Select up to {0} design systems', designSystemSelectionLimit));
					return;
				}
				await select(selected.map(item => item.systemId));
			}
		}
		if (current()) input.focus();
	}
}
