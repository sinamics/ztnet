import { Address4, Address6 } from "ip-address";

const cidrOptions = [
	"10.121.15.0/24",
	"10.121.16.0/24",
	"10.121.17.0/24",
	"10.121.18.0/24",
	"10.121.19.0/24",
	"10.121.20.0/24",
	"10.121.21.0/24",
	"10.121.22.0/24",
	"10.121.23.0/24",
	"10.121.24.0/24",
	"172.25.25.0/24",
	"172.25.26.0/24",
	"172.25.27.0/24",
	"172.25.28.0/24",
	"172.25.29.0/24",
	"172.25.30.0/24",
];

const generateCidr = (usedCidr: string[][], getRandom = false) => {
	// If getRandom is true, return one randomly
	if (getRandom) {
		return cidrOptions[Math.floor(Math.random() * cidrOptions.length)];
	}

	// Flatten the usedCidr array
	const flattenedUsedCidr = usedCidr.flat();

	// Count the frequency of each CIDR in the usedCidr array
	const cidrFrequency: { [key: string]: number } = {};
	for (const cidr of flattenedUsedCidr) {
		if (cidrFrequency[cidr]) {
			cidrFrequency[cidr]++;
		} else {
			cidrFrequency[cidr] = 1;
		}
	}

	// Filter the available CIDRs
	const availableCidr = cidrOptions.filter((cidr) => !flattenedUsedCidr.includes(cidr));

	// If there are available CIDRs, return the first one
	if (availableCidr.length > 0) {
		return availableCidr[0];
	}

	// If no available CIDRs, find the CIDR with the fewest occurrences
	let leastUsedCidr = cidrOptions[0];
	let minCount = Infinity;
	for (const cidr of cidrOptions) {
		const count = cidrFrequency[cidr] || 0;
		if (count < minCount) {
			minCount = count;
			leastUsedCidr = cidr;
		}
	}

	return leastUsedCidr;
};
export const IPv4gen = (CIDR: string | null, usedCidr, getRandom = false) => {
	const cidr = CIDR ? CIDR : generateCidr(usedCidr, getRandom);

	const [start, prefix] = cidr.split("/");
	const host32 = ((1 << (32 - parseInt(prefix))) - 1) >>> 0;
	const net = start.split(".").map((oct: string) => {
		return parseInt(oct);
	});

	let net32 = 0 >>> 0;
	net32 = (net[0] << 24) + (net[1] << 16) + (net[2] << 8) + net[3];
	net32 &= ~host32;

	const nwCidr = `${int32toIPv4String(net32)}/${prefix}`;
	const ipRangeStart = int32toIPv4String(net32 + 1);

	const bcast32 = net32 + host32;
	const ipRangeEnd = int32toIPv4String(bcast32 - 1);

	return {
		ipAssignmentPools: [{ ipRangeStart, ipRangeEnd }],
		routes: [{ target: nwCidr, via: null }],
		v4AssignMode: { zt: true },
		cidrOptions,
	};
};

function int32toIPv4String(int32: number) {
	let ipv4 = "";
	ipv4 = ((int32 & 0xff000000) >>> 24).toString();
	ipv4 += `.${((int32 & 0x00ff0000) >>> 16).toString()}`;
	ipv4 += `.${((int32 & 0x0000ff00) >>> 8).toString()}`;
	ipv4 += `.${(int32 & 0x000000ff).toString()}`;
	return ipv4;
}

interface IpRange {
	ipRangeStart: string;
	ipRangeEnd: string;
}

interface Route {
	target?: string;
	via?: string | null;
}

const parseIp = (ip: string) => (ip.includes(":") ? new Address6(ip) : new Address4(ip));

const isInSubnet = (
	address: Address4 | Address6,
	subnet: Address4 | Address6,
): boolean => {
	if (address instanceof Address4 && subnet instanceof Address4) {
		return address.isInSubnet(subnet);
	}
	if (address instanceof Address6 && subnet instanceof Address6) {
		return address.isInSubnet(subnet);
	}
	return false;
};

/** True when the range has two addresses of the same kind in the right order. */
export const isValidIpRange = ({ ipRangeStart, ipRangeEnd }: IpRange): boolean => {
	const isIpv4 = Address4.isValid(ipRangeStart) && Address4.isValid(ipRangeEnd);
	const isIpv6 = Address6.isValid(ipRangeStart) && Address6.isValid(ipRangeEnd);
	if (!isIpv4 && !isIpv6) return false;
	return parseIp(ipRangeStart).bigInt() <= parseIp(ipRangeEnd).bigInt();
};

/** The smallest network that holds the whole range, e.g. "10.0.0.0/24". */
const getRangeCidr = ({ ipRangeStart, ipRangeEnd }: IpRange): string => {
	const start = parseIp(ipRangeStart);
	const bits = start instanceof Address4 ? 32 : 128;
	const difference = start.bigInt() ^ parseIp(ipRangeEnd).bigInt();
	const prefix = difference === BigInt(0) ? bits : bits - difference.toString(2).length;
	return `${parseIp(`${start.addressMinusSuffix}/${prefix}`).startAddress().correctForm()}/${prefix}`;
};

/**
 * Devices only get an address from a pool that lies in a managed route without a
 * gateway. Adds the routes that are missing for that, and keeps the existing ones.
 */
export const addRoutesForPools = <T extends Route>(
	currentRoutes: T[],
	pools: IpRange[],
): (T | Route)[] => {
	const routes: (T | Route)[] = [...currentRoutes];

	for (const pool of pools) {
		// One address says nothing about the size of its network
		if (pool.ipRangeStart === pool.ipRangeEnd) continue;

		const target = getRangeCidr(pool);
		// That would be a route for all addresses
		if (target.endsWith("/0")) continue;

		const needed = parseIp(target);
		const isCovered = routes.some(
			(route) =>
				route.target === target ||
				(!route.via && isInSubnet(needed, parseIp(route.target))),
		);
		if (isCovered) continue;

		// A pool that outgrew its network makes that route wider
		const narrower = routes.findIndex(
			(route) => !route.via && route.target.split("/")[0] === needed.addressMinusSuffix,
		);
		if (narrower === -1) routes.push({ target, via: null });
		else routes[narrower] = { target, via: null };
	}

	return routes;
};
