import type { PrismaClient } from "@prisma/client";
import { mockDeep } from "jest-mock-extended";
import type { Session } from "~/lib/authTypes";
import { sendMailWithTemplate } from "~/utils/mail";
import * as ztController from "~/utils/ztApi";
import { appRouter } from "../../root";

jest.mock("~/utils/ztApi", () => ({
	central_network_and_members: jest.fn(),
	get_network: jest.fn(),
	member_delete: jest.fn(),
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
		zt.network_update.mockResolvedValue({ id: nwid, config: {} } as never);
		zt.member_update.mockResolvedValue({} as never);
	});

	test("the network can be changed without a row in the database", async () => {
		const { caller } = setup();

		await caller.network.networkName({ nwid, central, updateParams: { name: "office" } });
		await caller.network.dns({ nwid, central, updateParams: { clearDns: true } });

		expect(zt.network_update.mock.calls.map(([params]) => params)).toEqual([
			expect.objectContaining({
				central,
				updateParams: { config: { name: "office" } },
			}),
			expect.objectContaining({
				central,
				updateParams: { config: { dns: { domain: "", servers: [] } } },
			}),
		]);
	});

	test("a local network still needs access, whatever the network id", async () => {
		const { caller } = setup();

		await expect(
			caller.network.networkName({ nwid, updateParams: { name: "office" } }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(caller.network.getNetworkMembers({ nwid })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await expect(
			caller.networkMember.Update({ nwid, memberId, updateParams: { name: "pc" } }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(zt.network_update).not.toHaveBeenCalled();
		expect(zt.member_update).not.toHaveBeenCalled();
	});

	test("lists the members", async () => {
		const { caller } = setup();
		zt.central_network_and_members.mockResolvedValue({
			members: [{ id: memberId, authorized: true }],
		} as never);

		const result = await caller.network.getNetworkMembers({ nwid, central });

		expect(result).toMatchObject({ totalCount: 1, authorizedCount: 1 });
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

		await caller.network.deleteNetwork({ nwid, central });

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

	test("does not read or change what is stored for a local network", async () => {
		const { prisma, caller } = setup();

		await caller.network.managedRoutes({
			nwid,
			central,
			updateParams: { note: "note", via: "10.0.0.1", routeId: "route" },
		});
		await caller.networkMember.delete({ nwid, central, id: memberId });

		expect(prisma.routes.findFirst).not.toHaveBeenCalled();
		expect(prisma.routes.findMany).not.toHaveBeenCalled();
		expect(prisma.routes.update).not.toHaveBeenCalled();
		expect(prisma.network_members.findFirst).not.toHaveBeenCalled();
		expect(zt.member_delete).toHaveBeenCalledWith(expect.objectContaining({ central }));
	});

	test("invites by mail only to a network that Central knows", async () => {
		const { caller } = setup();
		const invite = { central, email: "new@example.com" };

		await caller.network.inviteUserByMail({ ...invite, nwid });
		expect(sendMailWithTemplate).toHaveBeenCalledTimes(1);

		zt.get_network.mockRejectedValue(new Error("Network or Member Not Found"));
		await expect(caller.network.inviteUserByMail({ ...invite, nwid })).rejects.toThrow(
			"Network or Member Not Found",
		);
		await expect(
			caller.network.inviteUserByMail({ ...invite, nwid: "any text" }),
		).rejects.toThrow("Invalid network ID provided");
		expect(sendMailWithTemplate).toHaveBeenCalledTimes(1);
	});
});
