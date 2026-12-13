import './media/dictationOnboarding.css';
import { addDisposableListener, getWindow, h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { SelectBox } from '../../../../../base/browser/ui/selectbox/selectbox.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { createDecorator, IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles, defaultSelectBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { DictationConfiguration } from '../../common/constants.js';
import { CONFIGURE_DICTATION_INSTRUCTIONS_ACTION_ID } from '../actions/configureVoiceInstructionsAction.js';
import { ChatInputNoticeVariant, ChatInputNoticeWidget } from '../widget/input/chatInputNoticeWidget.js';
import { ChatInputOnboarding, type IChatInputOnboardingBanner, type IChatInputOnboardingContext, type IChatInputOnboardingHostOptions } from '../widget/input/chatInputOnboarding.js';
import { IChatSpeechToTextService } from './chatSpeechToTextService.js';
import { readDictationMicrophones } from './dictationInput.js';
import { DictationInputLevel } from './dictationMicFeedback.js';

export const SHOW_DICTATION_ONBOARDING_COMMAND = 'workbench.action.chat.showSpeechToTextIntroduction';
export const IDictationOnboardingService = createDecorator<IDictationOnboardingService>('dictationOnboardingService');

export interface IDictationOnboardingService {
	readonly _serviceBrand: undefined;
	registerHost(options: IChatInputOnboardingHostOptions): IDisposable;
	show(): boolean;
}

/** Only an explicit introduction request may start a preview. Starting dictation never opens this card. */
export class DictationOnboardingService extends Disposable implements IDictationOnboardingService {
	readonly _serviceBrand = undefined;
	private readonly onboarding: ChatInputOnboarding;

	constructor(@IInstantiationService private readonly instantiation: IInstantiationService) {
		super();
		this.onboarding = this._register(instantiation.createInstance(ChatInputOnboarding, 'dictation.introductionShown'));
	}

	registerHost(options: IChatInputOnboardingHostOptions): IDisposable {
		return this.onboarding.registerHost(options);
	}

	show(): boolean {
		return this.onboarding.show(context => this.instantiation.createInstance(DictationOnboardingBanner, context));
	}
}

class DictationOnboardingBanner extends Disposable implements IChatInputOnboardingBanner {
	private readonly notice: ChatInputNoticeWidget;
	private readonly microphone: SelectBox;
	private readonly hint: HTMLElement;
	private readonly level: HTMLElement;
	private readonly preview = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		context: IChatInputOnboardingContext,
		@ICommandService commands: ICommandService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IChatSpeechToTextService private readonly speech: IChatSpeechToTextService,
		@IContextViewService contextViews: IContextViewService,
	) {
		super();
		const title = localize('dictation.introduction.title', 'Dictation introduction');
		this.notice = this._register(new ChatInputNoticeWidget({
			container: context.container, variant: ChatInputNoticeVariant.Onboarding,
			className: 'ash-dictation-introduction', ariaLabel: title,
			onEscape: () => context.dismiss(), focusInput: context.focusInput,
		}));
		const root = this.notice.domNode;
		const document = root.ownerDocument;
		this.hint = h(document, 'p', { attributes: { role: 'status' } });
		this.level = h(document, 'div');
		const actions = h(document, 'div', { className: 'ash-dictation-introduction-actions' });
		root.append(h(document, 'strong', {}, title), h(document, 'p', {}, localize('dictation.introduction.description', 'Dictation adds spoken words to the draft. Review the text before sending.')), this.hint, this.level);
		this.microphone = this._register(new SelectBox(root, {
			options: [], ariaLabel: localize({ bundle: 'ash', key: 'dictation.microphone' }, 'Microphone'), contextViewProvider: contextViews,
		}, defaultSelectBoxStyles));
		this._register(this.microphone.onDidSelect(({ value }) => {
			void this.selectMicrophone(value).catch(onUnexpectedError);
		}));
		root.append(actions);
		const button = (label: string, onClick: () => void) => this._register(new Button(actions, {
			...defaultButtonStyles, presentation: 'secondary', label, onClick,
		}));
		button(localize('dictation.openSettings', 'Dictation settings'), () => {
			void commands.executeCommand('workbench.action.openManagement', 'dictation').catch(onUnexpectedError);
		});
		button(localize('dictation.configureInstructions', 'Configure Instructions'), () => {
			void commands.executeCommand(CONFIGURE_DICTATION_INSTRUCTIONS_ACTION_ID).catch(onUnexpectedError);
		});
		button(localize('dictation.introduction.close', 'Close introduction'), () => context.dismiss());
		this.focus();
	}

	private async selectMicrophone(id: string): Promise<void> {
		await this.configuration.updateValue(DictationConfiguration.inputDevice, id);
		if (this.speech.isBusy && !this.isDisposed) await this.speech.switchMicrophone(getWindow(this.level), id);
	}

	hasFocus(): boolean { return this.notice.hasFocus(); }
	focus(): void { this.notice.focus(); }
	announce(): void { this.notice.announce(); }

	setVisible(visible: boolean): void {
		this.notice.setVisible(visible);
		if (!visible) {
			this.microphone.hide();
			this.preview.clear();
			return;
		}
		const lifetime = new DisposableStore();
		this.preview.value = lifetime;
		const current = lifetime.add(new MutableDisposable<DisposableStore>());
		const window = getWindow(this.level);
		const refresh = () => {
			const request = new DisposableStore();
			current.value = request;
			this.microphone.enabled = false;
			const unavailable = () => {
				this.hint.textContent = localize('dictation.introduction.unavailable', 'Microphone preview unavailable. Check the input device and microphone access.');
			};
			void readDictationMicrophones(window, this.configuration).then(({ choices, selectedDeviceId, hasMicrophone }) => {
				if (request.isDisposed) return;
				this.microphone.setOptions(choices.map(choice => ({ value: choice.id, label: choice.label, disabled: choice.disconnected })));
				const deviceId = choices.find(choice => choice.id === selectedDeviceId && !choice.disconnected)?.id ?? '';
				this.microphone.value = deviceId;
				this.microphone.enabled = hasMicrophone;
				if (!hasMicrophone) {
					this.hint.textContent = localize({ bundle: 'ash', key: 'dictation.noDevicesFound' }, 'No devices found');
					return;
				}
				this.hint.textContent = localize('dictation.introduction.preview', 'Speak to check the microphone level.');
				request.add(new DictationInputLevel(this.level, this.speech, constObservable(true), deviceId, unavailable));
			}, () => { if (!request.isDisposed) unavailable(); });
		};
		lifetime.add(this.configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(DictationConfiguration.inputDevice)) refresh();
		}));
		if (window.navigator.mediaDevices) lifetime.add(addDisposableListener(window.navigator.mediaDevices, 'devicechange', refresh));
		refresh();
	}
}
