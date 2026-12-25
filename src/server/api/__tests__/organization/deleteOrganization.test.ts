/**
 * Who may delete an organization, who may change that, and what the instance
 * admin list of organizations returns.
 */
jest.mock("~/utils/rateLimit", () => () => ({
	check: jest.fn().mockResolvedValue(true),
}));
jest.mock("~/utils/mail", () => ({
	sendMailWithTemplate: jest.fn(),
	mailTemplateMap: {},
}));
jest.mock("~/utils/webhook", () => ({ sendWebhook: jest.fn() }));
jest.mock("~/utils/organizationNotifications", () => ({
	sendOrganizationAdminNotification: jest.fn(),
}));
jest.mock("~/utils/ztApi", () => ({
	ZT_FOLDER: "/var/lib/zerotier-one",
	network_members: jest.fn(),
	member_update: jest.fn(),
	network_delete: jest.fn(),
}));

import { appRouter } from "~/server/api/root";
import type { Session } from "~/lib/authTypes";
import { sendWebhook } from "~/utils/webhook";
import * as ztController from "~/utils/ztApi";

const ORG = "org1";
const OWNER = "owner";
const OTHER = "other";
const NETWORKS = ["8056c2e21c000001", "8056c2e21c000002"];

const networkDelete = ztController.network_delete as jest.Mock;

const buildPrisma = ({
	allowAdminDelete,
	orgRole = null,
	owner = { id: OWNER, role: "ADMIN" },
}: {
	/** undefined: the organization has no settings row yet */
	allowAdminDelete?: boolean;
	/** organization role of the caller, null when not a member */
	orgRole?: string | null;
	/** the owner's user row, null when the account was deleted */
	owner?: { id: string; role: string } | null;
}) => {
	const prisma = {
		userOrganizationRole: {
			findFirst: jest.fn().mockResolvedValue(orgRole ? { role: orgRole } : null),
		},
		organization: {
			findUnique: jest.fn().mockResolvedValue({
				orgName: "office-org",
				ownerId: OWNER,
				networks: NETWORKS.map((nwid) => ({ nwid })),
				settings: allowAdminDelete === undefined ? null : { allowAdminDelete },
			}),
			findMany: jest.fn(),
			deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
		},
		organizationSettings: { upsert: jest.fn().mockResolvedValue({}) },
		network: {
			findFirst: jest.fn().mockResolvedValue({ name: "office-net" }),
			deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
		},
		activityLog: {
			create: jest.fn().mockResolvedValue({}),
			deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
		},
		user: { findMany: jest.fn(), findUnique: jest.fn().mockResolvedValue(owner) },
		$transaction: jest.fn(),
	};
	prisma.$transaction.mockImplementation((run) => run(prisma));
	return prisma;
};

type MockPrisma = ReturnType<typeof buildPrisma>;

const callerFor = (prisma: MockPrisma, id: string, role: "ADMIN" | "USER" = "ADMIN") =>
	appRouter.createCaller({
		session: { user: { id, role, email: `${id}@example.com` } } as unknown as Session,
		prisma: prisma as never,
		wss: null,
		res: null,
		req: null,
	});

const expectDeleted = (prisma: MockPrisma, performedById: string) => {
	expect(networkDelete.mock.calls.map((call) => call[1])).toEqual(NETWORKS);
	expect(sendWebhook).toHaveBeenCalledTimes(NETWORKS.length);
	expect(prisma.organization.deleteMany).toHaveBeenCalledWith({ where: { id: ORG } });
	// Last, and without an organization, so deleting the organization keeps it
	expect(prisma.activityLog.create).toHaveBeenLastCalledWith({
		data: { action: `Deleted organization office-org (${ORG})`, performedById },
	});
	expect(prisma.activityLog.create.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
		prisma.activityLog.deleteMany.mock.invocationCallOrder[0],
	);
};

const expectUntouched = (prisma: MockPrisma) => {
	expect(networkDelete).not.toHaveBeenCalled();
	expect(ztController.member_update).not.toHaveBeenCalled();
	expect(prisma.network.deleteMany).not.toHaveBeenCalled();
	expect(prisma.organization.deleteMany).not.toHaveBeenCalled();
	expect(prisma.activityLog.deleteMany).not.toHaveBeenCalled();
	expect(prisma.activityLog.create).not.toHaveBeenCalled();
	expect(sendWebhook).not.toHaveBeenCalled();
};

beforeEach(() => {
	jest.clearAllMocks();
	(ztController.network_members as jest.Mock).mockResolvedValue({});
	networkDelete.mockResolvedValue(undefined);
});

describe("org.deleteOrg", () => {
	it.each([undefined, false, true])(
		"lets the owner delete when allowAdminDelete is %p",
		async (allowAdminDelete) => {
			const prisma = buildPrisma({ allowAdminDelete, orgRole: "ADMIN" });
			await callerFor(prisma, OWNER).org.deleteOrg({ organizationId: ORG });
			expectDeleted(prisma, OWNER);
		},
	);

	it("lets an instance admin who is not a member delete when the owner allows it", async () => {
		const prisma = buildPrisma({ allowAdminDelete: true });
		await callerFor(prisma, OTHER).org.deleteOrg({ organizationId: ORG });
		expectDeleted(prisma, OTHER);
	});

	it.each([undefined, false])(
		"lets an instance admin who is not a member delete when the owner's account is gone and allowAdminDelete is %p",
		async (allowAdminDelete) => {
			const prisma = buildPrisma({ allowAdminDelete, owner: null });
			await callerFor(prisma, OTHER).org.deleteOrg({ organizationId: ORG });
			expect(prisma.user.findUnique).toHaveBeenCalledWith({
				where: { id: OWNER },
				select: { id: true },
			});
			expectDeleted(prisma, OTHER);
		},
	);

	it("rejects a user who is not an instance admin when the owner's account is gone", async () => {
		const prisma = buildPrisma({ owner: null, orgRole: "ADMIN" });
		await expect(
			callerFor(prisma, OTHER, "USER").org.deleteOrg({ organizationId: ORG }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expectUntouched(prisma);
	});

	it("still protects an owner who is no longer an instance admin", async () => {
		const prisma = buildPrisma({
			allowAdminDelete: false,
			owner: { id: OWNER, role: "USER" },
		});
		await expect(
			callerFor(prisma, OTHER).org.deleteOrg({ organizationId: ORG }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expectUntouched(prisma);
	});

	it.each([
		{ allowAdminDelete: undefined, orgRole: null },
		{ allowAdminDelete: false, orgRole: null },
		{ allowAdminDelete: false, orgRole: "USER" },
		{ allowAdminDelete: false, orgRole: "ADMIN" },
	])("rejects an instance admin who is not the owner: %p", async (state) => {
		const prisma = buildPrisma(state);
		await expect(
			callerFor(prisma, OTHER).org.deleteOrg({ organizationId: ORG }),
		).rejects.toThrow();
		expectUntouched(prisma);
	});

	it.each([false, true])(
		"rejects a user who is not an instance admin when allowAdminDelete is %p",
		async (allowAdminDelete) => {
			const prisma = buildPrisma({ allowAdminDelete, orgRole: "ADMIN" });
			await expect(
				callerFor(prisma, OTHER, "USER").org.deleteOrg({ organizationId: ORG }),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
			expectUntouched(prisma);
		},
	);

	it("rejects an organization that does not exist", async () => {
		const prisma = buildPrisma({});
		prisma.organization.findUnique.mockResolvedValue(null);
		await expect(
			callerFor(prisma, OTHER).org.deleteOrg({ organizationId: "missing" }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expectUntouched(prisma);
	});

	it("keeps the organization when the controller fails", async () => {
		networkDelete.mockRejectedValue(new Error("controller timeout"));
		const prisma = buildPrisma({ allowAdminDelete: true });
		await expect(
			callerFor(prisma, OTHER).org.deleteOrg({ organizationId: ORG }),
		).rejects.toThrow("controller timeout");
		expect(prisma.organization.deleteMany).not.toHaveBeenCalled();
		expect(prisma.activityLog.create).not.toHaveBeenCalled();
	});
});

describe("org.updateOrganizationSettings allowAdminDelete", () => {
	it.each([true, false])("lets the owner set it to %p", async (allowAdminDelete) => {
		const prisma = buildPrisma({ orgRole: "ADMIN" });
		await callerFor(prisma, OWNER).org.updateOrganizationSettings({
			organizationId: ORG,
			allowAdminDelete,
		});
		expect(prisma.organizationSettings.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				create: expect.objectContaining({ allowAdminDelete }),
				update: expect.objectContaining({ allowAdminDelete }),
			}),
		);
	});

	it.each([
		{ allowAdminDelete: true, orgRole: "ADMIN" },
		{ allowAdminDelete: false, orgRole: "ADMIN" },
		{ allowAdminDelete: true, orgRole: null },
	])("rejects everyone else: %p", async ({ allowAdminDelete, orgRole }) => {
		const prisma = buildPrisma({ orgRole });
		await expect(
			callerFor(prisma, OTHER).org.updateOrganizationSettings({
				organizationId: ORG,
				allowAdminDelete,
				renameNodeGlobally: true,
			}),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(prisma.organizationSettings.upsert).not.toHaveBeenCalled();
	});

	it("still lets an organization admin change the other settings", async () => {
		const prisma = buildPrisma({ orgRole: "ADMIN" });
		await callerFor(prisma, OTHER).org.updateOrganizationSettings({
			organizationId: ORG,
			renameNodeGlobally: true,
		});
		expect(prisma.organizationSettings.upsert).toHaveBeenCalledTimes(1);
	});
});

describe("admin.getOrganizations", () => {
	const organizations = [
		{ id: "a", ownerId: OTHER, settings: null },
		{ id: "b", ownerId: OWNER, settings: null },
		{ id: "c", ownerId: OWNER, settings: { allowAdminDelete: true } },
		{ id: "d", ownerId: "deleted-user", settings: { allowAdminDelete: false } },
	].map((org) => ({
		...org,
		orgName: `org-${org.id}`,
		description: null,
		_count: { users: 3 },
	}));
	const owners = [OTHER, OWNER].map((id) => ({
		id,
		name: id,
		email: `${id}@example.com`,
	}));

	const list = async () => {
		const prisma = buildPrisma({});
		prisma.organization.findMany.mockResolvedValue(organizations);
		prisma.user.findMany.mockResolvedValue(owners);
		return { prisma, result: await callerFor(prisma, OTHER).admin.getOrganizations() };
	};

	it("lists every organization with its owner and whether the caller may delete it", async () => {
		const { prisma, result } = await list();
		expect(prisma.organization.findMany.mock.calls[0][0]).not.toHaveProperty("where");
		expect(result.map(({ id, owner, canDelete }) => [id, owner?.id, canDelete])).toEqual([
			["a", OTHER, true],
			["b", OWNER, false],
			["c", OWNER, true],
			["d", undefined, true],
		]);
	});

	it("asks for and returns nothing but what the list shows", async () => {
		const { prisma, result } = await list();
		expect(prisma.organization.findMany.mock.calls[0][0].select).toEqual({
			id: true,
			orgName: true,
			description: true,
			ownerId: true,
			settings: { select: { allowAdminDelete: true } },
			_count: { select: { users: true } },
		});
		expect(prisma.user.findMany.mock.calls[0][0].select).toEqual({
			id: true,
			name: true,
			email: true,
		});
		expect(Object.keys(result[0]).sort()).toEqual([
			"canDelete",
			"description",
			"id",
			"memberCount",
			"orgName",
			"owner",
		]);
	});

	it("rejects a user who is not an instance admin", async () => {
		const prisma = buildPrisma({ orgRole: "ADMIN" });
		await expect(
			callerFor(prisma, OTHER, "USER").admin.getOrganizations(),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(prisma.organization.findMany).not.toHaveBeenCalled();
	});
});
