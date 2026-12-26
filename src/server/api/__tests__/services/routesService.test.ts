import { prisma } from "~/server/db";
import { syncNetworkRoutes } from "../../services/routesService";

jest.mock("~/server/db", () => ({
	prisma: { $transaction: jest.fn() },
}));

const NWID = "test-nwid";

const tx = {
	routes: {
		findMany: jest.fn(),
		createMany: jest.fn(),
		update: jest.fn(),
		deleteMany: jest.fn(),
	},
	network: { findUnique: jest.fn() },
};

const sync = (
	dbRoutes: { id: string; target: string; via: string | null; notes?: string }[],
	ztControllerRoutes: { target: string; via: string | null }[],
) =>
	syncNetworkRoutes({
		networkId: NWID,
		networkFromDatabase: { routes: dbRoutes },
		ztControllerRoutes,
	});

describe("syncNetworkRoutes", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		tx.routes.findMany.mockResolvedValue([]);
		(prisma.$transaction as jest.Mock).mockImplementation((run) => run(tx));
	});

	it.each([
		[null, "10.1.0.1"],
		["10.1.0.1", "10.1.0.2"],
		["10.1.0.1", null],
	])("keeps the row when the gateway changes from %s to %s", async (from, to) => {
		await sync(
			[{ id: "r1", target: "192.0.2.0/24", via: from, notes: "office" }],
			[{ target: "192.0.2.0/24", via: to }],
		);

		expect(tx.routes.update).toHaveBeenCalledTimes(1);
		expect(tx.routes.update).toHaveBeenCalledWith({
			where: { id: "r1" },
			data: { target: "192.0.2.0/24", via: to },
		});
		expect(tx.routes.createMany).not.toHaveBeenCalled();
		expect(tx.routes.deleteMany).not.toHaveBeenCalled();
	});

	it("changes only the edited route when two routes share a target", async () => {
		await sync(
			[
				{ id: "r1", target: "192.0.2.0/24", via: "10.1.0.1", notes: "first" },
				{ id: "r2", target: "192.0.2.0/24", via: "10.1.0.2", notes: "second" },
			],
			[
				{ target: "192.0.2.0/24", via: "10.1.0.1" },
				{ target: "192.0.2.0/24", via: "10.1.0.3" },
			],
		);

		expect(tx.routes.update).toHaveBeenCalledTimes(1);
		expect(tx.routes.update).toHaveBeenCalledWith({
			where: { id: "r2" },
			data: { target: "192.0.2.0/24", via: "10.1.0.3" },
		});
		expect(tx.routes.deleteMany).not.toHaveBeenCalled();
	});

	it("deletes and creates routes when the target differs", async () => {
		await sync(
			[{ id: "r1", target: "192.0.2.0/24", via: null, notes: "office" }],
			[{ target: "198.51.100.0/24", via: null }],
		);

		expect(tx.routes.update).not.toHaveBeenCalled();
		expect(tx.routes.createMany).toHaveBeenCalledWith({
			data: [{ networkId: NWID, target: "198.51.100.0/24", via: null }],
			skipDuplicates: true,
		});
		expect(tx.routes.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["r1"] } } });
	});
});
