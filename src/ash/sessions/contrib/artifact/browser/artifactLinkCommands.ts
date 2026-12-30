import type { RegisterDraftAction } from './artifactDraftEditor.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Keybinding, logicalKey } from '../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { type IAction2Options, MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { parseArtifactLink, type ArtifactIdentity } from '../../../../platform/artifactIntegrations/common/artifactLink.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ContextKeyExpr, type ContextKeyExpression, type RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService, QuickInputHideReason, type IQuickPickItem, type QuickPickInput } from '../../../../platform/quickinput/common/quickInput.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import type { ArtifactLinkTargets, LinkGroup } from '../common/artifactLinkTargets.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { registerArtifactLinkActions } from './artifactContextActions.js';
import { getActiveWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';

export const textLinkPlacement = { group: 'navigation_2', order: 2 } as const;

interface LinkCommandGroup {
	readonly prefix: string;
	readonly contexts: readonly MenuId[];
	readonly contextWhen?: ContextKeyExpression;
	readonly addTitle?: string;
	readonly toolbarPlacement?: { readonly group: string; readonly order: number; };
	readonly single?: RawContextKey<boolean>;
	readonly toolbar: MenuId;
	readonly properties?: MenuId;
	readonly available: ContextKeyExpression;
	readonly editable: ContextKeyExpression;
	readonly toolbarVisible: ContextKeyExpression;
	readonly linked: RawContextKey<boolean>;
	readonly keybinding?: IAction2Options['keybinding'];
}

export type LinkOperation = 'edit' | 'open' | 'copy' | 'remove';

export interface ArtifactLinkSelection {
	readonly identity?: ArtifactIdentity;
	readonly href?: string;
	readonly suggestedHref?: string;
	readonly linked?: boolean;
	readonly anchor?: HTMLElement | DOMRect;
	isCurrent(): boolean;
	setLink(href: string | undefined, label?: string): void;
	focus(): void;
	didCopy?(): void;
}

/** The host owns selection and persistence. All surfaces dispatch the same four commands. */
export function registerArtifactLinkCommands(
	group: LinkCommandGroup, register: (command: IAction2Options, operation: LinkOperation) => void,
): void {
	const { prefix, contexts, toolbar, properties, available, editable, linked } = group;
	const menu = new MenuId(prefix + '.linkMenu');
	const existing = ContextKeyExpr.and(available, linked.isEqualTo(true))!;
	const editTitle = localize('sessions.artifacts.canvas.editLink', 'Edit link');
	const add = {
		id: prefix + '.link', title: group.addTitle ?? localize({ bundle: 'ash.docs', key: 'insertLink' }, 'Insert link'),
		icon: Lxicon.link, precondition: editable, keybinding: group.keybinding,
	};
	for (const context of contexts) {
		registerArtifactLinkActions({ menu: context, when: ContextKeyExpr.and(editable, group.contextWhen, linked.isEqualTo(false)) }, add, { submenu: menu, when: ContextKeyExpr.and(existing, group.contextWhen) });
	}
	const toggle = { ...add, toggled: { condition: linked.isEqualTo(true), title: editTitle, tooltip: editTitle } };
	const placement = group.toolbarPlacement ?? { group: 'navigation_3', order: 1 };
	MenusRegistry.appendMenuItem(toolbar, { command: toggle, ...placement, when: group.toolbarVisible });
	if (properties) MenusRegistry.appendMenuItem(properties, { command: toggle, group: 'navigation', order: 1, when: editable });
	MenusRegistry.appendMenuItem(menu, { command: { ...add, title: editTitle }, group: 'navigation', order: 1, when: editable });
	register(add, 'edit');
	for (const [operation, title, icon, order] of [
		['open', localize({ bundle: 'ash.artifacts', key: 'sheetOpenLink' }, 'Open link'), Lxicon.linkExternal, 0],
		['copy', localize('sessions.artifacts.canvas.copyLink', 'Copy link'), Lxicon.copyLarge, 2],
		['remove', localize({ bundle: 'ash.artifacts', key: 'sheetRemoveLink' }, 'Remove link'), Lxicon.eraser, 3],
	] as const) {
		const when = operation === 'remove' ? ContextKeyExpr.and(editable, existing) : ContextKeyExpr.and(existing, group.single?.isEqualTo(true));
		const command = { id: prefix + '.' + operation + 'Link', title, icon, precondition: when };
		MenusRegistry.appendMenuItem(menu, { command, group: operation === 'remove' ? '4_manage' : 'navigation', order, when });
		if (properties) MenusRegistry.appendMenuItem(properties, { command, group: 'navigation', order, when });
		register(command, operation);
	}
}

export async function runArtifactLinkCommand(
	accessor: ServicesAccessor, operation: LinkOperation, targets: ArtifactLinkTargets, selection: ArtifactLinkSelection,
): Promise<void> {
	const { href, linked = !!href } = selection;
	if (!selection.isCurrent()) return;
	switch (operation) {
		case 'open': {
			if (!href) return;
			if (targets.address(href)) {
				await accessor.get(IOpenerService).open(href, { openExternal: true, allowCommands: false, fromUserGesture: true });
			} else {
				const target = targets.find(href);
				if (target) target.open();
				else status(targets.label(href));
			}
			return;
		}
		case 'copy':
			if (!href) return;
			if (!targets.address(href) && !targets.find(href)) {
				status(targets.label(href));
				return;
			}
			await accessor.get(IClipboardService).writeText(href);
			if (!selection.isCurrent()) return;
			selection.didCopy?.();
			break;
		case 'edit': {
			const choice = await pickArtifactLink(accessor.get(IQuickInputService), targets, href ?? selection.suggestedHref, linked, selection.anchor, {
				reference: selection.identity && localArtifactReference(accessor, selection.identity),
			});
			if (!choice || !selection.isCurrent()) return;
			if (choice.kind === 'remove') selection.setLink(undefined);
			else if (choice.kind === 'set' && choice.href !== href) selection.setLink(choice.href, choice.label);
			break;
		}
		case 'remove':
			if (!linked) return;
			selection.setLink(undefined);
			break;
	}
	selection.focus();
}

interface DraftLinkEditor {
	linkSelection(): ArtifactLinkSelection | undefined;
	location(target?: unknown): ArtifactLocation | undefined;
}

/** Stored links and locations use the same picker. A location can be copied even when the selection has no link. */
export function registerDraftLinkActions<T extends DraftLinkEditor>(
	register: RegisterDraftAction<T>, targets: (editor: T) => ArtifactLinkTargets,
	group: {
		readonly prefix: string;
		readonly context: MenuId;
		readonly properties: MenuId;
		readonly additionalMenu?: MenuId;
		readonly contextWhen?: ContextKeyExpression;
		readonly shortcutWhen: ContextKeyExpression;
		readonly available: ContextKeyExpression;
		readonly link: Pick<LinkCommandGroup, 'available' | 'editable' | 'linked' | 'toolbarPlacement' | 'addTitle'>;
	},
): void {
	const { prefix, context, available, properties, additionalMenu, link } = group;
	const toolbar = Menus.ArtifactFloatingToolbar;
	registerArtifactLinkCommands({
		...link, prefix, contexts: [context], contextWhen: group.contextWhen, toolbar, toolbarVisible: link.editable, properties,
		keybinding: { primary: Keybinding.single(logicalKey('k', { primaryKey: true })), when: group.shortcutWhen, priority: 1100 },
	}, (command, operation) => register(command, (editor, accessor) => {
		const selection = editor.linkSelection();
		if (selection) return runArtifactLinkCommand(accessor, operation, targets(editor), selection);
		return undefined;
	}));
	for (const [operation, suffix, title, icon, key, order] of [
		['goTo', 'goToLocation', localize('sessions.artifacts.links.goTo', 'Go to…'), Lxicon.target, logicalKey('g', { primaryKey: true }), 0],
		['copyLocation', 'copyLocationLink', localize('sessions.artifacts.links.copyLocation', 'Copy link to selection'), Lxicon.link, logicalKey('l', { primaryKey: true, altKey: true }), 1],
	] as const) {
		const command = {
			id: prefix + '.' + suffix, title, icon, precondition: available,
			keybinding: { primary: Keybinding.single(key), when: group.shortcutWhen, priority: 1100 },
		};
		MenusRegistry.appendMenuItem(context, { command, group: '2_organize', order: order + 20, when: ContextKeyExpr.and(available, group.contextWhen) });
		MenusRegistry.appendMenuItem(toolbar, { command, group: 'more_3', order, when: available });
		MenusRegistry.appendMenuItem(properties, { command, group: 'navigation_location', order, when: available });
		if (additionalMenu) MenusRegistry.appendMenuItem(additionalMenu, { command, group: '3_navigation', order, when: available });
		register(command, (editor, accessor, tab) => {
			const location = editor.location(tab);
			if (location) return runArtifactLocationCommand(accessor, operation, targets(editor), location);
			return undefined;
		});
	}
}

export interface ArtifactLocation {
	readonly identity: ArtifactIdentity;
	readonly anchor?: HTMLElement | DOMRect;
	readonly current?: string;
	readonly placeholder: string;
	isCurrent(): boolean;
	/** Only an explicit copy can allocate and save a previously unreferenced identity. */
	prepareCopy?(): void;
	focus(): void;
}

/** Pasting a workspace URL into the picker can only address a target in this very document. */
function localArtifactReference(accessor: ServicesAccessor, identity: ArtifactIdentity): (value: string) => string | undefined {
	const workspace = accessor.get(IWorkspaceContextService).getWorkspace().id;
	return value => {
		if (!value.startsWith('ash://')) return value;
		let link;
		try { link = parseArtifactLink(URI.parse(value)); } catch { return undefined; }
		return link?.location && link.workspace.id === workspace && link.identity.id === identity.id && link.identity.type === identity.type
			? '#' + link.location : undefined;
	};
}

export async function copyArtifactLocationLink(
	accessor: ServicesAccessor, identity: ArtifactIdentity, target: { slide: string; } | { location: string; }, prepareCopy?: () => void,
): Promise<boolean> {
	const workspace = accessor.get(IWorkspaceContextService).getWorkspace().id;
	const query = new URLSearchParams({ workspace, ...target });
	const url = 'ash://artifact/open/' + identity.type + '/' + identity.id + '?' + query;
	if (!parseArtifactLink(URI.parse(url))) return false;
	prepareCopy?.();
	await accessor.get(IClipboardService).writeText(url);
	status(localize('sessions.artifacts.links.copied', 'Link copied.'));
	return true;
}

async function runArtifactLocationCommand(
	accessor: ServicesAccessor, operation: 'goTo' | 'copyLocation', targets: ArtifactLinkTargets, location: ArtifactLocation,
): Promise<void> {
	if (!location.isCurrent()) return;
	const { identity, current } = location;
	if (operation === 'copyLocation') {
		if (!current || !targets.find(current)) return;
		await copyArtifactLocationLink(accessor, identity, { location: current.slice(1) }, location.prepareCopy);
		return;
	}
	const choice = await pickArtifactLink(accessor.get(IQuickInputService), targets, current, false, location.anchor, {
		navigate: location.placeholder, reference: localArtifactReference(accessor, identity),
	});
	if (!choice || !location.isCurrent()) return;
	if (choice.kind === 'set') targets.find(choice.href)?.open();
	else location.focus();
}

type LinkChoice = { readonly kind: 'set'; readonly href: string; readonly label: string; }
	| { readonly kind: 'remove' | 'cancel'; };

interface LinkItem extends IQuickPickItem {
	readonly href?: string;
	readonly remove?: boolean;
}

function pickArtifactLink(
	service: IQuickInputService, targets: ArtifactLinkTargets, current: string | undefined, linked: boolean, anchor?: HTMLElement | DOMRect,
	options: { navigate?: string; reference?: (value: string) => string | undefined; } = {},
): Promise<LinkChoice | undefined> {
	const store = new DisposableStore();
	const picker = store.add(service.createQuickPick<LinkItem>({ inputIcon: options.navigate ? Lxicon.target : Lxicon.link }));
	picker.ariaLabel = options.navigate ? localize('sessions.artifacts.links.goTo', 'Go to…') : linked ? localize('sessions.artifacts.canvas.editLink', 'Edit link') : localize({ bundle: 'ash.docs', key: 'insertLink' }, 'Insert link');
	picker.placeholder = options.navigate ?? targets.placeholder;
	picker.width = 380;
	if (isHTMLElement(anchor)) {
		picker.anchor = anchor;
	} else if (anchor) {
		const above = anchor.top > getActiveWindow().innerHeight - anchor.bottom;
		picker.anchorPosition = above ? 'above' : 'below';
		picker.anchor = { x: anchor.left, y: above ? anchor.top : anchor.bottom };
	}
	picker.sortByLabel = false;
	// The field accepts literal addresses, exact fragments and searches across labels and aliases.
	picker.filterValue = () => '';
	const selected = current ? targets.find(current) : undefined;
	const address = current && targets.address(current) ? current : '';
	let request: CancellationTokenSource | undefined;
	store.add(toDisposable(() => request?.dispose(true)));
	const render = (query: string, groups: readonly LinkGroup[]) => {
		const items: QuickPickInput<LinkItem>[] = [];
		const addressType = !options.navigate && query && targets.address(query);
		if (!query && current && !selected && !address) items.push({ label: targets.label(current) });
		if (addressType) items.push({ label: query, href: query, description: addressType, iconClass: ThemeIcon.asClassName(Lxicon.linkExternal) });
		const initial = !query || query === address;
		const exact = query ? targets.find(query) : selected;
		let active: LinkItem | undefined;
		for (const group of groups) {
			items.push({ type: 'separator', label: group.label, presentation: 'section' });
			for (const target of group.targets) {
				const item = {
					label: target.label, description: target.description, href: target.href, picked: target.href === selected?.href,
					iconClass: target.icon && ThemeIcon.asClassName(target.icon),
				};
				if (target.href === exact?.href) active = item;
				items.push(item);
			}
		}
		// An arbitrary address may have no entry in the initial list of worksheets or names.
		if (exact && !active) {
			active = { label: exact.label, description: exact.description, href: exact.href, picked: exact.href === selected?.href };
			items.unshift(active);
		}
		if (initial && linked) {
			const remove = { label: localize({ bundle: 'ash.artifacts', key: 'sheetRemoveLink' }, 'Remove link'), remove: true, iconClass: ThemeIcon.asClassName(Lxicon.eraser) };
			if (items.length) items.push({ type: 'separator' });
			items.push(remove);
			if (!query && address) active = remove;
		}
		if (!items.length && query) {
			items.push({ label: options.navigate || targets.groups.length && !query.includes(':') ? localize('sessions.artifacts.links.noMatch', 'No matching destinations') : targets.invalidMessage });
		}
		picker.items = items;
		if (active) picker.activeItems = [active];
	};
	const update = async (value: string) => {
		request?.dispose(true);
		request = undefined;
		picker.busy = false;
		const raw = value.trim();
		const query = options.reference ? options.reference(raw) : raw;
		if (query === undefined) {
			picker.items = [{ label: localize('sessions.artifacts.links.otherDocument', 'Choose a location in this document.') }];
			return;
		}
		if (!query || query === address) return render(query, targets.groups);
		// A1:B2 is a range even though its prefix also matches the URI scheme grammar.
		if (query.startsWith('#') || targets.address(query) || query.includes('://')) return render(query, []);
		const { token } = request = new CancellationTokenSource();
		picker.items = [];
		picker.busy = true;
		try {
			const groups = await targets.search(query, token);
			if (!token.isCancellationRequested) render(query, groups);
		} catch {
			if (!token.isCancellationRequested) picker.items = [{ label: localize('sessions.artifacts.links.missing', 'Destination unavailable') }];
		} finally {
			if (!token.isCancellationRequested) picker.busy = false;
		}
	};
	picker.value = address;
	void update(address);
	store.add(picker.onDidChangeValue(update));
	return new Promise(resolve => {
		store.add(picker.onDidAccept(() => {
			const item = picker.selectedItems[0];
			if (item?.href) resolve({ kind: 'set', href: item.href, label: item.label });
			else if (item?.remove) resolve({ kind: 'remove' });
			else return;
			picker.hide();
		}));
		store.add(picker.onDidHide(({ reason }) => {
			// Only explicit cancellation should return to the selection. Respect focus changes on blur.
			resolve(reason === QuickInputHideReason.Gesture ? { kind: 'cancel' } : undefined);
			store.dispose();
		}));
		picker.show();
	});
}
