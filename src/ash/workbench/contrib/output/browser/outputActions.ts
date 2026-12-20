import { DisposableMap, DisposableStore, type IDisposable } from '../../../../base/common/lifecycle.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import type { IOutputService } from '../../../services/output/common/output.js';

export function showOutputChannelCommandId(channelId: string): string {
	return `workbench.action.output.show.${channelId}`;
}

/** Channel actions live only as long as their Output channel and never add individual F1 entries. */
export function registerOutputChannelCommands(output: IOutputService): IDisposable {
	const store = new DisposableStore();
	const commands = store.add(new DisposableMap<string>());
	const update = () => {
		for (const id of commands.keys()) {
			if (!output.getChannel(id)) commands.deleteAndDispose(id);
		}
		for (const { id } of output.channels) {
			if (commands.has(id)) continue;
			const command = showOutputChannelCommandId(id);
			// External channels can have IDs outside the command registry's length limit.
			if (command.length > 256 || CommandsRegistry.hasCommand(command)) continue;
			commands.set(id, CommandsRegistry.register(command, () => output.showChannel(id, { focus: 'preserve' })));
		}
	};
	store.add(output.onDidChangeChannels(update));
	update();
	return store;
}
