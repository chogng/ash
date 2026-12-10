import { toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import type { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import type { ManagementFormModel } from '../common/managementForms.js';

export type ManagementHost = 'workbench' | 'sessions';

export interface ManagementSectionContribution {
	readonly id: string;
	readonly categoryId: string;
	readonly host?: ManagementHost;
	/** Load only while the section is present, including when matched by search. */
	readonly loadOnMount?: boolean;
	readonly model: SyncDescriptor<ManagementFormModel & IDisposable>;
	readonly accessibleViewProviderId: AccessibleViewProviderId;
	readonly accessibilityVerbositySettingId: AccessibilityVerbositySettingId;
}

// Declarations are realm-owned; each management opening creates and disposes its own models.
const sections = new Map<string, ManagementSectionContribution>();

export function registerManagementSection(section: ManagementSectionContribution): IDisposable {
	if (sections.has(section.id)) { throw new Error(`Management section is already registered: ${section.id}`); }
	sections.set(section.id, section);
	return toDisposable(() => sections.delete(section.id));
}

export function getManagementSections(host: ManagementHost): readonly ManagementSectionContribution[] {
	return [...sections.values()].filter(section => !section.host || section.host === host);
}
