const tails = new Map<string, Promise<unknown>>();

/**
 * Runs `task` after every earlier task with the same key has finished, so a
 * check and the update that depends on it are not interleaved with another
 * request. Tasks with different keys do not wait for each other. Like the rate
 * limits this covers one server process, which is how ztnet runs.
 */
export const runExclusive = async <T>(
	key: string,
	task: () => Promise<T>,
): Promise<T> => {
	const previous = tails.get(key) ?? Promise.resolve();
	const current = previous.then(task, task);
	tails.set(key, current);
	try {
		return await current;
	} finally {
		if (tails.get(key) === current) tails.delete(key);
	}
};
