import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { Event } from '../../../../base/common/event.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { IOnboardingStep, OnboardingOutcome } from './onboardingScenario.js';

export const ONBOARDING_ENABLED_CONFIG = 'onboarding.enabled';

export interface IOnboardingScenarioService {
	readonly _serviceBrand: undefined;
	/** Feature-owned inline hints share the automatic guide gates and profile state. */
	readonly onDidChangeNudges: Event<void>;
	shouldShowNudge(id: string): boolean;
	hasBeenShown(id: string): boolean;
	/** Record completion or dismissal, not simply rendering an inline hint. */
	markShown(id: string): void;
	start(): void;
	run(id: string, token?: CancellationToken): Promise<OnboardingOutcome>;
	showSteps(steps: readonly IOnboardingStep[], token: CancellationToken, scope?: string): Promise<OnboardingOutcome>;
	resetAll(): void;
}

export const IOnboardingScenarioService = createServiceIdentifier<IOnboardingScenarioService>('onboardingScenarioService');
