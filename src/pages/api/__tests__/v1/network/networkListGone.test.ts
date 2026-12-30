/**
 * ZTNET can still know a network that is gone from the controller. The REST
 * network lists must then return the other networks, and still fail when the
 * controller itself does not answer.
 */
import type { NextApiRequest, NextApiResponse } from "next";
import apiNetworkHandler from "~/pages/api/v1/network";
import apiOrgNetworkHandler from "~/pages/api/v1/org/[orgid]/network";
import { prisma } from "~/server/db";
import { APIError } from "~/server/helpers/errorHandler";
import * as encryptionModule from "~/utils/encryption";
import * as ztController from "~/utils/ztApi";

jest.mock("~/server/db", () => ({ prisma: {} }));
jest.mock("~/utils/encryption", () => ({
	...jest.requireActual("~/utils/encryption"),
	decryptAndVerifyToken: jest.fn(),
}));
jest.mock("~/utils/ztApi", () => ({
	ZT_FOLDER: "/var/lib/zerotier-one",
	get_controller_networks: jest.fn(),
	local_network_and_membercount: jest.fn(),
}));
jest.mock("~/server/api/services/memberService", () => ({
	...jest.requireActual("~/server/api/services/memberService"),
	reconcileNetworkMembersOnce: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("~/utils/rateLimit", () => ({
	__esModule: true,
	default: jest.fn(() => ({ check: jest.fn().mockResolvedValue(null) })),
	RATE_LIMIT_CONFIG: { API_WINDOW_MS: 60 * 1000, API_MAX_REQUESTS: 50 },
}));

const ORG = "org1";
const known = "aaaaaaaaaaaaaaaa";
const gone = "bbbbbbbbbbbbbbbb";

const controllerList = ztController.get_controller_networks as jest.Mock;
const networkDetails = ztController.local_network_and_membercount as jest.Mock;

const setNetworks = (nwids: string[]) => {
	const networks = nwids.map((nwid) => ({ nwid, description: `about ${nwid}` }));
	Object.assign(prisma, {
		user: {
			findUnique: jest
				.fn()
				.mockResolvedValue({ id: "user-1", isActive: true, network: networks }),
		},
		userOrganizationRole: { findFirst: jest.fn().mockResolvedValue({ role: "ADMIN" }) },
		organization: {
			findUnique: jest.fn().mockResolvedValue({ id: ORG, networks }),
			findFirst: jest.fn().mockResolvedValue({ id: ORG }),
		},
		network: { findMany: jest.fn().mockResolvedValue(networks) },
		network_members: { groupBy: jest.fn().mockResolvedValue([]) },
	});
};

const get = async (
	handler: typeof apiNetworkHandler,
	query: Record<string, string> = {},
) => {
	const res = {
		status: jest.fn().mockReturnThis(),
		json: jest.fn(),
		end: jest.fn(),
		setHeader: jest.fn(),
	};
	await handler(
		{
			method: "GET",
			headers: { "x-ztnet-auth": "token" },
			query,
		} as unknown as NextApiRequest,
		res as unknown as NextApiResponse,
	);
	return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
};

beforeEach(() => {
	jest.clearAllMocks();
	jest.spyOn(console, "error").mockImplementation(() => {});
	(encryptionModule.decryptAndVerifyToken as jest.Mock).mockResolvedValue({
		userId: "user-1",
	});
	networkDetails.mockImplementation(async (_ctx, nwid: string) => {
		if (nwid === gone) throw new APIError("APIError: Network or Member Not Found");
		return { network: { id: nwid, name: `name ${nwid}` }, memberCount: 2 };
	});
});

afterEach(() => {
	jest.restoreAllMocks();
});

describe.each([
	["personal", () => get(apiNetworkHandler)],
	["organization", () => get(apiOrgNetworkHandler, { orgid: ORG })],
])("REST: %s network list", (_name, list) => {
	it("leaves out a network that is gone from the controller", async () => {
		setNetworks([gone, known]);
		controllerList.mockResolvedValue([known]);

		const { status, body } = await list();

		expect(status).toBe(200);
		expect(body).toEqual([
			expect.objectContaining({
				id: known,
				name: `name ${known}`,
				description: `about ${known}`,
				memberCount: 2,
			}),
		]);
	});

	it("fails when the controller does not answer, instead of an empty list", async () => {
		setNetworks([known]);
		controllerList.mockRejectedValue(new APIError("connect ECONNREFUSED"));

		expect((await list()).status).toBe(500);
		expect(controllerList).toHaveBeenCalledTimes(1);
	});

	it("fails when the controller URL answers with something else", async () => {
		setNetworks([known]);
		controllerList.mockResolvedValue("<html></html>");

		expect((await list()).status).toBe(500);
		expect(controllerList).toHaveBeenCalledTimes(1);
	});

	it("does not need the controller without networks", async () => {
		setNetworks([]);

		expect(await list()).toEqual({ status: 200, body: [] });
		expect(controllerList).not.toHaveBeenCalled();
	});
});
