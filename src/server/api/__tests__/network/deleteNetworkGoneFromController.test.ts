import { describe, test, expect, beforeEach } from "@jest/globals";
import { type PrismaClient } from "@prisma/client";
import { AxiosError, type AxiosResponse } from "axios";
import { mockDeep } from "jest-mock-extended";
import type { Session } from "~/lib/authTypes";
import { APIError } from "~/server/helpers/errorHandler";
import { appRouter } from "../../root";
import * as ztController from "~/utils/ztApi";

jest.mock("~/utils/ztApi", () => ({
	network_members: jest.fn(),
	member_update: jest.fn(),
	network_delete: jest.fn(),
	get_controller_networks: jest.fn(),
}));

jest.mock("~/utils/webhook", () => ({
	sendWebhook: jest.fn().mockResolvedValue(undefined),
}));

const nwid = "a1b2c3d4e5f6a7b8";
const controller = ztController as jest.Mocked<typeof ztController>;

const controllerError = (status: number) =>
	new APIError(
		"controller error",
		new AxiosError("failed", undefined, undefined, undefined, {
			status,
			statusText: "",
		} as AxiosResponse),
	);

const setup = () => {
	const prisma = mockDeep<PrismaClient>();
	prisma.network.findUnique.mockResolvedValue({
		authorId: "userid",
		organizationId: null,
	} as never);
	const caller = appRouter.createCaller({
		session: { user: { id: "userid" } } as unknown as Session,
		prisma,
		wss: null,
		res: null,
		req: null,
	});
	return { prisma, caller };
};

describe("network.deleteNetwork when the controller lost the network", () => {
	beforeEach(() => {
		jest.resetAllMocks();
	});

	test("deletes the row of a network that is gone from the controller", async () => {
		const { prisma, caller } = setup();
		controller.network_members.mockRejectedValue(controllerError(404));
		controller.get_controller_networks.mockResolvedValue(["ffffffffffffffff"]);

		await caller.network.deleteNetwork({ nwid });

		expect(controller.network_delete).not.toHaveBeenCalled();
		expect(prisma.network.deleteMany).toHaveBeenCalledWith({
			where: { authorId: "userid", nwid },
		});
	});

	test("keeps the row when the controller still lists the network", async () => {
		const { prisma, caller } = setup();
		controller.network_members.mockRejectedValue(controllerError(404));
		controller.get_controller_networks.mockResolvedValue([nwid]);

		await expect(caller.network.deleteNetwork({ nwid })).rejects.toThrow();

		expect(prisma.network.deleteMany).not.toHaveBeenCalled();
	});

	test("keeps the row when the network list can't be read either", async () => {
		const { prisma, caller } = setup();
		controller.network_members.mockRejectedValue(controllerError(404));
		controller.get_controller_networks.mockRejectedValue(controllerError(404));

		await expect(caller.network.deleteNetwork({ nwid })).rejects.toThrow();

		expect(prisma.network.deleteMany).not.toHaveBeenCalled();
	});

	test("keeps the row when the controller fails for another reason", async () => {
		const { prisma, caller } = setup();
		controller.network_members.mockRejectedValue(controllerError(500));
		controller.get_controller_networks.mockResolvedValue([]);

		await expect(caller.network.deleteNetwork({ nwid })).rejects.toThrow();

		expect(prisma.network.deleteMany).not.toHaveBeenCalled();
	});

	test("does not touch the local controller for a ZeroTier Central network", async () => {
		const { prisma, caller } = setup();
		controller.network_members.mockRejectedValue(controllerError(404));

		await expect(caller.network.deleteNetwork({ nwid, central: true })).rejects.toThrow();

		expect(controller.get_controller_networks).not.toHaveBeenCalled();
		expect(prisma.network.deleteMany).not.toHaveBeenCalled();
	});
});
