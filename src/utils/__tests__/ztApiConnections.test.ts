/**
 * How ztApi connects to the local ZeroTier controller. The controller answers
 * late on a reused connection and stalls when many are open, so every request
 * gets its own connection and only a few are open at a time.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { UserContext } from "~/types/ctx";

jest.mock("~/server/db", () => ({
	prisma: {
		controllerOptions: { findUnique: jest.fn().mockResolvedValue(null) },
	},
}));

const ctx = { session: { user: { id: "alice" } } } as unknown as UserContext;
const NWID = "8056c2e21c000001";
const ENV_BACKUP = { ZT_ADDR: process.env.ZT_ADDR, ZT_SECRET: process.env.ZT_SECRET };

let ztApi: typeof import("~/utils/ztApi");
let server: http.Server;
let connections = 0;
let requests = 0;
let active = 0;
let mostActive = 0;
let answering = true;

beforeAll(async () => {
	server = http.createServer((_req, res) => {
		requests++;
		active++;
		mostActive = Math.max(mostActive, active);
		if (!answering) {
			res.on("close", () => active--);
			return;
		}
		setTimeout(() => {
			active--;
			res.setHeader("Content-Type", "application/json");
			res.end("{}");
		}, 10);
	});
	server.on("connection", () => connections++);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

	process.env.ZT_ADDR = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	process.env.ZT_SECRET = "token";
	ztApi = await import("~/utils/ztApi");
});

afterAll(async () => {
	await new Promise((resolve) => server.close(resolve));
	for (const [key, value] of Object.entries(ENV_BACKUP)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

beforeEach(() => {
	connections = 0;
	requests = 0;
	mostActive = 0;
	answering = true;
});

describe("local controller connections", () => {
	it("are not reused between requests", async () => {
		await ztApi.get_network(ctx, NWID);
		await ztApi.network_update({ ctx, nwid: NWID, updateParams: {} });
		await ztApi.peers(ctx);
		await ztApi.network_delete(ctx, NWID);

		expect(requests).toBe(4);
		expect(connections).toBe(4);
	});

	it("are limited when many requests are made at once", async () => {
		await Promise.all(
			Array.from({ length: 30 }, (_, i) => ztApi.member_details(ctx, NWID, `member${i}`)),
		);

		expect(requests).toBe(30);
		expect(mostActive).toBe(5);
	});
});

describe("a local controller that does not answer", () => {
	// the real limits are 10 and 30 seconds, run them 50 times faster
	const SPEEDUP = 50;
	const DEADLINE_MS = 30_000 / SPEEDUP;

	beforeEach(() => {
		const realSetTimeout = global.setTimeout;
		jest
			.spyOn(global, "setTimeout")
			.mockImplementation(((fn: () => void, ms = 0) =>
				realSetTimeout(fn, ms >= 10_000 ? ms / SPEEDUP : ms)) as typeof setTimeout);
		const realAbortTimeout = AbortSignal.timeout.bind(AbortSignal);
		jest
			.spyOn(AbortSignal, "timeout")
			.mockImplementation((ms) => realAbortTimeout(ms / SPEEDUP));
	});

	afterEach(() => jest.restoreAllMocks());

	it.each([
		["peers", () => ztApi.peers(ctx)],
		["metrics", () => ztApi.get_controller_metrics({ ctx })],
		["network", () => ztApi.get_network(ctx, NWID)],
		["member", () => ztApi.member_details(ctx, NWID, "member")],
	])("does not lose its connections to unanswered %s requests", async (_name, call) => {
		answering = false;
		const stuck = await Promise.allSettled(Array.from({ length: 5 }, call));
		expect(stuck.every(({ status }) => status === "rejected")).toBe(true);

		answering = true;
		await expect(ztApi.get_network(ctx, NWID)).resolves.toEqual({});
	});

	it("does not collect waiting requests, and works again afterwards", async () => {
		answering = false;
		const start = Date.now();
		const results = await Promise.allSettled(
			Array.from({ length: 60 }, () => ztApi.get_network(ctx, NWID)),
		);

		expect(results.every(({ status }) => status === "rejected")).toBe(true);
		// 60 requests, 5 at a time, would take four times the deadline
		expect(Date.now() - start).toBeLessThan(DEADLINE_MS * 2);

		answering = true;
		await expect(ztApi.get_network(ctx, NWID)).resolves.toEqual({});
	});
});
