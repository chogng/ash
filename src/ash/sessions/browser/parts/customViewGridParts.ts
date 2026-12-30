import { Disposable } from '../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import type { ICustomViewDescriptor } from '../../../workbench/contrib/sessions/browser/customView.js';
import type { ICustomViewGridPartService } from '../../services/customView/browser/customViewGridPartService.js';
import { CustomViewGridPart } from './customViewGridPart.js';

/** Owns the window's grid part. Editor-backed views are mounted by the editor service. */
export class CustomViewGridParts extends Disposable implements ICustomViewGridPartService {
	declare readonly _serviceBrand: undefined;
	readonly mainPart: CustomViewGridPart;

	constructor(container: HTMLElement, @IInstantiationService instantiation: IInstantiationService) {
		super();
		this.mainPart = this._register(instantiation.createInstance(CustomViewGridPart, container));
	}

	setView(descriptor: ICustomViewDescriptor | undefined): void {
		this.mainPart.setView(descriptor?.ctor ? descriptor : undefined);
	}

	focusActiveView(): void {
		this.mainPart.focus();
	}
}
