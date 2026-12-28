/**
 * An admin can create a user who has to change their password first. Until that
 * is done, the session may only be used for the change. The redirect in the UI
 * does not protect the endpoints, so these tests call the procedures directly.
 */
jest.mock("~/server/api/services/credentialAccountService", () => ({
	upsertCredentialAccount: jest.fn(),
}));
jest.mock("~/utils/rateLimit", () => () => ({
	check: jest.fn().mockResolvedValue(true),
}));
jest.mock("~/utils/mail", () => ({
	sendMailWithTemplate: jest.fn(),
	mailTemplateMap: {},
}));
jest.mock("~/utils/ztApi", () => ({
	ZT_FOLDER: "/var/lib/zerotier-one",
	ping_api: jest.fn(),
	clearCentralCredentialsCache: jest.fn(),
}));
jest.mock("~/lib/authSession", () => ({ getServerAuthSession: jest.fn() }));

import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import type { GetServerSidePropsContext } from "next";
import { withAuth } from "~/components/auth/withAuth";
import { getServerAuthSession } from "~/lib/authSession";
import type { Session } from "~/lib/authTypes";
import { appRouter } from "~/server/api/root";

const user = { id: "u1", role: "ADMIN", requestChangePassword: true };
const session = { user, twoFactorSetupRequired: false } as unknown as Session;
const MESSAGE = "You must change your password first.";

const setup = () => {
	const prisma = new PrismaClient();
	const update = jest.fn().mockResolvedValue({});
	prisma.user.findFirst = jest.fn().mockResolvedValue({
		...user,
		email: "me@example.com",
		hash: bcrypt.hashSync("OldPass123!", 4),
		accounts: [],
	}) as never;
	prisma.user.update = update as never;
	prisma.session.deleteMany = jest.fn().mockResolvedValue({ count: 0 }) as never;
	const caller = appRouter.createCaller({
		session,
		wss: null,
		prisma,
		res: null,
		req: null,
	});
	return { caller, update };
};

type AnyRouter = Record<string, Record<string, (input?: unknown) => Promise<unknown>>>;

const publicProcedures = [
	"auth.register",
	"auth.validateResetPasswordToken",
	"auth.passwordResetLink",
	"auth.changePasswordFromJwt",
	"auth.validateEmailVerificationToken",
	"mfaAuth.mfaValidateToken",
	"mfaAuth.mfaResetLink",
	"mfaAuth.mfaResetValidation",
	"mfaAuth.validateRecoveryToken",
	"org.preValidateUserInvite",
	"public.registrationAllowed",
	"public.getWelcomeMessage",
	"settings.getPublicOptions",
];
const guardedProcedures = Object.keys(appRouter._def.procedures).filter(
	(path) => ![...publicProcedures, "auth.me", "auth.update"].includes(path),
);

describe("a user who has to change their password", () => {
	it.each(guardedProcedures)("cannot call %s", async (path) => {
		const [router, procedure] = path.split(".");
		const caller = setup().caller as unknown as AnyRouter;
		await expect(caller[router][procedure]({})).rejects.toThrow(MESSAGE);
	});

	it("cannot update anything else", async () => {
		const { caller, update } = setup();
		await expect(caller.auth.update({ name: "New name" })).rejects.toThrow(MESSAGE);
		expect(update).not.toHaveBeenCalled();
	});

	it("can change the password", async () => {
		const { caller, update } = setup();
		await caller.auth.update({
			password: "OldPass123!",
			newPassword: "NewPass123!",
			repeatNewPassword: "NewPass123!",
		});
		expect(update.mock.calls[0][0].data.requestChangePassword).toBe(false);
	});

	it("is sent to the change page on every page load", async () => {
		(getServerAuthSession as jest.Mock).mockResolvedValue(session);
		const load = jest.fn();
		await expect(
			withAuth(load)({} as unknown as GetServerSidePropsContext),
		).resolves.toEqual({
			redirect: { statusCode: 302, destination: "/auth/password-change-required" },
		});
		expect(load).not.toHaveBeenCalled();
	});
});
