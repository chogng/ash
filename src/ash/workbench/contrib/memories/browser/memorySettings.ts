import { localize2 } from '../../../../nls.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { ICommandService } from '../../../../platform/commands/common/commands.js';
import { OpenSettingsCommandId } from '../../preferences/common/preferences.js';

export const OPEN_MEMORIES_COMMAND_ID = 'ash.memories.open';
export const MEMORY_SETTINGS_CATEGORY = 'memory';
export const MEMORIES_FOCUS_CONTEXT = 'memoriesFocus';

export const memorySettingsTitle = localize2({ bundle: 'ash.settings', key: 'categories.memory.label' }, 'Your Ash');

interface MemorySettingsRequest { readonly kind: 'reference'; readonly reference: string; }

export const IMemorySettingsNavigation = createServiceIdentifier<MemorySettingsNavigation>('memorySettingsNavigation');

/** Hands a chat action to the memory component in the same window's Settings. */
export class MemorySettingsNavigation {
	declare readonly _serviceBrand: undefined;
	private pending: MemorySettingsRequest | undefined;
	private focusedSave: (() => Promise<void>) | undefined;

	async open(commands: ICommandService, request?: MemorySettingsRequest): Promise<void> {
		this.pending = request;
		try {
			await commands.executeCommand(OpenSettingsCommandId, { section: MEMORY_SETTINGS_CATEGORY, jsonEditor: false });
		} finally {
			if (this.pending === request) { this.pending = undefined; }
		}
	}

	take(): MemorySettingsRequest | undefined {
		const request = this.pending;
		this.pending = undefined;
		return request;
	}

	setFocusedSave(save: () => Promise<void>): void {
		this.focusedSave = save;
	}

	clearFocusedSave(save: () => Promise<void>): void {
		if (this.focusedSave === save) { this.focusedSave = undefined; }
	}

	async save(): Promise<void> {
		await this.focusedSave?.();
	}
}
