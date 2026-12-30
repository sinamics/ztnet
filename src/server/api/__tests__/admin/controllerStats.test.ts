jest.mock("~/utils/ztApi", () => ({
	get_controller_networks: jest.fn(),
	get_controller_status: jest.fn(),
	local_network_and_membercount: jest.fn(),
}));

import { appRouter } from "~/server/api/root";
import type { Session } from "~/lib/authTypes";
import * as ztController from "~/utils/ztApi";

const listNetworks = ztController.get_controller_networks as jest.Mock;
const networkDetails = ztController.local_network_and_membercount as jest.Mock;
const controllerStatus = ztController.get_controller_status as jest.Mock;

const callerAs = (role: "ADMIN" | "USER", prisma: unknown = {}) =>
	appRouter.createCaller({
		session: { user: { id: "me", role } } as unknown as Session,
		wss: null,
		prisma: prisma as never,
		res: null,
		req: null,
	}).admin;

const network = (nwid: string, third: number) => ({
	nwid,
	ipAssignmentPools: [
		{ ipRangeStart: `10.121.${third}.1`, ipRangeEnd: `10.121.${third}.254` },
	],
});

let running = 0;
let mostAtOnce = 0;

beforeEach(() => {
	jest.clearAllMocks();
	running = 0;
	mostAtOnce = 0;
	controllerStatus.mockResolvedValue({ online: true, version: "1.14.2" });
	networkDetails.mockImplementation(async (_ctx, nwid: string) => {
		running++;
		mostAtOnce = Math.max(mostAtOnce, running);
		await new Promise((resolve) => setImmediate(resolve));
		running--;
		// Two networks share each address range
		const index = Number(nwid.slice(2));
		return { network: network(nwid, Math.floor(index / 2)), memberCount: index };
	});
});

const nwids = Array.from({ length: 12 }, (_, i) => `nw${i}`);

it("adds up all networks of the controller, a few at a time", async () => {
	listNetworks.mockResolvedValue(nwids);

	const stats = await callerAs("ADMIN").getControllerStats();

	expect(stats).toEqual({
		networkCount: 12,
		totalMembers: 66,
		controllerStatus: { online: true, version: "1.14.2" },
		assignedIPs: [0, 1, 2, 3, 4, 5].map((third) => `10.121.${third}.0/24`),
	});
	expect(mostAtOnce).toBe(5);
});

it("reports an error when the controller cannot be reached", async () => {
	listNetworks.mockRejectedValue(new Error("connect ECONNREFUSED"));
	await expect(callerAs("ADMIN").getControllerStats()).rejects.toThrow("ECONNREFUSED");
});

it("lists the details of unlinked networks in order, a few at a time", async () => {
	listNetworks.mockResolvedValue(nwids);
	const prisma = {
		network: {
			findMany: jest.fn().mockResolvedValue([{ nwid: "nw0" }, { nwid: "nw5" }]),
		},
	};

	const unlinked = await callerAs("ADMIN", prisma).unlinkedNetwork({ getDetails: true });

	expect(
		unlinked.map((entry) => (typeof entry === "string" ? entry : entry.network.nwid)),
	).toEqual(nwids.filter((nwid) => nwid !== "nw0" && nwid !== "nw5"));
	expect(mostAtOnce).toBe(5);
});

it("is closed to users who are not instance admins", async () => {
	await expect(callerAs("USER").getControllerStats()).rejects.toMatchObject({
		code: "FORBIDDEN",
	});
	await expect(callerAs("USER").unlinkedNetwork({})).rejects.toMatchObject({
		code: "FORBIDDEN",
	});
	expect(listNetworks).not.toHaveBeenCalled();
});
