import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { extUri } from '../../../../../base/common/resources.js';
import type { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import type { ArtifactWriteLease, IArtifactWriteService } from '../../../../../platform/artifactCatalog/common/artifactWrites.js';

export function canvasWriteConflict(): Error {
	return new Error(localize('sessions.canvas.writeConflict', 'This canvas is read-only. It may be open in another window or in use by a background task.'));
}

/** Retain the write lease while the canvas owns its internal directory. */
export class CanvasWriteAccess extends Disposable {
	private readonly lifetime = this._register(new MutableDisposable<DisposableStore>());
	private active?: { readonly root: URI; readonly lease?: ArtifactWriteLease; };
	private blocked = false;

	constructor(private readonly service: IArtifactWriteService | undefined, private readonly onLoss: () => void) {
		super();
	}

	get coordinated(): boolean { return !!this.service; }
	get readOnly(): boolean { return this.blocked || this.active?.lease?.valid === false; }
	get waiting(): boolean { return this.readOnly && !!this.active; }
	get generation(): ArtifactWriteLease | undefined { return this.active?.lease; }

	async reserve(resource: URI) {
		const root = extUri.normalizePath(resource.with({ path: resource.path.replace(/\/+$/u, '') }));
		const current = this.active;
		const reuse = current?.lease?.valid && extUri.isEqual(current.root, root);
		const lease = reuse ? current.lease : await this.service?.acquire(root);
		let retained = !!reuse;
		const available = () => !this.isDisposed && (!this.service || !!lease?.valid);
		const check = () => {
			if (!available()) throw canvasWriteConflict();
			return lease?.generation ? { writeGeneration: lease.generation } : {};
		};
		return {
			lease,
			check,
			adopt: () => {
				if (this.isDisposed || retained) return;
				this.blocked = !available();
				this.active = { root, lease };
				retained = true;
				const lifetime = new DisposableStore();
				if (lease) {
					lifetime.add(lease);
					lifetime.add(lease.onDidLose(() => {
						this.blocked = true;
						this.onLoss();
					}));
				}
				this.lifetime.value = lifetime;
			},
			[Symbol.dispose]: () => { if (!retained) lease?.dispose(); },
		};
	}

	suspend(): void {
		this.active = undefined;
		this.blocked = true;
		this.lifetime.clear();
	}
}
