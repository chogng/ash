import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';

export function createProjectRepositories(form: HTMLFormElement, resources: DisposableStore, initialUrls: readonly string[]) {
	const document = form.ownerDocument;
	const label = localize('symphony.repositoryUrls', 'Repository URLs');
	const group = h(document, 'div', { className: 'ash-project-form-field', attributes: { role: 'group', 'aria-label': label } });
	const fields = h(document, 'div', { className: 'ash-project-form-field' });
	const hint = h(document, 'span', { className: 'ash-project-repository-hint', attributes: { id: generateUuid() } },
		localize('symphony.repositoryUrlsHint', 'Ash saves these addresses without cloning the repositories.'));
	group.append(fields, hint);
	form.append(group);

	const rows: { input: InputBox; remove: Button; }[] = [];
	const addLabel = localize('symphony.addRepositoryUrl', 'Add repository URL');
	const add = resources.add(new Button(group, {
		...defaultButtonStyles, label: addLabel, icon: Lxicon.addLarge, presentation: 'secondary',
		onClick: () => {
			const input = appendRow('');
			updateRows();
			input.focus();
		},
	}));
	function updateRows(): void {
		fields.hidden = hint.hidden = rows.length === 0;
		rows.forEach(({ input, remove }, index) => {
			input.inputElement.setAttribute('aria-label', localize('symphony.repositoryUrlEntry', 'Repository URL {0}', index + 1));
			remove.label = localize('symphony.removeRepositoryUrl', 'Remove repository URL {0}', index + 1);
			remove.setTitle(remove.label);
		});
	}
	function appendRow(value: string): InputBox {
		const store = resources.add(new DisposableStore());
		const row = h(document, 'div', { className: 'ash-project-repository-row' });
		fields.append(row);
		store.add(toDisposable(() => row.remove()));
		const input = store.add(new InputBox(row, {
			inputBoxStyles: defaultInputBoxStyles, placeholder: 'https://github.com/owner/repo', presentation: 'form',
		}));
		input.value = value;
		input.inputElement.spellcheck = false;
		input.inputElement.inputMode = 'url';
		input.inputElement.setAttribute('aria-describedby', hint.id);
		const remove = store.add(new Button(row, {
			...defaultButtonStyles, label: '', icon: Lxicon.closeLarge, iconOnly: true, presentation: 'secondary',
			onClick: () => {
				const index = rows.findIndex(entry => entry.input === input);
				rows.splice(index, 1);
				resources.delete(store);
				store.dispose();
				updateRows();
				((rows[index] ?? rows.at(-1))?.input ?? add).focus();
			},
		}));
		rows.push({ input, remove });
		return input;
	}
	for (const url of initialUrls) appendRow(url);
	updateRows();
	return {
		element: group,
		urls: () => [...new Set(rows.map(({ input }) => input.value.trim()).filter(Boolean))],
		setEnabled: (enabled: boolean) => {
			add.enabled = enabled;
			for (const { input, remove } of rows) input.enabled = remove.enabled = enabled;
		},
	};
}
