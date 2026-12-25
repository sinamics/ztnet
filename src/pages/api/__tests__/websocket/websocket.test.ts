import type { NextApiRequest } from "next";
import { auth } from "~/lib/auth";
import handler, { type NextApiResponseWithSocketIo } from "~/pages/api/websocket";
import { prisma } from "~/server/db";

const mockIo = { use: jest.fn(), on: jest.fn() };
jest.mock("socket.io", () => ({ Server: jest.fn(() => mockIo) }));
jest.mock("~/lib/auth", () => ({ auth: { api: { getSession: jest.fn() } } }));
jest.mock("~/server/db", () => ({ prisma: { user: { findUnique: jest.fn() } } }));
jest.mock("~/server/api/services/twoFactorPolicyService", () => ({
	isTwoFactorSetupRequired: jest.fn().mockResolvedValue(false),
}));
jest.mock("~/server/sync/syncManager", () => ({
	syncManager: { acquire: jest.fn(), release: jest.fn() },
	networkRoom: (nwid: string) => nwid,
}));
jest.mock("~/utils/networkAccess", () => ({ checkNetworkAccess: jest.fn() }));

const findUser = prisma.user.findUnique as jest.Mock;
const active = { isActive: true, role: "USER" };
const disabled = { isActive: false, role: "USER" };

const createRes = () => {
	const res = {
		status: jest.fn().mockReturnThis(),
		json: jest.fn(),
		end: jest.fn(),
		socket: { server: {} },
	};
	return res as unknown as NextApiResponseWithSocketIo & typeof res;
};

const start = async () => {
	const res = createRes();
	await handler({ headers: {} } as NextApiRequest, res);
	return res;
};

beforeEach(() => {
	jest.useFakeTimers();
	mockIo.use.mockReset();
	mockIo.on.mockReset();
	(auth.api.getSession as unknown as jest.Mock).mockResolvedValue({
		user: { id: "user" },
		session: { id: "session" },
	});
	findUser.mockReset().mockResolvedValue(active);
});

afterEach(() => {
	jest.useRealTimers();
});

describe("/api/websocket account status", () => {
	it("handles an inactive status on request", async () => {
		findUser.mockResolvedValue(disabled);
		const res = await start();
		expect(res.status).toHaveBeenCalledWith(401);
		expect(mockIo.use).not.toHaveBeenCalled();
	});

	it("handles the status on connect", async () => {
		await start();
		const authenticate = mockIo.use.mock.calls[0][0];
		const socket = { handshake: { headers: {} }, data: {} };

		const next = jest.fn();
		await authenticate(socket, next);
		expect(next).toHaveBeenCalledWith();

		findUser.mockResolvedValue(disabled);
		next.mockClear();
		await authenticate(socket, next);
		expect(next).toHaveBeenCalledWith(expect.any(Error));
	});

	it("refreshes the status on a timer", async () => {
		await start();
		const connect = mockIo.on.mock.calls[0][1];
		const socket = {
			data: { userId: "user" },
			join: jest.fn(),
			on: jest.fn(),
			disconnect: jest.fn(),
		};
		connect(socket);

		await jest.advanceTimersByTimeAsync(60 * 1000);
		expect(socket.disconnect).not.toHaveBeenCalled();

		findUser.mockResolvedValue(disabled);
		await jest.advanceTimersByTimeAsync(60 * 1000);
		expect(socket.disconnect).toHaveBeenCalledWith(true);

		// The check ends with the socket.
		const onDisconnect = socket.on.mock.calls.find(([name]) => name === "disconnect")[1];
		onDisconnect();
		findUser.mockClear();
		await jest.advanceTimersByTimeAsync(5 * 60 * 1000);
		expect(findUser).not.toHaveBeenCalled();
	});
});
