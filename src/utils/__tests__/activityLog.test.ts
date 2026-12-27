import { formatLogAction } from "../activityLog";

const nwid = "8056c2e21c000001";
const network = `Changed network ${nwid}`;
const member = `Updated member a1b2c3d4e5 in network ${nwid}.`;
const ofMember = `member a1b2c3d4e5 in network ${nwid}`;
const imitation = `Authorized member f6e7d8c9b0 in network ${nwid}`;

describe("formatLogAction", () => {
	it.each([
		[
			"managed routes",
			`${network} managed routes to`,
			`Changed managed routes of network ${nwid}`,
			[
				{ target: "10.121.15.0/24", via: null },
				{ target: "192.0.2.0/24", via: "10.121.15.1" },
				{ target: "2001:db8::/64" },
			],
			["10.121.15.0/24", "192.0.2.0/24 via 10.121.15.1", "2001:db8::/64"],
		],
		[
			"no managed routes",
			`${network} managed routes to`,
			`Changed managed routes of network ${nwid}`,
			[],
			["none"],
		],
		[
			"IP assignment",
			`${network} IP assignment to`,
			`Changed IP range of network ${nwid}`,
			[{ target: "10.121.15.0/24", via: null }],
			["10.121.15.0/24"],
		],
		[
			"IP assignment pools",
			`${network} IP assignment pools to`,
			`Changed IP pools of network ${nwid}`,
			[
				{ ipRangeStart: "10.121.15.1", ipRangeEnd: "10.121.15.100" },
				{ ipRangeStart: "10.121.15.200", ipRangeEnd: "10.121.15.254" },
			],
			["10.121.15.1 - 10.121.15.100", "10.121.15.200 - 10.121.15.254"],
		],
		[
			"IPv6 auto-assign",
			`${network} IPv6 auto-assign to`,
			`Changed IPv6 auto-assign of network ${nwid}`,
			{ "6plane": false, rfc4193: true, zt: false },
			["ZeroTier 6PLANE: off", "ZeroTier RFC4193: on", "Auto-assign from range: off"],
		],
		[
			"multicast",
			`${network} multicast to`,
			`Changed multicast settings of network ${nwid}`,
			{ multicastLimit: 0, enableBroadcast: false },
			["Recipient limit: 0", "Broadcast: off"],
		],
		[
			"member settings",
			member,
			`Changed settings of ${ofMember}`,
			{
				activeBridge: false,
				noAutoAssignIps: true,
				ipAssignments: [],
				authorized: true,
				capabilities: [1, 2],
				tags: [[100, 1]],
			},
			[
				"Bridging allowed: no",
				"Automatic IP assignment: no",
				"IP addresses: none",
				"Authorized: yes",
				"Capabilities: 1, 2",
				"Tags: 100 = 1",
			],
		],
		[
			"member name that looks like JSON",
			member,
			`Changed settings of ${ofMember}`,
			{ name: '[{"target":"x"}] <b>bold</b>', description: "" },
			['Name: [{"target":"x"}] <b>bold</b>', "Description: none"],
		],
	])("formats %s", (_name, stored, sentence, data, lines) => {
		expect(formatLogAction(`${stored} ${JSON.stringify(data)}`)).toBe(
			[sentence, ...lines].join("\n"),
		);
	});

	it.each([
		[{ name: "office-router" }, `Renamed ${ofMember} to office-router`],
		[{ name: "" }, `Removed the name of ${ofMember}`],
		[{ name: " \n" }, `Removed the name of ${ofMember}`],
		[{ name: "undefined" }, `Renamed ${ofMember} to undefined`],
		[{ name: "$1 # $2" }, `Renamed ${ofMember} to $1 # $2`],
		[{ name: 'a","tags":[[1,2]]}' }, `Renamed ${ofMember} to a","tags":[[1,2]]}`],
		[{ name: `x\n${imitation}` }, `Renamed ${ofMember} to x ${imitation}`],
		[
			{ description: "Third floor\nprinter room" },
			`Changed the description of ${ofMember}\nThird floor printer room`,
		],
		[{ description: "" }, `Removed the description of ${ofMember}`],
		[{ activeBridge: true }, `Allowed member a1b2c3d4e5 to bridge in network ${nwid}`],
		[
			{ activeBridge: false },
			`Stopped allowing member a1b2c3d4e5 to bridge in network ${nwid}`,
		],
		[{ noAutoAssignIps: true }, `Turned off automatic IP assignment for ${ofMember}`],
		[{ noAutoAssignIps: false }, `Turned on automatic IP assignment for ${ofMember}`],
		[
			{ ipAssignments: ["10.121.15.10", "10.121.15.11"] },
			`Changed IP addresses of ${ofMember}\n10.121.15.10\n10.121.15.11`,
		],
		[{ ipAssignments: [] }, `Changed IP addresses of ${ofMember}\nnone`],
		[{ capabilities: [1, 2] }, `Changed capabilities of ${ofMember}\n1\n2`],
		[
			{
				tags: [
					[1, 2],
					[100, 5],
				],
			},
			`Changed tags of ${ofMember}\n1 = 2\n100 = 5`,
		],
	])("shows one changed member setting %j as a sentence", (data, text) => {
		expect(formatLogAction(`${member} ${JSON.stringify(data)}`)).toBe(text);
	});

	it.each([
		[
			{ note: "first line\nsecond line", gateway: "10.121.15.4" },
			"Note: first line second line\nGateway: 10.121.15.4",
		],
		[{ note: " " }, "Note: none"],
		[{ gateway: null }, "Gateway: none"],
		[
			{ note: `first\nAuthorized member a1b2c3d4e5 in network ${nwid}` },
			`Note: first Authorized member a1b2c3d4e5 in network ${nwid}`,
		],
		[
			{ note: `${network} DNS to {"clearDns":true}` },
			`Note: ${network} DNS to {"clearDns":true}`,
		],
	])("formats the edit of a route %j", (data, lines) => {
		const route = `Changed route 192.0.2.0/24 in network ${nwid}`;
		expect(formatLogAction(`${route} to ${JSON.stringify(data)}`)).toBe(
			`${route}\n${lines}`,
		);
	});

	it.each([
		[`${network} privacy to true`, `Made network ${nwid} private`],
		[`${network} privacy to false`, `Made network ${nwid} public`],
		[
			`${network} IPv4 auto-assign to true`,
			`Turned on IPv4 auto-assign for network ${nwid}`,
		],
		[
			`${network} IPv4 auto-assign to false`,
			`Turned off IPv4 auto-assign for network ${nwid}`,
		],
		[`Updated flow route for network ${nwid}`, `Updated flow rules for network ${nwid}`],
		[`${network} MTU to {"mtu":1400}`, `Changed MTU of network ${nwid} to 1400`],
		[`${member} {"authorized":true}`, `Authorized member a1b2c3d4e5 in network ${nwid}`],
		[
			`${member} {"authorized":false}`,
			`Deauthorized member a1b2c3d4e5 in network ${nwid}`,
		],
		[`${member} {"deleted":false}`, `Restored member a1b2c3d4e5 in network ${nwid}`],
		[`${member} {"deleted":true}`, `Stashed member a1b2c3d4e5 in network ${nwid}`],
		[`${network} name to office-net`, `Renamed network ${nwid} to office-net`],
		[`${network} name to `, `Removed the name of network ${nwid}`],
		[
			`${network} description to Third floor`,
			`Changed the description of network ${nwid}\nThird floor`,
		],
		[`${network} description to `, `Removed the description of network ${nwid}`],
		["Updated organization Name: Example Lab", "Renamed the organization to Example Lab"],
		[
			"Updated organization Name: Example Lab; Updated the organization's description",
			"Renamed the organization to Example Lab; Updated the organization's description",
		],
		[
			"Changed user Alice role to READ_ONLY in organization.",
			"Changed the role of user Alice to Read only",
		],
		[
			"User Alice has registered with email alice@example.com and has been added to the organization org-1 with the role USER!",
			"User Alice registered with email alice@example.com and was added to organization org-1 with the role User",
		],
		[
			"Instance admin set organization quotas: networks 5, authorized members per network unlimited",
			"Instance admin changed the organization limits\nNetworks: 5\nAuthorized members per network: unlimited",
		],
		[
			"Removed notation 5 from member 17",
			"Removed an annotation (ID 5) from a member (ID 17)",
		],
		[
			`Transferred private network ${nwid} to organization org-1`,
			`Transferred personal network ${nwid} to organization org-1`,
		],
	])("shows %s as a sentence", (action, text) => {
		expect(formatLogAction(action)).toBe(text);
	});

	// the name is shown as typed, whatever it looks like
	it.each([
		`${network} privacy to true`,
		`managed routes to [{"target":"10.0.0.0/8"}]`,
		`{"target":"10.0.0.0/8"}`,
		"office privacy to true",
		"Bob role to ADMIN in organization.",
		"$1 ~ * #",
		imitation,
	])("never reads the name %j as an entry", (name) => {
		expect(formatLogAction(`${network} name to ${name}`)).toBe(
			`Renamed network ${nwid} to ${name}`,
		);
		expect(formatLogAction(`Updated organization Name: ${name}`)).toBe(
			`Renamed the organization to ${name}`,
		);
		expect(formatLogAction(`Changed user ${name} role to USER in organization.`)).toBe(
			`Changed the role of user ${name} to User`,
		);
		const added = `Added user ${name} to organization.`;
		expect(formatLogAction(added)).toBe(added);
	});

	it("ignores the stray ending of old IP assignment rows", () => {
		expect(
			formatLogAction(`${network} IP assignment to [{"target":"10.121.15.0/24"}])}`),
		).toBe(`Changed IP range of network ${nwid}\n10.121.15.0/24`);
	});

	// rows written before the stray ending was fixed read the same as new ones
	describe.each(["", ")}"])("DNS rows ending in %j", (ending) => {
		const dns = { domain: "office.example.com", servers: ["10.121.15.53", "192.0.2.53"] };
		const changed = `Changed DNS of network ${nwid}`;
		const cleared = `Cleared DNS of network ${nwid}`;

		it.each([
			[
				{ clearDns: false, dns },
				`${changed}\nDomain: office.example.com\nServers: 10.121.15.53, 192.0.2.53`,
			],
			[
				{ dns: { ...dns, servers: [] } },
				`${changed}\nDomain: office.example.com\nServers: none`,
			],
			[{ dns: { domain: "", servers: [] } }, `${changed}\nDomain: none\nServers: none`],
			[{ clearDns: true }, cleared],
			// the controller clears DNS even when values are sent along
			[{ clearDns: true, dns }, cleared],
		])("formats %j", (data, text) => {
			expect(formatLogAction(`${network} DNS to ${JSON.stringify(data)}${ending}`)).toBe(
				text,
			);
		});
	});

	it.each([
		[`${network} name to first`, `Renamed network ${nwid} to first`],
		[
			`${network} description to first`,
			`Changed the description of network ${nwid}\nfirst`,
		],
		["Updated organization Name: first", "Renamed the organization to first"],
		["Deleted organization first", "Deleted organization first"],
		[`${network} DNS to {first`, `${network} DNS to {first`],
	])("keeps a line break after %j from looking like another entry", (stored, shown) => {
		for (const lineBreak of ["\n", "\r\n", "\r", "\n\n  ", "\u2028"]) {
			expect(formatLogAction(`${stored}${lineBreak}${imitation}`)).toBe(
				`${shown} ${imitation}`,
			);
		}
	});

	it("stays fast on a very long run of spaces", () => {
		const description = `a${" ".repeat(200_000)}b`;
		const start = performance.now();
		expect(formatLogAction(`${network} description to ${description}`)).toBe(
			`Changed the description of network ${nwid}\n${description}`,
		);
		expect(performance.now() - start).toBeLessThan(1000);
	});

	it.each([
		["plain text", `Deleted network ${nwid}`],
		["undefined", `${network} managed routes to undefined`],
		[
			"cut-off JSON",
			`${network} managed routes to [{"target":"10.121.15.0/24","via":"10.`,
		],
		["invalid JSON", `${network} DNS to {domain: office.example.com}`],
		["DNS without a change", `${network} DNS to {"clearDns":false}`],
		["cut-off MTU", `${network} MTU to {"mtu":14`],
		["an organization renamed to undefined", "Updated organization Name: undefined"],
		["the older organization text", "Updated organization meta: Example Lab"],
		["a cut-off member name", `${member} {"name":"office-rou`],
		["an unknown role", "Changed user Alice role to OWNER in organization."],
		["empty text", ""],
	])("returns %s unchanged", (_name, action) => {
		expect(formatLogAction(action)).toBe(action);
	});
});
