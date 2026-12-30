import { addRoutesForPools, isValidIpRange } from "~/utils/IPv4gen";

const pool = (ipRangeStart: string, ipRangeEnd: string) => ({ ipRangeStart, ipRangeEnd });
const lan = (target: string) => ({ target, via: null });

describe("addRoutesForPools", () => {
	test("adds the smallest network that holds the pool", () => {
		expect(addRoutesForPools([], [pool("10.0.0.1", "10.0.0.254")])).toEqual([
			lan("10.0.0.0/24"),
		]);
		expect(addRoutesForPools([], [pool("192.168.1.250", "192.168.2.10")])).toEqual([
			lan("192.168.0.0/22"),
		]);
	});

	test("keeps a route that already holds the pool", () => {
		const routes = [{ id: "r1", target: "10.0.0.0/24", via: null, notes: "office" }];

		expect(addRoutesForPools(routes, [pool("10.0.0.10", "10.0.0.20")])).toEqual(routes);
	});

	test("keeps gateway routes, also with the same address", () => {
		const routes = [
			lan("10.0.0.0/24"),
			{ target: "10.0.0.0/8", via: "10.0.0.1" },
			{ target: "10.1.0.0/16", via: "10.0.0.1" },
		];

		expect(
			addRoutesForPools(routes, [
				pool("10.0.0.1", "10.0.0.254"),
				pool("10.1.0.1", "10.1.0.254"),
			]),
		).toEqual([...routes, lan("10.1.0.0/24")]);
	});

	test("does not add a second route for the target of a gateway route", () => {
		const routes = [{ target: "10.1.0.0/24", via: "10.0.0.1" }];

		expect(addRoutesForPools(routes, [pool("10.1.0.1", "10.1.0.254")])).toEqual(routes);
	});

	test("widens the route when the pool outgrows it", () => {
		expect(
			addRoutesForPools([lan("10.0.0.0/24")], [pool("10.0.0.1", "10.0.255.254")]),
		).toEqual([lan("10.0.0.0/16")]);
	});

	test("handles IPv6 pools and ranges in the upper half of IPv4", () => {
		const routes = [lan("10.0.0.0/24"), lan("fd00:2::/64")];

		expect(
			addRoutesForPools(routes, [
				pool("fd00:1::1", "fd00:1::ffff"),
				pool("fd00:2::1", "fd00:2::ffff"),
				pool("192.0.2.1", "192.0.2.254"),
			]),
		).toEqual([...routes, lan("fd00:1::/112"), lan("192.0.2.0/24")]);
	});

	test("never adds a route for all addresses", () => {
		expect(addRoutesForPools([], [pool("127.0.0.1", "128.0.0.1")])).toEqual([]);
	});

	test("skips a pool with one address", () => {
		expect(addRoutesForPools([], [pool("10.0.0.5", "10.0.0.5")])).toEqual([]);
	});
});

describe("isValidIpRange", () => {
	test.each([
		["10.0.0.1", "10.0.0.254", true],
		["10.0.0.5", "10.0.0.5", true],
		["127.0.0.1", "128.0.0.1", true],
		["fd00::1", "fd00::ff", true],
		["10.0.0.200", "10.0.0.100", false],
		["fd00::ff", "fd00::1", false],
		["10.0.0.1", "fd00::1", false],
		["10.0.0.1", "text", false],
	])("%s to %s: %s", (start, end, valid) => {
		expect(isValidIpRange(pool(start, end))).toBe(valid);
	});
});
