import { endUserSessions } from "~/server/api/services/sessionService";
import { userRoom } from "~/utils/socketChannels";

const setup = () => {
	const sockets = ["s1", "s2"].map((sessionId) => ({
		data: { sessionId },
		disconnect: jest.fn(),
	}));
	const prisma = { session: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) } };
	const wss = { in: jest.fn(() => ({ fetchSockets: async () => sockets })) };
	return { sockets, prisma, wss, ctx: { prisma, wss } as never };
};

describe("endUserSessions", () => {
	it("ends every session and live connection of the user", async () => {
		const { sockets, prisma, wss, ctx } = setup();

		await endUserSessions(ctx, "user_1");

		expect(prisma.session.deleteMany).toHaveBeenCalledWith({
			where: { userId: "user_1" },
		});
		expect(wss.in).toHaveBeenCalledWith(userRoom("user_1"));
		for (const socket of sockets) expect(socket.disconnect).toHaveBeenCalledWith(true);
	});

	it("keeps the given session", async () => {
		const { sockets, prisma, ctx } = setup();

		await endUserSessions(ctx, "user_1", "s2");

		expect(prisma.session.deleteMany).toHaveBeenCalledWith({
			where: { userId: "user_1", id: { not: "s2" } },
		});
		expect(sockets[0].disconnect).toHaveBeenCalledWith(true);
		expect(sockets[1].disconnect).not.toHaveBeenCalled();
	});

	it("works before any live connection was opened", async () => {
		const { prisma } = setup();
		await endUserSessions({ prisma: prisma as never, wss: null }, "user_1");
		expect(prisma.session.deleteMany).toHaveBeenCalledTimes(1);
	});
});
