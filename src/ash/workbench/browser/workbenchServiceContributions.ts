import { type IDisposable } from '../../base/common/lifecycle.js';
import { type InstantiationService } from '../../platform/instantiation/common/instantiationService.js';
import { type ServiceIdentifier } from '../../platform/instantiation/common/instantiation.js';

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

export const enum WorkbenchServiceContributionPhase {
	BeforeExtensionActivation,
	BeforeRestore,
}

export class WorkbenchServiceContributionRegistry {
	private readonly contributions: { readonly contribution: WorkbenchServiceContribution<unknown>; readonly phase: WorkbenchServiceContributionPhase; }[] = [];

	register<T>(contribution: WorkbenchServiceContribution<T>, phase = WorkbenchServiceContributionPhase.BeforeRestore): void {
		if (this.contributions.some(candidate => candidate.contribution.service === contribution.service)) throw new Error(`Workbench service '${serviceName(contribution.service)}' was contributed more than once`);
		this.contributions.push({ contribution: contribution as WorkbenchServiceContribution<unknown>, phase });
	}

	install(context: WorkbenchServiceContributionContext, phase = WorkbenchServiceContributionPhase.BeforeRestore): void {
		const pending = this.contributions.filter(entry => entry.phase === phase).map(entry => entry.contribution);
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

export const WorkbenchServiceContributionsRegistry = new WorkbenchServiceContributionRegistry();

/** Registers services owned by a statically selected Workbench mode bundle. */
export function registerWorkbenchServiceContribution<T>(contribution: WorkbenchServiceContribution<T>, phase?: WorkbenchServiceContributionPhase): void {
	WorkbenchServiceContributionsRegistry.register(contribution, phase);
}

export function installWorkbenchServiceContributions(context: WorkbenchServiceContributionContext, phase?: WorkbenchServiceContributionPhase): void {
	WorkbenchServiceContributionsRegistry.install(context, phase);
}

function serviceName(service: ServiceIdentifier<unknown>): string {
	return service.description ?? String(service);
}
