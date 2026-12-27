/**
 * Instance invitation links have an optional code. Without one the link itself
 * is the credential, with one the code must match what was stored.
 */
import { test, expect, describe, beforeAll } from "@jest/globals";

jest.mock("~/server/api/services/credentialAccountService", () => ({
	upsertCredentialAccount: jest.fn(),
}));
jest.mock("~/utils/rateLimit", () => () => ({
	check: jest.fn().mockResolvedValue(true),
}));
jest.mock("~/utils/mail", () => ({
	sendMailWithTemplate: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("~/utils/ztApi", () => ({
	ping_api: jest.fn(),
}));

import jwt from "jsonwebtoken";
import { appRouter } from "../../root";
import { PrismaClient } from "@prisma/client";
import type { Session } from "~/lib/authTypes";

let token: string;
beforeAll(() => {
	token = jwt.sign({ jti: "invite" }, process.env.NEXTAUTH_SECRET, { expiresIn: "5m" });
});

const invitation = (overrides: Record<string, unknown> = {}) => ({
	id: 1,
	secret: "",
	used: false,
	timesUsed: 0,
	timesCanUse: 1,
	groupId: null,
	...overrides,
});

const makePrisma = (stored: Record<string, unknown> | null) => {
	const prisma = new PrismaClient();
	prisma.user.findFirst = jest.fn().mockResolvedValue(null) as never;
	prisma.user.count = jest.fn().mockResolvedValue(1) as never;
	prisma.user.create = jest.fn().mockResolvedValue({
		id: "user_new",
		name: "New",
		email: "new@example.com",
		expiresAt: null,
		role: "USER",
		memberOfOrgs: [],
	}) as never;
	prisma.userGroup.findFirst = jest.fn().mockResolvedValue(null) as never;
	// registration is closed, only the invitation can let the user in
	prisma.globalOptions.findFirst = jest.fn().mockResolvedValue({
		enableRegistration: false,
		userRegistrationNotification: false,
	}) as never;
	prisma.invitation.findUnique = jest.fn().mockResolvedValue(stored) as never;
	prisma.invitation.update = jest.fn().mockResolvedValue({}) as never;
	prisma.invitation.create = jest.fn().mockResolvedValue({}) as never;
	prisma.activityLog.create = jest.fn().mockResolvedValue({}) as never;
	return prisma;
};

const caller = (prisma: PrismaClient, session: Session | null = null) =>
	appRouter.createCaller({
		session,
		wss: null,
		prisma,
		res: { setHeader: jest.fn() } as never,
		req: { headers: {} } as never,
	});

const register = (
	prisma: PrismaClient,
	extra: { token?: string; ztnetInvitationCode?: string } = {},
) =>
	caller(prisma).auth.register({
		email: "new@example.com",
		password: "BrandNew123!",
		name: "New",
		token,
		ztnetInvitationCode: "",
		...extra,
	});

const expectRejected = async (
	prisma: PrismaClient,
	message: string,
	extra?: { token?: string; ztnetInvitationCode?: string },
) => {
	await expect(register(prisma, extra)).rejects.toThrow(message);
	expect(prisma.invitation.update).not.toHaveBeenCalled();
	expect(prisma.user.create).not.toHaveBeenCalled();
	expect(prisma.activityLog.create).not.toHaveBeenCalled();
};

describe("auth.register with an invitation link", () => {
	test("accepts a link without a code", async () => {
		const prisma = makePrisma(invitation());

		await register(prisma);

		expect(prisma.invitation.update).toHaveBeenCalledTimes(1);
		expect(prisma.user.create).toHaveBeenCalledTimes(1);
	});

	test("accepts the matching code", async () => {
		const prisma = makePrisma(invitation({ secret: "letmein" }));

		await register(prisma, { ztnetInvitationCode: " letmein " });

		expect(prisma.user.create).toHaveBeenCalledTimes(1);
	});

	test("rejects a missing code when the link has one", async () => {
		const prisma = makePrisma(invitation({ secret: "letmein" }));

		await expectRejected(prisma, "No invitation code provided");
	});

	test("rejects a wrong code", async () => {
		const prisma = makePrisma(invitation({ secret: "letmein" }));

		await expectRejected(prisma, "Invitation has expired or is invalid", {
			ztnetInvitationCode: "guess",
		});
	});

	test("rejects a used link without a code", async () => {
		const prisma = makePrisma(invitation({ used: true, timesUsed: 1 }));

		await expectRejected(prisma, "Invitation has already been used");
	});

	test("rejects a stored token that does not verify", async () => {
		const prisma = makePrisma(invitation());
		const expired = jwt.sign({ exp: 1 }, process.env.NEXTAUTH_SECRET);

		await expectRejected(prisma, "Invitation has expired or is invalid", {
			token: expired,
		});
	});

	test("never looks up organization invitations", async () => {
		const prisma = makePrisma(null);

		await expectRejected(prisma, "Invitation has expired or is invalid");

		expect(prisma.invitation.findUnique).toHaveBeenCalledWith({
			where: { token, organizations: { none: {} } },
		});
	});
});

describe("admin.generateInviteLink", () => {
	const admin = { user: { id: "admin", role: "ADMIN" } } as unknown as Session;

	test.each([
		["", ""],
		["   ", ""],
		[" letmein ", "letmein"],
	])("stores the code %p as %p", async (secret, stored) => {
		const prisma = makePrisma(null);
		prisma.user.findFirst = jest.fn().mockResolvedValue({ role: "ADMIN" }) as never;

		await caller(prisma, admin).admin.generateInviteLink({ secret, expireTime: "5" });

		const create = prisma.invitation.create as jest.Mock;
		expect(create.mock.calls[0][0]).toMatchObject({ data: { secret: stored } });
	});
});
