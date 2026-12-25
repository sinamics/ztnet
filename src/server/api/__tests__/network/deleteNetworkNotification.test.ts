import { describe, test, expect, beforeEach } from "@jest/globals";
import { type PrismaClient } from "@prisma/client";
import { type DeepMockProxy, mockDeep } from "jest-mock-extended";
import { type PartialDeep } from "type-fest";
import type { Session } from "~/lib/authTypes";
import { appRouter } from "../../root";
import * as ztController from "~/utils/ztApi";
import { sendOrganizationAdminNotification } from "~/utils/organizationNotifications";

jest.mock("~/utils/ztApi", () => ({
	network_members: jest.fn(),
	member_update: jest.fn(),
	network_delete: jest.fn(),
}));

jest.mock("~/utils/webhook", () => ({
	sendWebhook: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("~/utils/organizationNotifications", () => ({
	sendOrganizationAdminNotification: jest.fn().mockResolvedValue(undefined),
}));

const nwid = "a1b2c3d4e5f6a7b8";
const organizationId = "org-1";

const setup = ({ name = "Office VPN" as string | null, orgRole = "USER" } = {}) => {
	const prisma = mockDeep<PrismaClient>() as unknown as DeepMockProxy<PrismaClient>;
	const session: PartialDeep<Session> = {
		expires: new Date().toISOString(),
		user: { id: "userid", name: "Alice", email: "alice@test.com" },
	};

	// The row can only be found until it is deleted, as in the real database
	let row: { name: string | null } | null = { name };
	prisma.network.findFirst.mockImplementation((() => Promise.resolve(row)) as never);
	prisma.network.deleteMany.mockImplementation((() => {
		row = null;
		return Promise.resolve({ count: 1 });
	}) as never);
	prisma.network.findUnique.mockResolvedValue({
		authorId: "someone-else",
		organizationId,
	} as never);
	prisma.userOrganizationRole.findFirst.mockResolvedValue({ role: orgRole } as never);

	const caller = appRouter.createCaller({
		session: session as Session,
		prisma,
		wss: null,
		res: null,
		req: null,
	});
	return { prisma, caller };
};

describe("network.deleteNetwork notification", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		(ztController.network_members as jest.Mock).mockResolvedValue({});
	});

	test("contains the name of the deleted network", async () => {
		const { prisma, caller } = setup();

		await caller.network.deleteNetwork({ nwid, organizationId });

		expect(prisma.network.deleteMany).toHaveBeenCalledWith({
			where: { organizationId, nwid },
		});
		expect(sendOrganizationAdminNotification).toHaveBeenCalledWith({
			organizationId,
			eventType: "NETWORK_DELETED",
			eventData: expect.objectContaining({ networkId: nwid, networkName: "Office VPN" }),
		});
	});

	test("falls back to the network id when the network has no name", async () => {
		const { caller } = setup({ name: null });

		await caller.network.deleteNetwork({ nwid, organizationId });

		expect(sendOrganizationAdminNotification).toHaveBeenCalledWith(
			expect.objectContaining({
				eventData: expect.objectContaining({ networkId: nwid, networkName: nwid }),
			}),
		);
	});

	test("is not sent when the user may not delete the network", async () => {
		const { prisma, caller } = setup({ orgRole: "READ_ONLY" });

		await expect(
			caller.network.deleteNetwork({ nwid, organizationId }),
		).rejects.toThrow();

		expect(ztController.network_delete).not.toHaveBeenCalled();
		expect(prisma.network.deleteMany).not.toHaveBeenCalled();
		expect(sendOrganizationAdminNotification).not.toHaveBeenCalled();
	});
});
