import { PrismaClient } from "@prisma/client";
import type { NextApiRequest, NextApiResponse } from "next";
import { appRouter } from "../../root";
import type { Session } from "~/lib/authTypes";
import memberHandler from "~/pages/api/v1/org/[orgid]/network/[nwid]/member/[memberId]";
import { prisma as dbPrisma } from "~/server/db";
import * as encryption from "~/utils/encryption";
import * as ztController from "~/utils/ztApi";

jest.mock("~/utils/ztApi", () => ({
	member_update: jest.fn().mockResolvedValue({}),
	member_details: jest.fn().mockResolvedValue({}),
	member_delete: jest.fn().mockResolvedValue({}),
	network_update: jest.fn().mockResolvedValue({}),
	network_delete: jest.fn().mockResolvedValue({}),
}));
jest.mock("~/utils/webhook", () => ({
	sendWebhook: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("~/utils/encryption", () => ({
	...jest.requireActual("~/utils/encryption"),
	decryptAndVerifyToken: jest.fn(),
}));
jest.mock("~/utils/rateLimit", () => ({
	__esModule: true,
	default: jest.fn(() => ({ check: jest.fn().mockResolvedValue(null) })),
	RATE_LIMIT_CONFIG: { API_WINDOW_MS: 60 * 1000, API_MAX_REQUESTS: 50 },
}));

const NWID = "1111111111111111";
const MEMBER = "abcdef0123";
const ORG = "org-1";

const activeMember = { deleted: false, permanentlyDeleted: false };

const mockDatabase = (
	prisma: PrismaClient,
	role: string,
	member: typeof activeMember | null,
) => {
	const network = {
		nwid: NWID,
		authorId: null,
		organizationId: ORG,
		networkMembers: member ? [member] : [],
	};
	prisma.network.findUnique = jest.fn().mockResolvedValue(network);
	prisma.network.findFirst = jest.fn().mockResolvedValue(network);
	prisma.network.update = jest.fn().mockResolvedValue(network);
	prisma.userOrganizationRole.findFirst = jest.fn().mockResolvedValue({ role });
	prisma.network_members.findUnique = jest.fn().mockResolvedValue(member);
	prisma.network_members.update = jest.fn().mockResolvedValue({});
	prisma.network_members.create = jest.fn().mockResolvedValue({});
	// the organization never saved its settings
	prisma.organizationSettings.findUnique = jest.fn().mockResolvedValue(null);
	prisma.userOptions.findFirst = jest.fn().mockResolvedValue(null);
	prisma.activityLog.create = jest.fn().mockResolvedValue({});
};

const allowed = [
	{ authorized: true },
	{ name: "van-01" },
	{ authorized: true, name: "v" },
];
const refused = [
	{},
	{ description: "text" },
	{ ipAssignments: ["10.0.0.1"] },
	{ activeBridge: true },
	{ noAutoAssignIps: true },
	{ capabilities: [1] },
	{ tags: [[1, 1]] as [number, number][] },
	{ authorized: true, ipAssignments: ["10.0.0.1"] },
];
const hidden = [
	["not in the member list", null],
	["stashed", { deleted: true, permanentlyDeleted: false }],
	["permanently deleted", { deleted: true, permanentlyDeleted: true }],
] as const;

describe("AUTHORIZE_ONLY organization role", () => {
	beforeEach(() => jest.clearAllMocks());

	describe("tRPC", () => {
		const prisma = new PrismaClient();
		const setup = (role: string, member: typeof activeMember | null = activeMember) => {
			mockDatabase(prisma, role, member);
			return appRouter.createCaller({
				session: {
					expires: new Date().toISOString(),
					user: { id: "user-1", name: "User", email: "user@example.com", role: "ADMIN" },
				} as unknown as Session,
				prisma,
				wss: null,
				res: null,
				req: null,
			});
		};
		const expectNothingWritten = () => {
			expect(ztController.member_update).not.toHaveBeenCalled();
			expect(ztController.network_update).not.toHaveBeenCalled();
			expect(ztController.network_delete).not.toHaveBeenCalled();
			expect(prisma.activityLog.create).not.toHaveBeenCalled();
		};
		const target = { nwid: NWID, memberId: MEMBER };

		it.each(allowed)("allows %j", async (updateParams) => {
			await setup("AUTHORIZE_ONLY").networkMember.Update({ ...target, updateParams });
			expect(ztController.member_update).toHaveBeenCalledWith(
				expect.objectContaining({ nwid: NWID, memberId: MEMBER, updateParams }),
			);
		});

		it.each(refused)("refuses %j", async (updateParams) => {
			await expect(
				setup("AUTHORIZE_ONLY").networkMember.Update({ ...target, updateParams }),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
			expectNothingWritten();
		});

		it.each(hidden)("refuses a device that is %s", async (_state, member) => {
			await expect(
				setup("AUTHORIZE_ONLY", member).networkMember.Update({
					...target,
					updateParams: { authorized: true },
				}),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
			expectNothingWritten();
		});

		it("still refuses READ_ONLY and still lets USER change everything", async () => {
			await expect(
				setup("READ_ONLY").networkMember.Update({
					...target,
					updateParams: { authorized: true },
				}),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
			expectNothingWritten();

			for (const updateParams of [...allowed, ...refused]) {
				await setup("USER").networkMember.Update({ ...target, updateParams });
			}
			// USER can also pre-authorize a device that never joined
			await setup("USER", null).networkMember.Update({
				...target,
				updateParams: { name: "x" },
			});
		});

		it.each<[string, (caller: ReturnType<typeof setup>) => Promise<unknown>]>([
			["stash", (c) => c.networkMember.stash({ nwid: NWID, id: MEMBER })],
			["delete", (c) => c.networkMember.delete({ nwid: NWID, id: MEMBER })],
			["create", (c) => c.networkMember.create({ nwid: NWID, id: MEMBER })],
			["Tags", (c) => c.networkMember.Tags({ ...target, updateParams: { tags: [] } })],
			[
				"restore",
				(c) =>
					c.networkMember.UpdateDatabaseOnly({
						nwid: NWID,
						id: MEMBER,
						updateParams: { deleted: false },
					}),
			],
			["deleteNetwork", (c) => c.network.deleteNetwork({ nwid: NWID })],
			[
				"privatePublicNetwork",
				(c) =>
					c.network.privatePublicNetwork({
						nwid: NWID,
						updateParams: { private: false },
					}),
			],
		])("refuses %s", async (_name, call) => {
			await expect(call(setup("AUTHORIZE_ONLY"))).rejects.toMatchObject({
				code: "FORBIDDEN",
			});
			expectNothingWritten();
		});

		it("is not accepted as a site role", async () => {
			const caller = setup("ADMIN");
			prisma.user.update = jest.fn();
			prisma.user.create = jest.fn();
			await expect(
				caller.admin.changeRole({ id: "user-2", role: "AUTHORIZE_ONLY" }),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
			await expect(
				caller.admin.createUser({
					name: "New",
					email: "new@example.com",
					password: "password",
					role: "AUTHORIZE_ONLY",
				}),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
			expect(prisma.user.update).not.toHaveBeenCalled();
			expect(prisma.user.create).not.toHaveBeenCalled();
		});
	});

	describe("REST API", () => {
		const request = async (
			body: Record<string, unknown>,
			member: typeof activeMember | null = activeMember,
			method = "POST",
		) => {
			mockDatabase(dbPrisma, "AUTHORIZE_ONLY", member);
			(encryption.decryptAndVerifyToken as jest.Mock).mockResolvedValue({
				userId: "user-1",
			});
			const res = {
				status: jest.fn().mockReturnThis(),
				json: jest.fn(),
				setHeader: jest.fn(),
			};
			await memberHandler(
				{
					method,
					headers: { "x-ztnet-auth": "token" },
					query: { orgid: ORG, nwid: NWID, memberId: MEMBER },
					body,
				} as unknown as NextApiRequest,
				res as unknown as NextApiResponse,
			);
			return res.status.mock.calls[0][0];
		};
		const expectNothingWritten = () => {
			expect(ztController.member_update).not.toHaveBeenCalled();
			expect(dbPrisma.network.update).not.toHaveBeenCalled();
			expect(dbPrisma.network_members.create).not.toHaveBeenCalled();
		};

		it.each(allowed)("allows %j", async (body) => {
			expect(await request(body)).toBe(200);
			expect(ztController.member_update).toHaveBeenCalledTimes(1);
		});

		// The REST API has no description field, it answers 400 for every role
		const refusedByRest = refused.filter((body) => !("description" in body));
		it.each([...refusedByRest, { deleted: false }, { name: "x", deleted: false }])(
			"refuses %j",
			async (body) => {
				expect(await request(body)).toBe(403);
				expectNothingWritten();
			},
		);

		it.each(hidden)("refuses a device that is %s", async (_state, member) => {
			expect(await request({ authorized: true }, member)).toBe(403);
			expectNothingWritten();
		});

		it("refuses to stash a member", async () => {
			expect(await request({}, activeMember, "DELETE")).toBe(403);
			expectNothingWritten();
		});
	});
});
