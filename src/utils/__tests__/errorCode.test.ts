import { type ErrorCode, getErrorMessage } from "~/utils/errorCode";

describe("getErrorMessage", () => {
	it("explains why an OAuth login was not connected to an existing user", () => {
		// the code as better-auth puts it in the login page's address
		expect(getErrorMessage("account_not_linked" as ErrorCode)).toContain(
			"verify your email address",
		);
	});

	it("falls back to a general message for unknown codes", () => {
		expect(getErrorMessage("nope" as ErrorCode)).toBe("An unexpected error occurred.");
	});
});
