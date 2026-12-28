import type { NextApiRequest, NextApiResponse } from "next";

const nodeHandler = jest.fn();
jest.mock("better-auth/node", () => ({ toNodeHandler: () => nodeHandler }));
jest.mock("~/lib/auth", () => ({ auth: {} }));

import handler from "~/pages/api/auth/[...all]";
import { CLIENT_ADDRESS_HEADER } from "~/utils/clientAddress";

const addressSeenByAuth = async (
	headers: Record<string, string>,
	remoteAddress?: string,
) => {
	nodeHandler.mockClear();
	const req = { headers, socket: { remoteAddress } } as unknown as NextApiRequest;
	await handler(req, {} as NextApiResponse);
	return nodeHandler.mock.calls[0][0].headers[CLIENT_ADDRESS_HEADER];
};

describe("client address handed to the sign-in limit", () => {
	it("ignores forwarded addresses from a client that connects directly", async () => {
		expect(
			await addressSeenByAuth({ "x-forwarded-for": "198.51.100.1" }, "203.0.113.5"),
		).toBe("203.0.113.5");
	});

	it("uses the address the reverse proxy added", async () => {
		expect(
			await addressSeenByAuth(
				{ "x-forwarded-for": "198.51.100.1, 203.0.113.5" },
				"172.18.0.2",
			),
		).toBe("203.0.113.5");
	});

	it("never passes on a value sent by the client", async () => {
		expect(
			await addressSeenByAuth({ [CLIENT_ADDRESS_HEADER]: "198.51.100.1" }, "203.0.113.5"),
		).toBe("203.0.113.5");
		expect(
			await addressSeenByAuth({ [CLIENT_ADDRESS_HEADER]: "198.51.100.1" }),
		).toBeUndefined();
	});

	it("gives a plain address for IPv6", async () => {
		expect(await addressSeenByAuth({}, "2001:db8::5")).toBe("2001:db8::5");
		expect(await addressSeenByAuth({}, "::ffff:203.0.113.5")).toBe("203.0.113.5");
	});
});
