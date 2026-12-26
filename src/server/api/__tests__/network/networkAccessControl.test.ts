import { PrismaClient } from "@prisma/client";
import type { Session } from "~/lib/authTypes";
import { appRouter } from "../../root";
import { type PartialDeep } from "type-fest";
import * as ztController from "~/utils/ztApi";

// Mock ztController to prevent actual ZeroTier API calls
jest.mock("~/utils/ztApi", () => ({
	network_update: jest.fn().mockResolvedValue({}),
	network_delete: jest.fn().mockResolvedValue({}),
	network_members: jest.fn().mockResolvedValue({}),
	member_update: jest.fn().mockResolvedValue({}),
	get_network: jest.fn().mockResolvedValue({ v6AssignMode: {} }),
	member_details: jest.fn().mockResolvedValue({}),
	local_network_and_members: jest.fn().mockResolvedValue({ members: [] }),
}));

jest.mock("~/utils/webhook", () => ({
	sendWebhook: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("~/utils/mail", () => ({
	sendMailWithTemplate: jest.fn().mockResolvedValue(undefined),
}));

const prisma = new PrismaClient();

const ownerSession: PartialDeep<Session> = {
	expires: new Date().toISOString(),
	user: {
		id: "owner-user-id",
		name: "Network Owner",
		email: "owner@test.com",
	},
};

const attackerSession: PartialDeep<Session> = {
	expires: new Date().toISOString(),
	user: {
		id: "attacker-user-id",
		name: "Attacker",
		email: "attacker@test.com",
	},
};

const orgMemberSession: PartialDeep<Session> = {
	expires: new Date().toISOString(),
	user: {
		id: "org-member-id",
		name: "Org Member",
		email: "orgmember@test.com",
	},
};

const createCaller = (session: PartialDeep<Session>) =>
	appRouter.createCaller({
		session: session as Session,
		wss: null,
		prisma: prisma,
		res: null,
		req: null,
	});

// Helper to mock a personal network (no organizationId)
const mockPersonalNetwork = (authorId: string) => {
	prisma.network.findUnique = jest.fn().mockResolvedValue({
		authorId,
		organizationId: null,
	});
};

// Helper to mock an organization network
const mockOrgNetwork = (authorId: string, organizationId: string) => {
	prisma.network.findUnique = jest.fn().mockResolvedValue({
		authorId,
		organizationId,
	});
};

/**
 * Helper to mock organization role check.
 * checkNetworkAccess now delegates to checkUserOrganizationRole for org networks,
 * which queries userOrganizationRole.findFirst to verify the user's role.
 */
const mockOrgRole = (role: string | null) => {
	prisma.userOrganizationRole.findFirst = jest
		.fn()
		.mockResolvedValue(role ? { role } : null);
};

// Helper to mock the organization's network configuration role setting;
// null means the organization never saved it, so USER applies.
const mockNetworkConfigRole = (role: string | null) => {
	prisma.organizationSettings.findUnique = jest
		.fn()
		.mockResolvedValue(role ? { networkConfigRole: role } : null);
};

// Helper to mock non-existent network
const mockNetworkNotFound = () => {
	prisma.network.findUnique = jest.fn().mockResolvedValue(null);
};

describe("Route notes", () => {
	it("saves the note on the route of the network", async () => {
		jest.clearAllMocks();
		mockPersonalNetwork("owner-user-id");
		prisma.activityLog.create = jest.fn().mockResolvedValue({});
		prisma.routes.findFirst = jest.fn().mockResolvedValue({ target: "192.0.2.0/24" });
		prisma.routes.update = jest.fn().mockResolvedValue({});

		await createCaller(ownerSession).network.managedRoutes({
			nwid: "test-nwid",
			updateParams: { note: "office", routeId: "route-1" },
		});

		expect(prisma.routes.update).toHaveBeenCalledWith({
			where: { id: "route-1", networkId: "test-nwid" },
			data: { notes: "office" },
		});
	});
});

describe("checkNetworkAccess - helper behavior via endpoints", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	describe("Network not found", () => {
		it("should reject when network does not exist", async () => {
			mockNetworkNotFound();
			const caller = createCaller(ownerSession);

			await expect(
				caller.network.getFlowRule({ nwid: "nonexistent", central: false }),
			).rejects.toThrow(
				expect.objectContaining({
					code: "NOT_FOUND",
				}),
			);
		});
	});

	describe("Personal network - owner access", () => {
		it("should allow network owner to access getFlowRule", async () => {
			mockPersonalNetwork("owner-user-id");
			prisma.network.findFirst = jest.fn().mockResolvedValue({ flowRule: "accept;" });

			const caller = createCaller(ownerSession);
			const result = await caller.network.getFlowRule({
				nwid: "test-nwid",
				central: false,
			});
			expect(result).toBe("accept;");
		});

		it("should allow network owner to access getAnotation", async () => {
			mockPersonalNetwork("owner-user-id");
			prisma.notation.findMany = jest.fn().mockResolvedValue([]);

			const caller = createCaller(ownerSession);
			const result = await caller.network.getAnotation({
				nwid: "test-nwid",
			});
			expect(result).toEqual([]);
		});
	});

	describe("Personal network - non-owner rejection", () => {
		it("should reject non-owner from getFlowRule", async () => {
			mockPersonalNetwork("owner-user-id");
			const caller = createCaller(attackerSession);

			await expect(
				caller.network.getFlowRule({
					nwid: "test-nwid",
					central: false,
				}),
			).rejects.toThrow("You do not have access to this network!");
		});

		it("should reject non-owner from getAnotation", async () => {
			mockPersonalNetwork("owner-user-id");
			const caller = createCaller(attackerSession);

			await expect(caller.network.getAnotation({ nwid: "test-nwid" })).rejects.toThrow(
				"You do not have access to this network!",
			);
		});

		it("should reject non-owner from networkName mutation", async () => {
			mockPersonalNetwork("owner-user-id");
			const caller = createCaller(attackerSession);

			await expect(
				caller.network.networkName({
					nwid: "test-nwid",
					central: false,
					updateParams: { name: "hacked" },
				}),
			).rejects.toThrow("You do not have access to this network!");
		});

		it("should reject non-owner from deleteNetwork mutation", async () => {
			mockPersonalNetwork("owner-user-id");
			const caller = createCaller(attackerSession);

			await expect(
				caller.network.deleteNetwork({
					nwid: "test-nwid",
					central: false,
				}),
			).rejects.toThrow("You do not have access to this network!");
		});

		it("should reject non-owner from networkDescription mutation", async () => {
			mockPersonalNetwork("owner-user-id");
			const caller = createCaller(attackerSession);

			await expect(
				caller.network.networkDescription({
					nwid: "test-nwid",
					central: false,
					updateParams: { description: "hacked" },
				}),
			).rejects.toThrow("You do not have access to this network!");
		});

		it("should reject non-owner from setFlowRule mutation", async () => {
			mockPersonalNetwork("owner-user-id");
			const caller = createCaller(attackerSession);

			await expect(
				caller.network.setFlowRule({
					nwid: "test-nwid",
					central: false,
					updateParams: { flowRoute: "drop;" },
				}),
			).rejects.toThrow("You do not have access to this network!");
		});
	});

	describe("Organization network - role-based access", () => {
		it("should allow org USER to access org network via getFlowRule (read)", async () => {
			mockOrgNetwork("owner-user-id", "org-1");
			mockOrgRole("USER");
			prisma.network.findFirst = jest.fn().mockResolvedValue({ flowRule: "accept;" });

			const caller = createCaller(orgMemberSession);
			const result = await caller.network.getFlowRule({
				nwid: "test-nwid",
				central: false,
			});
			expect(result).toBe("accept;");
		});

		it("should allow org READ_ONLY to access org network via getFlowRule (read)", async () => {
			mockOrgNetwork("owner-user-id", "org-1");
			mockOrgRole("READ_ONLY");
			prisma.network.findFirst = jest.fn().mockResolvedValue({ flowRule: "accept;" });

			const caller = createCaller(orgMemberSession);
			const result = await caller.network.getFlowRule({
				nwid: "test-nwid",
				central: false,
			});
			expect(result).toBe("accept;");
		});

		it("should reject non-member from org network", async () => {
			mockOrgNetwork("owner-user-id", "org-1");
			mockOrgRole(null); // not a member

			const caller = createCaller(attackerSession);

			await expect(
				caller.network.getFlowRule({
					nwid: "test-nwid",
					central: false,
				}),
			).rejects.toThrow();
		});

		it("should reject org READ_ONLY user from networkName mutation", async () => {
			mockOrgNetwork("owner-user-id", "org-1");
			mockOrgRole("READ_ONLY");

			const caller = createCaller(orgMemberSession);

			await expect(
				caller.network.networkName({
					nwid: "test-nwid",
					central: false,
					updateParams: { name: "new-name" },
				}),
			).rejects.toThrow();
		});

		it("should allow org USER to perform networkName mutation", async () => {
			mockOrgNetwork("owner-user-id", "org-1");
			mockOrgRole("USER");
			prisma.activityLog.create = jest.fn().mockResolvedValue({});
			prisma.network.update = jest.fn().mockResolvedValue({});

			const caller = createCaller(orgMemberSession);
			// Should not throw - USER role meets Role.USER minimum
			await expect(
				caller.network.networkName({
					nwid: "test-nwid",
					central: false,
					updateParams: { name: "new-name" },
				}),
			).resolves.toBeDefined();
		});
	});

	describe("Organization network - network configuration role setting", () => {
		const callNetworkConfig = {
			managedRoutes: (caller: ReturnType<typeof createCaller>) =>
				caller.network.managedRoutes({
					nwid: "test-nwid",
					central: false,
					updateParams: { routes: [{ target: "10.1.0.0/24", via: null }] },
				}),
			easyIpAssignment: (caller: ReturnType<typeof createCaller>) =>
				caller.network.easyIpAssignment({
					nwid: "test-nwid",
					central: false,
					updateParams: { routes: [{ target: "10.1.0.0/24", via: null }] },
				}),
			advancedIpAssignment: (caller: ReturnType<typeof createCaller>) =>
				caller.network.advancedIpAssignment({
					nwid: "test-nwid",
					central: false,
					updateParams: {
						ipAssignmentPools: [{ ipRangeStart: "10.1.0.1", ipRangeEnd: "10.1.0.254" }],
					},
				}),
			dns: (caller: ReturnType<typeof createCaller>) =>
				caller.network.dns({
					nwid: "test-nwid",
					central: false,
					updateParams: { dns: { domain: "org.internal", servers: ["10.1.0.1"] } },
				}),
			ipv6: (caller: ReturnType<typeof createCaller>) =>
				caller.network.ipv6({
					nwid: "test-nwid",
					central: false,
					v6AssignMode: { rfc4193: true },
				}),
			enableIpv4AutoAssign: (caller: ReturnType<typeof createCaller>) =>
				caller.network.enableIpv4AutoAssign({
					nwid: "test-nwid",
					central: false,
					updateParams: { v4AssignMode: { zt: true } },
				}),
			setFlowRule: (caller: ReturnType<typeof createCaller>) =>
				caller.network.setFlowRule({
					nwid: "test-nwid",
					central: false,
					updateParams: { flowRoute: "accept;" },
				}),
		};

		beforeEach(() => {
			prisma.activityLog.create = jest.fn().mockResolvedValue({});
			prisma.$transaction = jest.fn().mockResolvedValue([]);
		});

		describe.each(Object.entries(callNetworkConfig))("%s", (_name, call) => {
			it.each([
				[null, "READ_ONLY"],
				["MODERATOR", "USER"],
				["ADMIN", "USER"],
				["ADMIN", "MODERATOR"],
			])(
				"rejects with FORBIDDEN when the organization requires %s and the member is %s",
				async (requiredRole, role) => {
					mockOrgNetwork("owner-user-id", "org-1");
					mockNetworkConfigRole(requiredRole);
					mockOrgRole(role);

					await expect(call(createCaller(orgMemberSession))).rejects.toMatchObject({
						code: "FORBIDDEN",
						message: expect.stringContaining("required permission"),
					});
					expect(prisma.activityLog.create).not.toHaveBeenCalled();
					expect(ztController.network_update).not.toHaveBeenCalled();
				},
			);

			it.each([
				[null, "USER"],
				["MODERATOR", "MODERATOR"],
				["ADMIN", "ADMIN"],
			])(
				"allows the change when the organization requires %s and the member is %s",
				async (requiredRole, role) => {
					mockOrgNetwork("owner-user-id", "org-1");
					mockNetworkConfigRole(requiredRole);
					mockOrgRole(role);

					await expect(call(createCaller(orgMemberSession))).resolves.toBeDefined();
					expect(ztController.network_update).toHaveBeenCalledTimes(1);
				},
			);

			it("still allows the owner of a personal network", async () => {
				mockPersonalNetwork("owner-user-id");

				await expect(call(createCaller(ownerSession))).resolves.toBeDefined();
				expect(ztController.network_update).toHaveBeenCalledTimes(1);
			});
		});

		it("keeps other network settings at USER when the organization requires ADMIN", async () => {
			mockOrgNetwork("owner-user-id", "org-1");
			mockNetworkConfigRole("ADMIN");
			mockOrgRole("USER");
			prisma.network.update = jest.fn().mockResolvedValue({});

			await expect(
				createCaller(orgMemberSession).network.networkName({
					nwid: "test-nwid",
					central: false,
					updateParams: { name: "new-name" },
				}),
			).resolves.toBeDefined();
		});
	});

	describe("Activity log not created for unauthorized requests", () => {
		it("should not create activity log when non-owner attempts networkName mutation", async () => {
			mockPersonalNetwork("owner-user-id");
			prisma.activityLog.create = jest.fn().mockResolvedValue({});
			const caller = createCaller(attackerSession);

			await expect(
				caller.network.networkName({
					nwid: "test-nwid",
					central: false,
					updateParams: { name: "hacked" },
				}),
			).rejects.toThrow("You do not have access to this network!");

			// The activity log should NOT have been created since auth check runs first
			expect(prisma.activityLog.create).not.toHaveBeenCalled();
		});
	});
});

describe("Activity log text of network settings", () => {
	const loggedAction = () =>
		(prisma.activityLog.create as jest.Mock).mock.calls[0][0].data.action;

	beforeEach(() => {
		jest.clearAllMocks();
		mockPersonalNetwork("owner-user-id");
		prisma.activityLog.create = jest.fn().mockResolvedValue({});
		prisma.routes.findFirst = jest.fn().mockResolvedValue({ target: "192.0.2.0/24" });
		prisma.routes.findMany = jest.fn().mockResolvedValue([]);
		prisma.routes.update = jest.fn().mockResolvedValue({});
	});

	it.each([
		[{ note: "printer\nsubnet" }, '{"note":"printer\\nsubnet"}'],
		[{ note: "" }, '{"note":""}'],
		[{ via: "10.1.0.1" }, '{"gateway":"10.1.0.1"}'],
		[{ via: null }, '{"gateway":null}'],
		[{ note: "office", via: "10.1.0.1" }, '{"note":"office","gateway":"10.1.0.1"}'],
	])("names the route and only the changed fields for %j", async (change, json) => {
		await createCaller(ownerSession).network.managedRoutes({
			nwid: "test-nwid",
			updateParams: { ...change, routeId: "route-1" },
		});

		expect(loggedAction()).toBe(
			`Changed route 192.0.2.0/24 in network test-nwid to ${json}`,
		);
		expect(prisma.routes.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({ where: { id: "route-1", networkId: "test-nwid" } }),
		);
	});

	it("logs the whole list when the routes change", async () => {
		await createCaller(ownerSession).network.managedRoutes({
			nwid: "test-nwid",
			updateParams: { routes: [{ target: "10.1.0.0/24", via: null }] },
		});

		expect(loggedAction()).toBe(
			'Changed network test-nwid managed routes to [{"target":"10.1.0.0/24","via":null}]',
		);
	});

	it("ends DNS and IP assignment entries with valid JSON", async () => {
		const caller = createCaller(ownerSession);
		await caller.network.dns({ nwid: "test-nwid", updateParams: { clearDns: true } });
		expect(loggedAction()).toBe('Changed network test-nwid DNS to {"clearDns":true}');

		(prisma.activityLog.create as jest.Mock).mockClear();
		await caller.network.easyIpAssignment({
			nwid: "test-nwid",
			updateParams: { routes: [{ target: "10.1.0.0/24" }] },
		});
		expect(loggedAction()).toBe(
			'Changed network test-nwid IP assignment to [{"target":"10.1.0.0/24"}]',
		);
	});
});

describe("Member router access control", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("should reject non-owner from getMemberById", async () => {
		mockPersonalNetwork("owner-user-id");
		const caller = createCaller(attackerSession);

		await expect(
			caller.networkMember.getMemberById({
				nwid: "test-nwid",
				id: "0123456789",
				central: false,
			}),
		).rejects.toThrow("You do not have access to this network!");
	});

	it("should reject non-owner from getMemberAnotations", async () => {
		mockPersonalNetwork("owner-user-id");
		const caller = createCaller(attackerSession);

		await expect(
			caller.networkMember.getMemberAnotations({
				nwid: "test-nwid",
				nodeid: 1,
			}),
		).rejects.toThrow("You do not have access to this network!");
	});

	it("should only return annotations of members in the checked network", async () => {
		mockPersonalNetwork("owner-user-id");
		prisma.networkMemberNotation.findMany = jest.fn().mockResolvedValue([]);

		const caller = createCaller(ownerSession);
		await caller.networkMember.getMemberAnotations({ nwid: "test-nwid", nodeid: 7 });

		expect(prisma.networkMemberNotation.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					nodeid: 7,
					member: { nwid: "test-nwid" },
					label: { nwid: "test-nwid" },
				},
			}),
		);
	});

	it("should reject addAnotation for a member of another network", async () => {
		mockPersonalNetwork("owner-user-id");
		prisma.network_members.findFirst = jest.fn().mockResolvedValue(null);
		prisma.activityLog.create = jest.fn();
		prisma.notation.upsert = jest.fn();
		prisma.networkMemberNotation.upsert = jest.fn();

		const caller = createCaller(ownerSession);
		await expect(
			caller.network.addAnotation({ nwid: "test-nwid", nodeid: 7, name: "label" }),
		).rejects.toThrow("Member not found!");

		expect(prisma.network_members.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({ where: { nodeid: 7, nwid: "test-nwid" } }),
		);
		expect(prisma.notation.upsert).not.toHaveBeenCalled();
		expect(prisma.networkMemberNotation.upsert).not.toHaveBeenCalled();
		expect(prisma.activityLog.create).not.toHaveBeenCalled();
	});

	it("should link addAnotation to a member of the checked network", async () => {
		mockPersonalNetwork("owner-user-id");
		prisma.network_members.findFirst = jest.fn().mockResolvedValue({ nodeid: 7 });
		prisma.activityLog.create = jest.fn().mockResolvedValue({});
		prisma.notation.upsert = jest.fn().mockResolvedValue({ id: 3 });
		prisma.networkMemberNotation.upsert = jest
			.fn()
			.mockResolvedValue({ notationId: 3, nodeid: 7 });

		const caller = createCaller(ownerSession);
		const result = await caller.network.addAnotation({
			nwid: "test-nwid",
			nodeid: 7,
			name: "label",
		});

		expect(result).toEqual({ notationId: 3, nodeid: 7 });
	});

	it("should allow owner to access getMemberById", async () => {
		mockPersonalNetwork("owner-user-id");
		prisma.network_members.findFirst = jest.fn().mockResolvedValue({
			id: "0123456789",
			nwid: "test-nwid",
		});

		const caller = createCaller(ownerSession);
		const result = await caller.networkMember.getMemberById({
			nwid: "test-nwid",
			id: "0123456789",
			central: false,
		});
		expect(result).toBeDefined();
	});
});

describe("Organization router access control", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("should reject non-member from markMessagesAsRead", async () => {
		// Mock the org role check to fail (user not in org)
		prisma.userOrganizationRole.findFirst = jest.fn().mockResolvedValue(null);

		const caller = createCaller(attackerSession);

		await expect(
			caller.org.markMessagesAsRead({
				organizationId: "org-1",
			}),
		).rejects.toThrow();
	});

	it("should allow org member to markMessagesAsRead", async () => {
		// Mock the org role check to succeed
		prisma.userOrganizationRole.findFirst = jest.fn().mockResolvedValue({ role: "USER" });
		prisma.messages.findFirst = jest
			.fn()
			.mockResolvedValue({ id: 1, organizationId: "org-1" });
		prisma.lastReadMessage.upsert = jest.fn().mockResolvedValue({
			userId: "org-member-id",
			organizationId: "org-1",
			lastMessageId: 1,
		});

		const caller = createCaller(orgMemberSession);
		const result = await caller.org.markMessagesAsRead({
			organizationId: "org-1",
		});
		expect(result).toBeDefined();
	});
});
