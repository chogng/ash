import type { Icon } from '../../../base/common/icon.js';
import type {
	ContextKeyExpression,
} from '../../contextkey/common/contextkey.js';
import type { ICommandMetadata } from '../../commands/common/commands.js';
import type { ILocalizedString } from '../../../nls.js';
export type { ILocalizedString } from '../../../nls.js';

export type CommandActionTitle = string | ILocalizedString;

/** A localized command title with an optional menu mnemonic. */
export interface ICommandActionTitle extends ILocalizedString {
	mnemonicTitle?: string;
}

export interface ICommandActionToggleInfo {
	readonly condition: ContextKeyExpression;
	readonly icon?: Icon;
	readonly tooltip?: CommandActionTitle;
	readonly title?: CommandActionTitle;
}

/**
 * Static command presentation metadata.
 *
 * The command handler is registered separately so the same command can be
 * invoked from a toolbar, menu, keybinding, or programmatic call.
 */
export interface ICommandAction {
	readonly id: string;
	readonly title: CommandActionTitle;
	readonly category?: CommandActionTitle;
	readonly metadata?: ICommandMetadata;
	/** Optional feature tags for surfaces that display command maturity. */
	readonly tags?: readonly string[];
	readonly shortTitle?: CommandActionTitle;
	readonly tooltip?: CommandActionTitle;
	readonly icon?: Icon;
	readonly destructive?: boolean;
	readonly precondition?: ContextKeyExpression;
	readonly toggled?: ContextKeyExpression | ICommandActionToggleInfo;
}

export function commandActionLabel(title: CommandActionTitle): string {
	return typeof title === 'string' ? title : title.value;
}

export function isCommandActionToggleInfo(
	value: ContextKeyExpression | ICommandActionToggleInfo,
): value is ICommandActionToggleInfo {
	return 'condition' in value;
}
