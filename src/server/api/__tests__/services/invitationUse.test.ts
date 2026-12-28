/**
 * An invitation link has a limit on how often it can be used. The use is
 * counted in the same transaction that creates the account.
 */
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

import { PrismaClient } from "@prisma/client";
import jwt from "jsonwebtoken";
import { appRouter } from "../../root";

const ORIGINAL_SECRET = process.env.NEXTAUTH_SECRET;
const SECRET = "invitation-test-secret";
const token = jwt.sign({ jti: "1" }, SECRET);

beforeAll(() => {
	process.env.NEXTAUTH_SECRET = SECRET;
});
afterAll(() => {
	process.env.NEXTAUTH_SECRET = ORIGINAL_SECRET;
});

const makePrisma = (claimed: number, existingUser: unknown = null) => {
	const prisma = new PrismaClient();
	prisma.user.findFirst = jest.fn().mockResolvedValue(existingUser) as never;
	prisma.user.count = jest.fn().mockResolvedValue(1) as never;
	prisma.user.create = jest.fn().mockResolvedValue({ id: "new" }) as never;
	prisma.userGroup.findFirst = jest.fn().mockResolvedValue(null) as never;
	prisma.globalOptions.findFirst = jest
		.fn()
		.mockResolvedValue({ enableRegistration: false }) as never;
	prisma.invitation.findUnique = jest
		.fn()
		.mockResolvedValue({ id: 7, used: false, timesUsed: 0, timesCanUse: 1 }) as never;
	prisma.invitation.updateMany = jest.fn().mockResolvedValue({ count: claimed }) as never;
	prisma.$transaction = jest.fn((run: (tx: PrismaClient) => unknown) =>
		run(prisma),
	) as never;
	return prisma;
};

const register = (prisma: PrismaClient) =>
	appRouter
		.createCaller({
			session: null,
			wss: null,
			prisma,
			res: { setHeader: jest.fn() } as never,
			req: { headers: {} } as never,
		})
		.auth.register({
			email: "new@example.com",
			password: "BrandNew123!",
			name: "New",
			token,
			ztnetInvitationCode: "code",
		});

describe("auth.register with an invitation link", () => {
	it("counts the use, with the limit in the update itself, and creates the account", async () => {
		const prisma = makePrisma(1);

		await register(prisma);

		expect(prisma.invitation.updateMany).toHaveBeenNthCalledWith(1, {
			where: { id: 7, used: false, timesUsed: { lt: 1 } },
			data: { timesUsed: { increment: 1 } },
		});
		expect(prisma.invitation.updateMany).toHaveBeenNthCalledWith(2, {
			where: { id: 7, timesUsed: { gte: 1 } },
			data: { used: true },
		});
		expect(prisma.user.create).toHaveBeenCalledTimes(1);
	});

	it("creates nothing when another request took the last use", async () => {
		const prisma = makePrisma(0);

		await expect(register(prisma)).rejects.toThrow("Code has already been used");

		expect(prisma.user.create).not.toHaveBeenCalled();
	});

	it("does not count a registration that fails", async () => {
		const prisma = makePrisma(1, { id: "taken" });

		await expect(register(prisma)).rejects.toThrow("already taken");

		expect(prisma.invitation.updateMany).not.toHaveBeenCalled();
	});
});
