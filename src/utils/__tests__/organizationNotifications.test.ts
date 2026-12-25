/**
 * Organization admin notifications name who performed the action and, for node
 * and network events, the network. Actions without a signed in user (a node
 * joining on its own, an API key) leave the actor out instead of printing
 * "undefined".
 */
import ejs from "ejs";
import { prisma } from "~/server/db";
import { sendMailWithTemplate } from "~/utils/mail";
import { sendOrganizationAdminNotification } from "~/utils/organizationNotifications";

jest.mock("~/server/db", () => ({
	prisma: {
		organizationSettings: { findFirst: jest.fn() },
		userOrganizationRole: { findMany: jest.fn() },
		organization: { findFirst: jest.fn() },
	},
}));
jest.mock("~/utils/mail", () => ({ sendMailWithTemplate: jest.fn() }));

const sendMail = sendMailWithTemplate as jest.Mock;
const ORG = "org1";
const actor = { actorName: "Alice", actorEmail: "alice@example.com" };
const node = {
	networkId: "8056c2e21c000001",
	networkName: "office-net",
	nodeId: "a1b2c3d4e5",
	nodeName: "office-router",
};

beforeEach(() => {
	jest.clearAllMocks();
	(prisma.organizationSettings.findFirst as jest.Mock).mockResolvedValue({
		emailNotificationsEnabled: true,
		nodeAddedNotification: true,
		nodeDeletedNotification: true,
		nodePermanentlyDeletedNotification: true,
		userAddedNotification: true,
		userRemovedNotification: true,
		permissionChangedNotification: true,
		networkCreatedNotification: true,
		networkDeletedNotification: true,
	});
	(prisma.userOrganizationRole.findMany as jest.Mock).mockResolvedValue([
		{ user: { email: "admin@example.com", name: "Admin" } },
	]);
	(prisma.organization.findFirst as jest.Mock).mockResolvedValue({ orgName: "Org" });
});

type Data = Parameters<typeof sendOrganizationAdminNotification>[0];

const messageFor = async (
	eventType: Data["eventType"],
	eventData: Data["eventData"],
): Promise<string> => {
	await sendOrganizationAdminNotification({ organizationId: ORG, eventType, eventData });
	expect(sendMail).toHaveBeenCalledTimes(1);
	return sendMail.mock.calls[0][1].templateData.notificationMessage;
};

describe("sendOrganizationAdminNotification", () => {
	it("names the actor and the network when a node is stashed", async () => {
		expect(await messageFor("NODE_DELETED", { ...actor, ...node })).toBe(
			'Node "office-router" (a1b2c3d4e5) has been stashed from network "office-net" (8056c2e21c000001) by Alice (alice@example.com) in your organization.',
		);
	});

	it("names the actor when a node is permanently deleted", async () => {
		expect(await messageFor("NODE_PERMANENTLY_DELETED", { ...actor, ...node })).toBe(
			'Node "office-router" (a1b2c3d4e5) has been permanently deleted from network "office-net" (8056c2e21c000001) by Alice (alice@example.com) in your organization.',
		);
	});

	it("names the actor when a node is added by hand", async () => {
		expect(await messageFor("NODE_ADDED", { ...actor, ...node })).toBe(
			'A new node "office-router" (a1b2c3d4e5) has been added to network "office-net" (8056c2e21c000001) by Alice (alice@example.com) in your organization.',
		);
	});

	it("leaves the actor out when a node joins on its own", async () => {
		expect(await messageFor("NODE_ADDED", node)).toBe(
			'A new node "office-router" (a1b2c3d4e5) has joined network "office-net" (8056c2e21c000001) in your organization.',
		);
	});

	it("leaves the actor out when the session has no name or e-mail", async () => {
		const message = await messageFor("NODE_DELETED", {
			...node,
			actorName: undefined,
			actorEmail: undefined,
		});
		expect(message).not.toMatch(/ by |undefined/);
		expect(message).toContain('network "office-net" (8056c2e21c000001)');
	});

	it("uses the e-mail alone when the actor has no name", async () => {
		const message = await messageFor("USER_REMOVED", {
			actorName: "",
			actorEmail: "alice@example.com",
			targetName: "Bob",
			targetEmail: "bob@example.com",
		});
		expect(message).toBe(
			'User "Bob" (bob@example.com) has been removed from your organization by alice@example.com.',
		);
	});

	it("shows the network id alone when the network has no name", async () => {
		const message = await messageFor("NETWORK_DELETED", {
			...actor,
			networkId: node.networkId,
			networkName: node.networkId,
		});
		expect(message).toBe(
			"Network 8056c2e21c000001 has been deleted from your organization by Alice (alice@example.com).",
		);
	});

	it("names the actor on role changes and network creation", async () => {
		expect(
			await messageFor("PERMISSION_CHANGED", {
				...actor,
				targetName: "Bob",
				targetEmail: "bob@example.com",
				oldRole: "USER",
				newRole: "ADMIN",
			}),
		).toContain('to "ADMIN" by Alice (alice@example.com).');
		sendMail.mockClear();
		expect(
			await messageFor("NETWORK_CREATED", {
				...actor,
				networkId: node.networkId,
				networkName: node.networkName,
			}),
		).toBe(
			'A new network "office-net" (8056c2e21c000001) has been created in your organization by Alice (alice@example.com).',
		);
	});

	it("shows the actor in a customized template without new placeholders", async () => {
		await messageFor("NODE_DELETED", { ...actor, ...node });
		const customBody = "Event for <%= toName %>: <%= notificationMessage %>";
		const rendered = ejs.render(customBody, sendMail.mock.calls[0][1].templateData);
		expect(rendered).toContain("by Alice (alice@example.com)");
	});
});
