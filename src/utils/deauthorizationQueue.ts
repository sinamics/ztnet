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
 * there is one queue for all of them. Users take turns, and so do the networks
 * of each user, so a long run in one place does not hold up the others.
 */

/** Above the one second limit, to leave room for messages that arrive unevenly. */
export const DEAUTHORIZATION_INTERVAL_MS = 1500;

type Task = () => Promise<void>;

interface QueueState {
	/** Waiting deauthorizations by user id and network id, next in line first. */
	waiting: Map<string, Map<string, Task[]>>;
	running: boolean;
	/** The last change of each member, by network and member id. */
	changes: Map<string, Promise<unknown>>;
}

// Kept on globalThis because Next.js can load this module more than once (API
// routes, cron tasks), and two queues would not keep their distance.
const holder = globalThis as unknown as { deauthorizationQueue?: QueueState };
const state = (): QueueState => {
	holder.deauthorizationQueue ??= {
		waiting: new Map(),
		running: false,
		changes: new Map(),
	};
	return holder.deauthorizationQueue;
};

/** Takes the next task out. Its user and its network go to the end of the line. */
const takeNext = (waiting: QueueState["waiting"]): Task => {
	const [userId, networks] = waiting.entries().next().value;
	const [nwid, tasks] = networks.entries().next().value;
	const task = tasks.shift();

	networks.delete(nwid);
	if (tasks.length > 0) networks.set(nwid, tasks);
	waiting.delete(userId);
	if (networks.size > 0) waiting.set(userId, networks);
	return task;
};

const run = async () => {
	const queue = state();
	if (queue.running) return;
	queue.running = true;
	try {
		while (queue.waiting.size > 0) {
			await takeNext(queue.waiting)();
			await new Promise((resolve) => {
				setTimeout(resolve, DEAUTHORIZATION_INTERVAL_MS).unref?.();
			});
		}
	} finally {
		queue.running = false;
	}
};

/** Runs `send` when it is this user's turn, and settles with its result. */
export const queueDeauthorization = <T>(
	userId: string,
	nwid: string,
	send: () => Promise<T>,
): Promise<T> => {
	const { waiting } = state();
	const result = new Promise<T>((resolve, reject) => {
		const networks = waiting.get(userId) ?? new Map<string, Task[]>();
		const tasks = networks.get(nwid) ?? [];
		tasks.push(() => send().then(resolve, reject));
		networks.set(nwid, tasks);
		waiting.set(userId, networks);
	});

	void run();
	return result;
};

/**
 * Runs the changes of one member one after another, in the order they came in.
 * Otherwise an older request that waits for its turn would win over a newer one,
 * and repeated requests would each take a turn.
 */
export const inMemberOrder = <T>(
	nwid: string,
	memberId: string,
	change: () => Promise<T>,
): Promise<T> => {
	const { changes } = state();
	const key = `${nwid}/${memberId}`;

	const previous = changes.get(key);
	const result = previous ? previous.then(change, change) : change();
	changes.set(key, result);
	const forget = () => {
		if (changes.get(key) === result) changes.delete(key);
	};
	result.then(forget, forget);
	return result;
};
