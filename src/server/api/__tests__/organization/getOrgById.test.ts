import { describe, it, expect, beforeEach } from "@jest/globals";
import { PrismaClient, Role } from "@prisma/client";
import { type PartialDeep } from "type-fest";
import type { Session } from "~/lib/authTypes";
import * as ztController from "~/utils/ztApi";
import { appRouter } from "../../root";

// Mock the ZeroTier controller. The member count is computed by the database, so
// the controller should only be hit by the background reconciliation, with one
// request per network.
jest.mock("~/utils/ztApi", () => ({
	member_details: jest.fn(),
	network_members: jest.fn(),
}));

const mockSession: PartialDeep<Session> = {
	expires: new Date().toISOString(),
	user: {
		id: "userid",
		name: "Bernt Christian",
		email: "mail@gmail.com",
	},
};

// Flush pending microtasks/macrotasks so the fire-and-forget background
// reconciliation has a chance to run before we assert on its side effects.
const flushPromises = async (times = 20): Promise<void> => {
	for (let i = 0; i < times; i++) {
		await new Promise((resolve) => setImmediate(resolve));
	}
};

const organizationId = "org";
const organization = {
	id: organizationId,
	orgName: "Test Org",
	ownerId: "userid",
	userRoles: [],
	users: [],
	webhooks: [],
	invitations: [],
	networks: [
		{ nwid: "nw1", name: "network-one" },
		{ nwid: "nw2", name: "network-two" },
		{ nwid: "nw3", name: "network-without-members" },
	],
};

// Build a Prisma mock that satisfies the role check, the org lookup and the
// member queries. `memberIds` are the active members of each network.
const createPrismaMock = (
	org: unknown,
	memberIds: Record<string, string[]> = {},
): PrismaClient => {
	const prismaMock = new PrismaClient();
	prismaMock.userOrganizationRole.findFirst = jest
		.fn()
		.mockResolvedValue({ role: "ADMIN" });
	prismaMock.organization.findUnique = jest.fn().mockResolvedValue(org);
	(prismaMock.network_members as unknown as { groupBy: jest.Mock }).groupBy = jest
		.fn()
		.mockResolvedValue([
			{ nwid: "nw1", authorized: true, _count: { _all: 1 } },
			{ nwid: "nw1", authorized: false, _count: { _all: 1 } },
			{ nwid: "nw2", authorized: true, _count: { _all: 1 } },
		]);
	prismaMock.network_members.findMany = jest.fn(({ where }) =>
		Promise.resolve((memberIds[where.nwid] ?? []).map((id) => ({ id }))),
	) as unknown as PrismaClient["network_members"]["findMany"];
	prismaMock.network_members.deleteMany = jest.fn().mockResolvedValue({ count: 1 });
	return prismaMock;
};

const createCaller = (prismaMock: PrismaClient) =>
	appRouter.createCaller({
		session: mockSession as Session,
		wss: null,
		prisma: prismaMock,
		res: null,
		req: null,
	});

describe("organization getOrgById member counts", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		jest.spyOn(console, "error").mockImplementation(() => {});
		(ztController.network_members as jest.Mock).mockResolvedValue({});
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it("counts authorized and total members in the database, without the member rows", async () => {
		const prismaMock = createPrismaMock(organization);
		const result = await createCaller(prismaMock).org.getOrgById({ organizationId });

		expect(result.networks.map(({ memberCounts }) => memberCounts)).toEqual([
			{ authorized: 1, total: 2, display: "1 (2)" },
			{ authorized: 1, total: 1, display: "1 (1)" },
			{ authorized: 0, total: 0, display: "0 (0)" },
		]);
		expect(result.memberCounts).toEqual({ authorized: 2, total: 3, display: "2 (3)" });

		// Stashed and permanently deleted members are not counted
		expect(prismaMock.network_members.groupBy as jest.Mock).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					nwid: { in: ["nw1", "nw2", "nw3"] },
					deleted: false,
					permanentlyDeleted: false,
				},
			}),
		);
		const { include } = (prismaMock.organization.findUnique as jest.Mock).mock
			.calls[0][0];
		expect(include.networks).toBe(true);

		await flushPromises();
	});

	it("returns counts without blocking on the controller", async () => {
		// A controller call that never resolves would hang the request if the
		// counting path awaited it. The query must still resolve from the database.
		(ztController.network_members as jest.Mock).mockImplementation(
			() => new Promise(() => {}),
		);

		// Another id, the reconciliation of this one stays in flight forever
		const prismaMock = createPrismaMock(organization, { nw1: ["m1"] });
		const result = await createCaller(prismaMock).org.getOrgById({
			organizationId: "org-nonblocking",
		});

		expect(result.memberCounts.display).toBe("2 (3)");
	});

	it("removes only members the controller no longer lists, with one request per network", async () => {
		(ztController.network_members as jest.Mock).mockImplementation((_ctx, nwid) =>
			Promise.resolve(nwid === "nw1" ? { m1: 4 } : { m3: 1 }),
		);

		const prismaMock = createPrismaMock(organization, {
			nw1: ["m1", "m2"],
			nw2: ["m3"],
		});
		await createCaller(prismaMock).org.getOrgById({ organizationId });
		await flushPromises();

		expect(prismaMock.network_members.deleteMany).toHaveBeenCalledTimes(1);
		expect(prismaMock.network_members.deleteMany).toHaveBeenCalledWith({
			where: {
				nwid: "nw1",
				id: { in: ["m2"] },
				deleted: false,
				permanentlyDeleted: false,
			},
		});
		// A device that was just added may not be on the controller yet
		const { creationTime } = (prismaMock.network_members.findMany as jest.Mock).mock
			.calls[0][0].where;
		expect(creationTime.lt.getTime()).toBeLessThan(Date.now() - 30_000);
		// nw3 has no members to check
		expect(ztController.network_members).toHaveBeenCalledTimes(2);
		expect(ztController.member_details).not.toHaveBeenCalled();
	});

	it("deletes nothing in a network the controller cannot list, and goes on with the rest", async () => {
		(ztController.network_members as jest.Mock).mockImplementation((_ctx, nwid) =>
			nwid === "nw1"
				? Promise.reject(new Error("Network or Member Not Found"))
				: Promise.resolve({}),
		);

		const prismaMock = createPrismaMock(organization, { nw1: ["m1"], nw2: ["m3"] });
		await createCaller(prismaMock).org.getOrgById({ organizationId });
		await flushPromises();

		expect(prismaMock.network_members.deleteMany).toHaveBeenCalledTimes(1);
		expect(prismaMock.network_members.deleteMany).toHaveBeenCalledWith(
			expect.objectContaining({ where: expect.objectContaining({ nwid: "nw2" }) }),
		);
	});
});

describe("organization getOrgById webhooks", () => {
	const load = async (role: Role) => {
		const webhook = { id: "hook", name: "hook", url: "https://example.com/hook" };
		const prismaMock = createPrismaMock(null);
		prismaMock.userOrganizationRole.findFirst = jest.fn().mockResolvedValue({ role });
		prismaMock.organization.findUnique = jest.fn(({ include }) =>
			Promise.resolve({
				id: "org",
				userRoles: [],
				users: [],
				invitations: [],
				networks: [],
				...(include.webhooks && { webhooks: [webhook] }),
			}),
		) as unknown as PrismaClient["organization"]["findUnique"];
		const result = await createCaller(prismaMock).org.getOrgById({
			organizationId: "org",
		});
		return result.webhooks.map(({ id }) => id);
	};

	it("lists the webhooks for an organization admin", async () => {
		expect(await load(Role.ADMIN)).toEqual(["hook"]);
	});

	it.each([Role.READ_ONLY, Role.AUTHORIZE_ONLY, Role.USER, Role.MODERATOR])(
		"gives %s an empty list",
		async (role) => {
			expect(await load(role)).toEqual([]);
		},
	);
});
