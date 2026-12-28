import { runExclusive } from "~/utils/runExclusive";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("runExclusive", () => {
	it("runs tasks with the same key one at a time, in order", async () => {
		const events: string[] = [];
		const task = (name: string) => async () => {
			events.push(`${name} starts`);
			await tick();
			events.push(`${name} ends`);
			return name;
		};

		const results = await Promise.all([
			runExclusive("a", task("first")),
			runExclusive("a", task("second")),
		]);

		expect(results).toEqual(["first", "second"]);
		expect(events).toEqual([
			"first starts",
			"first ends",
			"second starts",
			"second ends",
		]);
	});

	it("does not make other keys wait", async () => {
		let release: () => void;
		const blocked = runExclusive(
			"a",
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		);

		await expect(runExclusive("b", async () => "done")).resolves.toBe("done");

		release();
		await blocked;
	});

	it("goes on after a task that fails", async () => {
		const failing = runExclusive("a", async () => {
			throw new Error("no");
		});
		const next = runExclusive("a", async () => "done");

		await expect(failing).rejects.toThrow("no");
		await expect(next).resolves.toBe("done");
	});
});
