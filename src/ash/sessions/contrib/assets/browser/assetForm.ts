import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { resourceFileName, saveResourceAs } from '../../../../workbench/browser/download.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IAssetLibraryService, type SavedAsset } from './assetLibraryService.js';

/** Used for new pasted text in the catalog and existing text or files in an editor tab. */
export function renderAssetForm(
	accessor: ServicesAccessor,
	scope: DisposableStore,
	form: HTMLElement,
	asset: Exclude<SavedAsset, { kind: 'image'; }> | undefined,
	close: (saved: boolean) => void,
	draft?: { name: string; text: string; },
	folderId?: string,
): { focus(): void; } {
	const doc = form.ownerDocument;
	const library = accessor.get(IAssetLibraryService);
	const notifications = accessor.get(INotificationService);
	const sessions = accessor.get(ISessionsService);
	const instantiation = accessor.get(IInstantiationService);
	const title = localize('sessions.assets.name', 'Asset name');
	const name = scope.add(new InputBox(form, { inputBoxStyles: defaultInputBoxStyles, placeholder: title, ariaLabel: title }));
	name.inputElement.maxLength = 200;
	name.value = asset?.title ?? draft?.name ?? '';
	const label = localize('sessions.assets.content', 'Text content');
	const text = asset && asset.kind !== 'text' ? undefined : scope.add(new InputBox(form, {
		inputBoxStyles: defaultInputBoxStyles, flexibleHeight: true, multiline: { sizing: 'fixed' }, ariaLabel: label, placeholder: label,
	}));
	if (text) text.value = asset?.kind === 'text' ? asset.text : draft?.text ?? '';
	if (draft && text) {
		scope.add(name.onDidChange(value => { draft.name = value; }));
		scope.add(text.onDidChange(value => { draft.text = value; }));
	}
	const actions = h(doc, 'div', { className: 'ash-asset-actions' });
	form.append(actions);
	if (asset?.kind === 'file') {
		scope.add(new Button(actions, {
			...defaultButtonStyles, icon: Lxicon.download, label: localize('sessions.assets.saveAs', 'Save as…'),
			onClick: () => void instantiation.invokeFunction(saveResourceAs, asset.blob, resourceFileName(asset.fileName, ''), doc)
				.catch(error => notifications.error(String(error))),
		}));
	}
	const origin = asset?.origin;
	if (origin) {
		scope.add(new Button(actions, {
			...defaultButtonStyles, presentation: 'quiet', icon: Lxicon.chatSession, label: localize('sessions.assets.source', 'Open source chat'),
			onClick: () => void sessions.openSession(origin.sessionId, origin.threadId).catch(error => notifications.error(String(error))),
		}));
	}
	const cancel = scope.add(new Button(actions, { ...defaultButtonStyles, label: localize('sessions.assets.cancel', 'Cancel'), onClick: () => close(false) }));
	const save = scope.add(new Button(actions, {
		...defaultButtonStyles, presentation: 'primary', label: localize('sessions.assets.save', 'Save'),
		onClick: async () => {
			const nextTitle = name.value.trim();
			const content = text?.value.trim() ?? '';
			save.busy = true;
			cancel.enabled = false;
			try {
				if (!asset) await library.addText(content, nextTitle, undefined, folderId);
				else await library.update(asset.kind === 'text' ? { ...asset, title: nextTitle, text: content } : { ...asset, title: nextTitle });
				if (!scope.isDisposed) close(true);
			} catch (error) {
				notifications.error(String(error));
				save.busy = false;
				cancel.enabled = true;
			}
		},
	}));
	const validate = () => { save.enabled = (!asset || !!name.value.trim()) && (!text || !!text.value.trim()); };
	scope.add(name.onDidChange(validate));
	if (text) scope.add(text.onDidChange(validate));
	validate();
	scope.add(addDisposableListener(form, 'keydown', event => {
		if (event.key === 'Escape' && cancel.enabled) { stopEvent(event); close(false); }
	}));
	return asset ? name : text!;
}
