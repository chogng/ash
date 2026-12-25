import { toDisposable } from '../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../base/common/observable.js';
import type { ISessionHost, ISessionHostService } from '../../../services/sessions/browser/sessionHost.js';

/** Each workbench window has its own registry. Nested editors take precedence over the grid. */
export class SessionHostService implements ISessionHostService {
	private readonly elements = new Map<ISessionHost, HTMLElement | undefined>();
	readonly hosts = observableValue<readonly ISessionHost[]>(this, []);

	registerHost(host: ISessionHost, element?: HTMLElement) {
		this.elements.set(host, element);
		this.hosts.set([...this.elements.keys()]);
		return toDisposable(() => {
			this.elements.delete(host);
			this.hosts.set([...this.elements.keys()]);
		});
	}

	getFocusedHost(): ISessionHost | undefined {
		let focused: ISessionHost | undefined;
		let container: HTMLElement | undefined;
		for (const [host, element] of this.elements) {
			if (element?.contains(element.ownerDocument.activeElement) && (!container || container.contains(element))) {
				focused = host;
				container = element;
			}
		}
		return focused ?? this.hosts.get().find(host => host.kind === 'grid');
	}
}
