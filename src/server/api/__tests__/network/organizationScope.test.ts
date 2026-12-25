import { beforeEach, describe, expect, test } from "@jest/globals";
import type { PrismaClient } from "@prisma/client";
import { type DeepMockProxy, mockDeep } from "jest-mock-extended";
import type { PartialDeep } from "type-fest";
import type { Session } from "~/lib/authTypes";
import { sendOrganizationAdminNotification } from "~/utils/organizationNotifications";
import { sendWebhook } from "~/utils/webhook";
import * as ztController from "~/utils/ztApi";
import { appRouter } from "../../root";

jest.mock("~/utils/ztApi", () => ({
	network_members: jest.fn(),
	network_update: jest.fn(),
	network_delete: jest.fn(),
	get_network: jest.fn(),
	member_update: jest.fn(),
	member_delete: jest.fn(),
}));

jest.mock("~/utils/webhook", () => ({ sendWebhook: jest.fn() }));

jest.mock("~/utils/mail", () => ({ sendMailWithTemplate: jest.fn() }));

jest.mock("~/utils/organizationNotifications", () => ({
	sendOrganizationAdminNotification: jest.fn(),
}));

jest.mock("~/server/api/services/organizationQuotaService", () => ({
	...jest.requireActual<object>("~/server/api/services/organizationQuotaService"),
	assertOrgMemberCap: jest.fn(),
	assertOrgMemberCanBeHidden: jest.fn(),
	assertOrgMemberRestoreFitsCap: jest.fn(),
	assertOrgNetworkCanBePublic: jest.fn(),
}));

const nwid = "a1b2c3d4e5f6a7b8";
const otherNwid = "b1b2c3d4e5f6a7b8";
const memberId = "aaaaaaaaaa";
const ownOrg = "own-org";

const setup = (networkOrganizationId: string | null) => {
	const prisma = mockDeep<PrismaClient>() as unknown as DeepMockProxy<PrismaClient>;
	const session: PartialDeep<Session> = {
		expires: new Date().toISOString(),
		user: { id: "userid", name: "Alice", email: "alice@test.com" },
	};
	const member = { id: memberId, nwid, nodeid: 1, name: "device", deleted: false };

	prisma.network.findUnique.mockResolvedValue({
		name: "net",
		authorId: networkOrganizationId ? null : "userid",
		organizationId: networkOrganizationId,
	} as never);
	prisma.network.findFirst.mockResolvedValue({ name: "net" } as never);
	prisma.network.update.mockResolvedValue({ networkMembers: [member] } as never);
	prisma.userOrganizationRole.findFirst.mockResolvedValue({ role: "USER" } as never);
	prisma.organizationSettings.findUnique.mockResolvedValue({
		networkConfigRole: "USER",
		renameNodeGlobally: true,
	} as never);
	prisma.organizationSettings.upsert.mockResolvedValue({
		renameNodeGlobally: true,
	} as never);
	prisma.userOptions.findFirst.mockResolvedValue({ renameNodeGlobally: true } as never);
	prisma.network_members.findUnique.mockResolvedValue(null);
	prisma.network_members.findFirst.mockResolvedValue(member as never);
	prisma.network_members.findMany.mockResolvedValue([
		{ ...member, nwid: otherNwid },
	] as never);
	prisma.network_members.updateMany.mockResolvedValue({ count: 1 });
	prisma.notation.findUnique.mockResolvedValue({ nwid } as never);
	prisma.notation.upsert.mockResolvedValue({ id: 1 } as never);
	prisma.networkMemberNotation.findMany.mockResolvedValue([]);
	prisma.routes.findMany.mockResolvedValue([]);

	const caller = appRouter.createCaller({
		session: session as Session,
		prisma,
		wss: null,
		res: null,
		req: null,
	});
	return { prisma, caller };
};

type Caller = ReturnType<typeof setup>["caller"];

// Procedures that log or report a change to a network.
const procedures: Record<string, (caller: Caller) => Promise<unknown>> = {
	"network.deleteNetwork": (c) => c.network.deleteNetwork({ nwid }),
	"network.ipv6": (c) => c.network.ipv6({ nwid, v6AssignMode: { zt: true } }),
	"network.enableIpv4AutoAssign": (c) =>
		c.network.enableIpv4AutoAssign({
			nwid,
			updateParams: { v4AssignMode: { zt: true } },
		}),
	"network.managedRoutes": (c) =>
		c.network.managedRoutes({ nwid, updateParams: { routes: [] } }),
	"network.easyIpAssignment": (c) =>
		c.network.easyIpAssignment({
			nwid,
			updateParams: { routes: [{ target: "10.0.0.0/24", via: null }] },
		}),
	"network.advancedIpAssignment": (c) =>
		c.network.advancedIpAssignment({
			nwid,
			updateParams: { ipAssignmentPools: [] },
		}),
	"network.privatePublicNetwork": (c) =>
		c.network.privatePublicNetwork({ nwid, updateParams: { private: true } }),
	"network.networkName": (c) =>
		c.network.networkName({ nwid, updateParams: { name: "new" } }),
	"network.networkDescription": (c) =>
		c.network.networkDescription({ nwid, updateParams: { description: "new" } }),
	"network.dns": (c) => c.network.dns({ nwid, updateParams: { clearDns: true } }),
	"network.mtu": (c) => c.network.mtu({ nwid, updateParams: { mtu: 2800 } }),
	"network.multiCast": (c) =>
		c.network.multiCast({ nwid, updateParams: { multicastLimit: 32 } }),
	"network.setFlowRule": (c) =>
		c.network.setFlowRule({ nwid, updateParams: { flowRoute: "accept;" } }),
	"network.inviteUserByMail": (c) =>
		c.network.inviteUserByMail({ nwid, email: "bob@test.com" }),
	"network.addAnotation": (c) =>
		c.network.addAnotation({ nwid, name: "label", nodeid: 1 }),
	"networkMember.create": (c) => c.networkMember.create({ nwid, id: memberId }),
	"networkMember.Update": (c) =>
		c.networkMember.Update({ nwid, memberId, updateParams: { authorized: false } }),
	"networkMember.Tags": (c) =>
		c.networkMember.Tags({ nwid, memberId, updateParams: { tags: [] } }),
	"networkMember.UpdateDatabaseOnly": (c) =>
		c.networkMember.UpdateDatabaseOnly({
			nwid,
			id: memberId,
			updateParams: { description: "new" },
		}),
	"networkMember.stash": (c) => c.networkMember.stash({ nwid, id: memberId }),
	"networkMember.delete": (c) => c.networkMember.delete({ nwid, id: memberId }),
	"networkMember.removeMemberAnotations": (c) =>
		c.networkMember.removeMemberAnotations({ notationId: 1, nodeid: 1 }),
	"networkMember.bulkDeleteStashed": (c) => c.networkMember.bulkDeleteStashed({ nwid }),
};

// These only write to the activity log.
const withoutWebhook = [
	"network.inviteUserByMail",
	"network.addAnotation",
	"networkMember.removeMemberAnotations",
];
const withNotification = [
	"network.deleteNetwork",
	"networkMember.create",
	"networkMember.Update",
	"networkMember.stash",
	"networkMember.delete",
];

const loggedOrganizations = (prisma: DeepMockProxy<PrismaClient>) =>
	new Set(prisma.activityLog.create.mock.calls.map(([args]) => args.data.organizationId));
const webhookOrganizations = () =>
	new Set(jest.mocked(sendWebhook).mock.calls.map(([data]) => data.organizationId));
const notifiedOrganizations = () =>
	new Set(
		jest
			.mocked(sendOrganizationAdminNotification)
			.mock.calls.map(([data]) => data.organizationId),
	);

beforeEach(() => {
	jest.clearAllMocks();
	jest.mocked(ztController.network_members).mockResolvedValue({} as never);
	jest.mocked(ztController.network_update).mockResolvedValue({} as never);
	jest.mocked(ztController.member_update).mockResolvedValue({ id: memberId } as never);
	jest
		.mocked(ztController.get_network)
		.mockResolvedValue({ v6AssignMode: {}, routes: [], dns: {} } as never);
});

describe.each(Object.keys(procedures))("%s", (name) => {
	const run = procedures[name];

	test("reports to the network's organization", async () => {
		const { prisma, caller } = setup(ownOrg);

		await run(caller);

		expect(loggedOrganizations(prisma)).toEqual(new Set([ownOrg]));
		expect(webhookOrganizations()).toEqual(
			new Set(withoutWebhook.includes(name) ? [] : [ownOrg]),
		);
		expect(notifiedOrganizations()).toEqual(
			new Set(withNotification.includes(name) ? [ownOrg] : []),
		);
	});
});

describe("global device naming", () => {
	const rename = { nwid, memberId, updateParams: { name: "renamed" } };

	test("a rename reaches the other networks of the network's organization", async () => {
		const { prisma, caller } = setup(ownOrg);

		await caller.networkMember.Update(rename);

		expect(prisma.network_members.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ nwid_ref: { organizationId: ownOrg } }),
			}),
		);
		expect(ztController.member_update).toHaveBeenCalledWith(
			expect.objectContaining({ nwid: otherNwid, updateParams: { name: "renamed" } }),
		);
	});
});

test("deleting an organization network removes its row", async () => {
	const { prisma, caller } = setup(ownOrg);

	await caller.network.deleteNetwork({ nwid });

	expect(prisma.network.deleteMany).toHaveBeenCalledWith({
		where: { organizationId: ownOrg, nwid },
	});
});
