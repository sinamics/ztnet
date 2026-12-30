import type { PrismaClient } from "@prisma/client";
import { mockDeep } from "jest-mock-extended";
import type { Session } from "~/lib/authTypes";
import * as ztController from "~/utils/ztApi";
import { appRouter } from "../../root";

jest.mock("~/utils/ztApi", () => ({ member_update: jest.fn() }));
jest.mock("~/utils/webhook", () => ({ sendWebhook: jest.fn() }));

const zt = ztController as jest.Mocked<typeof ztController>;
const nwid = "8056c2e21c000001";
const memberId = "abcdef0123";

const setup = (organizationId: string | null = null) => {
	const prisma = mockDeep<PrismaClient>();
	prisma.network.findUnique.mockResolvedValue({
		authorId: "userid",
		organizationId,
	} as never);
	prisma.userOrganizationRole.findFirst.mockResolvedValue({ role: "ADMIN" } as never);
	const caller = appRouter.createCaller({
		session: { user: { id: "userid" } } as Session,
		prisma,
		wss: null,
		res: null,
		req: null,
	});
	return { prisma, caller };
};

beforeEach(() => {
	jest.resetAllMocks();
	zt.member_update.mockResolvedValue({} as never);
});

describe("renaming a device in all networks", () => {
	const others = ["8056c2e21c000002", "8056c2e21c000003"];

	const setupRename = (organizationId: string | null) => {
		const { prisma, caller } = setup(organizationId);
		prisma.userOptions.findFirst.mockResolvedValue({ renameNodeGlobally: true } as never);
		prisma.organizationSettings.findUnique.mockResolvedValue({
			renameNodeGlobally: true,
		} as never);
		prisma.organization.findUnique.mockResolvedValue({
			maxMembersPerNetwork: null,
		} as never);
		prisma.network_members.findMany.mockResolvedValue(
			others.map((nwid) => ({ nwid })) as never,
		);
		const rename = (ip = "10.0.0.5") =>
			caller.networkMember.Update({
				nwid,
				memberId,
				updateParams: {
					name: "printer",
					description: "office",
					authorized: true,
					ipAssignments: [ip],
				},
			});
		return { prisma, rename };
	};

	const sent = () =>
		zt.member_update.mock.calls.map(([{ nwid, updateParams }]) => [nwid, updateParams]);

	const edited = {
		name: "printer",
		description: "office",
		authorized: true,
		ipAssignments: ["10.0.0.5"],
	};

	test.each([
		["personal networks", null, { name: "printer", description: "office" }],
		["organization networks", "org-1", { name: "printer" }],
	])("%s: the others only get the name", async (_, organizationId, stored) => {
		const { prisma, rename } = setupRename(organizationId);

		await rename();

		expect(sent()).toEqual([
			[nwid, edited],
			[others[0], { name: "printer" }],
			[others[1], { name: "printer" }],
		]);
		// The controller has no description, it is only copied between personal networks
		expect(prisma.network_members.updateMany.mock.calls).toEqual(
			others.map((nwid) => [
				{ where: { id: memberId, nwid, deleted: false }, data: stored },
			]),
		);
	});

	test("a change that is refused renames the device nowhere", async () => {
		const { prisma, rename } = setupRename(null);

		await expect(rename("not an address")).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(sent()).toEqual([]);

		zt.member_update.mockRejectedValueOnce(new Error("network not found"));
		await expect(rename()).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(sent()).toEqual([[nwid, edited]]);
		expect(prisma.network_members.updateMany).not.toHaveBeenCalled();
	});

	test("a network that fails does not stop the others", async () => {
		jest.spyOn(console, "error").mockImplementation();
		const { prisma, rename } = setupRename(null);
		zt.member_update
			.mockResolvedValueOnce({} as never)
			.mockRejectedValueOnce(new Error("network not found"));

		await rename();

		expect(sent().map(([network]) => network)).toEqual([nwid, ...others]);
		expect(prisma.network_members.updateMany).toHaveBeenCalledTimes(1);
		expect(prisma.network_members.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({ where: expect.objectContaining({ nwid: others[1] }) }),
		);
	});
});

describe("adding a stashed device again with the option to use its ID as name", () => {
	test.each([
		["keeps the name it has", "printer", "printer"],
		["uses the ID when it has none", null, memberId],
	])("%s", async (_, name, expected) => {
		const { prisma, caller } = setup();
		prisma.userOptions.findFirst.mockResolvedValue({ addMemberIdAsName: true } as never);
		prisma.network_members.findUnique.mockResolvedValue({
			id: memberId,
			name,
			deleted: true,
		} as never);

		await caller.networkMember.create({ nwid, id: memberId });

		expect(prisma.network_members.update).toHaveBeenCalledWith(
			expect.objectContaining({ data: expect.objectContaining({ name: expected }) }),
		);
	});
});
