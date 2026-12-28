jest.mock("~/server/api/trpc", () => ({
	...jest.requireActual("~/server/api/trpc"),
	createTRPCContext: jest.fn(),
}));

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import type { NextApiRequest, NextApiResponse } from "next";
import superjson from "superjson";
import handler from "~/pages/api/trpc/[trpc]";
import type { AppRouter } from "~/server/api/root";
import { createTRPCContext } from "~/server/api/trpc";
import { MAX_TRPC_BATCH_SIZE } from "~/utils/trpcBatch";

describe("a tRPC batch", () => {
	let server: Server;
	let url: string;
	const requests: string[] = [];

	beforeAll(async () => {
		(createTRPCContext as jest.Mock).mockResolvedValue({ session: null });
		server = createServer((req, res) => {
			const { pathname, searchParams } = new URL(req.url, "http://localhost");
			requests.push(pathname);
			const query = {
				...Object.fromEntries(searchParams),
				trpc: pathname.replace("/api/trpc/", ""),
			};
			handler(
				Object.assign(req, { query }) as unknown as NextApiRequest,
				res as unknown as NextApiResponse,
			);
		});
		await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
		url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/trpc`;
	});
	beforeEach(() => {
		requests.length = 0;
	});
	afterAll(() => new Promise((done) => server.close(done)));

	const send = (size: number) =>
		fetch(`${url}/${Array(size).fill("auth.me").join(",")}?batch=1&input={}`);

	it("is answered up to the maximum size", async () => {
		const response = await send(MAX_TRPC_BATCH_SIZE);
		expect(await response.json()).toHaveLength(MAX_TRPC_BATCH_SIZE);
	});

	it("is refused above it, before any call runs", async () => {
		(createTRPCContext as jest.Mock).mockClear();
		const response = await send(MAX_TRPC_BATCH_SIZE + 1);
		expect(response.status).toBe(400);
		expect(createTRPCContext).not.toHaveBeenCalled();
	});

	it("is split by a client with the same maximum", async () => {
		const client = createTRPCClient<AppRouter>({
			links: [
				httpBatchLink({ url, transformer: superjson, maxItems: MAX_TRPC_BATCH_SIZE }),
			],
		});
		await Promise.allSettled(
			Array.from({ length: MAX_TRPC_BATCH_SIZE + 1 }, () => client.auth.me.query()),
		);
		expect(requests.map((path) => path.split(",").length).sort()).toEqual([
			1,
			MAX_TRPC_BATCH_SIZE,
		]);
	});
});
