import { createServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';
import type { IAutomationDescriptor } from '../../../../services/automation/common/automation.js';
import type { ICreateAutomationOptions, IUpdateAutomationOptions } from '../../../../services/automation/common/automationService.js';

export type AutomationDialogCreateInitialValues = Partial<ICreateAutomationOptions>;

export type IShowAutomationDialogOptions = (
	| { readonly existing: IAutomationDescriptor; readonly initialValues?: never; readonly sessionMode?: never; }
	| { readonly existing?: never; readonly initialValues?: AutomationDialogCreateInitialValues; readonly sessionMode?: 'chat'; }
) & { readonly workflowLabel?: string; readonly commit?: (result: IAutomationDialogResult) => Promise<void>; };

export type IAutomationDialogResult =
	| { readonly kind: 'create'; readonly value: ICreateAutomationOptions; }
	| { readonly kind: 'update'; readonly id: string; readonly value: IUpdateAutomationOptions; };

export interface IAutomationDialogService {
	readonly _serviceBrand: undefined;
	showAutomationDialog(options: IShowAutomationDialogOptions): Promise<IAutomationDialogResult | undefined>;
}

export const IAutomationDialogService = createServiceIdentifier<IAutomationDialogService>('automationDialogService');
