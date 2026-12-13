import {
	type Keybinding,
	type KeybindingEvent,
	matchesResolvedChord,
	type ResolvedKeybinding,
	resolveKeybinding,
} from '../../../base/common/keybindings.js';
import type { Event } from '../../../base/common/event.js';
import type {
	CommandId,
} from '../../commands/common/commands.js';
import type {
	Context,
} from '../../contextkey/common/contextkey.js';
import {
	type IRegisteredKeybindingRule,
	type KeybindingRegistry,
	KeybindingsRegistry,
	KeybindingRuleKind,
	KeybindingSource,
} from './keybindingsRegistry.js';

export enum KeybindingResolveKind {
	NoMatch = 'noMatch',
	MoreChordsNeeded = 'moreChordsNeeded',
	Command = 'command',
	Blocked = 'blocked',
	PassThrough = 'passThrough',
}

export type KeybindingResolveResult =
	| { readonly kind: KeybindingResolveKind.NoMatch; }
	| {
		readonly kind: KeybindingResolveKind.MoreChordsNeeded;
		readonly keybinding: ResolvedKeybinding;
	}
	| {
		readonly kind: KeybindingResolveKind.Command;
		readonly command: CommandId;
		readonly args: readonly unknown[];
		readonly keybinding: ResolvedKeybinding;
	}
	| {
		readonly kind: KeybindingResolveKind.Blocked;
		readonly keybinding: ResolvedKeybinding;
	}
	| {
		readonly kind: KeybindingResolveKind.PassThrough;
		readonly keybinding: ResolvedKeybinding;
	};

interface ResolvedRule {
	readonly rule: IRegisteredKeybindingRule;
	readonly keybinding: ResolvedKeybinding;
}

export interface KeybindingResolverOptions {
	readonly registry?: KeybindingRegistry;
	readonly resolveKeybinding?: (
		keybinding: Keybinding,
	) => ResolvedKeybinding | readonly ResolvedKeybinding[];
}

/**
 * Resolves command conflicts and multi-chord prefixes against one context.
 */
export class KeybindingResolver {
	private readonly registry: KeybindingRegistry;
	private readonly resolveKeybinding: (
		keybinding: Keybinding,
	) => ResolvedKeybinding | readonly ResolvedKeybinding[];

	constructor(options: KeybindingResolverOptions = {}) {
		this.registry = options.registry ?? KeybindingsRegistry;
		this.resolveKeybinding = options.resolveKeybinding ??
			((keybinding) => resolveKeybinding(keybinding));
	}

	get onDidChangeKeybindings(): Event<void> {
		return this.registry.onDidChangeKeybindings;
	}

	resolve(
		context: Context,
		events: readonly KeybindingEvent[],
	): KeybindingResolveResult {
		if (events.length === 0) {
			return { kind: KeybindingResolveKind.NoMatch };
		}

		const candidates = this.resolvedRules(context)
			.filter(({ rule, keybinding }) =>
				(!rule.when || rule.when.evaluate(context)) &&
				keybinding.chords.length >= events.length &&
				events.every((event, index) =>
					matchesResolvedChord(keybinding.chords[index], event)
				)
			)
			.sort(compareResolvedRules);
		const winner = candidates[0];
		if (!winner) return { kind: KeybindingResolveKind.NoMatch };

		if (winner.keybinding.chords.length > events.length) {
			return {
				kind: KeybindingResolveKind.MoreChordsNeeded,
				keybinding: winner.keybinding,
			};
		}
		if (winner.rule.kind === KeybindingRuleKind.Blocker) {
			return {
				kind: KeybindingResolveKind.Blocked,
				keybinding: winner.keybinding,
			};
		}
		if (winner.rule.kind === KeybindingRuleKind.PassThrough) {
			return {
				kind: KeybindingResolveKind.PassThrough,
				keybinding: winner.keybinding,
			};
		}
		return {
			kind: KeybindingResolveKind.Command,
			command: winner.rule.command,
			args: winner.rule.args ?? [],
			keybinding: winner.keybinding,
		};
	}

	lookupKeybinding(
		command: CommandId,
		context: Context,
	): ResolvedKeybinding | undefined {
		const bindings: ResolvedRule[] = [];
		const overriddenShortcuts = new Set<string>();
		for (const candidate of this.resolvedRules(context).slice().sort(compareResolvedRules)) {
			const identity = keybindingIdentity(candidate.keybinding);
			if (overriddenShortcuts.has(identity)) continue;
			// An unconditional override suppresses the older shortcut in every scope.
			if (!candidate.rule.when) overriddenShortcuts.add(identity);
			if ((candidate.rule.kind === KeybindingRuleKind.Command || candidate.rule.kind === KeybindingRuleKind.PassThrough) && candidate.rule.command === command) {
				bindings.push(candidate);
			}
		}
		// Menus display a command's shortcut even after focus leaves its scope.
		// Dispatch still checks context and conflicts in resolve().
		return (bindings.find(({ rule }) => !rule.when || rule.when.evaluate(context)) ?? bindings[0])?.keybinding;
	}

	lookupKeybindings(
		command: CommandId,
		context: Context,
	): readonly ResolvedKeybinding[] {
		return this.winningRules(context)
			.filter(({ rule }) =>
				(rule.kind === KeybindingRuleKind.Command || rule.kind === KeybindingRuleKind.PassThrough) &&
				rule.command === command
			)
			.map(({ keybinding }) => keybinding);
	}

	private winningRules(context: Context): readonly ResolvedRule[] {
		const winners = new Map<string, ResolvedRule>();
		for (
			const candidate of this.resolvedRules(context)
				.filter(({ rule }) =>
					!rule.when || rule.when.evaluate(context)
				)
				.sort(compareResolvedRules)
		) {
			const identity = keybindingIdentity(candidate.keybinding);
			if (!winners.has(identity)) winners.set(identity, candidate);
		}
		return [...winners.values()];
	}

	private resolvedRules(context: Context): readonly ResolvedRule[] {
		const result: ResolvedRule[] = [];
		const removals = new Map<string, Set<string>>();
		for (const rule of this.registry.getKeybindings()) {
			const removal = rule.kind === KeybindingRuleKind.Command && rule.source === KeybindingSource.User && rule.command.startsWith('-');
			if (removal && rule.when && !rule.when.evaluate(context)) continue;
			const resolved = this.resolveKeybinding(rule.keybinding);
			const keybindings = Array.isArray(resolved) ? resolved : [resolved];
			if (removal) {
				const command = rule.command.slice(1);
				const keys = removals.get(command) ?? new Set<string>();
				for (const binding of keybindings) keys.add(keybindingIdentity(binding));
				removals.set(command, keys);
			} else {
				for (const keybinding of keybindings) result.push({ rule, keybinding });
			}
		}
		// Negative commands remove defaults only. A user binding for the same
		// command and key can coexist with its removal, in either file order.
		if (!removals.size) return result;
		return result.filter(({ rule, keybinding }) => rule.kind !== KeybindingRuleKind.Command
			|| rule.source === KeybindingSource.User || !removals.get(rule.command)?.has(keybindingIdentity(keybinding)));
	}
}

function keybindingIdentity(keybinding: ResolvedKeybinding): string {
	return keybinding.chords.map((chord) => [
		chord.kind,
		chord.key,
		Number(chord.ctrlKey),
		Number(chord.shiftKey),
		Number(chord.altKey),
		Number(chord.metaKey),
	].join(':')).join(' ');
}

function compareResolvedRules(
	first: ResolvedRule,
	second: ResolvedRule,
): number {
	const source = (second.rule.source ?? KeybindingSource.Workbench) -
		(first.rule.source ?? KeybindingSource.Workbench);
	if (source !== 0) return source;
	const priority = (second.rule.priority ?? 0) - (first.rule.priority ?? 0);
	return priority !== 0 ? priority : second.rule.order - first.rule.order;
}
