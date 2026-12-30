import type { NextApiRequest, NextApiResponse } from "next";
import apiMemberHandler from "~/pages/api/v1/network/[id]/member/[memberId]";
import apiOrgMemberHandler from "~/pages/api/v1/org/[orgid]/network/[nwid]/member/[memberId]";
import { prisma } from "~/server/db";
import * as ztController from "~/utils/ztApi";

jest.mock("~/server/db", () => ({ prisma: {} }));
jest.mock("~/utils/encryption", () => ({
	...jest.requireActual("~/utils/encryption"),
	decryptAndVerifyToken: jest.fn().mockResolvedValue({ userId: "user-1" }),
}));
jest.mock("~/utils/ztApi", () => ({
	member_details: jest.fn(),
	member_update: jest.fn(),
}));

const nwid = "aaaaaaaaaaaaaaaa";
const id = "bbbbbbbbbb";
const zt = ztController as jest.Mocked<typeof ztController>;

const setupDatabase = (organizationId: string | null, members: { id: string }[]) => {
	const db = {
		userOrganizationRole: { findFirst: jest.fn().mockResolvedValue({ role: "ADMIN" }) },
		network: {
			findFirst: jest.fn().mockResolvedValue({ nwid }),
			findUnique: jest.fn().mockResolvedValue({
				nwid,
				authorId: organizationId ? null : "user-1",
				organizationId,
				organization: { maxMembersPerNetwork: null },
				networkMembers: members,
			}),
			update: jest.fn(),
		},
		network_members: {
			findFirst: jest.fn().mockResolvedValue(members[0] ?? null),
			findUnique: jest.fn().mockResolvedValue(members[0] ?? null),
			updateMany: jest.fn(),
			upsert: jest.fn(),
		},
	};
	Object.assign(prisma, db);
	return db;
};

const send = async (
	handler: (req: NextApiRequest, res: NextApiResponse) => Promise<void>,
	method: string,
	body?: unknown,
) => {
	const res = {
		status: jest.fn().mockReturnThis(),
		json: jest.fn(),
		setHeader: jest.fn(),
	};
	await handler(
		{
			method,
			body,
			headers: { "x-ztnet-auth": "token" },
			query: { id: nwid, nwid, orgid: "org-1", memberId: id },
		} as unknown as NextApiRequest,
		res as unknown as NextApiResponse,
	);
	return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
};

describe("REST member changes", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		jest.spyOn(console, "error").mockImplementation();
		zt.member_update.mockResolvedValue({ id } as never);
		zt.member_details.mockResolvedValue({ id, authorized: true, name: "" } as never);
	});

	test.each([
		["personal network", apiMemberHandler, null, [{ id }]],
		["organization network", apiOrgMemberHandler, "org-1", [{ id }]],
		["organization network, new member", apiOrgMemberHandler, "org-1", []],
	])(
		"%s: a change the controller refuses is not stored",
		async (_, handler, org, rows) => {
			const db = setupDatabase(org, rows);
			zt.member_update.mockRejectedValue(new Error("controller is down"));

			const { status } = await send(handler, "POST", { authorized: true });

			expect(status).toBe(500);
			expect(zt.member_update).toHaveBeenCalledTimes(1);
			expect(db.network.update).not.toHaveBeenCalled();
			expect(db.network_members.upsert).not.toHaveBeenCalled();
		},
	);

	test.each([
		["personal network", apiMemberHandler, null],
		["organization network", apiOrgMemberHandler, "org-1"],
	])("%s: stores a change after the controller took it", async (_, handler, org) => {
		const db = setupDatabase(org, [{ id }]);

		const { status } = await send(handler, "POST", { authorized: true, name: "printer" });

		expect(status).toBe(200);
		expect(db.network.update).toHaveBeenCalledTimes(1);
		expect(db.network.update.mock.calls[0][0].data.networkMembers.update.data).toEqual({
			authorized: true,
			name: "printer",
		});
		expect(zt.member_update.mock.invocationCallOrder[0]).toBeLessThan(
			db.network.update.mock.invocationCallOrder[0],
		);
	});

	test("organization network: adds a new member after the controller took it", async () => {
		const db = setupDatabase("org-1", []);

		const { status } = await send(apiOrgMemberHandler, "POST", {
			authorized: true,
			name: "printer",
		});

		expect(status).toBe(200);
		expect(db.network_members.upsert).toHaveBeenCalledWith({
			where: { id_nwid: { id, nwid } },
			update: { authorized: true, name: "printer" },
			create: expect.objectContaining({ id, nwid, authorized: true, name: "printer" }),
		});
		expect(zt.member_update.mock.invocationCallOrder[0]).toBeLessThan(
			db.network_members.upsert.mock.invocationCallOrder[0],
		);
	});

	test("organization network: GET returns the name set in ZTNET", async () => {
		setupDatabase("org-1", [{ id, name: "printer" } as { id: string }]);

		const { status, body } = await send(apiOrgMemberHandler, "GET");

		expect(status).toBe(200);
		expect(body).toMatchObject({ id, name: "printer", authorized: true });
	});
});
