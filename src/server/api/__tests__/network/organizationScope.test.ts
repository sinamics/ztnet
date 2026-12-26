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
const foreignOrg = "foreign-org";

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
type Scope = { organizationId?: string };

// Every procedure that takes a network and still accepts an organizationId.
const procedures: Record<string, (caller: Caller, scope: Scope) => Promise<unknown>> = {
	"network.deleteNetwork": (c, s) => c.network.deleteNetwork({ nwid, ...s }),
	"network.ipv6": (c, s) => c.network.ipv6({ nwid, v6AssignMode: { zt: true }, ...s }),
	"network.enableIpv4AutoAssign": (c, s) =>
		c.network.enableIpv4AutoAssign({
			nwid,
			updateParams: { v4AssignMode: { zt: true } },
			...s,
		}),
	"network.managedRoutes": (c, s) =>
		c.network.managedRoutes({ nwid, updateParams: { routes: [] }, ...s }),
	"network.easyIpAssignment": (c, s) =>
		c.network.easyIpAssignment({
			nwid,
			updateParams: { routes: [{ target: "10.0.0.0/24", via: null }] },
			...s,
		}),
	"network.advancedIpAssignment": (c, s) =>
		c.network.advancedIpAssignment({
			nwid,
			updateParams: { ipAssignmentPools: [] },
			...s,
		}),
	"network.privatePublicNetwork": (c, s) =>
		c.network.privatePublicNetwork({ nwid, updateParams: { private: true }, ...s }),
	"network.networkName": (c, s) =>
		c.network.networkName({ nwid, updateParams: { name: "new" }, ...s }),
	"network.networkDescription": (c, s) =>
		c.network.networkDescription({ nwid, updateParams: { description: "new" }, ...s }),
	"network.dns": (c, s) =>
		c.network.dns({ nwid, updateParams: { clearDns: true }, ...s }),
	"network.mtu": (c, s) => c.network.mtu({ nwid, updateParams: { mtu: 2800 }, ...s }),
	"network.multiCast": (c, s) =>
		c.network.multiCast({ nwid, updateParams: { multicastLimit: 32 }, ...s }),
	"network.setFlowRule": (c, s) =>
		c.network.setFlowRule({ nwid, updateParams: { flowRoute: "accept;" }, ...s }),
	"network.inviteUserByMail": (c, s) =>
		c.network.inviteUserByMail({ nwid, email: "bob@test.com", ...s }),
	"network.addAnotation": (c, s) =>
		c.network.addAnotation({ nwid, name: "label", nodeid: 1, ...s }),
	"networkMember.create": (c, s) => c.networkMember.create({ nwid, id: memberId, ...s }),
	"networkMember.Update": (c, s) =>
		c.networkMember.Update({ nwid, memberId, updateParams: { authorized: false }, ...s }),
	"networkMember.Tags": (c, s) =>
		c.networkMember.Tags({ nwid, memberId, updateParams: { tags: [] }, ...s }),
	"networkMember.UpdateDatabaseOnly": (c, s) =>
		c.networkMember.UpdateDatabaseOnly({
			nwid,
			id: memberId,
			updateParams: { description: "new" },
			...s,
		}),
	"networkMember.stash": (c, s) => c.networkMember.stash({ nwid, id: memberId, ...s }),
	"networkMember.delete": (c, s) => c.networkMember.delete({ nwid, id: memberId, ...s }),
	"networkMember.removeMemberAnotations": (c, s) =>
		c.networkMember.removeMemberAnotations({ notationId: 1, nodeid: 1, ...s }),
	"networkMember.bulkDeleteStashed": (c, s) =>
		c.networkMember.bulkDeleteStashed({ nwid, ...s }),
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

	test("ignores a foreign organizationId on a personal network", async () => {
		const { prisma, caller } = setup(null);

		await run(caller, { organizationId: foreignOrg });

		expect(loggedOrganizations(prisma)).toEqual(new Set([null]));
		expect(webhookOrganizations()).toEqual(
			new Set(withoutWebhook.includes(name) ? [] : [undefined]),
		);
		expect(sendOrganizationAdminNotification).not.toHaveBeenCalled();
	});

	test.each([
		["missing", {}],
		["foreign", { organizationId: foreignOrg }],
	])("reports to the network's organization when the id is %s", async (_, scope) => {
		const { prisma, caller } = setup(ownOrg);

		await run(caller, scope);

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

	test("a rename does not look at or change a foreign organization", async () => {
		const { prisma, caller } = setup(null);

		await caller.networkMember.Update({ ...rename, organizationId: foreignOrg });

		expect(prisma.organizationSettings.upsert).not.toHaveBeenCalled();
		expect(prisma.network_members.findMany).toHaveBeenCalledTimes(1);
		expect(prisma.network_members.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					nwid_ref: { authorId: "userid", organizationId: null },
				}),
			}),
		);
	});

	test("a rename still reaches the other networks of the network's organization", async () => {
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

	test.each([
		["new", null],
		["existing", { id: memberId, nwid, name: null }],
	])(
		"adding a %s member does not read a name from a foreign organization",
		async (_, row) => {
			const { prisma, caller } = setup(null);
			prisma.network_members.findUnique.mockResolvedValue(row as never);

			await caller.networkMember.create({
				nwid,
				id: memberId,
				organizationId: foreignOrg,
			});

			expect(prisma.network_members.findFirst).toHaveBeenCalledTimes(1);
			expect(prisma.network_members.findFirst).toHaveBeenCalledWith(
				expect.objectContaining({
					where: expect.objectContaining({
						nwid_ref: { authorId: "userid", organizationId: null },
					}),
				}),
			);
		},
	);
});

test("deleting an organization network without organizationId also removes its row", async () => {
	const { prisma, caller } = setup(ownOrg);

	await caller.network.deleteNetwork({ nwid });

	expect(prisma.network.deleteMany).toHaveBeenCalledWith({
		where: { organizationId: ownOrg, nwid },
	});
});
