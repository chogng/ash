import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { IGPUProcessMainService } from '../../gpu/electron-main/gpuProcessMainService.js';

export class GPUCompositingState extends Disposable {
	private readonly changes = this._register(new Emitter<boolean>());
	readonly onDidChange = this.changes.event;
	private active: boolean;

	get enabled(): boolean { return this.active; }

	constructor(@IGPUProcessMainService gpu: IGPUProcessMainService) {
		super();
		this.active = gpu.featureStatus?.gpu_compositing === 'enabled';
		this._register(gpu.onDidUpdateFeatureStatus(status => {
			const active = status?.gpu_compositing === 'enabled';
			if (active === this.active) return;
			this.active = active;
			this.changes.fire(active);
		}));
	}
}
