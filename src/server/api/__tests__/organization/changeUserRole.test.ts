/**
 * Who may change the role of an organization member. The owner keeps ADMIN,
 * because managing and deleting the organization needs it.
 */
jest.mock("~/utils/rateLimit", () => () => ({
	check: jest.fn().mockResolvedValue(true),
}));
jest.mock("~/utils/mail", () => ({
	sendMailWithTemplate: jest.fn(),
	mailTemplateMap: {},
}));
jest.mock("~/utils/organizationNotifications", () => ({
	sendOrganizationAdminNotification: jest.fn(),
}));

import { appRouter } from "~/server/api/root";
import type { Session } from "~/lib/authTypes";
import { sendOrganizationAdminNotification } from "~/utils/organizationNotifications";

const ORG = "org1";
const OWNER = "owner";
const ORG_ADMIN = "org-admin";
const MEMBER = "member";

const buildPrisma = (callerRole = "ADMIN") => ({
	userOrganizationRole: {
		findFirst: jest.fn().mockResolvedValue({ role: callerRole }),
		findUnique: jest.fn().mockResolvedValue({ role: "USER" }),
		update: jest.fn().mockResolvedValue({}),
	},
	organization: { findUnique: jest.fn().mockResolvedValue({ ownerId: OWNER }) },
	user: {
		findUnique: jest.fn().mockResolvedValue({ name: "Name", email: "n@example.com" }),
	},
	activityLog: { create: jest.fn().mockResolvedValue({}) },
});

const changeRole = (
	prisma: ReturnType<typeof buildPrisma>,
	userId: string,
	role: string,
) =>
	appRouter
		.createCaller({
			session: { user: { id: ORG_ADMIN, role: "USER" } } as unknown as Session,
			prisma: prisma as never,
			wss: null,
			res: null,
			req: null,
		})
		.org.changeUserRole({ organizationId: ORG, userId, role });

const expectUntouched = (prisma: ReturnType<typeof buildPrisma>) => {
	expect(prisma.userOrganizationRole.update).not.toHaveBeenCalled();
	expect(prisma.activityLog.create).not.toHaveBeenCalled();
	expect(sendOrganizationAdminNotification).not.toHaveBeenCalled();
};

beforeEach(() => jest.clearAllMocks());

describe("org.changeUserRole", () => {
	it.each(["READ_ONLY", "AUTHORIZE_ONLY", "USER", "MODERATOR"])(
		"rejects lowering the owner to %s and leaves no trace",
		async (role) => {
			const prisma = buildPrisma();
			await expect(changeRole(prisma, OWNER, role)).rejects.toMatchObject({
				code: "FORBIDDEN",
				message: "You cannot change the role of the organization owner.",
			});
			expect(prisma.organization.findUnique).toHaveBeenCalledWith({
				where: { id: ORG },
				select: { ownerId: true },
			});
			expectUntouched(prisma);
		},
	);

	it.each([
		["the owner back to ADMIN", OWNER, "ADMIN"],
		["another member to READ_ONLY", MEMBER, "READ_ONLY"],
		["another member to ADMIN", MEMBER, "ADMIN"],
	])("lets an organization admin set %s", async (_name, userId, role) => {
		const prisma = buildPrisma();
		await changeRole(prisma, userId, role);
		expect(prisma.userOrganizationRole.update).toHaveBeenCalledWith({
			where: { userId_organizationId: { organizationId: ORG, userId } },
			data: { role },
		});
		expect(prisma.activityLog.create).toHaveBeenCalledTimes(1);
	});

	it("rejects a member who is not an organization admin", async () => {
		const prisma = buildPrisma("USER");
		await expect(changeRole(prisma, MEMBER, "READ_ONLY")).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		expectUntouched(prisma);
	});
});
