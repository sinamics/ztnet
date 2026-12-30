/**
 * Resending an organization invitation mails a link that works again, also when
 * the first one has expired. The old link stays when the mail cannot be sent.
 */
jest.mock("~/utils/mail", () => ({ sendMailWithTemplate: jest.fn() }));
jest.mock("~/utils/role", () => ({
	...jest.requireActual("~/utils/role"),
	checkUserOrganizationRole: jest.fn(),
}));

import { appRouter } from "~/server/api/root";
import type { Session } from "~/lib/authTypes";
import {
	ORG_INVITE_TOKEN_SECRET,
	decrypt,
	generateInstanceSecret,
} from "~/utils/encryption";
import { sendMailWithTemplate } from "~/utils/mail";
import { checkUserOrganizationRole } from "~/utils/role";

const sendMail = sendMailWithTemplate as jest.Mock;
const checkRole = checkUserOrganizationRole as jest.Mock;
const HOUR = 60 * 60 * 1000;

const old = {
	token: "old-token",
	url: "https://ztnet.example.com/old",
	expiresAt: new Date(Date.now() - 24 * HOUR),
	mailSentAt: new Date(Date.now() - 48 * HOUR),
};

const setup = () => {
	const update = jest.fn().mockResolvedValue({ count: 1 });
	const prisma = {
		organizationInvitation: {
			findFirst: jest.fn().mockResolvedValue({
				id: "orginv-1",
				invitationId: 7,
				organizationId: "org-1",
				invitation: {
					...old,
					email: "late@example.com",
					role: "USER",
					invitedById: "first-admin",
				},
			}),
		},
		organization: {
			findUnique: jest.fn().mockResolvedValue({ id: "org-1", orgName: "Acme" }),
		},
		invitation: { updateMany: update },
	};
	const caller = appRouter.createCaller({
		session: { user: { id: "second-admin", name: "Admin" } } as unknown as Session,
		wss: null,
		prisma: prisma as never,
		res: { setHeader: jest.fn() } as never,
		req: {} as never,
	});
	return {
		update,
		resend: () =>
			caller.org.resendInvite({ organizationId: "org-1", invitationId: "orginv-1" }),
	};
};

const baseUrl = process.env.NEXTAUTH_URL;

beforeEach(() => {
	sendMail.mockReset().mockResolvedValue(undefined);
	checkRole.mockReset().mockResolvedValue(true);
	process.env.NEXTAUTH_URL = "https://ztnet.example.com/";
});

afterAll(() => {
	process.env.NEXTAUTH_URL = baseUrl;
});

test("mails and stores a new link that works for 24 hours", async () => {
	const { update, resend } = setup();
	await resend();

	const { where, data } = update.mock.calls[0][0];
	expect(where).toEqual({ id: 7, token: "old-token" });
	expect(data.token).not.toBe("old-token");
	expect(data.expiresAt.getTime()).toBeGreaterThan(Date.now() + 23 * HOUR);

	const { to, templateData, sendInBackground } = sendMail.mock.calls[0][1];
	// otherwise a refused mail is only logged and the previous link is lost
	expect(sendInBackground).toBe(false);
	expect(to).toBe("late@example.com");
	expect(templateData.invitationLink).toBe(
		`https://ztnet.example.com/locale-redirect?organizationInvite=${data.token}`,
	);

	// registration checks the content of the token against the stored invitation
	const secret = generateInstanceSecret(ORG_INVITE_TOKEN_SECRET);
	expect(JSON.parse(decrypt(data.token, secret))).toEqual({
		email: "late@example.com",
		organizationId: "org-1",
		role: "USER",
		invitedById: "first-admin",
		expiresAt: data.expiresAt.getTime(),
	});
});

test("keeps the previous link when the mail cannot be sent", async () => {
	sendMail.mockRejectedValue(new Error("SMTP down"));
	const { update, resend } = setup();

	await expect(resend()).rejects.toThrow("SMTP down");
	const stored = update.mock.calls[0][0].data.token;
	expect(update).toHaveBeenLastCalledWith({
		where: { id: 7, token: stored },
		data: old,
	});
});

test("mails nothing when the invitation was resent or used in the meantime", async () => {
	const { update, resend } = setup();
	update.mockResolvedValue({ count: 0 });

	await expect(resend()).rejects.toThrow("just resent or is no longer pending");
	expect(sendMail).not.toHaveBeenCalled();
});

test("sends and stores nothing without the admin role", async () => {
	checkRole.mockRejectedValue(new Error("no permission"));
	const { update, resend } = setup();

	await expect(resend()).rejects.toThrow("no permission");
	expect(sendMail).not.toHaveBeenCalled();
	expect(update).not.toHaveBeenCalled();
});
