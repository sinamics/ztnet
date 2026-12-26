/**
 * @jest-environment node
 *
 * Member ids become part of the controller URL, so an id with a path in it could
 * reach another network. This sends such ids through the real ztApi to a stub
 * controller and checks that no request arrives.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { PrismaClient } from "@prisma/client";
import { type DeepMockProxy, mockDeep } from "jest-mock-extended";
import type { NextApiHandler, NextApiRequest, NextApiResponse } from "next";
import type { Session } from "~/lib/authTypes";
import personalRoute from "~/pages/api/v1/network/[id]/member/[memberId]/index";
import orgRoute from "~/pages/api/v1/org/[orgid]/network/[nwid]/member/[memberId]/index";
import { appRouter } from "../../root";

jest.mock("~/server/db", () => ({
	prisma: {
		controllerOptions: { findUnique: async () => null },
		network: {
			findUnique: async () => ({
				authorId: "owner",
				organizationId: null,
				networkMembers: [],
			}),
			findFirst: async () => ({ nwid: "a1a1a1a1a1a1a1a1" }),
		},
		network_members: {
			findUnique: async () => null,
			create: async () => ({}),
			updateMany: async () => ({}),
		},
		userOrganizationRole: { findFirst: async () => ({ role: "ADMIN" }) },
	},
}));
jest.mock("~/utils/encryption", () => ({
	...jest.requireActual<object>("~/utils/encryption"),
	decryptAndVerifyToken: async () => ({ userId: "owner" }),
}));
jest.mock("~/utils/rateLimit", () => ({
	__esModule: true,
	RATE_LIMIT_CONFIG: {},
	default: () => ({ check: async () => {} }),
}));

const nwid = "a1a1a1a1a1a1a1a1";
const memberId = "1234567890";
const pathInId = `../../b2b2b2b2b2b2b2b2/member/${memberId}`;

const requests: string[] = [];
const controller = http.createServer((req, res) => {
	requests.push(`${req.method} ${req.url}`);
	res.setHeader("content-type", "application/json");
	res.end("{}");
});
const previousEnv = { ZT_ADDR: process.env.ZT_ADDR, ZT_SECRET: process.env.ZT_SECRET };

beforeAll(async () => {
	await new Promise<void>((resolve) => controller.listen(0, "127.0.0.1", resolve));
	process.env.ZT_ADDR = `http://127.0.0.1:${(controller.address() as AddressInfo).port}`;
	process.env.ZT_SECRET = "secret";
});

afterAll(async () => {
	for (const [key, value] of Object.entries(previousEnv)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	await new Promise((resolve) => controller.close(resolve));
});

beforeEach(() => {
	requests.length = 0;
});

const createMembers = () => {
	const prisma = mockDeep<PrismaClient>() as unknown as DeepMockProxy<PrismaClient>;
	prisma.network.findUnique.mockResolvedValue({
		authorId: "owner",
		organizationId: null,
	} as never);
	prisma.userOptions.findFirst.mockResolvedValue(null);
	prisma.network_members.findUnique.mockResolvedValue(null);
	prisma.network_members.findFirst.mockResolvedValue(null);
	return appRouter.createCaller({
		session: { expires: "", user: { id: "owner" } } as Session,
		prisma,
		wss: null,
		res: null,
		req: null,
	}).networkMember;
};
type Members = ReturnType<typeof createMembers>;

const procedures: Record<string, (members: Members, id: string) => Promise<unknown>> = {
	getMemberById: (m, id) => m.getMemberById({ nwid, id }),
	create: (m, id) => m.create({ nwid, id }),
	Update: (m, id) => m.Update({ nwid, memberId: id, updateParams: { authorized: true } }),
	Tags: (m, id) => m.Tags({ nwid, memberId: id, updateParams: { tags: [] } }),
	UpdateDatabaseOnly: (m, id) =>
		m.UpdateDatabaseOnly({ nwid, id, updateParams: { deleted: true } }),
	stash: (m, id) => m.stash({ nwid, id }),
	delete: (m, id) => m.delete({ nwid, id }),
	removePermanentlyDeleted: (m, id) => m.removePermanentlyDeleted({ nwid, id }),
	getMemberNotes: (m, id) => m.getMemberNotes({ nwid, memberId: id }),
	updateMemberNotes: (m, id) =>
		m.updateMemberNotes({ nwid, memberId: id, notes: "note" }),
};

test.each(Object.keys(procedures))("%s refuses a path as member id", async (name) => {
	await expect(procedures[name](createMembers(), pathInId)).rejects.toMatchObject({
		code: "BAD_REQUEST",
	});
	expect(requests).toEqual([]);
});

const callRoute = async (
	handler: NextApiHandler,
	method: string,
	query: Record<string, string>,
) => {
	const res = {
		status: jest.fn().mockReturnThis(),
		json: jest.fn().mockReturnThis(),
		setHeader: jest.fn().mockReturnThis(),
		end: jest.fn().mockReturnThis(),
	};
	const req = {
		method,
		headers: { "x-ztnet-auth": "token" },
		query,
		body: method === "POST" ? { authorized: true } : undefined,
	};
	await handler(req as unknown as NextApiRequest, res as unknown as NextApiResponse);
	return res;
};

const personal = { id: nwid, memberId: pathInId };
const org = { orgid: "org", nwid, memberId: pathInId };

test.each([
	["personal", "POST", personalRoute, personal],
	["personal", "DELETE", personalRoute, personal],
	["organization", "POST", orgRoute, org],
	["organization", "DELETE", orgRoute, org],
	["organization", "GET", orgRoute, org],
])("the %s %s route refuses a path as member id", async (_, method, handler, query) => {
	const res = await callRoute(handler, method, query);

	expect(res.status).toHaveBeenCalledWith(400);
	expect(requests).toEqual([]);
});

test("a normal member id reaches its own network", async () => {
	await procedures.Update(createMembers(), memberId);

	expect(requests).toEqual([`POST /controller/network/${nwid}/member/${memberId}`]);
});
