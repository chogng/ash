import { SyncDescriptor, type Constructor } from '../../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import type { ServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';

const singletons = new Map<ServiceIdentifier<unknown>, SyncDescriptor<unknown>>();

/** Keep the editor window's registrations distinguishable from the services shared by both windows. */
export function registerEditorWindowSessionsSingleton<T>(
	id: ServiceIdentifier<T>,
	implementation: Constructor<T> | SyncDescriptor<T>,
	instantiation = InstantiationType.Delayed,
): void {
	const descriptor = implementation instanceof SyncDescriptor
		? implementation
		: new SyncDescriptor(implementation, [], instantiation === InstantiationType.Delayed);
	registerSingleton(id, descriptor);
	singletons.set(id, descriptor);
}

export function getEditorWindowSessionsSingletons(): ReadonlyMap<ServiceIdentifier<unknown>, SyncDescriptor<unknown>> {
	return singletons;
}
