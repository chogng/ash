import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { applyEdits, setProperty } from '../../../../base/common/jsonEdit.js';
import { getKeybindingLabel, KeybindingLabelStyle } from '../../../../base/common/keybindingLabels.js';
import { parseKeybinding } from '../../../../base/common/keybindingParser.js';
import { resolveKeybinding } from '../../../../base/common/keybindings.js';
import { isMacintosh, isWindows, operatingSystem } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { toElectronAccelerator } from '../../../../platform/keybinding/common/electronAccelerator.js';
import type { ResolvedKeybindingItem } from '../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { IFileTextModelService } from '../../textmodelResolver/common/textModelResourceService.js';
import { IUserDataProfileService } from '../../userDataProfile/common/userDataProfile.js';
import { parseUserKeybindings } from './keybindingIO.js';

export interface IKeybindingEditingService {
	readonly _serviceBrand: undefined;
	addKeybinding(item: ResolvedKeybindingItem, key: string, when: string | undefined, systemWide?: boolean): Promise<void>;
	editKeybinding(item: ResolvedKeybindingItem, key: string | undefined, when: string | undefined, systemWide?: boolean): Promise<void>;
	removeKeybinding(item: ResolvedKeybindingItem): Promise<void>;
	resetKeybinding(item: ResolvedKeybindingItem, removal?: ResolvedKeybindingItem): Promise<void>;
}

export const IKeybindingEditingService = createDecorator<IKeybindingEditingService>('keybindingEditingService');

interface KeybindingEdit {
	readonly operation: 'add' | 'edit' | 'remove' | 'reset';
	readonly key?: string;
	readonly when?: string;
	readonly systemWide?: boolean;
	/** Negative rule paired with a replacement in the profile. */
	readonly removal?: ResolvedKeybindingItem;
}

/** Edits the shared profile model and saves with its exact-content file revision. */
export class KeybindingsEditingService extends Disposable implements IKeybindingEditingService {
	declare readonly _serviceBrand: undefined;
	private pending: Promise<void> = Promise.resolve();
	private readonly lifetime = new AbortController();

	constructor(
		@IFileTextModelService private readonly models: IFileTextModelService,
		@IFileService private readonly files: IFileService,
		@IUserDataProfileService private readonly profiles: IUserDataProfileService,
	) {
		super();
		this._register(toDisposable(() => this.lifetime.abort()));
	}

	public addKeybinding(item: ResolvedKeybindingItem, key: string, when: string | undefined, systemWide?: boolean): Promise<void> {
		return this.edit(item, { operation: 'add', key, when, systemWide });
	}

	public editKeybinding(item: ResolvedKeybindingItem, key: string | undefined, when: string | undefined, systemWide?: boolean): Promise<void> {
		return this.edit(item, { operation: item.isRemoval ? 'add' : 'edit', key, when, systemWide });
	}

	public removeKeybinding(item: ResolvedKeybindingItem): Promise<void> {
		return this.edit(item, { operation: 'remove' });
	}

	public resetKeybinding(item: ResolvedKeybindingItem, removal?: ResolvedKeybindingItem): Promise<void> {
		return this.edit(item, { operation: 'reset', removal });
	}

	private edit(item: ResolvedKeybindingItem, edit: KeybindingEdit): Promise<void> {
		this.assertNotDisposed();
		const { operation, key, when, systemWide } = edit;
		const result = this.pending.then(async () => {
			const resource = this.profiles.currentProfile.keybindingsResource;
			await this.files.createFile(resource, 'ignore');
			using reference = await this.models.acquire({ resource, languageId: 'jsonc' }, this.lifetime.signal);
			if (reference.isDirty) {
				throw new Error(localize({ bundle: 'ash', key: 'keybindings.saveFirst' }, 'Save keybindings.json before changing a shortcut in the Keyboard Shortcuts editor.'));
			}
			const model = reference.model;
			let source = model.getValue();
			const bindings = parseUserKeybindings(source);
			const formatting = { insertSpaces: true, tabSize: 2, eol: source.includes('\r\n') ? '\r\n' : '\n' };
			const platformKey = isMacintosh ? 'mac' : isWindows ? 'win' : 'linux';
			if (systemWide) {
				const entry = item.userBinding?.entry;
				const override = entry?.[platformKey];
				const effectiveKey = key ?? (override === undefined ? entry?.key : override);
				const parsed = effectiveKey && parseKeybinding(effectiveKey);
				if (!parsed || !toElectronAccelerator(resolveKeybinding(parsed, operatingSystem))) {
					throw new Error(localize('keybindings.systemWideInvalid', 'Record a single key combination supported by system-wide shortcuts.'));
				}
			}
			const identity = item.userBinding;
			const removal = edit.removal?.userBinding;
			// A reset may remove two entries. Verify both against the current file
			// before applying either edit, even if the command has other bindings.
			const stale = (rule: NonNullable<typeof identity>) => JSON.stringify(bindings[rule.index]) !== JSON.stringify(rule.entry);
			if ((!item.isDefault && (!identity || stale(identity))) || (removal && stale(removal))) {
				throw new Error(localize({ bundle: 'ash', key: 'keybindings.changed' }, 'This shortcut changed. Select it again before editing.'));
			}
			const write = (path: (string | number)[], value: unknown) => {
				source = applyEdits(source, setProperty(source, path, value, formatting));
			};
			let next = bindings.length;
			if (operation === 'add' || operation === 'edit' && item.isDefault) {
				write([next++], {
					key, command: item.command,
					...(item.commandArgs === undefined ? {} : { args: item.commandArgs }),
					...(when ? { when } : {}),
					...(systemWide ? { systemWide } : {}),
				});
			} else if (operation === 'edit' && identity) {
				if (key !== undefined) {
					const keyField = systemWide !== undefined && identity.entry[platformKey] !== undefined ? platformKey : 'key';
					write([identity.index, keyField], key);
				}
				write([identity.index, 'when'], when);
				if (systemWide !== undefined) write([identity.index, 'systemWide'], systemWide || undefined);
			} else if (identity) {
				const indices = removal ? [identity.index, removal.index].sort((a, b) => b - a) : [identity.index];
				for (const index of indices) write([index], undefined);
			}
			if (item.isDefault && item.command && item.resolvedKeybinding && (operation === 'edit' || operation === 'remove')) {
				const oldKey = item.defaultKey ?? getKeybindingLabel(item.resolvedKeybinding, KeybindingLabelStyle.UserSettings);
				const command = '-' + item.command;
				const condition = item.when?.serialize();
				if (!bindings.some(entry => entry.command === command && entry.key === oldKey && entry.when === condition)) {
					write([next], { key: oldKey, command, ...(condition ? { when: condition } : {}) });
				}
			}
			parseUserKeybindings(source);
			if (source === model.getValue()) {
				return;
			}
			model.pushStackElement();
			model.pushEditOperations(null, [{ range: model.getFullModelRange(), text: source }], null);
			model.pushStackElement();
			await reference.save(this.lifetime.signal);
		});
		this.pending = result.then(() => undefined, () => undefined);
		return result;
	}
}
