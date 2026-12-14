import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { DisposableStore, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { IPluginManagementService } from '../../../../platform/extensionManagement/common/pluginManagementService.js';
import { installPluginArchive, pickPluginArchive } from '../../../../workbench/contrib/extensions/browser/pluginArchive.js';
import type { CustomizeSectionHost } from './customizeSectionRegistry.js';

export function mountPluginUpload(
	container: HTMLElement, signal: AbortSignal, plugins: IPluginManagementService, host: CustomizeSectionHost,
): IDisposable {
	const resources = new DisposableStore();
	const document = container.ownerDocument;
	const scroll = resources.add(new ScrollableElement(container, { direction: 'vertical', tabIndex: -1 }));
	scroll.element.classList.add('ash-plugin-upload-scroll');
	const page = h(document, 'section', { className: 'ash-plugin-upload ash-catalog-content' });
	const notice = h(document, 'div', { className: 'ash-plugin-upload-notice' });
	appendIcon(Lxicon.info, notice);
	notice.append(h(document, 'span', localize('customize.pluginTrust', 'Only install plugins from sources you trust. Enable the plugin and review its permissions separately after installation.')));
	const drop = h(document, 'button', { className: 'ash-plugin-upload-drop', attributes: { type: 'button' } });
	appendIcon(Lxicon.exportTray, drop);
	drop.append(h(document, 'span', localize('customize.pluginDrop', 'Drop a plugin here or click to choose a file')));
	const status = h(document, 'p', { attributes: { role: 'status' } });
	page.append(
		h(document, 'h1', localize('customize.uploadPlugin', 'Upload plugin')),
		h(document, 'p', localize('customize.pluginArchive', 'Install a plugin from a .zip or .plugin archive.')),
		notice,
		h(document, 'h2', localize({ bundle: 'ash.extensions', key: 'pluginFile' }, 'Plugin file')),
		drop,
		h(document, 'p', localize('customize.pluginManifest', 'Choose an offline release supported by Ash or a local plugin with .ash-plugin/plugin.json at its root. Files can be up to 64 MB.')),
		status,
	);
	scroll.append(page);

	const install = async (dropped?: readonly File[]) => {
		if (drop.disabled || signal.aborted) { return; }
		drop.disabled = true;
		status.textContent = '';
		status.classList.remove('error');
		try {
			const files = dropped ?? await pickPluginArchive(document, signal);
			if (!files || signal.aborted) { return; }
			status.textContent = localize('customize.pluginInstalling', 'Installing {0}…', files[0]?.name ?? '');
			const input = await installPluginArchive(plugins, files, signal);
			if (input) { await host.openInput(input); }
		} catch (error) {
			if (signal.aborted) { return; }
			status.classList.add('error');
			status.textContent = error instanceof Error ? error.message : String(error);
		} finally {
			if (!signal.aborted) {
				drop.disabled = false;
				drop.focus();
			}
		}
	};

	resources.add(addDisposableListener(drop, 'click', () => { void install(); }));
	resources.add(addDisposableListener(drop, 'dragover', event => {
		event.preventDefault();
		event.stopPropagation();
		if (!event.dataTransfer?.types.includes('Files') || drop.disabled) { return; }
		event.dataTransfer.dropEffect = 'copy';
		drop.classList.add('dragging');
	}));
	resources.add(addDisposableListener(drop, 'dragleave', () => drop.classList.remove('dragging')));
	resources.add(addDisposableListener(drop, 'drop', event => {
		event.preventDefault();
		event.stopPropagation();
		drop.classList.remove('dragging');
		if (event.dataTransfer?.files.length) { void install([...event.dataTransfer.files]); }
	}));
	return resources;
}
