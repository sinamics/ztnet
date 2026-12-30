import type { PrismaClient } from "@prisma/client";
import { mockDeep } from "jest-mock-extended";
import type { Session } from "~/lib/authTypes";
import { sendMailWithTemplate } from "~/utils/mail";
import * as ztController from "~/utils/ztApi";
import { appRouter } from "../../root";

jest.mock("~/utils/ztApi", () => ({
	central_network_and_members: jest.fn(),
	flattenCentralMember: jest.fn((member) => member),
	get_network: jest.fn(),
	member_delete: jest.fn(),
	member_details: jest.fn(),
	member_update: jest.fn(),
	network_delete: jest.fn(),
	network_members: jest.fn(),
	network_update: jest.fn(),
}));

jest.mock("~/utils/mail", () => ({ sendMailWithTemplate: jest.fn() }));

const zt = ztController as jest.Mocked<typeof ztController>;
const nwid = "a1b2c3d4e5f6a7b8";
const memberId = "aabbccddee";
const central = true;

type Caller = ReturnType<typeof setup>["caller"];
type Change = (caller: Caller, central: boolean) => Promise<unknown>;

/** Every procedure that changes a network, and one input for it. */
const changes: [string, Change][] = [
	[
		"name",
		(c, central) => c.network.networkName({ nwid, central, updateParams: { name: "a" } }),
	],
	[
		"description",
		(c, central) =>
			c.network.networkDescription({ nwid, central, updateParams: { description: "a" } }),
	],
	[
		"private",
		(c, central) =>
			c.network.privatePublicNetwork({ nwid, central, updateParams: { private: true } }),
	],
	[
		"IPv4",
		(c, central) =>
			c.network.enableIpv4AutoAssign({
				nwid,
				central,
				updateParams: { v4AssignMode: { zt: true } },
			}),
	],
	["IPv6", (c, central) => c.network.ipv6({ nwid, central, v6AssignMode: { zt: true } })],
	[
		"routes",
		(c, central) =>
			c.network.managedRoutes({
				nwid,
				central,
				updateParams: { routes: [{ target: "10.0.0.0/24" }] },
			}),
	],
	[
		"network range",
		(c, central) =>
			c.network.easyIpAssignment({
				nwid,
				central,
				updateParams: { routes: [{ target: "10.0.0.0/24" }] },
			}),
	],
	[
		"address pools",
		(c, central) =>
			c.network.advancedIpAssignment({
				nwid,
				central,
				updateParams: { ipAssignmentPools: [] },
			}),
	],
	[
		"DNS",
		(c, central) => c.network.dns({ nwid, central, updateParams: { clearDns: true } }),
	],
	["MTU", (c, central) => c.network.mtu({ nwid, central, updateParams: { mtu: 1400 } })],
	[
		"multicast",
		(c, central) =>
			c.network.multiCast({ nwid, central, updateParams: { multicastLimit: 8 } }),
	],
	[
		"flow rules",
		(c, central) =>
			c.network.setFlowRule({ nwid, central, updateParams: { flowRoute: "accept;" } }),
	],
	["deletion", (c, central) => c.network.deleteNetwork({ nwid, central })],
	[
		"mail invitation",
		(c, central) =>
			c.network.inviteUserByMail({ nwid, central, email: "new@example.com" }),
	],
	["new member", (c, central) => c.networkMember.create({ nwid, central, id: memberId })],
	[
		"member",
		(c, central) =>
			c.networkMember.Update({
				nwid,
				central,
				memberId,
				updateParams: { authorized: true },
			}),
	],
	[
		"member tags",
		(c, central) =>
			c.networkMember.Tags({ nwid, central, memberId, updateParams: { tags: [] } }),
	],
	[
		"member deletion",
		(c, central) => c.networkMember.delete({ nwid, central, id: memberId }),
	],
];

const sent = () => [
	...zt.network_update.mock.calls,
	...zt.network_delete.mock.calls,
	...zt.member_update.mock.calls,
	...zt.member_delete.mock.calls,
	...jest.mocked(sendMailWithTemplate).mock.calls,
];

/** A signed in user, and a database that has no row for the network. */
const setup = () => {
	const prisma = mockDeep<PrismaClient>();
	prisma.network.findUnique.mockResolvedValue(null);
	const caller = appRouter.createCaller({
		session: { user: { id: "userid" } } as unknown as Session,
		prisma,
		wss: null,
		res: null,
		req: null,
	});
	return { prisma, caller };
};

// Central networks exist only in the user's ZeroTier Central account
describe("ZeroTier Central networks", () => {
	beforeEach(() => {
		jest.resetAllMocks();
		zt.get_network.mockResolvedValue({ config: {} } as never);
		zt.network_members.mockResolvedValue([] as never);
		zt.network_update.mockResolvedValue({ id: nwid, config: {} } as never);
		zt.member_update.mockResolvedValue({} as never);
	});

	test.each(changes)(
		"%s: can be changed without a row in the database",
		async (_, change) => {
			const { prisma, caller } = setup();

			await change(caller, central);

			expect(sent()).toHaveLength(1);
			expect(zt.get_network).toHaveBeenCalledWith(expect.anything(), nwid, central);
			expect(prisma.network.findUnique).not.toHaveBeenCalled();
		},
	);

	test.each(changes)(
		"%s: leaves no trace when Central refuses the network",
		async (_, change) => {
			const { prisma, caller } = setup();
			zt.get_network.mockRejectedValue(new Error("Network or Member Not Found"));

			await expect(change(caller, central)).rejects.toThrow(
				"Network or Member Not Found",
			);

			expect(sent()).toEqual([]);
			expect(prisma.activityLog.create).not.toHaveBeenCalled();
		},
	);

	test.each(changes)("%s: a local network still needs access", async (_, change) => {
		const { prisma, caller } = setup();

		await expect(change(caller, false)).rejects.toMatchObject({ code: "NOT_FOUND" });

		expect(sent()).toEqual([]);
		expect(prisma.activityLog.create).not.toHaveBeenCalled();
	});

	test("reading a local network still needs access", async () => {
		const { caller } = setup();

		await expect(caller.network.getNetworkMembers({ nwid })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await expect(caller.network.getFlowRule({ nwid })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await expect(
			caller.networkMember.getMemberById({ nwid, id: memberId }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	test("reads a member and the flow rules", async () => {
		const { caller } = setup();
		zt.member_details.mockResolvedValue({ id: memberId } as never);

		await caller.networkMember.getMemberById({ nwid, central, id: memberId });

		expect(zt.member_details).toHaveBeenCalledWith(
			expect.anything(),
			nwid,
			memberId,
			central,
		);
		expect(await caller.network.getFlowRule({ nwid, central })).toContain("accept;");
	});

	test("wraps the changes in a config object", async () => {
		const { caller } = setup();

		await caller.network.dns({ nwid, central, updateParams: { clearDns: true } });

		expect(zt.network_update).toHaveBeenCalledWith(
			expect.objectContaining({
				updateParams: { config: { dns: { domain: "", servers: [] } } },
			}),
		);
	});

	test("lists the members", async () => {
		const { caller } = setup();
		zt.central_network_and_members.mockResolvedValue({
			members: [{ id: memberId, authorized: true }],
		} as never);

		const result = await caller.network.getNetworkMembers({ nwid, central });

		expect(result).toMatchObject({ totalCount: 1, authorizedCount: 1 });
	});

	test("searches and sorts the members before it takes a page", async () => {
		const { caller } = setup();
		zt.central_network_and_members.mockResolvedValue({
			members: [
				{ id: "cc", name: "Printer", authorized: true, ipAssignments: ["10.0.0.10"] },
				{ id: "aa", name: "laptop", authorized: true, ipAssignments: ["10.0.0.9"] },
				{ id: "bb", name: "printer 2", authorized: false, ipAssignments: [] },
			],
		} as never);
		const list = async (input: object) => {
			const result = await caller.network.getNetworkMembers({ nwid, central, ...input });
			return [result.members.map(({ id }) => id), result.totalCount];
		};

		expect(await list({ search: "PRINTER", pageSize: 1 })).toEqual([["bb"], 2]);
		expect(await list({ search: "10.0.0.9" })).toEqual([["aa"], 1]);
		expect(await list({ search: "nothing" })).toEqual([[], 0]);
		expect(await list({ sortDir: "desc" })).toEqual([["cc", "bb", "aa"], 3]);
		expect(await list({ sortBy: "name" })).toEqual([["aa", "cc", "bb"], 3]);
		expect(await list({ sortBy: "ipAssignments" })).toEqual([["bb", "aa", "cc"], 3]);
		expect(await list({ sortBy: "authorized" })).toEqual([["bb", "aa", "cc"], 3]);
	});

	test("sends the member's name and description next to the config", async () => {
		const { prisma, caller } = setup();
		prisma.userOptions.findFirst.mockResolvedValue({ renameNodeGlobally: true } as never);

		await caller.networkMember.Update({
			nwid,
			memberId,
			central,
			updateParams: { name: "pc", description: "desk", authorized: true },
		});

		expect(zt.member_update).toHaveBeenCalledTimes(1);
		expect(zt.member_update).toHaveBeenCalledWith(
			expect.objectContaining({
				central,
				updateParams: { name: "pc", description: "desk", config: { authorized: true } },
			}),
		);
		// The device can be in local networks too, those are not renamed with it
		expect(prisma.network_members.findMany).not.toHaveBeenCalled();
	});

	test("keeps the routes that Central has when the address pool changes", async () => {
		const { caller } = setup();
		zt.get_network.mockResolvedValue({
			config: { routes: [{ target: "192.168.5.0/24", via: "10.0.0.1" }] },
		} as never);

		await caller.network.advancedIpAssignment({
			nwid,
			central,
			updateParams: {
				ipAssignmentPools: [{ ipRangeStart: "10.0.0.1", ipRangeEnd: "10.0.0.254" }],
			},
		});

		const { config } = zt.network_update.mock.calls[0][0].updateParams;
		expect(config.routes.map(({ target }) => target)).toEqual([
			"192.168.5.0/24",
			"10.0.0.0/24",
		]);
	});

	test("deauthorizes every member before the network is deleted", async () => {
		const { prisma, caller } = setup();
		zt.network_members.mockResolvedValue([
			{ nodeId: memberId },
			{ nodeId: "1122334455" },
		] as never);

		const order: string[] = [];
		zt.member_update.mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
			order.push("deauthorized");
			return {} as never;
		});
		zt.network_delete.mockImplementation(async () => {
			order.push("deleted");
			return {} as never;
		});

		await caller.network.deleteNetwork({ nwid, central });

		expect(order).toEqual(["deauthorized", "deauthorized", "deleted"]);
		expect(
			zt.member_update.mock.calls.map(([{ memberId, updateParams }]) => [
				memberId,
				updateParams,
			]),
		).toEqual([
			[memberId, { config: { authorized: false } }],
			["1122334455", { config: { authorized: false } }],
		]);
		expect(zt.network_delete).toHaveBeenCalledWith(expect.anything(), nwid, central);
		expect(prisma.network.deleteMany).not.toHaveBeenCalled();
	});

	test("refuses changes that only make sense for a stored route", async () => {
		const { prisma, caller } = setup();

		await expect(
			caller.network.managedRoutes({
				nwid,
				central,
				updateParams: { note: "note", via: "10.0.0.1", routeId: "route" },
			}),
		).rejects.toThrow("full list of routes");

		expect(prisma.routes.update).not.toHaveBeenCalled();
		expect(zt.network_update).not.toHaveBeenCalled();
	});

	test("does not look at the local member when one is deleted", async () => {
		const { prisma, caller } = setup();

		await caller.networkMember.delete({ nwid, central, id: memberId });

		expect(prisma.network_members.findFirst).not.toHaveBeenCalled();
		expect(zt.member_delete).toHaveBeenCalledWith(expect.objectContaining({ central }));
	});

	test("never asks Central for something that is not a network id", async () => {
		const { caller } = setup();

		await expect(
			caller.network.inviteUserByMail({
				nwid: "any text",
				central,
				email: "new@example.com",
			}),
		).rejects.toThrow("Invalid network ID provided");
		expect(zt.get_network).not.toHaveBeenCalled();
	});
});
