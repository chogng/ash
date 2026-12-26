import type { DisposableStore, IDisposable } from '../../../base/common/lifecycle.js';
import type { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import type { ServiceIdentifier } from '../../../platform/instantiation/common/instantiation.js';

export interface WorkbenchServiceContributionContext {
	readonly container: InstantiationService;
	readonly register: <T extends IDisposable>(value: T) => T;
	readonly blockRestorationUntil: (operation: Promise<void>) => void;
}

export interface WorkbenchServiceContribution<T> {
	readonly service: ServiceIdentifier<T>;
	readonly dependencies: readonly ServiceIdentifier<unknown>[];
	readonly install: (context: WorkbenchServiceContributionContext) => T;
}

export class WorkbenchServiceContributionRegistry {
	private readonly contributions: WorkbenchServiceContribution<unknown>[] = [];

	register<T>(contribution: WorkbenchServiceContribution<T>): void {
		if (this.contributions.some(candidate => candidate.service === contribution.service)) throw new Error(`Workbench service '${serviceName(contribution.service)}' was contributed more than once`);
		this.contributions.push(contribution as WorkbenchServiceContribution<unknown>);
	}

	install(context: WorkbenchServiceContributionContext): void {
		const pending = [...this.contributions];
		while (pending.length > 0) {
			const readyIndex = pending.findIndex(contribution => contribution.dependencies.every(dependency => context.container.has(dependency)));
			if (readyIndex < 0) {
				const unresolved = pending.map(contribution => `${serviceName(contribution.service)} <- ${contribution.dependencies.filter(dependency => !context.container.has(dependency)).map(serviceName).join(', ')}`).join('; ');
				throw new Error(`Workbench service contributions have missing or cyclic dependencies: ${unresolved}`);
			}
			const [contribution] = pending.splice(readyIndex, 1);
			const service = contribution!.install(context);
			context.container.registerInstance(contribution!.service, service);
		}
	}
}

const registry = new WorkbenchServiceContributionRegistry();

/** Declares fixture services for every window started by this test page. */
export function registerWorkbenchServiceContribution<T>(contribution: WorkbenchServiceContribution<T>): void {
	registry.register(contribution);
}

export function installWorkbenchServiceContributions(container: InstantiationService, lifetime: DisposableStore): Promise<void> {
	const ready: Promise<void>[] = [];
	registry.install({ container, register: value => lifetime.add(value), blockRestorationUntil: operation => ready.push(operation) });
	return Promise.all(ready).then(() => undefined);
}

function serviceName(service: ServiceIdentifier<unknown>): string {
	return service.description ?? String(service);
}
