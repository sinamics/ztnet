import type { PrismaClient } from "@prisma/client";
import { type DeepMockProxy, mockDeep } from "jest-mock-extended";
import type { Session } from "~/lib/authTypes";
import * as ztController from "~/utils/ztApi";
import { appRouter } from "../../root";

jest.mock("~/utils/ztApi", () => ({ member_update: jest.fn().mockResolvedValue({}) }));
jest.mock("~/utils/webhook", () => ({ sendWebhook: jest.fn() }));

const input = { nwid: "8056c2e21c000001", id: "abcdef0123" };

const setup = () => {
	const prisma: DeepMockProxy<PrismaClient> = mockDeep<PrismaClient>();
	prisma.network.findUnique.mockResolvedValue({
		authorId: "userid",
		organizationId: null,
	} as never);
	prisma.userOptions.findFirst.mockResolvedValue(null);
	const caller = appRouter.createCaller({
		session: { user: { id: "userid" } } as Session,
		prisma,
		wss: null,
		res: null,
		req: null,
	});
	return { prisma, caller };
};

// The network sync removes rows of members the controller does not know, so a
// member that is only added to the database would disappear again.
describe("adding a member by hand", () => {
	beforeEach(() => jest.clearAllMocks());

	const expectOnController = () => {
		expect(ztController.member_update).toHaveBeenCalledTimes(1);
		expect(ztController.member_update).toHaveBeenCalledWith(
			expect.objectContaining({ nwid: input.nwid, memberId: input.id, updateParams: {} }),
		);
	};

	it("adds a new member to the database and the controller", async () => {
		const { prisma, caller } = setup();
		prisma.network_members.findUnique.mockResolvedValue(null);

		await caller.networkMember.create(input);

		expect(prisma.network_members.create).toHaveBeenCalledTimes(1);
		expectOnController();
	});

	it("puts a deleted member back on the controller", async () => {
		const { prisma, caller } = setup();
		prisma.network_members.findUnique.mockResolvedValue({
			id: input.id,
			deleted: true,
			permanentlyDeleted: true,
		} as never);

		await caller.networkMember.create(input);

		expect(prisma.network_members.create).not.toHaveBeenCalled();
		expect(prisma.network_members.update).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ deleted: false, permanentlyDeleted: false }),
			}),
		);
		expectOnController();
	});
});
