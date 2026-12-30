import { Address4, Address6 } from "ip-address";

/**
 * Checks if the given IP address is a private IP.
 * Private IP addresses are defined in the following ranges:
 * - 10.0.0.0 to 10.255.255.255
 * - 172.16.0.0 to 172.31.255.255
 * - 192.168.0.0 to 192.168.255.255
 *
 * @param ip The IP address to check.
 * @returns True if the IP address is private, false otherwise.
 */
export function isPrivateIP(ip: string): boolean {
	const ipInt = ip.split(".").reduce((acc, octet) => (acc << 8) + parseInt(octet, 10), 0);
	const ranges = [
		{ start: 10 << 24, end: (10 << 24) + (1 << 24) - 1 },
		{
			start: (172 << 24) + (16 << 16),
			end: (172 << 24) + (31 << 16) + (1 << 16) - 1,
		},
		{
			start: (192 << 24) + (168 << 16),
			end: (192 << 24) + (168 << 16) + (1 << 16) - 1,
		},
	];

	return ranges.some((range) => ipInt >= range.start && ipInt <= range.end);
}

/**
 * Checks if a given CIDR (Classless Inter-Domain Routing) notation is valid.
 *
 * @param cidr - The CIDR notation to validate.
 * @returns A boolean indicating whether the CIDR notation is valid or not.
 */
export function isValidCIDR(cidr: string): boolean {
	const [ip, prefix] = cidr.split("/");
	const isIPv4 = Address4.isValid(ip);
	const isIPv6 = Address6.isValid(ip);
	const prefixNumber = parseInt(prefix);

	if (isIPv4) {
		return prefixNumber >= 0 && prefixNumber <= 32;
	}
	if (isIPv6) {
		return prefixNumber >= 0 && prefixNumber <= 128;
	}
	return false;
}

/**
 * Checks if the given IP address is valid.
 *
 * @param ip - The IP address to validate.
 * @returns `true` if the IP address is valid, `false` otherwise.
 */
export function isValidIP(ip: string): boolean {
	return Address4.isValid(ip) || Address6.isValid(ip);
}

/**
 * Checks if a given dns is valid according to ZeroTier's DNS system requirements.
 * https://github.com/zerotier/ZeroTierOne/blob/f176e2539e10e8c0f61eb1d2e1f0e690a267a646/include/ZeroTierOne.h#L976C1-L981C1
 *
 * @param domain - The domain to be validated.
 * @returns `true` if the domain is valid, `false` otherwise.
 */
export function isValidDns(domain: string): boolean {
	// Check if the domain is empty or exceeds 128 characters
	if (domain.length === 0 || domain.length > 128) {
		return false;
	}

	// Check if the domain contains any invalid characters
	const invalidChars = /[^a-zA-Z0-9.-]/;
	if (invalidChars.test(domain)) {
		return false;
	}

	return true;
}
