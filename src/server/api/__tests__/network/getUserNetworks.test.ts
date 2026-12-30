import { test, expect } from "@jest/globals";
import { appRouter } from "../../root";
import type { Session } from "~/lib/authTypes";
import { PrismaClient } from "@prisma/client";
import { type PartialDeep } from "type-fest";

const mockSession: PartialDeep<Session> = {
	expires: new Date().toISOString(),
	user: {
		id: "userid",
		name: "Bernt Christian",
		email: "mail@gmail.com",
	},
};

test("getUserNetworks counts active members without loading them", async () => {
	const prismaMock = new PrismaClient();
	const network = { nwid: "1", name: "test", authorId: "userid" };
	const emptyNetwork = { nwid: "2", name: "empty", authorId: "userid" };

	prismaMock.network.findMany = jest.fn().mockResolvedValue([network, emptyNetwork]);
	(prismaMock.network_members as unknown as { groupBy: jest.Mock }).groupBy = jest
		.fn()
		.mockResolvedValue([
			{ nwid: "1", authorized: true, _count: { _all: 2 } },
			{ nwid: "1", authorized: false, _count: { _all: 3 } },
		]);

	const caller = appRouter.createCaller({
		session: mockSession as Session,
		wss: null,
		prisma: prismaMock,
		res: null,
		req: null,
	});

	const result = await caller.network.getUserNetworks({ central: false });

	expect(result).toStrictEqual([
		{ ...network, memberCounts: { authorized: 2, total: 5, display: "2 (5)" } },
		{ ...emptyNetwork, memberCounts: { authorized: 0, total: 0, display: "0 (0)" } },
	]);
	expect(prismaMock.network.findMany).toHaveBeenCalledWith({
		where: { authorId: "userid" },
	});
	// Stashed and permanently deleted members are not counted
	expect(prismaMock.network_members.groupBy as jest.Mock).toHaveBeenCalledWith(
		expect.objectContaining({
			where: { nwid: { in: ["1", "2"] }, deleted: false, permanentlyDeleted: false },
		}),
	);
});
