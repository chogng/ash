import {
	type Keybinding,
	type KeybindingEvent,
	matchesResolvedChord,
	normalizeLogicalKey,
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

interface KeybindingIndex {
	readonly version: number;
	readonly all: ResolvedRule[];
	readonly byKey: Map<string, ResolvedRule[]>;
	byCommand?: Map<CommandId, ResolvedRule[]>;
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
	private index?: KeybindingIndex;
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

		const candidates = this.resolvedRules(context, events[0])
			.filter(({ rule, keybinding }) =>
				keybinding.chords.length >= events.length &&
				events.every((event, index) =>
					matchesResolvedChord(keybinding.chords[index], event)
				) && (!rule.when || rule.when.evaluate(context))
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
		const index = this.getIndex();
		const bindings = (index.byCommand ?? this.indexMenuBindings(context, index)).get(command);
		// Menus display a command's shortcut even after focus leaves its scope.
		// Dispatch still checks context and conflicts in resolve().
		return (bindings?.find(({ rule }) => !rule.when || rule.when.evaluate(context)) ?? bindings?.[0])?.keybinding;
	}

	private indexMenuBindings(context: Context, index: KeybindingIndex): Map<CommandId, ResolvedRule[]> {
		const byCommand = new Map<CommandId, ResolvedRule[]>();
		const overriddenShortcuts = new Set<string>();
		for (const candidate of this.resolvedRules(context).slice().sort(compareResolvedRules)) {
			const identity = keybindingIdentity(candidate.keybinding);
			if (overriddenShortcuts.has(identity)) continue;
			// An unconditional override suppresses the older shortcut in every scope.
			if (!candidate.rule.when) overriddenShortcuts.add(identity);
			if (candidate.rule.kind !== KeybindingRuleKind.Blocker && candidate.rule.command !== undefined) {
				const command = candidate.rule.command;
				const bindings = byCommand.get(command);
				if (bindings) bindings.push(candidate);
				else byCommand.set(command, [candidate]);
			}
		}
		// Conditional removals change which defaults can override other shortcuts.
		// Only reuse the order when it is independent of the current focus.
		if (!index.all.some(({ rule }) => rule.when && removalTarget(rule) !== undefined)) index.byCommand = byCommand;
		return byCommand;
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

	invalidateKeyboardLayout(): void {
		this.index = undefined;
	}

	// Index the layout-dependent chords only. Conditions and user removals
	// are resolved against the current target even on consecutive key presses.
	private getIndex(): KeybindingIndex {
		const version = this.registry.version;
		if (this.index?.version !== version) {
			const all: ResolvedRule[] = [];
			const byKey = new Map<string, ResolvedRule[]>();
			for (const rule of this.registry.getKeybindings()) {
				const resolved = this.resolveKeybinding(rule.keybinding);
				for (const keybinding of Array.isArray(resolved) ? resolved : [resolved]) {
					const entry = { rule, keybinding };
					all.push(entry);
					const key = keybinding.chords[0]?.key;
					if (key === undefined) continue;
					const bucket = byKey.get(key);
					if (bucket) bucket.push(entry);
					else byKey.set(key, [entry]);
				}
			}
			this.index = { version, all, byKey };
		}
		return this.index;
	}

	private candidates(first?: KeybindingEvent): readonly ResolvedRule[] {
		const index = this.getIndex();
		if (!first) return index.all;
		const logical = normalizeLogicalKey(first.key);
		const candidates = index.byKey.get(logical) ?? [];
		const physical = logical === first.code ? undefined : index.byKey.get(first.code);
		return physical ? candidates.concat(physical) : candidates;
	}

	private resolvedRules(context: Context, first?: KeybindingEvent): readonly ResolvedRule[] {
		const result: ResolvedRule[] = [];
		const removals = new Map<string, Set<string>>();
		for (const candidate of this.candidates(first)) {
			const { rule, keybinding } = candidate;
			const command = removalTarget(rule);
			if (command !== undefined) {
				if (rule.when && !rule.when.evaluate(context)) continue;
				const keys = removals.get(command) ?? new Set<string>();
				keys.add(keybindingIdentity(keybinding));
				removals.set(command, keys);
			} else {
				result.push(candidate);
			}
		}
		// Negative commands remove defaults only. A user binding for the same
		// command and key can coexist with its removal, in either file order.
		if (!removals.size) return result;
		return result.filter(({ rule, keybinding }) => rule.kind !== KeybindingRuleKind.Command
			|| rule.source === KeybindingSource.User || !removals.get(rule.command)?.has(keybindingIdentity(keybinding)));
	}
}

function removalTarget(rule: IRegisteredKeybindingRule): CommandId | undefined {
	return rule.kind === KeybindingRuleKind.Command && rule.source === KeybindingSource.User && rule.command.startsWith('-')
		? rule.command.slice(1) : undefined;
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
