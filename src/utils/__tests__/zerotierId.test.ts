import { describe, expect, test } from "@jest/globals";
import { isValidZeroTierMemberId } from "~/utils/zerotierId";

describe("isValidZeroTierMemberId", () => {
	test.each(["abcdef0123", "0123456789", "ABCDEF0123"])("accepts %s", (id) => {
		expect(isValidZeroTierMemberId(id)).toBe(true);
	});

	test.each(["", "abc", "abcdef01234", "zzzzzzzzzz"])("rejects %s", (id) => {
		expect(isValidZeroTierMemberId(id)).toBe(false);
	});
});
