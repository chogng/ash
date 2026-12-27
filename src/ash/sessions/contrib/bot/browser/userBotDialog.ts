import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../nls.js';
import type { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions, type WorkbenchDialogHost } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { isReservedAgentBotHandle } from '../../../../workbench/contrib/sessions/common/agentBot.js';

import { changeAvatarLabel, pickAvatar } from '../../avatar/browser/avatarPicker.js';
import { renderBotAvatar } from './botAvatar.js';

export const createUserBotLabel = localize2('sessions.bots.createUserBot', 'Create Bot');
export const editUserBotLabel = localize2('sessions.bots.editUserBot', 'Edit Bot');

interface UserBotText {
	readonly name: string;
	readonly description: string;
	readonly prompt: string;
}

export async function showUserBotDialog(container: HTMLElement, token: CancellationToken, dialogs: IDialogService,
	save: (definition: UserBotText, avatar: string | null | undefined) => Promise<void>, existing?: UserBotText, currentAvatar?: string, hostService?: WorkbenchDialogHost,
): Promise<string | undefined> {
	if (token.isCancellationRequested) return undefined;
	using store = new DisposableStore();
	const document = container.ownerDocument;
	const form = h(document, 'form', { className: 'ash-user-bot-form' });
	const error = h(document, 'p', { attributes: { role: 'alert' } });
	const field = (label: string, multiline: boolean) => {
		const row = h(document, 'div', { className: 'ash-user-bot-field' });
		const title = h(document, 'label', {}, label);
		row.append(title);
		const input = store.add(new InputBox(row, {
			ariaLabel: label, inputBoxStyles: defaultInputBoxStyles, presentation: multiline ? 'form' : 'field', flexibleHeight: multiline,
			multiline: multiline ? { sizing: 'fixed', variant: 'instructions' } : undefined,
		}));
		input.inputElement.id = title.htmlFor = generateUuid();
		input.inputElement.required = true;
		form.append(row);
		return input;
	};
	let chosenAvatar: string | null | undefined;
	const avatar = store.add(new Button(form, {
		...defaultButtonStyles, label: changeAvatarLabel.value, presentation: 'secondary',
		onClick: async () => {
			const picked = await pickAvatar(container, token, chosenAvatar === undefined ? currentAvatar : chosenAvatar ?? undefined, hostService);
			if (store.isDisposed || picked === undefined) return;
			chosenAvatar = picked;
			renderBotAvatar(portrait, picked ?? undefined, Lxicon.bot);
			avatar.focus();
		},
	}));
	const portrait = h(document, 'span', { attributes: { 'aria-hidden': 'true' } });
	renderBotAvatar(portrait, currentAvatar, Lxicon.bot);
	avatar.element.prepend(portrait);
	const name = field(localize('sessions.bots.userBotName', 'Bot name'), false);
	name.inputElement.maxLength = 64;
	name.value = existing?.name ?? '';
	name.readOnly = !!existing;
	if (!existing) {
		const nameHelp = h(document, 'p', { properties: { id: generateUuid() } }, localize('sessions.bots.userBotNameHelp', 'Use lowercase letters, numbers, and hyphens. This name is used in @ mentions.'));
		name.element.after(nameHelp);
		name.inputElement.setAttribute('aria-describedby', nameHelp.id);
	}
	const description = field(localize('sessions.bots.userBotDescription', 'Description'), false);
	const prompt = field(localize('sessions.bots.userBotInstructions', 'Instructions'), true);
	description.value = existing?.description ?? '';
	prompt.value = existing?.prompt ?? '';
	form.append(error);
	let savedName: string | undefined;
	const dialog = store.add(new Dialog(container, existing ? editUserBotLabel.value : createUserBotLabel.value,
		[existing ? localize('sessions.bots.saveUserBot', 'Save') : createUserBotLabel.value, localize('dialog.cancel', 'Cancel')],
		createWorkbenchDialogOptions({
			form, cancelId: 1,
			confirmDiscard: {
				dialogService: dialogs,
				isDirty: () => savedName === undefined && (chosenAvatar !== undefined || name.value !== (existing?.name ?? '')
					|| description.value !== (existing?.description ?? '') || prompt.value !== (existing?.prompt ?? '')),
			},
		}, hostService)));
	store.add(token.onCancellationRequested(() => dialog.dispose()));
	store.add(addDisposableListener(form, 'submit', async event => {
		event.preventDefault();
		if (dialog.formBusy) return;
		const handle = existing?.name ?? name.value.trim();
		if (!existing && (!/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u.test(handle) || isReservedAgentBotHandle(handle))) {
			error.textContent = localize('sessions.bots.userBotInvalidName', 'Choose an available name that starts and ends with a lowercase letter or number.');
			name.focus();
			return;
		}
		if (!description.value.trim() || !prompt.value.trim()) {
			error.textContent = localize('sessions.bots.userBotRequired', 'Enter a description and instructions for this Bot.');
			(description.value.trim() ? prompt : description).focus();
			return;
		}
		dialog.formBusy = true;
		error.textContent = '';
		for (const input of [name, description, prompt]) input.readOnly = true;
		avatar.enabled = false;
		try {
			await save({ name: handle, description: description.value.trim(), prompt: prompt.value.trim() }, chosenAvatar);
			savedName = handle;
			dialog.dispose();
		} catch (failure) {
			if (token.isCancellationRequested) return;
			dialog.formBusy = false;
			for (const input of [name, description, prompt]) input.readOnly = false;
			name.readOnly = !!existing;
			avatar.enabled = true;
			error.textContent = toErrorMessage(failure);
			dialog.getButton(0).focus();
		}
	}));
	const result = dialog.show();
	(existing ? description : name).focus();
	await result;
	return token.isCancellationRequested ? undefined : savedName;
}
