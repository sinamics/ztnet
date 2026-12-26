import { NextApiRequest, NextApiResponse } from "next";
import { Role } from "@prisma/client";
import {
	SecuredOrganizationApiRoute,
	SecuredPrivateApiRoute,
} from "~/utils/apiRouteAuth";

const buildResponse = () =>
	({
		status: jest.fn().mockReturnThis(),
		json: jest.fn().mockReturnThis(),
		end: jest.fn(),
		setHeader: jest.fn(),
	}) as unknown as NextApiResponse;

describe("apiRouteAuth request validation", () => {
	it("returns 400 instead of throwing when SecuredPrivateApiRoute lacks x-ztnet-auth", async () => {
		const inner = jest.fn();
		const handler = SecuredPrivateApiRoute({ requireNetworkId: false }, inner);
		const req = {
			method: "GET",
			headers: {},
			query: {},
		} as unknown as NextApiRequest;
		const res = buildResponse();

		await handler(req, res);

		expect(res.status).toHaveBeenCalledWith(400);
		expect(res.json).toHaveBeenCalledWith({
			error: expect.objectContaining({
				message: "Validation error",
				fieldErrors: expect.objectContaining({
					"headers.x-ztnet-auth": expect.any(Array),
				}),
			}),
		});
		expect(inner).not.toHaveBeenCalled();
	});

	it("returns 400 instead of throwing when SecuredPrivateApiRoute lacks query", async () => {
		const inner = jest.fn();
		const handler = SecuredPrivateApiRoute({ requireNetworkId: false }, inner);
		const req = {
			method: "GET",
			headers: { "x-ztnet-auth": "some-key" },
		} as unknown as NextApiRequest;
		const res = buildResponse();

		await handler(req, res);

		expect(res.status).toHaveBeenCalledWith(400);
		expect(res.json).toHaveBeenCalledWith({
			error: expect.objectContaining({
				message: "Validation error",
				fieldErrors: expect.objectContaining({
					query: expect.any(Array),
				}),
			}),
		});
		expect(inner).not.toHaveBeenCalled();
	});

	it("returns 400 when SecuredOrganizationApiRoute lacks x-ztnet-auth", async () => {
		const inner = jest.fn();
		const handler = SecuredOrganizationApiRoute({ requiredRole: Role.READ_ONLY }, inner);
		const req = {
			method: "GET",
			headers: {},
			query: {},
		} as unknown as NextApiRequest;
		const res = buildResponse();

		await handler(req, res);

		expect(res.status).toHaveBeenCalledWith(400);
		expect(inner).not.toHaveBeenCalled();
	});
});
