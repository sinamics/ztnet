import { NextApiRequest, NextApiResponse } from "next";
import handler from "~/pages/api/auth/two-factor/totp/disable";
import { prisma } from "~/server/db";
import { getActiveSession } from "~/lib/authSession";
import { decrypt } from "~/utils/encryption";
import { authenticator } from "otplib";
import { ErrorCode } from "~/utils/errorCode";

// The shared limiter instance the route uses. `check` is driven per test so we
// can exercise both the "within budget" and "over budget" paths. The wrapper is
// a hoisted function so the mock factory can reference it before the test body
// assigns the current implementation.
function check(...args: unknown[]) {
	return checkImpl(...args);
}
let checkImpl: jest.Mock;
jest.mock("~/utils/rateLimit", () => ({
	__esModule: true,
	default: () => ({ check }),
}));

jest.mock("~/server/db", () => ({
	prisma: {
		user: {
			findUnique: jest.fn(),
			update: jest.fn(),
		},
	},
}));

jest.mock("~/lib/authSession", () => ({ getActiveSession: jest.fn() }));

jest.mock("~/utils/encryption", () => ({
	decrypt: jest.fn(),
	generateInstanceSecret: jest.fn(),
	TOTP_MFA_TOKEN_SECRET: "totp",
}));

jest.mock("otplib", () => ({
	authenticator: { check: jest.fn() },
}));

const twoFactorUser = {
	id: "user-1",
	email: "test@example.com",
	hash: "hash",
	twoFactorEnabled: true,
	twoFactorSecret: "encryptedSecret",
};

describe("Disable 2FA endpoint rate limiting", () => {
	let mockRequest: Partial<NextApiRequest>;
	let mockResponse: Partial<NextApiResponse>;

	beforeEach(() => {
		process.env.NEXTAUTH_SECRET = "test_secret";
		checkImpl = jest.fn().mockResolvedValue(undefined);
		(getActiveSession as jest.Mock).mockResolvedValue({
			user: { email: "test@example.com" },
		});
		(prisma.user.findUnique as jest.Mock).mockResolvedValue(twoFactorUser);
		(prisma.user.update as jest.Mock).mockResolvedValue(twoFactorUser);
		(decrypt as jest.Mock).mockReturnValue("12345678901234567890123456789012");
		(authenticator.check as jest.Mock).mockReturnValue(true);
		mockRequest = { method: "POST", headers: {}, body: { totpCode: "123456" } };
		mockResponse = {
			status: jest.fn().mockReturnThis(),
			json: jest.fn().mockReturnThis(),
		};
	});

	afterEach(() => jest.restoreAllMocks());

	it("refuses the attempt with 429 once the limit is reached, and does not touch 2FA", async () => {
		checkImpl.mockRejectedValueOnce(undefined);

		await handler(mockRequest as NextApiRequest, mockResponse as NextApiResponse);

		expect(mockResponse.status).toHaveBeenCalledWith(429);
		expect(mockResponse.json).toHaveBeenCalledWith({
			error: ErrorCode.TooManyRequests,
		});
		expect(authenticator.check).not.toHaveBeenCalled();
		expect(prisma.user.update).not.toHaveBeenCalled();
	});

	it("counts attempts against the account, independent of the client", async () => {
		await handler(mockRequest as NextApiRequest, mockResponse as NextApiResponse);

		// token carries the user id, and the request passed to the limiter has no
		// address, so the budget follows the account rather than the caller's IP.
		expect(checkImpl).toHaveBeenCalledWith(
			{},
			mockResponse,
			expect.any(Number),
			"DISABLE_2FA:user-1",
		);
	});

	it("still disables 2FA with a valid code while within the limit", async () => {
		await handler(mockRequest as NextApiRequest, mockResponse as NextApiResponse);

		expect(prisma.user.update).toHaveBeenCalledWith({
			where: { email: "test@example.com" },
			data: { twoFactorEnabled: false, twoFactorSecret: null },
		});
	});
});
