/**
 * Changes that take away a member's access are sent to the local controller one
 * at a time with a pause after each, see deauthorizationQueue.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { UserContext } from "~/types/ctx";

jest.mock("~/server/db", () => ({
	prisma: {
		controllerOptions: { findUnique: jest.fn().mockResolvedValue(null) },
	},
}));

const contextOf = (id: string) =>
	({ session: { user: { id } } }) as unknown as UserContext;
const ctx = contextOf("alice");
const NET_A = "8056c2e21c00000a";
const NET_B = "8056c2e21c00000b";
const NET_C = "8056c2e21c00000c";
const ENV_BACKUP = { ZT_ADDR: process.env.ZT_ADDR, ZT_SECRET: process.env.ZT_SECRET };

let ztApi: typeof import("~/utils/ztApi");
let queue: typeof import("~/utils/deauthorizationQueue");
let server: http.Server;
/** Every change that reached the controller, in order. */
let sent: Array<{ what: string; at: number }> = [];
let authorized: Record<string, boolean> = {};
let failNext = false;

beforeAll(async () => {
	server = http.createServer(async (req, res) => {
		let body = "";
		for await (const chunk of req) body += chunk;
		const [, , , nwid, , memberId] = req.url.split("/");
		const key = `${nwid.slice(-1)}:${memberId}`;
		res.setHeader("Content-Type", "application/json");
		if (req.method !== "GET") {
			const change = req.method === "DELETE" ? "delete" : JSON.parse(body).authorized;
			sent.push({ what: `${key} ${change}`, at: Date.now() });
			if (failNext) {
				failNext = false;
				res.statusCode = 500;
				return res.end("{}");
			}
			if (typeof change === "boolean") authorized[key] = change;
		}
		res.end(JSON.stringify({ id: memberId, authorized: authorized[key] ?? true }));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

	process.env.ZT_ADDR = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	process.env.ZT_SECRET = "token";
	ztApi = await import("~/utils/ztApi");
	queue = await import("~/utils/deauthorizationQueue");
});

afterAll(async () => {
	await new Promise((resolve) => server.close(resolve));
	for (const [key, value] of Object.entries(ENV_BACKUP)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

beforeEach(async () => {
	// Let the pause after the previous test's last deauthorization run out.
	await new Promise((r) => setTimeout(r, queue.DEAUTHORIZATION_INTERVAL_MS + 100));
	sent = [];
	authorized = {};
	failNext = false;
});

const set = (nwid: string, memberId: string, value: boolean, user = ctx) =>
	ztApi.member_update({
		ctx: user,
		nwid,
		memberId,
		updateParams: { authorized: value },
	});
const order = () => sent.map(({ what }) => what);

describe("deauthorizing members", () => {
	it("keeps its distance, also between networks and for deleted members", async () => {
		await Promise.all([
			set(NET_A, "m1", false),
			set(NET_B, "m1", false),
			ztApi.member_delete({ ctx, nwid: NET_A, memberId: "m2", central: false }),
		]);

		expect(sent).toHaveLength(3);
		for (let i = 1; i < sent.length; i++) {
			// Timers can fire a few milliseconds early.
			expect(sent[i].at - sent[i - 1].at).toBeGreaterThanOrEqual(
				queue.DEAUTHORIZATION_INTERVAL_MS - 20,
			);
		}
	});

	it("lets networks take turns", async () => {
		const first = [set(NET_A, "m1", false), set(NET_A, "m2", false)];
		await new Promise((resolve) => setTimeout(resolve, 200));
		await Promise.all([...first, set(NET_A, "m3", false), set(NET_B, "m1", false)]);

		expect(order().indexOf("b:m1 false")).toBeLessThan(order().indexOf("a:m3 false"));
	});

	it("lets users take turns, however many networks they have", async () => {
		const alice = [set(NET_A, "m1", false), set(NET_B, "m1", false)];
		alice.push(set(NET_A, "m2", false));
		await new Promise((resolve) => setTimeout(resolve, 200));
		await Promise.all([...alice, set(NET_C, "m1", false, contextOf("bob"))]);

		// After the one being sent and at most one more of the other user.
		expect(order().indexOf("c:m1 false")).toBeLessThanOrEqual(2);
		for (let i = 1; i < sent.length; i++) {
			expect(sent[i].at - sent[i - 1].at).toBeGreaterThanOrEqual(
				queue.DEAUTHORIZATION_INTERVAL_MS - 20,
			);
		}
	});

	it("takes one turn for repeated requests for one member", async () => {
		const started = Date.now();
		await Promise.all([
			set(NET_A, "m1", false),
			set(NET_A, "m1", false),
			set(NET_A, "m1", false),
			ztApi.member_delete({ ctx, nwid: NET_A, memberId: "m1", central: false }),
		]);

		// Every request is still sent, so the deletion is not lost.
		expect(order()).toEqual(["a:m1 false", "a:m1 false", "a:m1 false", "a:m1 delete"]);
		expect(Date.now() - started).toBeLessThan(queue.DEAUTHORIZATION_INTERVAL_MS);
	});

	it("waits for a new turn when the first request for a member failed", async () => {
		failNext = true;
		const results = await Promise.allSettled([
			set(NET_A, "m1", false),
			set(NET_A, "m1", false),
		]);

		expect(results.map(({ status }) => status)).toEqual(["rejected", "fulfilled"]);
		expect(sent[1].at - sent[0].at).toBeGreaterThanOrEqual(
			queue.DEAUTHORIZATION_INTERVAL_MS - 20,
		);
	});

	it("does not hold up other changes or members without access", async () => {
		authorized = { "a:m2": false, "a:m3": false };
		const started = Date.now();
		await set(NET_A, "m1", false);
		await Promise.all([
			set(NET_A, "m2", false),
			set(NET_A, "m3", true),
			ztApi.member_update({ ctx, nwid: NET_A, memberId: "m4", updateParams: {} }),
		]);

		expect(sent).toHaveLength(4);
		expect(Date.now() - started).toBeLessThan(queue.DEAUTHORIZATION_INTERVAL_MS);
	});

	it("keeps the order of changes to the same member", async () => {
		await set(NET_A, "m1", false);
		const off = set(NET_A, "m2", false);
		await new Promise((resolve) => setTimeout(resolve, 200));
		await Promise.all([off, set(NET_A, "m2", true)]);

		expect(order()).toEqual(["a:m1 false", "a:m2 false", "a:m2 true"]);
	});

	it("keeps the order of changes that arrive together", async () => {
		await Promise.all([
			set(NET_A, "m1", false),
			set(NET_A, "m1", true),
			set(NET_A, "m1", false),
			set(NET_A, "m1", true),
		]);

		expect(order()).toEqual(["a:m1 false", "a:m1 true", "a:m1 false", "a:m1 true"]);
	});

	it("continues after a failed request, and reports the failure", async () => {
		failNext = true;
		const results = await Promise.allSettled([
			set(NET_A, "m1", false),
			set(NET_A, "m2", false),
		]);

		expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
		expect(sent).toHaveLength(2);
	});

	it("does not wait when asked not to", async () => {
		const started = Date.now();
		for (const memberId of ["m1", "m2", "m3"]) {
			await ztApi.member_update({
				ctx,
				nwid: NET_A,
				memberId,
				updateParams: { authorized: false },
				immediate: true,
			});
		}

		expect(Date.now() - started).toBeLessThan(queue.DEAUTHORIZATION_INTERVAL_MS);
	});
});
