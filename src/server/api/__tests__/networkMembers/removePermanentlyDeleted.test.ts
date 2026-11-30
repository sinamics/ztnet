import { describe, test, expect, beforeEach } from "@jest/globals";
import { type PrismaClient } from "@prisma/client";
import { type DeepMockProxy, mockDeep } from "jest-mock-extended";
import { type PartialDeep } from "type-fest";
import type { Session } from "~/lib/authTypes";
import { appRouter } from "../../root";
import * as ztController from "~/utils/ztApi";
import { sendWebhook } from "~/utils/webhook";

jest.mock("~/utils/ztApi", () => ({
	member_delete: jest.fn(),
}));

jest.mock("~/utils/webhook", () => ({
	sendWebhook: jest.fn().mockResolvedValue(undefined),
}));

const memberDelete = ztController.member_delete as jest.Mock;
const input = { nwid: "nwid-123", id: "abcdef1234" };

const setup = ({
	authorId = "userid",
	organizationId = null as string | null,
	orgRole = null as string | null,
	permanentlyDeleted = true,
} = {}) => {
	const prisma = mockDeep<PrismaClient>() as unknown as DeepMockProxy<PrismaClient>;
	const session: PartialDeep<Session> = {
		expires: new Date().toISOString(),
		user: { id: "userid", email: "user@test.com" },
	};

	prisma.network.findUnique.mockResolvedValue({ authorId, organizationId } as never);
	prisma.userOrganizationRole.findFirst.mockResolvedValue(
		(orgRole ? { role: orgRole } : null) as never,
	);
	prisma.network_members.deleteMany.mockResolvedValue({ count: 1 } as never);
	prisma.network_members.findFirst.mockResolvedValue(
		(permanentlyDeleted ? { id: input.id, nwid_ref: { organizationId } } : null) as never,
	);

	const caller = appRouter.createCaller({
		session: session as Session,
		prisma,
		wss: null,
		res: null,
		req: null,
	});
	return { prisma, caller };
};

const expectNothingRemoved = (prisma: DeepMockProxy<PrismaClient>) => {
	expect(memberDelete).not.toHaveBeenCalled();
	expect(prisma.network_members.deleteMany).not.toHaveBeenCalled();
	expect(prisma.activityLog.create).not.toHaveBeenCalled();
	expect(sendWebhook).not.toHaveBeenCalled();
};

describe("networkMember.removePermanentlyDeleted", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		memberDelete.mockResolvedValue(200);
	});

	test("removes the member from the controller and the database", async () => {
		const { prisma, caller } = setup();

		await expect(caller.networkMember.removePermanentlyDeleted(input)).resolves.toEqual({
			removed: true,
		});

		expect(prisma.network_members.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: input.id, nwid: input.nwid, permanentlyDeleted: true },
			}),
		);
		expect(memberDelete).toHaveBeenCalledWith(
			expect.objectContaining({ nwid: input.nwid, memberId: input.id }),
		);
		expect(prisma.network_members.deleteMany).toHaveBeenCalledWith({
			where: { id: input.id, nwid: input.nwid, permanentlyDeleted: true },
		});
		expect(prisma.activityLog.create).toHaveBeenCalledTimes(1);
		expect(sendWebhook).toHaveBeenCalledWith(
			expect.objectContaining({ deletedMemberId: input.id, networkId: input.nwid }),
		);
	});

	test("still removes the row when the controller no longer has the member", async () => {
		const { prisma, caller } = setup();
		memberDelete.mockRejectedValue(
			Object.assign(new Error("not found"), { status: 404 }),
		);

		await caller.networkMember.removePermanentlyDeleted(input);

		expect(prisma.network_members.deleteMany).toHaveBeenCalled();
	});

	test("keeps the row when the controller fails", async () => {
		const { prisma, caller } = setup();
		memberDelete.mockRejectedValue(Object.assign(new Error("timeout"), { status: 500 }));

		await expect(caller.networkMember.removePermanentlyDeleted(input)).rejects.toThrow();
		expect(prisma.network_members.deleteMany).not.toHaveBeenCalled();
		expect(prisma.activityLog.create).not.toHaveBeenCalled();
	});

	test("keeps a member that was re-activated during the controller call", async () => {
		const { prisma, caller } = setup();
		prisma.network_members.deleteMany.mockResolvedValue({ count: 0 } as never);

		await expect(caller.networkMember.removePermanentlyDeleted(input)).rejects.toThrow(
			"Member was re-activated while it was being removed!",
		);
		expect(prisma.activityLog.create).not.toHaveBeenCalled();
		expect(sendWebhook).not.toHaveBeenCalled();
	});

	test("allows an organization admin", async () => {
		const { prisma, caller } = setup({
			authorId: "someone-else",
			organizationId: "org-1",
			orgRole: "ADMIN",
		});

		await caller.networkMember.removePermanentlyDeleted(input);

		expect(prisma.network_members.deleteMany).toHaveBeenCalled();
		expect(prisma.activityLog.create).toHaveBeenCalledWith({
			data: expect.objectContaining({ organizationId: "org-1" }),
		});
	});

	test("rejects an organization USER", async () => {
		const { prisma, caller } = setup({
			authorId: "someone-else",
			organizationId: "org-1",
			orgRole: "USER",
		});

		await expect(caller.networkMember.removePermanentlyDeleted(input)).rejects.toThrow(
			"required permission",
		);
		expectNothingRemoved(prisma);
	});

	test("rejects a user without access to the network", async () => {
		const { prisma, caller } = setup({ authorId: "someone-else" });

		await expect(caller.networkMember.removePermanentlyDeleted(input)).rejects.toThrow(
			"You do not have access to this network!",
		);
		expectNothingRemoved(prisma);
	});

	test("rejects a member that is not permanently deleted", async () => {
		const { prisma, caller } = setup({ permanentlyDeleted: false });

		await expect(caller.networkMember.removePermanentlyDeleted(input)).rejects.toThrow(
			"Member is not permanently deleted!",
		);
		expectNothingRemoved(prisma);
	});
});
