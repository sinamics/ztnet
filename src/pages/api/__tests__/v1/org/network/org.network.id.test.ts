import { NextApiRequest, NextApiResponse } from "next";
import apiNetworkHandler from "~/pages/api/v1/org/[orgid]/network/[nwid]";
import { RATE_LIMIT_CONFIG } from "~/utils/rateLimit";
import { createGenericApiTests } from "../../apiAuthentication";
jest.mock("~/server/db", () => ({
	prisma: {
		userOrganizationRole: {
			findFirst: jest.fn().mockResolvedValue({ role: "READ_ONLY" }),
		},
		user: {
			count: jest.fn(),
			create: jest.fn(),
			findUnique: jest.fn().mockResolvedValue({
				id: "userId",
				role: "ADMIN",
				isActive: true,
				apiTokens: [
					{
						token: "testToken",
						tokenId: "testTokenId",
						expiresAt: new Date(Date.now() + 100000).toISOString(), // Simulate a future expiration
					},
				],
			}),
		},
		aPIToken: {
			findUnique: jest.fn().mockResolvedValue({
				expiresAt: new Date(Date.now() + 100000).toISOString(), // Simulate a future expiration
				token: "testToken",
				tokenId: "testTokenId",
			}),
		},
	},
}));

describe("organization networkid api validation", () => {
	let mockRequest: Partial<NextApiRequest>;
	let mockResponse: Partial<NextApiResponse>;

	// biome-ignore lint/correctness/noUnusedVariables: <explanation>
	let jsonResponse: string;

	beforeEach(() => {
		mockRequest = {
			headers: {},
		};
		mockResponse = {
			status: jest.fn().mockReturnThis(),
			json: jest.fn((result) => {
				jsonResponse = result;
				return mockResponse;
			}),
		};
	});

	describe("NetworkById GET tests ", createGenericApiTests(apiNetworkHandler, "GET"));
	describe("NetworkById POST tests ", createGenericApiTests(apiNetworkHandler, "POST"));
	describe(
		"NetworkById DELETE tests ",
		createGenericApiTests(apiNetworkHandler, "DELETE"),
	);

	test("should enforce rate limiting", async () => {
		for (let i = 0; i < RATE_LIMIT_CONFIG.API_MAX_REQUESTS; i++) {
			mockRequest.headers["x-ztnet-auth"] = `validToken${i}`;
			await apiNetworkHandler(
				mockRequest as NextApiRequest,
				mockResponse as NextApiResponse,
			);
		}

		await apiNetworkHandler(
			mockRequest as NextApiRequest,
			mockResponse as NextApiResponse,
		);

		expect(mockResponse.status).toHaveBeenCalledWith(429);
		expect(mockResponse.json).toHaveBeenCalledWith({ error: "Rate limit exceeded" });
	});
});
