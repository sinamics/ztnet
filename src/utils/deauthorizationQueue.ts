/**
 * Sends deauthorizations to the local controller one at a time, with a pause
 * after each.
 *
 * When a member is deauthorized, the controller sends the other members one
 * message about it. ZeroTier clients accept one such message per second from a
 * node (ZT_PEER_CREDENTIALS_RATE_LIMIT), and the controller does not repeat it,
 * so messages have to be further apart than that.
 *
 * The limit counts every network that a client shares with the controller, so
 * there is one queue for all of them. Networks take turns, so a long run in one
 * does not hold up the others.
 */

/** Above the one second limit, to leave room for messages that arrive unevenly. */
export const DEAUTHORIZATION_INTERVAL_MS = 1500;

interface QueueState {
	waiting: Map<string, Array<() => Promise<void>>>;
	running: boolean;
	/** The last queued deauthorization of each member, by network and member id. */
	pending: Map<string, Promise<unknown>>;
}

// Kept on globalThis because Next.js can load this module more than once (API
// routes, cron tasks), and two queues would not keep their distance.
const holder = globalThis as unknown as { deauthorizationQueue?: QueueState };
const state = (): QueueState => {
	holder.deauthorizationQueue ??= {
		waiting: new Map(),
		running: false,
		pending: new Map(),
	};
	return holder.deauthorizationQueue;
};

const memberKey = (nwid: string, memberId: string) => `${nwid}/${memberId}`;

const run = async () => {
	const queue = state();
	if (queue.running) return;
	queue.running = true;
	try {
		while (queue.waiting.size > 0) {
			const [nwid, tasks] = queue.waiting.entries().next().value;
			const task = tasks.shift();
			// Back to the end of the line, so the next network gets its turn.
			queue.waiting.delete(nwid);
			if (tasks.length > 0) queue.waiting.set(nwid, tasks);
			await task();
			await new Promise((resolve) => {
				setTimeout(resolve, DEAUTHORIZATION_INTERVAL_MS).unref?.();
			});
		}
	} finally {
		queue.running = false;
	}
};

/** Runs `send` when it is this network's turn, and settles with its result. */
export const queueDeauthorization = <T>(
	nwid: string,
	memberId: string,
	send: () => Promise<T>,
): Promise<T> => {
	const { waiting, pending } = state();
	const key = memberKey(nwid, memberId);

	const result = new Promise<T>((resolve, reject) => {
		const tasks = waiting.get(nwid) ?? [];
		tasks.push(() => send().then(resolve, reject));
		waiting.set(nwid, tasks);
	});
	pending.set(key, result);
	const forget = () => {
		if (pending.get(key) === result) pending.delete(key);
	};
	result.then(forget, forget);

	void run();
	return result;
};

/**
 * Resolves once no deauthorization of this member is waiting. Any other change
 * to the member has to wait for it, or the older request would win.
 */
export const pendingDeauthorization = async (nwid: string, memberId: string) => {
	const { pending } = state();
	const key = memberKey(nwid, memberId);
	while (pending.has(key)) await pending.get(key).catch(() => undefined);
};
