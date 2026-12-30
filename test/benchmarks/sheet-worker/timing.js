// Benchmark-only hooks, installed before the production worker listeners.
// Drain the clock readings once after the trial. Timed replies stay untouched.
(() => {
	const send = self.postMessage.bind(self);
	const times = [];
	const begins = [];
	const steps = [];
	let received = 0;
	self.addEventListener('message', event => {
		if (event.data === 'collectTimings') {
			event.stopImmediatePropagation();
			send({ times, begins, steps });
			return;
		}
		if (event.data?.kind !== 'start' && event.data?.method !== '$start') received = performance.now();
	});
	self.postMessage = (message, transfer) => {
		if (message instanceof ArrayBuffer || message?.kind === 'result' && message.result instanceof ArrayBuffer) {
			const reply = message instanceof ArrayBuffer ? message : message.result;
			if (!transfer.includes(reply)) throw new Error('Reply packet was cloned');
			times.push(performance.now() - received);
			if (self.beginMs !== undefined) begins.push(self.beginMs);
			if (self.stepMs !== undefined) steps.push(self.stepMs);
		}
		send(message, transfer);
	};
})();
