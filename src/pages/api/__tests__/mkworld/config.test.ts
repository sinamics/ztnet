import { NextApiRequest, NextApiResponse } from "next";
import handler from "~/pages/api/mkworld/config";
import { auth } from "~/lib/auth";
import { prisma } from "~/server/db";
import { isTwoFactorSetupRequired } from "~/server/api/services/twoFactorPolicyService";

jest.mock("~/lib/auth", () => ({
	auth: { api: { getSession: jest.fn() } },
}));

jest.mock("~/server/db", () => ({
	prisma: {
		user: { findUnique: jest.fn() },
	},
}));

jest.mock("~/server/api/services/twoFactorPolicyService", () => ({
	isTwoFactorSetupRequired: jest.fn().mockResolvedValue(false),
}));

jest.mock("~/utils/ztApi", () => ({
	ZT_FOLDER: "/nonexistent-zt-folder",
}));

jest.mock("~/utils/planet", () => ({
	updateLocalConf: jest.fn(),
}));

const createRes = () => {
	const res = {
		status: jest.fn().mockReturnThis(),
		json: jest.fn().mockReturnThis(),
		send: jest.fn().mockReturnThis(),
		setHeader: jest.fn(),
	};
	return res as unknown as NextApiResponse & typeof res;
};

const createReq = (method: string) =>
	({ method, headers: {} }) as unknown as NextApiRequest;

describe("/api/mkworld/config authorization", () => {
	const getSession = auth.api.getSession as unknown as jest.Mock;
	const findUser = prisma.user.findUnique as unknown as jest.Mock;

	beforeEach(() => {
		findUser.mockResolvedValue({ isActive: true, role: "USER" });
	});

	it.each(["GET", "POST"])("checks the account status for %s", async (method) => {
		getSession.mockResolvedValue({ user: { id: "admin-1", role: "ADMIN" } });
		findUser.mockResolvedValue({ isActive: false, role: "ADMIN" });
		const res = createRes();

		await handler(createReq(method), res);

		expect(res.status).toHaveBeenCalledWith(401);
		expect(res.setHeader).not.toHaveBeenCalled();
	});

	it.each(["GET", "POST"])("rejects %s without a session", async (method) => {
		getSession.mockResolvedValue(null);
		const res = createRes();

		await handler(createReq(method), res);

		expect(res.status).toHaveBeenCalledWith(401);
	});

	it.each(["GET", "POST"])("rejects %s from a non admin user", async (method) => {
		getSession.mockResolvedValue({ user: { id: "user-1", role: "USER" } });
		const res = createRes();

		await handler(createReq(method), res);

		expect(res.status).toHaveBeenCalledWith(403);
		expect(res.setHeader).not.toHaveBeenCalled();
	});

	it.each(["GET", "POST"])(
		"rejects %s from an admin who still has to set up 2FA",
		async (method) => {
			getSession.mockResolvedValue({ user: { id: "admin-1", role: "ADMIN" } });
			(isTwoFactorSetupRequired as jest.Mock).mockResolvedValueOnce(true);
			const res = createRes();

			await handler(createReq(method), res);

			expect(res.status).toHaveBeenCalledWith(403);
			expect(res.setHeader).not.toHaveBeenCalled();
		},
	);

	it("lets an admin through to the handler", async () => {
		getSession.mockResolvedValue({ user: { id: "admin-1", role: "ADMIN" } });
		const res = createRes();

		await handler(createReq("GET"), res);

		// The mocked ZT folder does not exist, so the handler itself answers 404.
		expect(res.status).toHaveBeenCalledWith(404);
	});
});
