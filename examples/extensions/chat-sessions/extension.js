const ash = require('@ash/sdk');

// All data belongs to this activation. No network, account or workspace access.
exports.activate = context => {
	const sessions = new Map([
		['welcome', {
			title: 'Welcome to Local Echo', projectId: 'examples',
			messages: [{ id: 'intro', role: 'assistant', text: 'This conversation lives in the extension.' }],
		}],
	]);
	context.subscriptions.push(ash.chat.registerSessionProvider('local', {
		provideChatSessionItems() {
			return {
				projects: [{ id: 'examples', title: 'Example project' }],
				models: [{ id: 'echo', title: 'Echo' }, { id: 'upper', title: 'Uppercase' }],
				sessions: Array.from(sessions, ([id, { title, projectId, updatedAt }]) => ({ id, title, projectId, updatedAt })),
			};
		},
		provideChatSessionContent(id) {
			return sessions.get(id).messages;
		},
		async provideChatResponse(request, stream, token) {
			const id = request.sessionId ?? String(sessions.size);
			const session = sessions.get(id) ?? { title: request.text.slice(0, 80), projectId: request.projectId, messages: [] };
			const answer = 'Local reply — ' + (request.modelId === 'upper' ? request.text.toUpperCase() : request.text);
			for (const part of answer.match(/\S+\s*|\s+/gu)) {
				if (token.isCancellationRequested) throw new Error('Cancelled');
				await stream.markdown(part);
				await new Promise(resolve => setTimeout(resolve, 80));
			}
			if (token.isCancellationRequested) throw new Error('Cancelled');
			const index = session.messages.length;
			session.messages.push({ id: 'q' + index, role: 'user', text: request.text }, { id: 'a' + index, role: 'assistant', text: answer });
			session.updatedAt = Date.now();
			sessions.set(id, session);
			return { sessionId: id };
		},
	}));
};
