/**
 * An instance can require two factor authentication. Until a user has set it
 * up, their session may only be used to do that. The redirect in the UI does
 * not protect the endpoints, so these tests call the procedures directly.
 */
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
jest.mock("~/server/db", () => ({
	prisma: {
		globalOptions: { findFirst: jest.fn(), update: jest.fn() },
		user: {
			findFirst: jest.fn(),
			findMany: jest.fn(),
			findUnique: jest.fn(),
			update: jest.fn(),
		},
	},
}));

import type { GetServerSidePropsContext } from "next";
import { withAuth } from "~/components/auth/withAuth";
import { getServerAuthSession } from "~/lib/authSession";
import type { Session } from "~/lib/authTypes";
import { auth } from "~/lib/auth";
import { appRouter } from "~/server/api/root";
import { isTwoFactorSetupRequired } from "~/server/api/services/twoFactorPolicyService";
import { prisma } from "~/server/db";

const findOptions = prisma.globalOptions.findFirst as jest.Mock;
const updateOptions = prisma.globalOptions.update as jest.Mock;
const findUser = prisma.user.findFirst as jest.Mock;
const findUsers = prisma.user.findMany as jest.Mock;
const updateUser = prisma.user.update as jest.Mock;

const callerAs = (role: "ADMIN" | "USER", twoFactorSetupRequired: boolean) =>
	appRouter.createCaller({
		session: {
			user: { id: "caller", role },
			twoFactorSetupRequired,
		} as unknown as Session,
		wss: null,
		prisma: prisma as never,
		res: null,
		req: null,
	});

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
const setupProcedures = ["auth.me"];
const guardedProcedures = Object.keys(appRouter._def.procedures).filter(
	(path) => !publicProcedures.includes(path) && !setupProcedures.includes(path),
);

const ORIGINAL_ENV = process.env;

beforeEach(() => {
	jest.resetAllMocks();
	process.env = { ...ORIGINAL_ENV, OAUTH_EXCLUSIVE_LOGIN: "false" };
});

afterAll(() => {
	process.env = ORIGINAL_ENV;
});

describe("isTwoFactorSetupRequired", () => {
	it("is off unless the admin turned it on", async () => {
		findOptions.mockResolvedValue({ requireTwoFactor: false });
		await expect(isTwoFactorSetupRequired("user")).resolves.toBe(false);
		expect(findUser).not.toHaveBeenCalled();
	});

	it("is required for a user with a password and no second factor", async () => {
		findOptions.mockResolvedValue({ requireTwoFactor: true });
		findUser.mockResolvedValue({ id: "user" });
		await expect(isTwoFactorSetupRequired("user")).resolves.toBe(true);
		expect(findUser).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: "user", twoFactorEnabled: false, hash: { not: null } },
			}),
		);
	});

	it("is not required for users with 2FA or without a password", async () => {
		findOptions.mockResolvedValue({ requireTwoFactor: true });
		findUser.mockResolvedValue(null);
		await expect(isTwoFactorSetupRequired("user")).resolves.toBe(false);
	});

	it("is not required when OAuth is the only way to sign in", async () => {
		process.env.OAUTH_EXCLUSIVE_LOGIN = "true";
		findOptions.mockResolvedValue({ requireTwoFactor: true });
		findUser.mockResolvedValue({ id: "user" });
		await expect(isTwoFactorSetupRequired("user")).resolves.toBe(false);
	});
});

describe("a session that still has to set up 2FA", () => {
	// The check runs before input validation, so no input is needed. A new
	// procedure that is reachable without the second factor fails here.
	it.each(guardedProcedures)("cannot call %s", async (path) => {
		const [router, name] = path.split(".");
		const caller = callerAs("ADMIN", true) as unknown as AnyRouter;
		await expect(caller[router][name]()).rejects.toMatchObject({
			code: "FORBIDDEN",
			message: expect.stringContaining("Two-factor authentication setup is required"),
		});
		expect(updateUser).not.toHaveBeenCalled();
	});

	it("can read its own profile, which says that setup is required", async () => {
		findUser.mockResolvedValue({ id: "caller", options: {} });
		await expect(callerAs("USER", true).auth.me()).resolves.toMatchObject({
			id: "caller",
			twoFactorSetupRequired: true,
		});
	});

	it("is redirected from every page that needs a login", async () => {
		jest
			.spyOn(auth.api, "getSession")
			.mockResolvedValue({ user: { id: "caller" }, session: {} } as never);
		findOptions.mockResolvedValue({ requireTwoFactor: true });
		findUser.mockResolvedValue({ id: "caller" });
		(prisma.user.findUnique as jest.Mock).mockResolvedValue({
			isActive: true,
			role: "USER",
		});
		const context = { req: { headers: {} } } as unknown as GetServerSidePropsContext;
		const loadPage = jest.fn().mockResolvedValue({ props: {} });

		await expect(getServerAuthSession(context)).resolves.toMatchObject({
			twoFactorSetupRequired: true,
		});
		await expect(withAuth(loadPage)(context)).resolves.toEqual({
			redirect: { statusCode: 302, destination: "/auth/two-factor-required" },
		});
		expect(loadPage).not.toHaveBeenCalled();
	});
});

describe("admin", () => {
	it("can turn the requirement on", async () => {
		await callerAs("ADMIN", false).admin.updateGlobalOptions({ requireTwoFactor: true });
		expect(updateOptions).toHaveBeenCalledWith({
			where: { id: 1 },
			data: { requireTwoFactor: true },
		});
	});

	it("can reset the second factor of another user", async () => {
		await expect(
			callerAs("ADMIN", false).admin.resetUserTwoFactor({ id: "other" }),
		).resolves.toEqual({ success: true });
		expect(updateUser).toHaveBeenCalledWith({
			where: { id: "other" },
			data: {
				twoFactorEnabled: false,
				twoFactorSecret: null,
				twoFactorRecoveryCodes: [],
			},
			select: { id: true },
		});
	});

	it("cannot reset their own second factor", async () => {
		await expect(
			callerAs("ADMIN", false).admin.resetUserTwoFactor({ id: "caller" }),
		).rejects.toThrow("You can't reset your own two factor authentication");
		expect(updateUser).not.toHaveBeenCalled();
	});

	it("sees who has 2FA and who signs in with OAuth only", async () => {
		findUsers
			.mockResolvedValueOnce([
				{ id: "a", twoFactorEnabled: true },
				{ id: "b", twoFactorEnabled: false },
			])
			.mockResolvedValueOnce([{ id: "b" }]);
		await expect(callerAs("ADMIN", false).admin.getUsers({})).resolves.toEqual([
			{ id: "a", twoFactorEnabled: true, oauthOnly: false },
			{ id: "b", twoFactorEnabled: false, oauthOnly: true },
		]);
	});
});

it("a regular user cannot reset the second factor of anyone", async () => {
	await expect(
		callerAs("USER", false).admin.resetUserTwoFactor({ id: "other" }),
	).rejects.toMatchObject({ code: "FORBIDDEN" });
	expect(updateUser).not.toHaveBeenCalled();
});
