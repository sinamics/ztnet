/**
 * The registration code an admin sets on an invitation is checked against the
 * database at registration, so it must not travel inside the link. A JWT is
 * signed but not encrypted, so anything placed in it can be read by whoever
 * holds the link. The token must therefore carry only an opaque id.
 */
jest.mock("~/utils/docker", () => ({ isRunningInDocker: () => true }));
jest.mock("~/utils/rateLimit", () => () => ({
	check: jest.fn().mockResolvedValue(true),
}));
jest.mock("~/utils/mail", () => ({
	sendMailWithTemplate: jest.fn(),
	mailTemplateMap: {},
}));
jest.mock("~/utils/ztApi", () => ({ ZT_FOLDER: "/var/lib/zerotier-one" }));
jest.mock("~/server/db", () => ({
	prisma: { invitation: { create: jest.fn() } },
}));

import jwt from "jsonwebtoken";
import { appRouter } from "~/server/api/root";
import { prisma } from "~/server/db";
import type { Session } from "~/lib/authTypes";

const createInvitation = prisma.invitation.create as jest.Mock;

const caller = appRouter.createCaller({
	session: { user: { id: "admin-a", role: "ADMIN" } } as unknown as Session,
	wss: null,
	prisma: prisma as never,
	res: null,
	req: null,
});

describe("admin.generateInviteLink", () => {
	beforeEach(() => {
		process.env.NEXTAUTH_SECRET = "test_secret";
		createInvitation.mockReset().mockResolvedValue({});
	});

	it("does not place the registration code in the token", async () => {
		const secret = "summer-party-code";
		const token = await caller.admin.generateInviteLink({
			secret,
			expireTime: "60",
			timesCanUse: "2",
		});

		// Neither the raw token nor its decoded payload may reveal the code.
		expect(token).not.toContain(secret);
		const payload = jwt.verify(token, process.env.NEXTAUTH_SECRET) as Record<
			string,
			unknown
		>;
		expect(JSON.stringify(payload)).not.toContain(secret);
		expect(payload).not.toHaveProperty("secret");
	});

	it("still stores the code so registration can check it", async () => {
		await caller.admin.generateInviteLink({
			secret: "summer-party-code",
			expireTime: "60",
			timesCanUse: "2",
		});

		expect(createInvitation).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ secret: "summer-party-code" }),
			}),
		);
	});
});
