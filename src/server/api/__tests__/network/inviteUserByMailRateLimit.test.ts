/**
 * network.inviteUserByMail sends mail from the server to any address the caller
 * enters. Without a limit one account can trigger an unbounded number of these
 * e-mails. The budget must be enforced per account, before anything is logged
 * or sent, and must not spill over to other accounts.
 *
 * This drives the real rate limiter the router creates at module scope -- the
 * same instance a running server shares across requests.
 */
jest.mock("~/utils/mail", () => ({
	sendMailWithTemplate: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("~/utils/networkAccess", () => ({
	...jest.requireActual("~/utils/networkAccess"),
	checkNetworkAccess: jest.fn().mockResolvedValue(null),
}));

import { appRouter } from "~/server/api/root";
import { sendMailWithTemplate } from "~/utils/mail";
import type { Session } from "~/lib/authTypes";

const makeCaller = (userId: string) => {
	const prisma = {
		activityLog: { create: jest.fn().mockResolvedValue({}) },
	};
	return appRouter.createCaller({
		session: { user: { id: userId, name: userId } } as unknown as Session,
		wss: null,
		prisma: prisma as never,
		res: { setHeader: jest.fn() } as never,
		req: {} as never,
	});
};

const invite = async (
	caller: ReturnType<typeof makeCaller>,
	email: string,
): Promise<string> => {
	try {
		await caller.network.inviteUserByMail({ nwid: "5686b90640db97c7", email });
		return "allowed";
	} catch (e) {
		return (e as { code?: string }).code ?? "unknown";
	}
};

describe("network.inviteUserByMail rate limiting", () => {
	it("cuts one account off after the short limit and spares other accounts", async () => {
		const noisy = makeCaller("user-noisy");

		let allowed = 0;
		while ((await invite(noisy, `v${allowed}@example.com`)) === "allowed") {
			allowed++;
			if (allowed > 200) throw new Error("limiter never engaged");
		}

		const shortLimit =
			Number.parseInt(process.env.RATE_LIMIT_MAX_REQUESTS_SHORT || "10", 10) || 10;
		expect(allowed).toBe(shortLimit);

		// Over the limit nothing is logged or sent: the number of mails equals the
		// number of invitations that were allowed through.
		expect(sendMailWithTemplate).toHaveBeenCalledTimes(shortLimit);

		// The noisy account stays cut off...
		expect(await invite(noisy, "again@example.com")).toBe("TOO_MANY_REQUESTS");
		// ...but a different account has its own budget.
		expect(await invite(makeCaller("user-fresh"), "ok@example.com")).toBe("allowed");
	});
});
