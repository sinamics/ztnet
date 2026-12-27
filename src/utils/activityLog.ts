const ROLES = {
	READ_ONLY: "Read only",
	AUTHORIZE_ONLY: "Authorize only",
	USER: "User",
	MODERATOR: "Moderator",
	ADMIN: "Admin",
};

// Every entry that is shown in other words: the stored text and what is shown. In the
// stored text * is an id or a number, ~ is text typed by a user, "" is empty text and #
// is JSON, which is shown at the # on the right. The first match wins. The whole entry
// has to match from its fixed start, so a name is never read as another entry.
// Older IP assignment and DNS rows end with a stray ")}".
const SENTENCES = Object.entries({
	"Changed network * privacy to true": "Made network $1 private",
	"Changed network * privacy to false": "Made network $1 public",
	"Changed network * IPv4 auto-assign to true":
		"Turned on IPv4 auto-assign for network $1",
	"Changed network * IPv4 auto-assign to false":
		"Turned off IPv4 auto-assign for network $1",
	"Changed network * IPv6 auto-assign to #": "Changed IPv6 auto-assign of network $1\n#",
	"Changed network * managed routes to #": "Changed managed routes of network $1\n#",
	"Changed network * IP assignment to #": "Changed IP range of network $1\n#",
	"Changed network * IP assignment pools to #": "Changed IP pools of network $1\n#",
	"Changed network * multicast to #": "Changed multicast settings of network $1\n#",
	'Changed network * MTU to {"mtu":*}': "Changed MTU of network $1 to $2",
	'Changed network * DNS to {"dns":#}': "Changed DNS of network $1\n#",
	'Changed network * DNS to {"clearDns":false,"dns":#}': "Changed DNS of network $1\n#",
	'Changed network * DNS to {"clearDns":true}': "Cleared DNS of network $1",
	'Changed network * DNS to {"clearDns":true,"dns":#}': "Cleared DNS of network $1",
	"Changed network * name to": "Removed the name of network $1",
	"Changed network * name to ~": "Renamed network $1 to $2",
	"Changed network * description to": "Removed the description of network $1",
	"Changed network * description to ~": "Changed the description of network $1\n$2",
	"Changed route * in network * to #": "Changed route $1 in network $2\n#",
	"Updated flow route for network *": "Updated flow rules for network $1",
	"Transferred private network * to organization *":
		"Transferred personal network $1 to organization $2",

	'Updated member * in network *. {"authorized":true}':
		"Authorized member $1 in network $2",
	'Updated member * in network *. {"authorized":false}':
		"Deauthorized member $1 in network $2",
	'Updated member * in network *. {"deleted":false}': "Restored member $1 in network $2",
	'Updated member * in network *. {"deleted":true}': "Stashed member $1 in network $2",
	'Updated member * in network *. {"activeBridge":true}':
		"Allowed member $1 to bridge in network $2",
	'Updated member * in network *. {"activeBridge":false}':
		"Stopped allowing member $1 to bridge in network $2",
	'Updated member * in network *. {"noAutoAssignIps":true}':
		"Turned off automatic IP assignment for member $1 in network $2",
	'Updated member * in network *. {"noAutoAssignIps":false}':
		"Turned on automatic IP assignment for member $1 in network $2",
	'Updated member * in network *. {"name":""}':
		"Removed the name of member $1 in network $2",
	'Updated member * in network *. {"name":#}': "Renamed member $1 in network $2 to #",
	'Updated member * in network *. {"description":""}':
		"Removed the description of member $1 in network $2",
	'Updated member * in network *. {"description":#}':
		"Changed the description of member $1 in network $2\n#",
	'Updated member * in network *. {"ipAssignments":#}':
		"Changed IP addresses of member $1 in network $2\n#",
	'Updated member * in network *. {"capabilities":#}':
		"Changed capabilities of member $1 in network $2\n#",
	'Updated member * in network *. {"tags":#}':
		"Changed tags of member $1 in network $2\n#",
	"Updated member * in network *. #": "Changed settings of member $1 in network $2\n#",
	"Removed notation * from member *":
		"Removed an annotation (ID $1) from a member (ID $2)",

	"Updated organization Name: ~": "Renamed the organization to $1",
	"Instance admin set organization quotas: networks *, authorized members per network *":
		"Instance admin changed the organization limits\nNetworks: $1\nAuthorized members per network: $2",
	...Object.fromEntries(
		Object.entries(ROLES).flatMap(([role, label]) => [
			[
				`Changed user ~ role to ${role} in organization.`,
				`Changed the role of user $1 to ${label}`,
			],
			[
				`User ~ has registered with email * and has been added to the organization * with the role ${role}!`,
				`User $1 registered with email $2 and was added to organization $3 with the role ${label}`,
			],
		]),
	),
}).map(([stored, shown]): [RegExp, string] => [
	new RegExp(
		`^${stored
			.replace(/[\\{}.]/g, "\\$&")
			.replaceAll("*", "(\\S+)")
			.replace('""', '"(?:\\s|\\\\[nrt])*"')
			// older rows say "undefined" when the name was not changed
			.replace("~", "\\s*(?!undefined$)(\\S.*)")
			.replace(/#(.*)/, '(?<json>[[{"].*?)$1')}(?:\\)\\})?$`,
	),
	shown,
]);

// Settings whose stored name is not clear enough with a capital letter.
const LABELS: Record<string, string> = {
	"6plane": "ZeroTier 6PLANE",
	rfc4193: "ZeroTier RFC4193",
	zt: "Auto-assign from range",
	multicastLimit: "Recipient limit",
	enableBroadcast: "Broadcast",
	ipAssignments: "IP addresses",
	activeBridge: "Bridging allowed",
	noAutoAssignIps: "Automatic IP assignment",
	deleted: "Stashed",
};

const formatLabel = (key: string) =>
	LABELS[key] ?? key.charAt(0).toUpperCase() + key.slice(1);

// Names and descriptions may contain line breaks, which would look like extra entries.
const formatText = (value: unknown) =>
	String(value ?? "")
		.replace(/\s+/g, " ")
		.trim() || "none";

const formatItem = (item: unknown): string => {
	if (typeof item !== "object" || item === null) return formatText(item);
	if ("target" in item) {
		const via = "via" in item && item.via ? ` via ${formatText(item.via)}` : "";
		return `${formatText(item.target)}${via}`;
	}
	if ("ipRangeStart" in item && "ipRangeEnd" in item) {
		return `${formatText(item.ipRangeStart)} - ${formatText(item.ipRangeEnd)}`;
	}
	// a tag is stored as [id, value]
	return Array.isArray(item) ? item.map(formatText).join(" = ") : JSON.stringify(item);
};

const formatValue = (value: unknown, [yes, no]: string[]): string => {
	if (typeof value === "boolean") return value ? yes : no;
	return Array.isArray(value)
		? formatText(value.map(formatItem).join(", "))
		: formatItem(value);
};

const formatData = (data: unknown, words: string[]): string => {
	if (Array.isArray(data)) return data.map(formatItem).join("\n") || "none";
	if (typeof data !== "object" || data === null) return formatText(data);
	return (
		Object.entries(data)
			.map(([key, value]) => {
				// stored as "do not assign"
				const shown = key === "noAutoAssignIps" ? !value : value;
				return `${formatLabel(key)}: ${formatValue(shown, words)}`;
			})
			.join("\n") || "none"
	);
};

/**
 * Shows an activity log action in plain words, with its settings on lines of their own.
 * Text that is not in a known form keeps its wording. Line breaks in it are removed: in
 * a note or a name they would look like another entry.
 */
export const formatLogAction = (action: string): string => {
	// split instead of one pattern with \s* around the line break, which takes seconds on
	// a description with a very long run of spaces
	const text = action
		.split(/[\r\n\u2028\u2029]/)
		.map((line) => line.trim())
		.filter(Boolean)
		.join(" ");
	const words = text.startsWith("Updated member") ? ["yes", "no"] : ["on", "off"];
	for (const [pattern, shown] of SENTENCES) {
		const match = text.match(pattern);
		if (!match) continue;
		try {
			const json = match.groups?.json;
			const data = json ? formatData(JSON.parse(json), words) : "";
			return shown.replace(/\$(\d)|#/g, (_, group) => (group ? match[group] : data));
		} catch {
			// cut-off JSON, or several settings where the pattern has one
		}
	}
	return text;
};
