import { RunOnceScheduler } from '../../../../base/common/async.js';
import { toError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IWebWorkerClient, WebWorkerClientPort } from '../../../../base/common/worker/webWorker.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { WebWorkerDescriptor } from '../../../../platform/webWorker/browser/webWorkerDescriptor.js';
import { IWebWorkerService } from '../../../../platform/webWorker/browser/webWorkerService.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import type { InputChanges } from '../common/sheetCells.js';
import { cellAddress, cellKey } from '../common/sheetDependencies.js';
import { displayScalar, isNumeric, type OrderedColumns, type SheetCalculation, type SheetValues } from '../common/sheetFormula.js';
import type { Scalar } from '../common/sheetFunctionRuntime.js';
import type { SheetReply, SheetUpdate } from '../common/sheetWorkerProtocol.js';
import { cellName, type Worksheet } from '../common/worksheet.js';
import { readSheetDelta, sheetMagic, SheetPackets, type SheetNumberRun, type SheetRequest } from '../common/sheetPacket.js';

type SheetPort = Pick<IWebWorkerClient<{ $calculate(input: SheetUpdate): Promise<SheetReply>; }>, 'onDidFail' | 'ensureAvailable' | 'proxy' | 'dispose' | typeof Symbol.dispose>;

/** The dedicated worker accepts exactly one transaction at a time. The
 * outstanding promise identifies its reply, including across idle reuse. */
export class PackedSheetPort extends Disposable implements SheetPort {
	private static compilation?: Promise<WebAssembly.Module>;
	private readonly packets = new SheetPackets();
	private readonly failure = this._register(new Emitter<Error>());
	readonly onDidFail = this.failure.event;
	readonly proxy = this;
	private pending?: { resolve(value: ArrayBuffer): void; reject(error: Error): void; };
	private error?: Error;

	constructor(private readonly port: WebWorkerClientPort) {
		super();
		this._register(port);
		this._register(port.onFailure(error => this.fail(toError(error))));
		this._register(port.onMessage(reply => {
			if (!this.pending || !(reply instanceof ArrayBuffer) || reply.byteLength < 16
				|| new DataView(reply).getUint32(0, true) !== sheetMagic) {
				this.fail(new Error('Invalid sheet worker reply'));
				return;
			}
			const { resolve } = this.pending;
			this.pending = undefined;
			resolve(reply);
		}));
		this._register(toDisposable(() => {
			this.pending?.reject(new Error('Sheet worker disposed'));
			this.pending = undefined;
		}));
	}

	/** Compile alongside worker script loading. The worker can still fetch
	 * its own module when the host cannot compile or clone one. */
	static start(port: WebWorkerClientPort): PackedSheetPort {
		const client = new PackedSheetPort(port);
		void client.preload();
		return client;
	}

	private async preload(): Promise<void> {
		try {
			const url = new URL('../../../../../../.build/sheet-calc/web/ash_sheet_calc_bg.wasm', import.meta.url);
			// Module code is immutable. Instances and sheet data still belong to
			// individual workers, including when several sheets open together.
			const module = await (PackedSheetPort.compilation ??= WebAssembly.compileStreaming(fetch(url)).catch(error => {
				PackedSheetPort.compilation = undefined;
				throw error;
			}));
			if (!this.isDisposed) this.port.send({ kind: 'start', module });
		} catch {
			if (this.isDisposed) return;
			try {
				this.port.send({ kind: 'start' });
			} catch (error) {
				this.fail(toError(error));
			}
		}
	}

	private fail(error: Error): void {
		if (this.error || this.isDisposed) return;
		this.error = error;
		this.pending?.reject(error);
		this.pending = undefined;
		this.failure.fire(error);
	}

	ensureAvailable(): void {
		this.assertNotDisposed();
		if (this.error) throw this.error;
	}

	$calculate(update: SheetUpdate): Promise<ArrayBuffer> {
		this.ensureAvailable();
		if (this.pending) throw new Error('Pending sheet calculation');
		const packet = this.packets.encode(update);
		const request: SheetRequest = update.kind === 'open'
			? { packet, metadata: { names: update.names, merges: update.merges } }
			: packet;
		return new Promise((resolve, reject) => {
			this.pending = { resolve, reject };
			try {
				this.port.send(request, [packet]);
			} catch (error) {
				this.fail(toError(error));
			}
		});
	}
}

export const ISheetWorkerStartup = createServiceIdentifier<SheetWorkerStartup>('sheetWorkerStartup');

/** Start loading the runtime alongside the draft. The spare owns no worksheet
 * data and expires if the editor only needs local calculation. */
export class SheetWorkerStartup extends Disposable {
	private readonly spare = this._register(new MutableDisposable<SheetPort>());
	private readonly expiry = this._register(new RunOnceScheduler(() => this.spare.clear(), 30_000));
	readonly onWillReleaseWorkers: Event<void>;

	constructor(
		@IWebWorkerService private readonly workers: IWebWorkerService,
		@ILifecycleService lifecycle: Pick<ILifecycleService, 'onDidRetainWindow'>,
	) {
		super();
		this.onWillReleaseWorkers = lifecycle.onDidRetainWindow ?? Event.None;
		this._register(this.onWillReleaseWorkers(() => {
			this.expiry.cancel();
			this.spare.clear();
		}));
	}

	private create(): SheetPort {
		return PackedSheetPort.start(this.workers.createWorkerPort(new WebWorkerDescriptor({
			label: 'ash-sheet-calculation',
			createWorker: () => new Worker(new URL('./sheetCalculationWorkerMain.ts', import.meta.url), { type: 'module', name: 'ash-sheet-calculation' }),
		})));
	}

	prepare(): void {
		try {
			this.spare.value ??= this.create();
			this.expiry.schedule();
		} catch { /* Speculative startup must never prevent a draft from opening. */ }
	}

	take(): SheetPort {
		this.expiry.cancel();
		return this.spare.clearAndLeak() ?? this.create();
	}
}

// The run keeps its original row pitch when later edits grow the sheet.
function runIndex(run: SheetNumberRun, row: number, column: number): number {
	if (column >= run.width) return -1;
	const index = (row * run.width + column - run.first) / run.step;
	return Number.isInteger(index) && index >= 0 && index < run.numbers.byteLength / 8 ? index : -1;
}

/** Last complete result set. It has no reference to the worker or editor. */
export class SheetResults implements SheetValues {
	private readonly values = new Map<number, Scalar>();
	private run?: SheetNumberRun;
	private readonly overrides = new Map<number, Scalar | undefined>();
	private readonly spills = new Map<number, Set<number>>();
	private hadSpills = false;
	private staged?: Map<number, Scalar | undefined>;
	private height = 0;
	private width = 0;

	constructor(private readonly sheet: Worksheet) { }

	/** A complete numeric run cannot introduce or remove spill cells. */
	get numericRunOnly(): boolean {
		return !!this.run && this.run.numbers.byteLength >= 1024 * 8 && !this.hadSpills && !this.values.size && !this.overrides.size
			&& this.height === this.sheet.rows.length && this.width === this.sheet.rows[0].length;
	}

	get rowCount(): number { return Math.max(this.height, this.sheet.rows.length); }
	get columnCount(): number { return Math.max(this.width, this.sheet.rows[0].length); }
	spilledColumns(row: number): Iterable<number> | undefined { return this.spills.get(row); }

	display(row: number, column: number, percent = false): string {
		const raw = this.sheet.rows[row]?.[column] ?? '';
		if (raw.startsWith('=')) {
			if (this.sheet.numberFormats?.[cellName({ row, column })]?.kind === 'text') return raw;
			const value = this.formulaValue(row, column);
			return value === undefined ? '…' : displayScalar(value, percent);
		}
		if (!raw) {
			const value = this.values.get(-cellKey(row, column) - 1);
			if (value !== undefined) return displayScalar(value, percent);
		}
		if (!percent || this.sheet.numberFormats?.[cellName({ row, column })]?.kind === 'text') return raw;
		return displayScalar(isNumeric(raw) ? Number(raw) : raw || null, true);
	}

	private formulaValue(row: number, column: number): Scalar | undefined {
		if (this.run) {
			const index = runIndex(this.run, row, column);
			if (index >= 0) return this.overrides.has(index) ? this.overrides.get(index) : this.run.numbers.getFloat64(index * 8, true);
		}
		return this.values.get(cellKey(row, column));
	}

	// Replace a matching large run in constant time. Different layouts and
	// deferred replies must respect the order of earlier sparse updates.
	private readonly acceptRun = (next: SheetNumberRun): boolean => {
		const run = this.run;
		if (!run && this.values.size > 0) return false;
		if (run && (run.width !== next.width || run.first !== next.first || run.step !== next.step
			|| run.numbers.byteLength !== next.numbers.byteLength)) return false;
		this.run = next;
		this.overrides.clear();
		return true;
	};

	/** Superseded replies still form the base of the next delta. Retain at
	 * most one unpublished value per coordinate until the worker catches up. */
	apply(reply: SheetReply, defer = false): void {
		// Removing a spill also needs the layout pass that clears its old labels.
		if (!defer) this.hadSpills = this.spills.size > 0;
		if (defer) this.staged ??= new Map();
		else if (this.staged) {
			const staged = this.staged;
			this.staged = undefined;
			for (const [key, value] of staged) this.write(key, value);
		}
		if (reply instanceof ArrayBuffer) {
			if (new DataView(reply).getUint32(0, true) === sheetMagic) {
				const { height, width } = readSheetDelta(reply, (key, value) => this.write(key, value), defer ? undefined : this.acceptRun);
				if (!defer) {
					this.height = height;
					this.width = width;
				}
				return;
			}
			const pairs = new Float64Array(reply);
			if (!defer) {
				this.height = pairs[0];
				this.width = pairs[1];
			}
			for (let i = 2; i < pairs.length; i += 2) this.write(pairs[i], pairs[i + 1]);
		} else {
			if (!defer) {
				this.height = reply.height;
				this.width = reply.width;
			}
			for (let i = 0; i < reply.keys.length; i++) this.write(reply.keys[i], reply.values[i]);
		}
	}

	private write(key: number, value: Scalar | undefined): void {
		if (this.staged) {
			this.staged.set(key, value);
			return;
		}
		if (this.run && key >= 0) {
			const { row, column } = cellAddress(key);
			const index = runIndex(this.run, row, column);
			if (index >= 0) {
				// The transferred run is owned by this result set. Updating it in
				// place keeps a numeric edit on the mounted-label refresh path.
				if (typeof value === 'number' && Number.isFinite(value)) {
					this.run.numbers.setFloat64(index * 8, value, true);
					this.overrides.delete(index);
				} else this.overrides.set(index, value);
				return;
			}
		}
		if (value === undefined) this.values.delete(key);
		else this.values.set(key, value);
		if (key >= 0) return;
		const { row, column } = cellAddress(-key - 1);
		const columns = this.spills.get(row);
		if (value !== undefined) {
			if (columns) columns.add(column);
			else this.spills.set(row, new Set([column]));
		} else if (columns?.delete(column) && !columns.size) this.spills.delete(row);
	}
}

/** Recognize complete pastes even when invalidations arrive out of order.
 * Duplicate coordinates or holes must stay on the sparse path. */
function blockUpdate(rows: string[][], changes: InputChanges): SheetUpdate | undefined {
	let top = 0, left = 0, columns = rows[0].length;
	// A full grid has only one possible bounding box. Still check every
	// coordinate below so duplicates and out-of-grid edits stay sparse.
	if (changes.length !== rows.length * columns) {
		top = rows.length;
		left = columns;
		let bottom = -1, right = -1;
		for (const { row, column } of changes) {
			top = Math.min(top, row);
			left = Math.min(left, column);
			bottom = Math.max(bottom, row);
			right = Math.max(right, column);
		}
		columns = right - left + 1;
		if ((bottom - top + 1) * columns !== changes.length) return undefined;
	}
	const values = new Array<string>(changes.length);
	for (const { row, column } of changes) {
		if (row < 0 || column < 0 || row >= rows.length || column >= rows[0].length) return undefined;
		const index = (row - top) * columns + column - left;
		if (values[index] !== undefined) return undefined;
		values[index] = rows[row][column];
	}
	return { kind: 'block', top, left, columns, values };
}

/** One request at a time. Edits made during computation are coalesced by address. */
export class SheetWorkerClient extends Disposable {
	readonly results: SheetResults;
	private readonly transport = this._register(new MutableDisposable<SheetPort>());
	private readonly edited = new Set<number>();
	private batch?: { changes: InputChanges; ordered?: OrderedColumns; };
	private height = 0;
	private width = 0;
	private formats: Worksheet['numberFormats'];
	private opening = true;
	private dirty = true;
	private running = false;

	constructor(readonly calculation: SheetCalculation, private readonly sheet: Worksheet,
		private readonly client: SheetPort, private readonly updated: () => void,
		private readonly failed: () => void) {
		super();
		this.transport.value = client;
		this.results = new SheetResults(sheet);
		this._register(toDisposable(calculation.onInputsChanged((changes, ordered) => {
			this.dirty = true;
			if (this.opening) return;
			if (!this.batch && !this.edited.size && changes.length >= 256) this.batch = { changes, ordered };
			else {
				if (this.batch) this.collect(this.batch.changes);
				this.batch = undefined;
				this.collect(changes);
			}
		})));
		this._register(client.onDidFail(() => this.failed()));
	}

	get busy(): boolean { return this.dirty || this.running; }

	/** Only an idle worker can accept a fresh snapshot without racing a prior batch. */
	detach(): SheetPort | undefined {
		return this.busy ? undefined : this.transport.clearAndLeak();
	}

	schedule(): void {
		if (this.running || !this.dirty || this.isDisposed) return;
		this.running = true;
		queueMicrotask(() => void this.run());
	}

	private collect(changes: InputChanges): void {
		for (const { row, column } of changes) this.edited.add(cellKey(row, column));
	}

	private request(): SheetUpdate {
		const { rows, namedRanges, merges, numberFormats } = this.sheet;
		if (this.batch) {
			const batch = this.batch;
			this.batch = undefined;
			if (numberFormats === this.formats && batch.ordered?.templates && rows.length >= this.height && rows[0].length >= this.width) {
				this.height = rows.length;
				this.width = rows[0].length;
				return { kind: 'columns', rows, ...batch.ordered };
			}
			if (numberFormats === this.formats && rows.length === this.height && rows[0].length === this.width) {
				if (batch.ordered && batch.changes.length === rows.length * batch.ordered.columns) {
					return { kind: 'columns', rows, ...batch.ordered };
				}
				const block = blockUpdate(rows, batch.changes);
				if (block) return block;
			}
			this.collect(batch.changes);
		}
		this.height = rows.length;
		this.width = rows[0].length;
		this.formats = numberFormats;
		if (this.opening) {
			this.opening = false;
			const text = Object.keys(numberFormats ?? {}).filter(key => numberFormats![key].kind === 'text');
			return { kind: 'open', rows, names: namedRanges, merges, text, ...this.calculation.openingColumns };
		}
		const keys = [], values = [];
		for (const key of this.edited) {
			const address = cellAddress(key);
			if (address.row >= this.height || address.column >= this.width) continue;
			keys.push(numberFormats?.[cellName(address)]?.kind === 'text' ? -key - 1 : key);
			values.push(rows[address.row]?.[address.column] ?? '');
		}
		return { kind: 'edit', height: rows.length, width: rows[0].length, keys, values };
	}

	private async run(): Promise<void> {
		try {
			while (this.dirty && !this.isDisposed) {
				const request = this.request();
				this.dirty = false;
				this.edited.clear();
				const reply = await this.client.proxy.$calculate(request);
				if (this.isDisposed) return;
				this.results.apply(reply, this.dirty);
			}
		} catch {
			if (!this.isDisposed) this.failed();
			return;
		}
		if (this.isDisposed) return;
		this.calculation.publish(this.results);
		this.running = false;
		this.updated();
	}
}
