import {
	HandlerContextSchema,
	NoBodyHandlerContextSchema,
} from "~/pages/api/v1/org/[orgid]/network/[nwid]/member/[memberId]/_schema";

// Next.js sets the body to an empty string when a request has no JSON Content-Type.
const context = {
	networkId: "a1b2c3d4e5f6a7b8",
	orgId: "org",
	memberId: "a1b2c3d4e5",
	userId: "userid",
	body: "",
	ctx: { prisma: {}, session: { user: { id: "userid" } } },
};

describe("organization member request without a JSON Content-Type", () => {
	test("GET and DELETE accept the empty body", () => {
		expect(NoBodyHandlerContextSchema.safeParse(context).success).toBe(true);
	});

	test("GET and DELETE still refuse an invalid member id", () => {
		const invalid = { ...context, memberId: "../x" };
		expect(NoBodyHandlerContextSchema.safeParse(invalid).success).toBe(false);
	});

	test("POST still needs a JSON body", () => {
		expect(HandlerContextSchema.safeParse(context).success).toBe(false);
	});
});
