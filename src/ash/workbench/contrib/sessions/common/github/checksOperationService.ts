import { type IReader, observableValue } from '../../../../../base/common/observable.js';
import { createServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';

/** Window-scoped submission guards survive disposal of the visible Checks surface. */
export interface IChecksOperationService {
	readonly _serviceBrand: undefined;
	isBlocked(key: string, reader?: IReader): boolean;
	tryStart(key: string): boolean;
	markUncertain(key: string): void;
	finish(key: string): void;
}

export const IChecksOperationService = createServiceIdentifier<IChecksOperationService>('checksOperationService');

export class ChecksOperationService extends Disposable implements IChecksOperationService {
	declare readonly _serviceBrand: undefined;
	private readonly operations = observableValue<ReadonlyMap<string, 'writing' | 'uncertain'>>(this, new Map());

	public isBlocked(key: string, reader?: IReader): boolean {
		return this.operations.read(reader).has(key);
	}

	public tryStart(key: string): boolean {
		if (this.isBlocked(key)) return false;
		this.set(key, 'writing');
		return true;
	}

	public markUncertain(key: string): void {
		this.set(key, 'uncertain');
	}

	public finish(key: string): void {
		// An unconfirmed submission must keep blocking after its original caller retires.
		if (this.operations.get().get(key) === 'writing') this.set(key, undefined);
	}

	private set(key: string, value: 'writing' | 'uncertain' | undefined): void {
		const operations = new Map(this.operations.get());
		if (value === undefined) operations.delete(key);
		else operations.set(key, value);
		this.operations.set(operations, undefined);
	}
}
