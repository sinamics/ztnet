/**
 * How many requests one task sends to the local controller at the same time. It
 * answers a handful of connections at once, more only wait in line and keep
 * everybody else's requests waiting too.
 */
export const CONTROLLER_BATCH_SIZE = 5;

/** Like `Promise.all(items.map(fn))`, with no more than `size` calls at a time. */
export const mapInBatches = async <T, R>(
	items: T[],
	size: number,
	fn: (item: T) => Promise<R>,
): Promise<R[]> => {
	const results: R[] = [];
	for (let i = 0; i < items.length; i += size) {
		results.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
	}
	return results;
};
