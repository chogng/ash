import { IWorkflowCatalog } from '../../workflows/browser/workflowCatalog.js';
import { workflowScheduleLabel } from '../../workflows/browser/workflowSchedule.js';
import { addDisposableListener, getActiveElement, h } from '../../../../base/browser/dom.js';
import { HelpIcon } from '../../../../base/browser/ui/button/helpIcon.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Action } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { SchedulePicker } from './schedulePicker.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { SelectBox, type SelectOption } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { INativeChatModelPreferencesService } from '../../chat/browser/nativeChatModelPreferencesService.js';
import { codeConversationDefaultsSetting, codeConversationWorkspaceKey, readLastCodeConversationModel, resolveCodeConversationModel, type CodeConversationDefaults } from '../../../../workbench/contrib/sessions/common/codeConversationDefaults.js';
import { IProjectService, projectFolders } from '../../../../platform/projects/common/projectService.js';
import type { ModelReasoningEffort, ModelRef } from '../../../../platform/models/common/agentModels.js';
import type { ILanguageModelsService } from '../../../../workbench/contrib/chat/common/languageModels.js';
import { Emitter } from '../../../../base/common/event.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ModelPickerWidget } from '../../../../workbench/contrib/chat/browser/widget/input/modelPicker/modelPickerWidget.js';
import { findModelForChatInput, sameModel } from '../../../../workbench/contrib/chat/browser/widget/input/chatInputModelUtils.js';
import { isTaskModel, type ModelCatalogEntry } from '../../../../workbench/services/chat/common/modelCatalog.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionPrimaryProviderServices, type ISessionProviderServices } from '../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { localAutomationTimeZone, type AutomationTarget, type IAutomationSchedule } from '../../../../workbench/services/automation/common/automation.js';
import type { IAutomationProviderDescriptor } from '../../../../workbench/services/automation/common/automationService.js';
import type { IAutomationDialogResult, IShowAutomationDialogOptions } from '../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import './media/automationDialog.css';

/** One editing transaction. A rejected commit leaves the user's form and captured revision intact. */
export class AutomationDialog extends Disposable {
	private readonly form: HTMLFormElement;
	private readonly dialog: Dialog;
	private readonly name: HTMLInputElement;
	private readonly description: HTMLInputElement;
	private readonly prompt: HTMLTextAreaElement;
	private readonly chat: boolean;
	private readonly projectRoots = new Map<string, string>();
	private readonly directory?: HTMLInputElement;
	private providerId: string;
	private readonly provider?: SelectBox;
	private readonly conversation?: SelectBox;
	private model: ModelRef | undefined;
	private initialModel: ModelRef | undefined;
	private reasoningEffort: ModelReasoningEffort | undefined;
	private modelPicker?: ModelPickerWidget;
	private readonly project?: SelectBox;
	private readonly schedule: SelectBox;
	private readonly selectors: SelectBox[] = [];
	private readonly minutes: HTMLInputElement;
	private readonly hours: HTMLInputElement;
	private readonly monthDay: HTMLInputElement;
	private readonly rangeRow: HTMLElement;
	private readonly startsOn: SchedulePicker;
	private readonly endsOn: SchedulePicker;
	private readonly timezone: string;
	private readonly once: SchedulePicker;
	private readonly time: SchedulePicker;
	private readonly weekdays: HTMLInputElement[];
	private readonly days: HTMLElement;
	private readonly message: HTMLElement;
	private result: IAutomationDialogResult | undefined;

	constructor(parent: HTMLElement, private readonly options: IShowAutomationDialogOptions,
		providers: readonly IAutomationProviderDescriptor[], conversations: readonly { providerId?: string; sessionId: string; threadId: string; title: string; }[],
		defaultDirectory: string,
		@IContextKeyService contexts: IContextKeyService,
		@ISessionPrimaryProviderServices primary: ISessionProviderServices,
		@IProjectService projects: IProjectService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const document = parent.ownerDocument;
		const initial = options.existing ?? options.initialValues;
		const workflow = initial?.target?.session.type === 'workflow' ? initial.target.session : undefined;
		const chat = this.chat = !!workflow || initial?.target?.session.type === 'newChat' || options.sessionMode === 'chat';
		this.form = h(document, 'form', { className: 'ash-automation-form' });
		this.form.dataset.automationKind = workflow ? 'workflow' : chat ? 'chat' : 'code';
		this.name = this.input(this.form, localize('automations.title', 'Title'));
		this.name.maxLength = 200;
		this.description = this.input(this.form, localize('automations.description', 'Description'), false);
		this.description.maxLength = 1000;
		const composer = h(document, 'div', { className: 'ash-automation-composer' });
		this.form.append(composer);
		const promptField = h(document, 'div', { className: 'ash-automation-text-field' });
		const promptLabel = h(document, 'label', {}, localize('automations.instructions', 'Instructions'));
		promptField.append(promptLabel);
		this.prompt = this._register(new InputBox(promptField, {
			flexibleHeight: true, presentation: 'form', multiline: { sizing: 'fixed', variant: 'instructions' },
			placeholder: localize('automations.promptPlaceholder', 'Describe what the task should do'),
		})).inputElement;
		promptLabel.htmlFor = this.prompt.id = generateUuid();
		this.prompt.setAttribute('aria-required', 'true');
		this.prompt.maxLength = 100_000;
		const toolbar = h(document, 'div', { className: 'ash-automation-pickers' });
		composer.append(promptField, toolbar);
		this.providerId = initial?.target?.providerId ?? providers[0]!.id;
		// Keep explicit destinations on older tasks until the user changes them.
		const target = initial?.target;
		const explicit = target?.session.type === 'continue' || (!!target?.directory && !target.projectId);
		const canSelectHost = !chat && providers.length > 1 && !options.existing;
		const local = this.providerId === LOCAL_AGENT_HOST_PROVIDER_ID;
		const canUseLocal = !workflow && (local || canSelectHost && providers.some(item => item.id === LOCAL_AGENT_HOST_PROVIDER_ID));
		if (workflow) {
			const dest = workflow.destination;
			const details = dest?.type === 'issue' ? [dest.projectId, dest.directory] :
				dest?.type === 'session' ? [dest.team?.teamId, dest.projectId, dest.root] : [];
			const name = instantiation.getOptional(IWorkflowCatalog)?.records.get().find(record => record.workflowId === workflow.workflowId)?.definition.name;
			const label = options.workflowLabel ?? [name, workflowScheduleLabel(dest), ...details].filter(Boolean).join(' · ');
			toolbar.append(h(document, 'span', { className: 'ash-automation-workflow' }, label));
		}
		if (canUseLocal && !explicit) {
			const projectId = target?.projectId;
			if (projectId) this.projectRoots.set(projectId, target.directory);
			const available = projects.list(chat ? 'chat' : 'code').then(items => items.filter(item => !item.archived).map(item => {
				if (!chat && item.id !== projectId) {
					const folder = item.primaryFolder ?? projectFolders(item)[0];
					this.projectRoots.set(item.id, folder?.fsPath ?? '');
				}
				return { value: item.id, label: item.name };
			}));
			this.project = this.catalogPicker(toolbar, localize('automations.project', 'Project'), localize('automations.noProject', 'No project'),
				projectId ? { value: projectId, label: localize('automations.unavailableProject', 'Unavailable project') } : undefined, available);
		}
		toolbar.hidden = this.providerId !== LOCAL_AGENT_HOST_PROVIDER_ID;
		if (!chat && (!local || explicit || canSelectHost)) {
			const destination = h(document, 'div', { className: 'ash-automation-destination' });
			this.form.append(destination);
			const provider = this.provider = canSelectHost ? this.select(destination, localize('automations.provider', 'Run on'),
				providers.map(item => ({ value: item.id, label: item.label })), this.providerId) : undefined;
			const directory = this.directory = this.input(destination, localize('automations.directory', 'Directory'));
			directory.value = initial?.target?.directory ?? defaultDirectory;
			const choices = (): SelectOption[] => [
				{ value: 'new', label: localize('automations.newConversation', 'New session for each run') },
				...conversations.filter(item => item.providerId === this.providerId).map(item => ({
					value: JSON.stringify({ type: 'continue', sessionId: item.sessionId, threadId: item.threadId }), label: item.title,
				})),
			];
			const sessions = choices();
			const saved = initial?.target?.session;
			const value = saved?.type === 'continue' ? JSON.stringify({ type: saved.type, sessionId: saved.sessionId, threadId: saved.threadId }) : 'new';
			if (!sessions.some(option => option.value === value)) sessions.push({ value, label: localize('automations.savedConversation', 'Saved session') });
			const conversation = this.conversation = this.select(destination, localize('automations.conversation', 'Session'), sessions, value);
			const updateDestination = () => {
				const useProject = this.usesProjectPicker;
				directory.disabled = directory.parentElement!.hidden = conversation.element.hidden = useProject;
				toolbar.hidden = this.providerId !== LOCAL_AGENT_HOST_PROVIDER_ID;
			};
			updateDestination();
			if (provider) this._register(provider.onDidSelect(({ value }) => {
				this.providerId = value;
				directory.value = '';
				conversation.setOptions(choices());
				updateDestination();
			}));
		}
		this.reasoningEffort = initial?.target?.reasoningEffort;
		if (canUseLocal) {
			this.initialModel = this.model = initial?.target?.model;
			this.renderModelPicker(toolbar, instantiation, primary.models, !initial?.target?.model);
		}
		const timing = h(document, 'div', { className: 'ash-automation-timing' });
		const section = h(document, 'div', { className: 'ash-automation-schedule' });
		this.form.append(section);
		const label = localize('automations.schedule', 'Schedule');
		section.append(label, timing);
		this.schedule = this.select(timing, label, [
			{ value: 'interval', label: localize('automations.minutely', 'Minutely') },
			{ value: 'hourly', label: localize('automations.hourly', 'Hourly') },
			{ value: 'daily', label: localize('automations.daily', 'Daily') },
			{ value: 'weekdays', label: localize('automations.weekdays', 'Weekdays') },
			{ value: 'weekly', label: localize('automations.weekly', 'Weekly') },
			{ value: 'monthly', label: localize('automations.monthly', 'Monthly') },
			{ value: 'once', label: localize('automations.once', 'Once'), separatorBefore: true },
			{ value: 'manual', label: localize('automations.manual', 'Manual') },
		], 'daily');
		const numberRefreshers: (() => void)[] = [];
		const numberField = (name: string, max: number, initial: number, prefix: string) => {
			const field = h(document, 'div', { className: 'ash-automation-number' });
			const label = h(document, 'label', {}, prefix);
			field.append(label);
			timing.append(field);
			const step = (direction: number) => {
				input.stepUp(direction);
				input.dispatchEvent(new Event('input', { bubbles: true }));
				input.dispatchEvent(new Event('change', { bubbles: true }));
			};
			const decrease = this._register(new Action('automations.decrease', localize('automations.decrease', 'Decrease'), '', true, () => step(-1)));
			const increase = this._register(new Action('automations.increase', localize('automations.increase', 'Increase'), '', true, () => step(1)));
			decrease.icon = Lxicon.remove;
			increase.icon = Lxicon.addLarge;
			const box = this._register(new InputBox(field, {
				type: 'number', presentation: 'field', ariaLabel: name,
				leadingActions: [decrease], actions: [increase],
			}));
			box.element.classList.add('ash-automation-stepper');
			const input = box.inputElement;
			label.htmlFor = input.id = generateUuid();
			input.setAttribute('aria-required', 'true');
			input.min = '1';
			input.max = String(max);
			input.value = String(initial);
			const refresh = () => {
				const value = input.valueAsNumber;
				decrease.enabled = Number.isNaN(value) || value > 1;
				increase.enabled = Number.isNaN(value) || value < max;
			};
			this._register(addDisposableListener(input, 'input', refresh));
			numberRefreshers.push(refresh);
			return input;
		};
		const every = localize('automations.every', 'Every');
		this.minutes = numberField(localize('automations.intervalMinutes', 'Interval in minutes'), 525600, 15, every);
		this.hours = numberField(localize('automations.intervalHours', 'Interval in hours'), 8760, 1, every);
		const addUnit = (input: HTMLInputElement, singular: string, plural: string) => {
			const unit = document.createTextNode('');
			input.parentElement!.after(unit);
			const refresh = () => unit.data = input.valueAsNumber === 1 ? singular : plural;
			this._register(addDisposableListener(input, 'input', refresh));
			numberRefreshers.push(refresh);
		};
		addUnit(this.minutes, localize('automations.minute', 'minute'), localize('automations.minutes', 'minutes'));
		addUnit(this.hours, localize('automations.hour', 'hour'), localize('automations.hours', 'hours'));
		const dayLabel = localize('automations.monthDay', 'Day');
		this.monthDay = numberField(dayLabel, 31, 1, dayLabel);
		this.once = this._register(new SchedulePicker(timing, 'datetime-local', localize('automations.dateTime', 'Date and time')));
		this.days = h(document, 'div', { className: 'ash-automation-days', attributes: { role: 'group', 'aria-label': localize('automations.runOn', 'Run on') } });
		timing.append(this.days);
		const narrow = new Intl.DateTimeFormat(getNLSLanguage(), { weekday: 'narrow', timeZone: 'UTC' });
		this.weekdays = [
			localize('automations.mon', 'Mon'), localize('automations.tue', 'Tue'), localize('automations.wed', 'Wed'),
			localize('automations.thu', 'Thu'), localize('automations.fri', 'Fri'), localize('automations.sat', 'Sat'), localize('automations.sun', 'Sun'),
		].map((day, index) => {
			const label = h(document, 'label');
			const input = h(document, 'input', { attributes: { type: 'checkbox', 'aria-label': day } });
			input.value = String(index + 1);
			input.checked = index < 5;
			// 1 January 2024 was a Monday.
			label.append(input, h(document, 'span', {}, narrow.format(Date.UTC(2024, 0, index + 1))));
			this.days.append(label);
			return input;
		});
		this.time = this._register(new SchedulePicker(timing, 'time', localize('automations.time', 'Time')));
		this.time.value = '09:00';
		this.name.value = initial?.name ?? '';
		this.description.value = initial?.description ?? '';
		this.prompt.value = initial?.prompt ?? '';
		const schedule = initial?.schedule;
		const range = schedule && 'range' in schedule ? schedule.range : undefined;
		this.timezone = schedule && 'timezone' in schedule ? schedule.timezone : range?.timezone ?? localAutomationTimeZone();
		this.rangeRow = h(document, 'div', { className: 'ash-automation-range' });
		section.append(this.rangeRow);
		const dateField = (label: string, value?: string) => {
			const field = h(document, 'div', { className: 'ash-automation-text-field' });
			const caption = h(document, 'label', {}, label);
			field.append(caption);
			this.rangeRow.append(field);
			const picker = this._register(new SchedulePicker(field, 'date', label));
			caption.htmlFor = picker.input.id = generateUuid();
			picker.value = value ?? '';
			return picker;
		};
		this.startsOn = dateField(localize('automations.startsOn', 'Start'), range?.startsOn);
		this.endsOn = dateField(localize('automations.endsOn', 'End'), range?.endsOn);
		this._register(new HelpIcon(this.rangeRow,
			localize('automations.rangeHelp', 'About the date range'),
			localize('automations.rangeHint', 'The schedule above runs only within this date range.\nLeave either date blank to omit that limit.'),
		));
		const updateMinimum = () => this.endsOn.setMinimum(this.startsOn.value);
		updateMinimum();
		this._register(addDisposableListener(this.startsOn.input, 'input', updateMinimum));
		this.schedule.value = schedule?.type ?? 'daily';
		if (schedule?.type === 'interval') {
			if (schedule.minutes % 60 === 0) {
				this.schedule.value = 'hourly';
				this.hours.value = String(schedule.minutes / 60);
			} else {
				this.minutes.value = String(schedule.minutes);
			}
		}
		if (schedule?.type === 'monthly') this.monthDay.value = String(schedule.day);
		for (const refresh of numberRefreshers) refresh();
		if (schedule?.type === 'monthly' || schedule?.type === 'weekly') {
			this.time.value = [schedule.hour, schedule.minute].map(value => String(value).padStart(2, '0')).join(':');
		}
		if (schedule?.type === 'once') this.once.value = new Date(schedule.at - new Date(schedule.at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
		if (schedule?.type === 'weekly') {
			this.schedule.value = schedule.weekdays.length === 7 ? 'daily'
				: schedule.weekdays.length === 5 && [1, 2, 3, 4, 5].every(day => schedule.weekdays.includes(day)) ? 'weekdays' : 'weekly';
			for (const day of this.weekdays) day.checked = schedule.weekdays.includes(Number(day.value));
		}
		this.message = h(document, 'p', { attributes: { role: 'status', 'aria-label': localize('automations.saveStatus', 'Save status') } });
		this.form.append(this.message);
		const fields = [...this.form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')];
		const values = () => [...fields.map(field => field.type === 'checkbox' && 'checked' in field ? field.checked : field.value), ...this.selectors.map(selector => selector.value)];
		const initialValues = values();
		const title = options.existing ? localize('scheduled.edit', 'Edit scheduled task') : localize('scheduled.new', 'New task');
		this.dialog = this._register(new Dialog(parent, title,
			[options.existing ? localize('scheduled.save', 'Save') : localize('scheduled.create', 'Create'), localize('dialog.cancel', 'Cancel')],
			createWorkbenchDialogOptions({
				form: this.form, cancelId: 1,
				extraClasses: ['ash-automation-dialog'],
				modal: false,
				closeOnBackdropClick: true,
				confirmDiscard: {
					dialogService: instantiation.get(IDialogService),
					isDirty: () => !sameModel(this.model, this.initialModel) || this.reasoningEffort !== initial?.target?.reasoningEffort
						|| values().some((value, index) => value !== initialValues[index]),
				},
			}, instantiation.getOptional(IHostService))));
		this._register(contexts.createScoped(this.dialog.domNode)).createKey('sessionsAutomationDialogFocused', true);
		this._register(addDisposableListener(this.form, 'submit', event => {
			event.preventDefault();
			void this.commit();
		}));
		this._register(this.schedule.onDidSelect(() => this.updateSections()));
		this.updateSections();
	}

	async show(): Promise<IAutomationDialogResult | undefined> {
		await this.dialog.show();
		return this.result;
	}

	private async commit(): Promise<void> {
		if (this.dialog.formBusy) return;
		for (const field of this.form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[aria-required="true"]')) {
			if (!field.disabled && !field.value.trim()) {
				field.focus();
				return;
			}
		}
		if (!this.form.reportValidity()) return;
		const target = (this.options.existing ?? this.options.initialValues)?.target;
		if (target?.session.type === 'workflow' && new TextEncoder().encode(this.prompt.value.trim()).length > 4000) {
			this.message.textContent = localize('workflow.objectiveRequired', 'Enter a task of up to 4,000 bytes.');
			this.prompt.focus();
			return;
		}
		if (target?.session.type !== 'workflow' && this.providerId === LOCAL_AGENT_HOST_PROVIDER_ID && !this.model) {
			if (!this.message.textContent) this.message.textContent = localize('automations.chooseModel', 'Select a model.');
			this.modelPicker?.focus();
			return;
		}
		this.dialog.formBusy = true;
		try {
			const result = this.read();
			await this.options.commit?.(result);
			if (!this.isDisposed) {
				this.result = result;
				this.dialog.dispose();
			}
		} catch (error) {
			if (!this.isDisposed) this.message.textContent = error instanceof Error ? error.message : localize('automations.operationFailed', 'Automation operation failed.');
		} finally {
			if (!this.isDisposed && !this.dialog.isDisposed) {
				this.dialog.formBusy = false;
				const document = this.form.ownerDocument;
				if (getActiveElement(document) === document.body) this.dialog.getButton(0).focus();
			}
		}
	}

	private readSchedule(): IAutomationSchedule {
		const type = this.schedule.value;
		if (type === 'manual') return { type };
		if (type === 'once') {
			const at = new Date(this.once.value).getTime();
			if (!Number.isFinite(at) || at <= Date.now()) throw new Error(localize('automations.futureDate', 'Choose a future date and time.'));
			return { type: 'once', at };
		}
		const timezone = this.timezone;
		const startsOn = this.startsOn.value;
		const endsOn = this.endsOn.value;
		const range = startsOn || endsOn ? {
			range: { timezone, ...(startsOn && { startsOn }), ...(endsOn && { endsOn }) }
		} : {};
		if (type !== 'interval' && type !== 'hourly') {
			const [hour, minute] = this.time.value.split(':').map(Number);
			if (hour === undefined || minute === undefined) throw new Error(localize('automations.chooseTime', 'Choose a time.'));
			if (type === 'monthly') return { type, timezone, day: this.monthDay.valueAsNumber, hour, minute, ...range };
			const weekdays = type === 'daily' ? [1, 2, 3, 4, 5, 6, 7]
				: type === 'weekdays' ? [1, 2, 3, 4, 5]
					: this.weekdays.filter(day => day.checked).map(day => Number(day.value));
			if (!weekdays.length) throw new Error(localize('automations.chooseDay', 'Select at least one day.'));
			return { type: 'weekly', timezone, weekdays, hour, minute, ...range };
		} else {
			const minutes = type === 'hourly' ? this.hours.valueAsNumber * 60 : this.minutes.valueAsNumber;
			if (!Number.isInteger(minutes) || minutes < 1 || minutes > 525600) throw new Error(localize('automations.chooseInterval', 'Choose an interval between 1 and 525600 minutes.'));
			const previous = this.options.existing?.schedule;
			return {
				type: 'interval',
				...range,
				minutes,
				anchor: previous?.type === 'interval' && previous.minutes === minutes ? previous.anchor : Date.now() + minutes * 60_000
			};
		}
	}

	private get usesProjectPicker(): boolean {
		return !!this.project && this.providerId === LOCAL_AGENT_HOST_PROVIDER_ID;
	}

	private get executionDirectory(): string {
		return this.usesProjectPicker ? this.projectRoots.get(this.project!.value ?? '') ?? '' : this.directory?.value.trim() ?? '';
	}

	private read(): IAutomationDialogResult {
		const previous = (this.options.existing ?? this.options.initialValues)?.target;
		const model = this.providerId === LOCAL_AGENT_HOST_PROVIDER_ID
			? this.model
			: previous?.providerId === this.providerId ? previous.model : undefined;
		const reasoningEffort = this.providerId === LOCAL_AGENT_HOST_PROVIDER_ID ? this.reasoningEffort : previous?.reasoningEffort;
		const projectId = this.usesProjectPicker ? this.project?.value : undefined;
		const conversation = this.usesProjectPicker ? undefined : this.conversation?.value;
		const session: AutomationTarget['session'] = previous?.session.type === 'workflow' ? previous.session : this.chat ? { type: 'newChat' }
			: conversation && conversation !== 'new' ? JSON.parse(conversation) : { type: 'new' };
		const value = {
			name: this.name.value.trim(),
			description: this.description.value.trim() || undefined,
			prompt: this.prompt.value.trim(),
			enabled: (this.options.existing ?? this.options.initialValues)?.enabled ?? true,
			schedule: this.readSchedule(),
			target: {
				providerId: this.providerId,
				...(model && { model }),
				...(model && reasoningEffort && { reasoningEffort }),
				...(projectId && { projectId }),
				directory: this.executionDirectory,
				session,
			}
		};
		return this.options.existing ? { kind: 'update', id: this.options.existing.id, value } : { kind: 'create', value };
	}

	private updateSections(): void {
		const type = this.schedule.value;
		for (const [input, mode] of [[this.minutes, 'interval'], [this.hours, 'hourly'], [this.monthDay, 'monthly']] as const) {
			input.closest<HTMLElement>('.ash-automation-number')!.hidden = input.disabled = type !== mode;
		}
		const recurring = type !== 'once' && type !== 'manual';
		this.rangeRow.hidden = this.startsOn.input.disabled = this.endsOn.input.disabled = !recurring;
		this.once.input.parentElement!.hidden = this.once.input.disabled = type !== 'once';
		this.time.input.parentElement!.hidden = this.time.input.disabled = !recurring || type === 'interval' || type === 'hourly';
		this.days.hidden = type !== 'weekly';
	}

	private textField(title: string, control: HTMLInputElement): HTMLElement {
		const document = control.ownerDocument;
		const label = h(document, 'label', {}, title);
		label.htmlFor = control.id = generateUuid();
		return h(document, 'div', { className: 'ash-automation-text-field' }, label, control);
	}

	private input(parent: HTMLElement, label: string, required = true): HTMLInputElement {
		const input = h(parent.ownerDocument, 'input', { className: 'ash-text-field', attributes: { 'aria-label': label, 'aria-required': String(required) } });
		parent.append(this.textField(label, input));
		return input;
	}

	private select(parent: HTMLElement, ariaLabel: string, options: SelectOption[], selectedValue?: string): SelectBox {
		const select = this._register(new SelectBox(parent, { ariaLabel, options, selectedValue, compactIndicator: true }));
		this.selectors.push(select);
		return select;
	}

	private renderModelPicker(toolbar: HTMLElement, instantiation: IInstantiationService, models: ILanguageModelsService, useDefaults: boolean): void {
		const changed = this._register(new Emitter<void>());
		const chooseModelError = localize('automations.chooseModel', 'Select a model.');
		let catalog: readonly ModelCatalogEntry[] = [];
		let defaultVisible: readonly ModelCatalogEntry[] = [];
		let preferred: (() => ModelRef | undefined) | undefined;
		const fallbackModel = (): ModelRef | undefined => {
			for (const candidate of [preferred?.(), models.getDefaultNewChatModel(defaultVisible)]) {
				const entry = findModelForChatInput(catalog, candidate);
				if (entry && isTaskModel(entry)) return entry.model;
			}
			for (const list of [defaultVisible, catalog]) {
				for (const item of list) {
					const entry = findModelForChatInput(catalog, item.model);
					if (entry && isTaskModel(entry)) return entry.model;
				}
			}
			return undefined;
		};
		const applyDefault = () => {
			if (!preferred) return;
			this.initialModel = this.model = fallbackModel();
			if (this.model && this.message.textContent === chooseModelError) this.message.textContent = '';
			changed.fire();
		};
		if (this.project) this._register(this.project.onDidSelect(applyDefault));
		if (this.directory) this._register(addDisposableListener(this.directory, 'input', applyDefault));
		if (this.conversation) this._register(this.conversation.onDidSelect(applyDefault));
		if (this.provider) this._register(this.provider.onDidSelect(applyDefault));
		const select = (model: ModelRef | undefined, effort: ModelReasoningEffort | undefined) => {
			if (!model) return;
			preferred = undefined;
			useDefaults = false;
			this.model = model;
			this.reasoningEffort = effort;
			if (this.message.textContent === chooseModelError) this.message.textContent = '';
			changed.fire();
		};
		const picker = this.modelPicker = this._register(instantiation.createInstance(ModelPickerWidget, {
			menuOnly: true,
			onDidChangePresentation: changed.event,
			canSelectModel: () => catalog.some(isTaskModel),
			getModels: () => catalog.filter(isTaskModel),
			getSelectedModel: () => this.model,
			getSelectedModelEntry: () => findModelForChatInput(catalog, this.model),
			getSelectedReasoningEffort: () => this.reasoningEffort,
			isAutomaticModel: () => false,
			selectModel: async (model: ModelRef | undefined) => select(model, sameModel(model, this.model) ? this.reasoningEffort : undefined),
			selectReasoningEffort: async (effort: ModelReasoningEffort | undefined) => select(this.model, effort),
		}));
		picker.render(toolbar);
		let revision = 0;
		const loadError = localize('automations.catalogFailed', 'Could not load {0}.', localize('automations.model', 'Model'));
		const refresh = async () => {
			const current = ++revision;
			try {
				// Use the new conversation's visible models for preferences. Tasks can also select hidden models.
				const [items, visible] = await Promise.all([models.listModelCatalog(), useDefaults ? models.listModels() : undefined]);
				if (this.isDisposed || revision !== current) return;
				catalog = items;
				if (this.message.textContent === loadError) this.message.textContent = '';
				if (visible && items.some(isTaskModel)) {
					defaultVisible = visible;
					preferred = this.newConversationModel(instantiation, models, visible);
					useDefaults = false;
					applyDefault();
					return;
				}
			} catch {
				if (this.isDisposed || revision !== current) return;
				catalog = [];
				this.message.textContent = loadError;
			}
			changed.fire();
		};
		this._register(models.onDidChangeModels(() => void refresh()));
		void refresh();
	}

	/** Capture new-conversation preferences once. Only a change of destination can change the suggested model. */
	private newConversationModel(instantiation: IInstantiationService, models: ILanguageModelsService, visible: readonly ModelCatalogEntry[]): () => ModelRef | undefined {
		if (this.chat) {
			const model = instantiation.get(INativeChatModelPreferencesService).getDefaultNewChatModel(visible);
			return () => model;
		}
		const settings = instantiation.get(IConfigurationService).getValue<CodeConversationDefaults>(codeConversationDefaultsSetting);
		const last = readLastCodeConversationModel(instantiation.get(IStorageService), LOCAL_AGENT_HOST_PROVIDER_ID)
			?? { model: models.getDefaultNewChatModel(visible) ?? null };
		return () => {
			if (!this.usesProjectPicker && this.conversation?.value !== 'new') return undefined;
			const root = this.executionDirectory;
			const workspace = root ? codeConversationWorkspaceKey({ type: 'local', root }) : undefined;
			return resolveCodeConversationModel(settings, workspace ?? null, last).model ?? undefined;
		};
	}

	private catalogPicker(parent: HTMLElement, label: string, fallback: string, saved: SelectOption | undefined, catalog: Promise<SelectOption[]>): SelectBox {
		const defaultOption = { value: '', label: fallback };
		const picker = this.select(parent, label, saved ? [defaultOption, saved] : [defaultOption], saved?.value);
		picker.enabled = false;
		void catalog.then(options => {
			if (this.isDisposed) return;
			// An archived project must survive unrelated edits.
			if (saved && !options.some(item => item.value === saved.value)) options.unshift(saved);
			picker.setOptions([defaultOption, ...options]);
			picker.enabled = true;
		}, () => {
			if (this.isDisposed) return;
			picker.enabled = !!saved;
			this.message.textContent = localize('automations.catalogFailed', 'Could not load {0}.', label);
		});
		return picker;
	}
}
