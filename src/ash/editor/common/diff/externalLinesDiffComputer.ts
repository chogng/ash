import { raceCancellationError, timeout } from '../../../base/common/async.js';
import type { ILinesDiffComputerOptions } from './linesDiffComputer.js';

export type LineMatcher = (before: string, after: string, ignoreTrimWhitespace: boolean) => Uint32Array | undefined;

/** Loads one optional Rust/Wasm matcher per Worker. A trap disables that instance. */
export class ExternalLinesDiffComputer {
	private loading: Promise<LineMatcher | undefined> | undefined;
	private match: LineMatcher | undefined;

	constructor(private readonly load: () => Promise<LineMatcher>) { }

	async compute(a: string, b: string, options: ILinesDiffComputerOptions, signal: AbortSignal, started: number): Promise<Uint32Array | undefined> {
		// UTF-8 conversion would conflate lone UTF-16 surrogates with U+FFFD.
		const limit = 8 * 1024 * 1024;
		if (a.length > limit || b.length > limit || /[\ud800-\udfff]/u.test(a) || /[\ud800-\udfff]/u.test(b)) return undefined;
		if (!this.match) {
			// Keep loading in the background if the asset takes too long to arrive.
			this.loading ??= Promise.resolve().then(this.load).catch(() => undefined);
			const remaining = options.maxComputationTimeMs ? options.maxComputationTimeMs - (performance.now() - started) : Infinity;
			if (remaining <= 0) return undefined;
			const wait = timeout(Math.min(40, Math.ceil(remaining)));
			try {
				const match = await raceCancellationError(Promise.race([this.loading, wait]), signal);
				if (!match) return undefined;
				this.match = match;
			} finally {
				wait.cancel();
			}
		}
		signal.throwIfAborted();
		if (options.maxComputationTimeMs && performance.now() - started >= options.maxComputationTimeMs) return undefined;
		let packed: Uint32Array | undefined;
		try {
			packed = this.match(a, b, options.ignoreTrimWhitespace);
		} catch {
			// A trapped instance may be unusable. Keep this worker on the TS path.
			this.match = undefined;
			this.loading = Promise.resolve(undefined);
		}
		signal.throwIfAborted();
		return packed;
	}
}
