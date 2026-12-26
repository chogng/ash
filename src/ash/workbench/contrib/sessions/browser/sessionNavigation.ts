import { CancellationTokenSource, type CancellationToken } from '../../../../base/common/cancellation.js';

export type SessionNavigationIntent = 'explicit' | 'history' | 'automatic';

/** Window-local visits and traversal. The window supplies resolution and opening for each destination. */
export class SessionsNavigation<T> {
	private entries: T[] = [];
	private index = -1;
	private traversal: CancellationTokenSource | undefined;

	constructor(
		private readonly key: (entry: T) => string | undefined,
		private readonly canOpen: (entry: T) => boolean,
		private readonly open: (entry: T, previous: T, token: CancellationToken) => boolean | Promise<boolean>,
		private readonly onNavigate: () => void,
	) { }

	get current(): T | undefined { return this.entries[this.index]; }
	get canGoBack(): boolean { return this.find(-1) !== undefined; }
	get canGoForward(): boolean { return this.find(1) !== undefined; }

	cancelNavigation(): void {
		this.traversal?.cancel();
		this.traversal = undefined;
	}

	recordOpened(entry: T, intent: SessionNavigationIntent = 'automatic'): void {
		if (intent === 'explicit') this.cancelNavigation();
		if (intent === 'history' || this.traversal) return;
		const key = this.key(entry);
		this.entries = this.entries.filter(candidate => this.key(candidate) !== key);
		this.entries.push(entry);
		this.index = this.entries.length - 1;
	}

	replaceCurrent(entry: T, matches: (current: T) => boolean): boolean {
		const current = this.entries[this.index];
		if (this.traversal || current === undefined || !matches(current)) return false;
		this.entries[this.index] = entry;
		return true;
	}

	removeWhere(matches: (entry: T) => boolean): void {
		const current = this.current;
		this.entries = this.entries.filter(entry => !matches(entry));
		this.index = current === undefined ? -1 : this.entries.indexOf(current);
		if (this.index < 0) this.index = this.entries.length - 1;
	}

	restorePreviousVisits(entries: readonly T[], current: T): boolean {
		if (this.entries.length !== 0) return false;
		const index = entries.findIndex(entry => this.key(entry) === this.key(current));
		if (index < 0) return false;
		this.entries = [...entries];
		this.entries[index] = current;
		this.index = index;
		return true;
	}

	insertBeforeInitialVisit(entry: T, matches: (entry: T) => boolean): void {
		if (this.entries.length === 1 && matches(this.entries[0]!)) {
			this.entries.unshift(entry);
			this.index++;
		}
	}

	updateEntries(update: (entry: T) => T): void {
		const current = this.entries[this.index];
		const currentKey = current === undefined ? undefined : this.key(update(current));
		const byKey = new Map<string | undefined, T>();
		for (const entry of this.entries.map(update)) {
			const key = this.key(entry);
			byKey.delete(key);
			byKey.set(key, entry);
		}
		this.entries = [...byKey.values()];
		this.index = this.entries.findIndex(entry => this.key(entry) === currentKey);
	}

	goBack(): Promise<void> { return this.navigate(-1); }
	goForward(): Promise<void> { return this.navigate(1); }

	private async navigate(direction: -1 | 1): Promise<void> {
		if (this.traversal) return;
		let target = this.find(direction);
		if (target === undefined) {
			return;
		}
		const previous = this.current!;
		const originKey = this.key(previous);
		const restoreOrigin = () => {
			const index = this.entries.findIndex(entry => this.key(entry) === originKey);
			this.index = index < 0 ? this.entries.length - 1 : index;
		};
		const traversal = new CancellationTokenSource();
		this.traversal = traversal;
		using rollback = traversal.token.onCancellationRequested(restoreOrigin);
		try {
			while (target !== undefined) {
				this.index = target;
				const destination = this.entries[target]!;
				const key = this.key(destination);
				if (await this.open(destination, previous, traversal.token) || traversal.token.isCancellationRequested) {
					return;
				}
				// A destination can disappear between recording the visit and reopening it.
				// Deletion can also shift the cursor while the open is awaiting a provider.
				this.removeWhere(entry => this.key(entry) === key);
				restoreOrigin();
				target = this.find(direction);
			}
		} catch (error) {
			if (traversal.token.isCancellationRequested) return;
			restoreOrigin();
			throw error;
		} finally {
			traversal.dispose();
			if (this.traversal === traversal) {
				this.traversal = undefined;
				this.onNavigate();
			}
		}
	}

	private find(direction: -1 | 1): number | undefined {
		for (let index = this.index + direction; index >= 0 && index < this.entries.length; index += direction) {
			if (this.canOpen(this.entries[index]!)) {
				return index;
			}
		}
		return undefined;
	}
}
