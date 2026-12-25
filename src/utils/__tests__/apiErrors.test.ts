import type { NextApiResponse } from "next";
import { handleApiErrors } from "~/utils/errors";

const respond = (cause: unknown) => {
	const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
	handleApiErrors(cause, res as unknown as NextApiResponse);
	return [res.status.mock.calls[0][0], res.json.mock.calls[0][0]];
};

describe("handleApiErrors", () => {
	it.each([
		"API key missing",
		"Invalid token",
		"Invalid Authorization Type",
		"Token expired",
		"Unauthorized",
		"Invalid or expired token",
	])("answers 401 when the API key is refused: %s", (message) => {
		expect(respond(new Error(message))).toEqual([401, { error: message }]);
	});

	it("answers 500 for other errors", () => {
		expect(respond(new Error("boom"))).toEqual([500, { message: "boom" }]);
	});
});
