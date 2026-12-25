/** Account status rule and the places that share it. */
jest.mock("~/utils/rateLimit", () => () => ({
	check: jest.fn().mockResolvedValue(true),
}));
jest.mock("~/utils/mail", () => ({
	sendMailWithTemplate: jest.fn(),
	mailTemplateMap: {},
}));
jest.mock("~/utils/ztApi", () => ({ ZT_FOLDER: "/var/lib/zerotier-one" }));
jest.mock("~/server/db", () => ({
	prisma: {
		globalOptions: { findFirst: jest.fn() },
		aPIToken: { findUnique: jest.fn() },
		user: { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
	},
}));

import type { GetServerSidePropsContext } from "next";
import { auth } from "~/lib/auth";
import { getServerAuthSession } from "~/lib/authSession";
import type { Session } from "~/lib/authTypes";
import { appRouter } from "~/server/api/root";
import { prisma } from "~/server/db";
import { AuthorizationType } from "~/types/apiTypes";
import { isAccountActive } from "~/utils/accountStatus";
import {
	API_TOKEN_SECRET,
	decryptAndVerifyToken,
	encrypt,
	generateInstanceSecret,
} from "~/utils/encryption";

const findUser = prisma.user.findUnique as jest.Mock;
const updateUser = prisma.user.update as jest.Mock;

const DAY_MS = 24 * 60 * 60 * 1000;
const yesterday = () => new Date(Date.now() - DAY_MS);
const tomorrow = () => new Date(Date.now() + DAY_MS);

const active = { isActive: true, role: "USER", expiresAt: null, userGroup: null };

const usable: [string, object][] = [
	["an active account", active],
	["an account that expires later", { ...active, expiresAt: tomorrow() }],
	["a group that expires later", { ...active, userGroup: { expiresAt: tomorrow() } }],
	[
		"an admin in an expired group",
		{ ...active, role: "ADMIN", userGroup: { expiresAt: yesterday() } },
	],
];
const unusable: [string, object | null][] = [
	["a disabled account", { ...active, isActive: false }],
	["an expired account", { ...active, expiresAt: yesterday() }],
	[
		"an account in an expired group",
		{ ...active, userGroup: { expiresAt: yesterday() } },
	],
	["a deleted account", null],
];

beforeEach(() => {
	findUser.mockReset();
	updateUser.mockReset();
	(prisma.globalOptions.findFirst as jest.Mock).mockResolvedValue(null);
});

describe("isAccountActive", () => {
	it.each(usable)("is true for %s", async (_name, user) => {
		findUser.mockResolvedValue(user);
		await expect(isAccountActive("user")).resolves.toBe(true);
	});

	it.each(unusable)("is false for %s", async (_name, user) => {
		findUser.mockResolvedValue(user);
		await expect(isAccountActive("user")).resolves.toBe(false);
	});
});

describe("getServerAuthSession", () => {
	const context = { req: { headers: {} } } as unknown as GetServerSidePropsContext;

	beforeEach(() => {
		jest
			.spyOn(auth.api, "getSession")
			.mockResolvedValue({ user: { id: "user" }, session: {} } as never);
	});

	it.each(usable)(
		"returns the expected result for active status: %s",
		async (_name, user) => {
			findUser.mockResolvedValue(user);
			await expect(getServerAuthSession(context)).resolves.toMatchObject({
				user: { id: "user" },
			});
		},
	);

	it.each(unusable)(
		"returns the expected result for inactive status: %s",
		async (_name, user) => {
			findUser.mockResolvedValue(user);
			await expect(getServerAuthSession(context)).resolves.toBeNull();
		},
	);
});

describe("decryptAndVerifyToken", () => {
	const apiKey = encrypt(
		JSON.stringify({
			userId: "user",
			tokenId: "token",
			apiAuthorizationType: [AuthorizationType.PERSONAL],
		}),
		generateInstanceSecret(API_TOKEN_SECRET),
	);
	const verify = () =>
		decryptAndVerifyToken({ apiKey, apiAuthorizationType: AuthorizationType.PERSONAL });
	const withToken = (user: object | null) =>
		user && { ...user, id: "user", apiTokens: [{ token: apiKey }] };

	beforeEach(() => {
		(prisma.aPIToken.findUnique as jest.Mock).mockResolvedValue({ expiresAt: null });
	});

	it.each(usable)(
		"returns the expected result for active status: %s",
		async (_name, user) => {
			findUser.mockResolvedValue(withToken(user));
			await expect(verify()).resolves.toMatchObject({ userId: "user" });
		},
	);

	it.each(unusable)(
		"returns the expected result for inactive status: %s",
		async (_name, user) => {
			findUser.mockResolvedValue(withToken(user));
			await expect(verify()).rejects.toThrow("Unauthorized");
		},
	);

	it("selects the account status columns", async () => {
		findUser.mockResolvedValue(withToken(active));
		await verify();
		expect(findUser.mock.calls[0][0].select).toMatchObject({
			isActive: true,
			expiresAt: true,
			userGroup: { select: { expiresAt: true } },
		});
	});
});

describe("admin.updateUser", () => {
	const disconnectSockets = jest.fn();
	const room = jest.fn(() => ({ disconnectSockets }));
	const caller = appRouter.createCaller({
		session: { user: { id: "admin", role: "ADMIN" } } as unknown as Session,
		wss: { in: room } as never,
		prisma: prisma as never,
		res: null,
		req: null,
	});

	beforeEach(() => {
		room.mockClear();
		disconnectSockets.mockClear();
		findUser.mockResolvedValue({ id: "user", ...active });
	});

	it("updates sockets when the status is inactive", async () => {
		updateUser.mockResolvedValue({ id: "user", ...active, isActive: false });
		await caller.admin.updateUser({ id: "user", params: { isActive: false } });
		expect(room).toHaveBeenCalledWith("user:user");
		expect(disconnectSockets).toHaveBeenCalledWith(true);
	});

	it("keeps sockets when the status is active", async () => {
		updateUser.mockResolvedValue({ id: "user", ...active });
		await caller.admin.updateUser({ id: "user", params: { isActive: true } });
		expect(disconnectSockets).not.toHaveBeenCalled();
	});
});
