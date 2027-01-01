import { h } from '../../../../base/browser/dom.js';
import { Switch } from '../../../../base/browser/ui/toggle/toggle.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import type { MeetingPermission, MeetingPermissions } from '../../../../platform/call/common/callService.js';
import './media/meetingPermissions.css';

export function roomSettingsTitle(): string {
	return localize('meeting.roomSettings', 'Room settings');
}

/** Shared by the live meeting drawer and the Calls view. Only Cloud confirms a change. */
export class MeetingPermissionsEditor extends Disposable {
	readonly element: HTMLElement;
	private readonly fields: HTMLElement;
	private readonly message: HTMLElement;
	private readonly switches = new Map<MeetingPermission, Switch>();

	constructor(doc: Document, change: (key: MeetingPermission, enabled: boolean) => void) {
		super();
		const title = localize('meeting.permissions', 'Meeting permissions');
		this.fields = h(doc, 'div', { className: 'meeting-permission-fields', attributes: { role: 'group', 'aria-label': title } });
		this.message = h(doc, 'div', { attributes: { role: 'status' } });
		this.element = h(doc, 'section', { className: 'meeting-permissions' },
			h(doc, 'h3', {}, title),
			h(doc, 'p', {}, localize('meeting.permissionsScope', 'These permissions apply to all meetings in this room and take priority over the host’s settings.')),
			this.fields, this.message);
		const labels: Record<MeetingPermission, string> = {
			transcription: localize('meeting.allowTranscription', 'Allow meeting transcription'),
			minutes: localize('meeting.allowMinutes', 'Allow AI minutes'),
			questions: localize('meeting.allowQuestions', 'Allow meeting Q&A'),
			sharing: localize('meeting.allowSharing', 'Allow sharing minutes and answers to channel notes'),
		};
		for (const key of Object.keys(labels) as MeetingPermission[]) {
			this.switches.set(key, this._register(new Switch(this.fields, {
				label: labels[key], contentPlacement: 'before-control', enabled: false,
				onChange: enabled => change(key, enabled),
			})));
		}
		this.fields.append(h(doc, 'p', {}, localize('meeting.permissionsPause', 'Turning off transcription pauses it immediately. The host must resume it after it is allowed again.')));
	}

	update(permissions: MeetingPermissions | undefined, busy: boolean, error: string): void {
		this.fields.hidden = !permissions;
		for (const [key, toggle] of this.switches) {
			toggle.enabled = !!permissions;
			toggle.busy = busy;
			if (!busy) toggle.checked = permissions?.[key] ?? false;
		}
		const message = error || (permissions ? '' : localize('meeting.permissionsUnavailable', 'Meeting permissions are unavailable. Check the connection and Ash Cloud version.'));
		if (this.message.textContent !== message) this.message.textContent = message;
	}
}
