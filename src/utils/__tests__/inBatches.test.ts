import { mapInBatches } from "../inBatches";

describe("mapInBatches", () => {
	it("keeps the order and never runs more calls at a time than asked", async () => {
		let running = 0;
		let most = 0;
		const result = await mapInBatches([5, 1, 4, 2, 3, 0, 6], 3, async (n) => {
			running++;
			most = Math.max(most, running);
			await new Promise((resolve) => setTimeout(resolve, n));
			running--;
			return n * 10;
		});

		expect(result).toEqual([50, 10, 40, 20, 30, 0, 60]);
		expect(most).toBe(3);
	});

	it("does nothing for an empty list", async () => {
		const fn = jest.fn();
		expect(await mapInBatches([], 5, fn)).toEqual([]);
		expect(fn).not.toHaveBeenCalled();
	});

	it("stops at the first error", async () => {
		const fn = jest.fn((n: number) =>
			n === 1 ? Promise.reject(new Error("no")) : Promise.resolve(n),
		);
		await expect(mapInBatches([0, 1, 2, 3], 2, fn)).rejects.toThrow("no");
		expect(fn).toHaveBeenCalledTimes(2);
	});
});
