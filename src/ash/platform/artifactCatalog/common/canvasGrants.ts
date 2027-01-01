import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';
import type { CanvasGrantParams } from '../../../../../.build/protocol/typescript/index.js';

export type { CanvasGrantAsset, CanvasLibraryChange } from '../../../../../.build/protocol/typescript/index.js';

export const ICanvasGrants = createServiceIdentifier<ICanvasGrants>('canvasGrants');

/** Optional desktop mirror of an explicit selection, scoped to a saved binding. */
export interface ICanvasGrants {
	readonly _serviceBrand: undefined;
	readonly available: boolean;
	update(params: CanvasGrantParams): Promise<void>;
}
