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

beforeAll(async () => {
	server = http.createServer((_req, res) => {
		requests++;
		active++;
		mostActive = Math.max(mostActive, active);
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
