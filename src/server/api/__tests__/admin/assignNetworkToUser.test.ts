/**
 * Assigning an unlinked controller network must give it to the user picked in
 * the admin UI, not to the admin who did the picking.
 */
jest.mock("~/utils/docker", () => ({ isRunningInDocker: () => true }));
jest.mock("~/utils/rateLimit", () => () => ({
	check: jest.fn().mockResolvedValue(true),
}));
jest.mock("~/utils/mail", () => ({
	sendMailWithTemplate: jest.fn(),
	mailTemplateMap: {},
}));
jest.mock("~/utils/ztApi", () => ({ ZT_FOLDER: "/var/lib/zerotier-one" }));
jest.mock("~/server/db", () => ({
	prisma: { user: { update: jest.fn() } },
}));

import { appRouter } from "~/server/api/root";
import { prisma } from "~/server/db";
import type { Session } from "~/lib/authTypes";

const updateUser = prisma.user.update as jest.Mock;

const caller = appRouter.createCaller({
	session: { user: { id: "admin-a", role: "ADMIN" } } as unknown as Session,
	wss: null,
	prisma: prisma as never,
	res: null,
	req: null,
});

describe("admin.assignNetworkToUser", () => {
	beforeEach(() => {
		updateUser.mockReset().mockResolvedValue({ network: [] });
	});

	it("assigns the network to the selected user", async () => {
		await caller.admin.assignNetworkToUser({
			userId: "admin-b",
			nwid: "5686b90640db97c7",
			nwname: "unlinked",
		});

		expect(updateUser).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: "admin-b" },
				data: {
					network: { create: { nwid: "5686b90640db97c7", name: "unlinked" } },
				},
			}),
		);
	});
});
