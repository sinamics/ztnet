import { NextApiRequest, NextApiResponse } from "next";
import apiNetworkUpdateMembersHandler from "~/pages/api/v1/network/[id]/member/[memberId]";
import { appRouter } from "~/server/api/root";
import { prisma } from "~/server/db";
import * as encryptionModule from "~/utils/encryption";
import * as ztController from "~/utils/ztApi";

jest.mock("~/server/api/root", () => ({
	appRouter: {
		createCaller: jest.fn(() => ({
			networkMember: {
				// Mock the query method used in your authRouter
				getMemberById: jest.fn().mockImplementation(() => ({
					query: jest.fn().mockResolvedValue({}),
				})),
			},
		})),
	},
}));

// Mock the encryptionModule module
jest.mock("~/utils/encryption", () => {
	const originalModule = jest.requireActual("~/utils/encryption");
	return {
		...originalModule,
		decryptAndVerifyToken: jest.fn(),
	};
});

// Mock the ztController module
jest.mock("~/utils/ztApi", () => {
	const originalModule = jest.requireActual("~/utils/ztApi");
	return {
		...originalModule,
		member_update: jest.fn(),
		member_details: jest.fn(),
	};
});
describe("Update Network Members", () => {
	// This will run before each test in this describe block
	beforeEach(() => {
		// Reset all mocks
		jest.clearAllMocks();

		(encryptionModule.decryptAndVerifyToken as jest.Mock).mockResolvedValue({
			userId: "userId",
		});

		// Mock the database to return a network
		prisma.network.update = jest.fn().mockResolvedValue({
			nwid: "test_nw_id",
			nwname: "credent_second",
			authorId: 1,
		});

		const mockRegister = jest.fn().mockResolvedValue({ id: "a1b2c3d4e5" });
		appRouter.createCaller = jest
			.fn()
			.mockReturnValue({ networkMember: { getMemberById: mockRegister } });

		// Mock the ztController member_update
		(ztController.member_update as jest.Mock).mockResolvedValue({
			updateParams: { id: "networkId", name: "networkName" },
		});
	});

	// Helper function to create a mock response object
	const createMockRes = () =>
		({
			status: jest.fn().mockReturnThis(),
			json: jest.fn(),
			end: jest.fn(),
			setHeader: jest.fn(),
		}) as unknown as NextApiResponse;

	it("should respond 401 when member does not exist", async () => {
		const req = {
			method: "POST",
			headers: { "x-ztnet-auth": "validApiKey" },
			query: { id: "networkId", memberId: "a1b2c3d4e5" },
			body: { name: "New Name", authorized: true },
		} as unknown as NextApiRequest;

		// Mock the database to return a network
		prisma.network.findUnique = jest.fn().mockResolvedValue({
			nwid: "test_nw_id",
			nwname: "credent_second",
			authorId: 1,
			networkMembers: [],
		});
		const res = createMockRes();

		// Call your handler
		await apiNetworkUpdateMembersHandler(req, res);

		// Assertions
		expect(res.status).toHaveBeenCalledWith(401);
	});

	it("should respond 200 when member is successfully updated", async () => {
		// Mock the database to return a network
		prisma.network.findUnique = jest.fn().mockResolvedValue({
			nwid: "test_nw_id",
			nwname: "credent_second",
			authorId: "userId",
			networkMembers: [{ id: "a1b2c3d4e5" }],
		});

		prisma.network_members.findUnique = jest.fn().mockResolvedValue({
			id: "a1b2c3d4e5",
			authorized: false,
		});

		// mock the token
		prisma.aPIToken.findUnique = jest.fn().mockResolvedValue({
			expiresAt: new Date(),
		});

		(ztController.member_details as jest.Mock).mockResolvedValue([]);

		const req = {
			method: "POST",
			headers: { "x-ztnet-auth": "validApiKey" },
			query: { id: "networkId", memberId: "a1b2c3d4e5" },
			body: { name: "New Name", authorized: true },
		} as unknown as NextApiRequest;

		const res = createMockRes();

		// Call your handler
		await apiNetworkUpdateMembersHandler(req, res);

		// Assertions
		expect(res.status).toHaveBeenCalledWith(200);
		// `authorized` must write through to the DB cache (not only the controller),
		// so the DB-first member list reflects it immediately.
		expect(prisma.network.update).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					networkMembers: expect.objectContaining({
						update: expect.objectContaining({
							data: expect.objectContaining({ authorized: true }),
						}),
					}),
				}),
			}),
		);
		// and still pushed to the controller.
		expect(ztController.member_update).toHaveBeenCalledWith(
			expect.objectContaining({
				updateParams: expect.objectContaining({ authorized: true }),
			}),
		);
	});

	it("should persist name to the database and controller (issue #929)", async () => {
		prisma.network.findUnique = jest.fn().mockResolvedValue({
			nwid: "test_nw_id",
			nwname: "credent_second",
			authorId: "userId",
			networkMembers: [{ id: "a1b2c3d4e5" }],
		});

		prisma.network_members.findUnique = jest.fn().mockResolvedValue({
			id: "a1b2c3d4e5",
			name: "New Name",
		});

		(ztController.member_details as jest.Mock).mockResolvedValue([]);

		const req = {
			method: "POST",
			headers: { "x-ztnet-auth": "validApiKey" },
			query: { id: "networkId", memberId: "a1b2c3d4e5" },
			body: { name: "New Name" },
		} as unknown as NextApiRequest;

		const res = createMockRes();

		await apiNetworkUpdateMembersHandler(req, res);

		expect(res.status).toHaveBeenCalledWith(200);
		// name must be written to the database, not only the controller.
		expect(prisma.network.update).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					networkMembers: expect.objectContaining({
						update: expect.objectContaining({
							data: expect.objectContaining({ name: "New Name" }),
						}),
					}),
				}),
			}),
		);
		// and still sent to the controller to keep both stores in sync.
		expect(ztController.member_update).toHaveBeenCalledWith(
			expect.objectContaining({
				updateParams: expect.objectContaining({ name: "New Name" }),
			}),
		);
	});

	it("should write the refetched controller member into the DB cache (#983/#984)", async () => {
		prisma.network.findUnique = jest.fn().mockResolvedValue({
			nwid: "test_nw_id",
			nwname: "credent_second",
			authorId: "userId",
			networkMembers: [{ id: "a1b2c3d4e5" }],
		});
		prisma.network_members.findUnique = jest.fn().mockResolvedValue({
			id: "a1b2c3d4e5",
			authorized: true,
			controllerConfig: { objtype: "member" },
		});
		prisma.network_members.updateMany = jest.fn().mockResolvedValue({ count: 1 });

		(ztController.member_details as jest.Mock).mockResolvedValue({
			id: "a1b2c3d4e5",
			objtype: "member",
			vMajor: 1,
			vMinor: 14,
			vRev: 2,
			vProto: 12,
		});

		const req = {
			method: "POST",
			headers: { "x-ztnet-auth": "validApiKey" },
			query: { id: "networkId", memberId: "a1b2c3d4e5" },
			body: { authorized: true },
		} as unknown as NextApiRequest;
		const res = createMockRes();

		await apiNetworkUpdateMembersHandler(req, res);

		expect(res.status).toHaveBeenCalledWith(200);
		// Write-through: the fresh controller object is persisted to the cache so
		// the DB-first member list reflects this update immediately.
		expect(prisma.network_members.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { nwid: "networkId", id: "a1b2c3d4e5" },
				data: expect.objectContaining({
					vMajor: 1,
					vMinor: 14,
					vRev: 2,
					vProto: 12,
					controllerConfig: expect.objectContaining({ objtype: "member" }),
				}),
			}),
		);
		// The internal cache column never leaks into the response.
		const responseBody = (res.json as jest.Mock).mock.calls[0][0];
		expect(responseBody.controllerConfig).toBeUndefined();
		expect(responseBody.objtype).toBe("member");
	});

	it("should respond 409 when modifying a stashed (deleted) member", async () => {
		prisma.network.findUnique = jest.fn().mockResolvedValue({
			nwid: "test_nw_id",
			nwname: "credent_second",
			authorId: "userId",
			networkMembers: [{ id: "a1b2c3d4e5", deleted: true }],
		});

		const req = {
			method: "POST",
			headers: { "x-ztnet-auth": "validApiKey" },
			query: { id: "networkId", memberId: "a1b2c3d4e5" },
			body: { authorized: true },
		} as unknown as NextApiRequest;

		const res = createMockRes();

		await apiNetworkUpdateMembersHandler(req, res);

		expect(res.status).toHaveBeenCalledWith(409);
		// Controller must not be touched when the request is rejected.
		expect(ztController.member_update).not.toHaveBeenCalled();
	});

	it("should restore a stashed member when deleted:false is sent", async () => {
		prisma.network.findUnique = jest.fn().mockResolvedValue({
			nwid: "test_nw_id",
			nwname: "credent_second",
			authorId: "userId",
			networkMembers: [{ id: "a1b2c3d4e5", deleted: true }],
		});

		prisma.network_members.findUnique = jest.fn().mockResolvedValue({
			id: "a1b2c3d4e5",
			authorized: true,
			deleted: false,
		});

		(ztController.member_details as jest.Mock).mockResolvedValue([]);

		const req = {
			method: "POST",
			headers: { "x-ztnet-auth": "validApiKey" },
			query: { id: "networkId", memberId: "a1b2c3d4e5" },
			body: { authorized: true, deleted: false },
		} as unknown as NextApiRequest;

		const res = createMockRes();

		await apiNetworkUpdateMembersHandler(req, res);

		expect(res.status).toHaveBeenCalledWith(200);
		// The database update must clear both deletion flags.
		expect(prisma.network.update).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					networkMembers: expect.objectContaining({
						update: expect.objectContaining({
							data: expect.objectContaining({
								deleted: false,
								permanentlyDeleted: false,
							}),
						}),
					}),
				}),
			}),
		);
	});

	it("should reject deleted:true with 400", async () => {
		prisma.network.findUnique = jest.fn().mockResolvedValue({
			nwid: "test_nw_id",
			nwname: "credent_second",
			authorId: "userId",
			networkMembers: [{ id: "a1b2c3d4e5" }],
		});

		const req = {
			method: "POST",
			headers: { "x-ztnet-auth": "validApiKey" },
			query: { id: "networkId", memberId: "a1b2c3d4e5" },
			body: { deleted: true },
		} as unknown as NextApiRequest;

		const res = createMockRes();

		await apiNetworkUpdateMembersHandler(req, res);

		expect(res.status).toHaveBeenCalledWith(400);
	});

	it("should respond 401 for invalid input", async () => {
		// Mock the database to return a network
		prisma.network.findUnique = jest.fn().mockResolvedValue({
			nwid: "test_nw_id",
			nwname: "credent_second",
			authorId: 1,
			networkMembers: [{ id: "a1b2c3d4e5" }],
		});
		const req = {
			method: "POST",
			headers: { "x-ztnet-auth": "validApiKey" },
			query: { id: "networkId", memberId: "a1b2c3d4e5" },
			body: { invalidField: "Invalid" },
		} as unknown as NextApiRequest;

		const res = createMockRes();

		// Call your handler
		await apiNetworkUpdateMembersHandler(req, res);

		// Assertions
		expect(res.status).toHaveBeenCalledWith(401);
	});

	it("should respond 401 when decryptAndVerifyToken fails", async () => {
		// Mock the decryption to fail
		(encryptionModule.decryptAndVerifyToken as jest.Mock).mockRejectedValue(
			new Error("Invalid token"),
		);

		const req = {
			method: "POST",
			headers: { "x-ztnet-auth": "invalidApiKey" },
			query: { id: "networkId", memberId: "a1b2c3d4e5" },
			body: { name: "New Name", authorized: true },
		} as unknown as NextApiRequest;

		const res = createMockRes();

		await apiNetworkUpdateMembersHandler(req, res);

		expect(res.status).toHaveBeenCalledWith(401);
		expect(res.json).toHaveBeenCalledWith(
			expect.objectContaining({ error: expect.any(String) }),
		);
	});

	it("should allow only POST and DELETE method", async () => {
		const methods = ["GET", "PUT", "PATCH", "OPTIONS", "HEAD"];
		const req = {} as NextApiRequest;
		const res = createMockRes();

		for (const method of methods) {
			req.method = method;
			await apiNetworkUpdateMembersHandler(req, res);

			expect(res.status).toHaveBeenCalledWith(405);

			// expect json to be called with text "Method Not Allowed"
			expect(res.json).toHaveBeenCalledWith(
				expect.objectContaining({ error: "Method Not Allowed" }),
			);
		}
	});
});
