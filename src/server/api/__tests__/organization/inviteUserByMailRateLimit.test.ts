/**
 * organization invitation mails (org.inviteUserByMail and org.resendInvite) are
 * sent from the server to any address an org admin enters. Without a limit one
 * admin could flood many addresses: the per-email "already has a pending
 * invitation" check only blocks a repeat to the SAME address (and is sidestepped
 * by delete + re-invite), and resendInvite only throttles each single invitation
 * to once a minute. The budget must therefore be enforced per account, shared
 * between new invitations and resends, before anything is logged or sent, and
 * must not spill over to other accounts.
 *
 * This drives the real rate limiter the router creates at module scope -- the
 * same instance a running server shares across requests -- so the limit is read
 * the same way the router reads it.
 */
jest.mock("~/utils/mail", () => ({
	sendMailWithTemplate: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("~/utils/role", () => ({
	...jest.requireActual("~/utils/role"),
	checkUserOrganizationRole: jest.fn().mockResolvedValue(true),
}));

import { Role } from "@prisma/client";
import { appRouter } from "~/server/api/root";
import { sendMailWithTemplate } from "~/utils/mail";
import type { Session } from "~/lib/authTypes";

// Read the budget the same way organizationRouter does.
const LIMIT = Number.parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || "60", 10) || 60;

const makeCaller = (userId: string) => {
	const prisma = {
		user: { findFirst: jest.fn().mockResolvedValue(null) },
		userOrganizationRole: { findFirst: jest.fn().mockResolvedValue(null) },
		organizationInvitation: {
			// resendInvite looks an invitation up by id; inviteUserByMail's pending
			// check looks one up by email. Give resend a resendable invitation and
			// leave inviteUserByMail's pending check empty so it always proceeds.
			findFirst: jest.fn().mockImplementation((args) => {
				if (args?.where?.id) {
					return Promise.resolve({
						id: "orginv-1",
						invitationId: "inv-1",
						organizationId: "org-1",
						invitation: {
							email: "resend@example.com",
							token: "tok",
							// Sent long ago, so the one-minute resend throttle is not in the way.
							mailSentAt: new Date(Date.now() - 10 * 60 * 1000),
						},
					});
				}
				return Promise.resolve(null);
			}),
		},
		organization: {
			findUnique: jest.fn().mockResolvedValue({ id: "org-1", orgName: "Acme" }),
		},
		activityLog: { create: jest.fn().mockResolvedValue({}) },
		invitation: {
			create: jest.fn().mockResolvedValue({}),
			updateMany: jest.fn().mockResolvedValue({ count: 1 }),
		},
	};
	return appRouter.createCaller({
		session: { user: { id: userId, name: userId } } as unknown as Session,
		wss: null,
		prisma: prisma as never,
		res: { setHeader: jest.fn() } as never,
		req: {} as never,
	});
};

const code = (p: Promise<unknown>): Promise<string> =>
	p.then(
		() => "allowed",
		(e) => (e as { code?: string }).code ?? "unknown",
	);

const invite = (caller: ReturnType<typeof makeCaller>, email: string) =>
	code(
		caller.org.inviteUserByMail({ organizationId: "org-1", role: Role.READ_ONLY, email }),
	);

const resend = (caller: ReturnType<typeof makeCaller>) =>
	code(caller.org.resendInvite({ organizationId: "org-1", invitationId: "orginv-1" }));

describe("organization invitation mail rate limiting", () => {
	it("shares one per-account budget across new invitations and resends", async () => {
		const noisy = makeCaller("org-user-noisy");

		let allowed = 0;
		while ((await invite(noisy, `v${allowed}@example.com`)) === "allowed") {
			allowed++;
			if (allowed > 200) throw new Error("limiter never engaged");
		}
		expect(allowed).toBe(LIMIT);

		// Over the limit nothing is logged or sent: mails sent == invites allowed.
		expect(sendMailWithTemplate).toHaveBeenCalledTimes(LIMIT);

		// The same account is cut off on a further new invite...
		expect(await invite(noisy, "again@example.com")).toBe("TOO_MANY_REQUESTS");
		// ...and also on a resend, because the budget is shared.
		expect(await resend(noisy)).toBe("TOO_MANY_REQUESTS");

		// A different account keeps its own budget, for both paths.
		const fresh = makeCaller("org-user-fresh");
		expect(await resend(fresh)).toBe("allowed");
		expect(await invite(fresh, "ok@example.com")).toBe("allowed");
	});
});
