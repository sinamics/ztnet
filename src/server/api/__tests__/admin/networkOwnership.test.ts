/**
 * Transferring personal networks between users, and deleting a user that owns
 * networks. Both are instance admin only.
 */
jest.mock("~/utils/docker", () => ({ isRunningInDocker: () => true }));
jest.mock("~/utils/rateLimit", () => () => ({
	check: jest.fn().mockResolvedValue(true),
}));
jest.mock("~/utils/mail", () => ({
	sendMailWithTemplate: jest.fn(),
	mailTemplateMap: {},
}));
jest.mock("~/utils/ztApi", () => ({
	ZT_FOLDER: "/var/lib/zerotier-one",
	get_controller_networks: jest.fn(),
	network_members: jest.fn(),
	member_update: jest.fn(),
	network_delete: jest.fn(),
}));

import { appRouter } from "~/server/api/root";
import type { Session } from "~/lib/authTypes";
import * as ztController from "~/utils/ztApi";

const ADMIN = "admin-1";
const OWNER = "owner-1";
const RECIPIENT = "recipient-1";
const NW_A = "aaaaaaaaaaaaaaaa";
const NW_B = "bbbbbbbbbbbbbbbb";
const FOREIGN = "ffffffffffffffff";

const activeRecipient = {
	email: "recipient@example.com",
	role: "USER",
	isActive: true,
	expiresAt: null as Date | null,
	userGroup: null as { maxNetworks: number; expiresAt: Date | null } | null,
	_count: { network: 0 },
};

type WhereNetworks = { authorId: string; nwid?: { in: string[] } };

const buildPrisma = ({
	ownerRole = "USER",
	owned = [NW_A, NW_B],
	recipient = activeRecipient as typeof activeRecipient | null,
} = {}) => {
	let networks = [...owned];
	const prisma = {
		$queryRaw: jest.fn().mockResolvedValue([]),
		$transaction: jest.fn(),
		user: {
			findUnique: jest
				.fn()
				.mockImplementation(({ where }) =>
					Promise.resolve(where.id === RECIPIENT ? recipient : { role: ownerRole }),
				),
			delete: jest.fn().mockResolvedValue({ id: OWNER }),
		},
		network: {
			findMany: jest
				.fn()
				.mockImplementation(({ where }: { where: WhereNetworks }) =>
					Promise.resolve(
						networks
							.filter((nwid) => !where.nwid || where.nwid.in.includes(nwid))
							.map((nwid) => ({ nwid, nw_userid: { email: "owner@example.com" } })),
					),
				),
			count: jest.fn().mockImplementation(() => Promise.resolve(networks.length)),
			updateMany: jest.fn().mockResolvedValue({}),
			deleteMany: jest.fn().mockImplementation(({ where }) => {
				networks = networks.filter((nwid) => nwid !== where.nwid);
				return Promise.resolve({});
			}),
		},
		activityLog: {
			create: jest.fn().mockResolvedValue({}),
			createMany: jest.fn().mockResolvedValue({}),
		},
	};
	prisma.$transaction.mockImplementation((run) => run(prisma));
	return prisma;
};

const callerFor = (prisma: ReturnType<typeof buildPrisma>, role = "ADMIN") =>
	appRouter.createCaller({
		session: { user: { id: ADMIN, role } } as unknown as Session,
		wss: null,
		prisma: prisma as never,
		res: null,
		req: null,
	}).admin;

const controller = ztController as jest.Mocked<typeof ztController>;

beforeEach(() => {
	jest.resetAllMocks();
	controller.get_controller_networks.mockResolvedValue([NW_A, NW_B, FOREIGN]);
	controller.network_members.mockResolvedValue({ "1122334455": 1 } as never);
});

describe("admin.transferNetworks", () => {
	const input = { fromUserId: OWNER, toUserId: RECIPIENT, nwids: [NW_A] };

	it("moves only the selected networks and logs it", async () => {
		const prisma = buildPrisma();
		await expect(callerFor(prisma).transferNetworks(input)).resolves.toEqual({
			transferred: 1,
		});
		expect(prisma.network.updateMany).toHaveBeenCalledWith({
			where: { authorId: OWNER, nwid: { in: [NW_A] } },
			data: { authorId: RECIPIENT },
		});
		expect(prisma.activityLog.createMany).toHaveBeenCalledWith({
			data: [
				{
					action: `Transferred network ${NW_A} from owner@example.com to recipient@example.com`,
					performedById: ADMIN,
				},
			],
		});
	});

	const expectNothingWritten = (prisma: ReturnType<typeof buildPrisma>) => {
		expect(prisma.network.updateMany).not.toHaveBeenCalled();
		expect(prisma.activityLog.createMany).not.toHaveBeenCalled();
	};

	it("rejects users that are not instance admin", async () => {
		const prisma = buildPrisma();
		const caller = callerFor(prisma, "USER");
		await expect(caller.transferNetworks(input)).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		await expect(caller.getUserNetworks({ userId: OWNER })).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		expect(prisma.network.findMany).not.toHaveBeenCalled();
		expectNothingWritten(prisma);
	});

	it("rejects the whole request when a network belongs to someone else", async () => {
		const prisma = buildPrisma();
		await expect(
			callerFor(prisma).transferNetworks({ ...input, nwids: [NW_A, FOREIGN] }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expectNothingWritten(prisma);
	});

	const past = new Date("2020-01-01");
	it.each([
		["does not exist", null],
		["is disabled", { ...activeRecipient, isActive: false }],
		["is expired", { ...activeRecipient, expiresAt: past }],
		[
			"is in an expired group",
			{ ...activeRecipient, userGroup: { maxNetworks: 10, expiresAt: past } },
		],
		[
			"would exceed the group limit",
			{
				...activeRecipient,
				userGroup: { maxNetworks: 2, expiresAt: null },
				_count: { network: 2 },
			},
		],
	])("rejects a recipient that %s", async (_reason, recipient) => {
		const prisma = buildPrisma({ recipient });
		await expect(callerFor(prisma).transferNetworks(input)).rejects.toThrow();
		expectNothingWritten(prisma);
	});

	it("allows a transfer that exactly fills the group limit", async () => {
		const prisma = buildPrisma({
			recipient: {
				...activeRecipient,
				userGroup: { maxNetworks: 2, expiresAt: null },
				_count: { network: 1 },
			},
		});
		await expect(callerFor(prisma).transferNetworks(input)).resolves.toEqual({
			transferred: 1,
		});
	});

	it("rejects transferring to the current owner", async () => {
		const prisma = buildPrisma();
		await expect(
			callerFor(prisma).transferNetworks({ ...input, toUserId: OWNER }),
		).rejects.toThrow("already owns");
		expectNothingWritten(prisma);
	});
});

describe("admin.deleteUser", () => {
	it("refuses to delete a user with networks when no choice was made", async () => {
		const prisma = buildPrisma();
		await expect(callerFor(prisma).deleteUser({ id: OWNER })).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
		});
		expect(prisma.user.delete).not.toHaveBeenCalled();
		expect(controller.network_delete).not.toHaveBeenCalled();
	});

	it("deletes a user without networks", async () => {
		const prisma = buildPrisma({ owned: [] });
		await callerFor(prisma).deleteUser({ id: OWNER });
		expect(prisma.user.delete).toHaveBeenCalledTimes(1);
	});

	it("transfers every network before deleting the user", async () => {
		const prisma = buildPrisma();
		await callerFor(prisma).deleteUser({ id: OWNER, transferNetworksTo: RECIPIENT });
		expect(prisma.network.updateMany).toHaveBeenCalledWith({
			where: { authorId: OWNER },
			data: { authorId: RECIPIENT },
		});
		expect(prisma.network.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
			prisma.user.delete.mock.invocationCallOrder[0],
		);
		expect(controller.network_delete).not.toHaveBeenCalled();
	});

	it("keeps the user when the transfer is rejected", async () => {
		const prisma = buildPrisma({ recipient: { ...activeRecipient, isActive: false } });
		await expect(
			callerFor(prisma).deleteUser({ id: OWNER, transferNetworksTo: RECIPIENT }),
		).rejects.toThrow();
		expect(prisma.user.delete).not.toHaveBeenCalled();
	});

	it("removes the networks from the controller, then deletes the user", async () => {
		const prisma = buildPrisma();
		await callerFor(prisma).deleteUser({ id: OWNER, deleteNetworks: true });
		expect(controller.network_delete.mock.calls.map(([, nwid]) => nwid)).toEqual([
			NW_A,
			NW_B,
		]);
		expect(controller.member_update).toHaveBeenCalledWith(
			expect.objectContaining({ nwid: NW_A, updateParams: { authorized: false } }),
		);
		expect(prisma.user.delete).toHaveBeenCalledTimes(1);
	});

	it("skips the controller for networks it no longer has", async () => {
		controller.get_controller_networks.mockResolvedValue([NW_B]);
		const prisma = buildPrisma();
		await callerFor(prisma).deleteUser({ id: OWNER, deleteNetworks: true });
		expect(controller.network_delete).toHaveBeenCalledTimes(1);
		expect(prisma.user.delete).toHaveBeenCalledTimes(1);
	});

	it("keeps the user and the network when the controller fails", async () => {
		controller.network_delete.mockRejectedValue(new Error("controller down"));
		const prisma = buildPrisma();
		await expect(
			callerFor(prisma).deleteUser({ id: OWNER, deleteNetworks: true }),
		).rejects.toThrow("controller down");
		expect(prisma.network.deleteMany).not.toHaveBeenCalled();
		expect(prisma.user.delete).not.toHaveBeenCalled();
	});

	it("rejects users that are not instance admin, and deleting an admin", async () => {
		const prisma = buildPrisma({ ownerRole: "ADMIN" });
		await expect(
			callerFor(prisma, "USER").deleteUser({ id: OWNER, deleteNetworks: true }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(
			callerFor(prisma).deleteUser({ id: OWNER, deleteNetworks: true }),
		).rejects.toThrow("can't delete admin");
		expect(controller.network_delete).not.toHaveBeenCalled();
		expect(prisma.user.delete).not.toHaveBeenCalled();
	});
});
