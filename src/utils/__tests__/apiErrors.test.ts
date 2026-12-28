import { TRPCError } from "@trpc/server";
import type { NextApiResponse } from "next";
import { APIError } from "~/server/helpers/errorHandler";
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

	describe("unexpected errors", () => {
		const internal = "connect ECONNREFUSED http://controller.example:9993/status";
		let log: jest.SpyInstance;
		beforeEach(() => {
			log = jest.spyOn(console, "error").mockImplementation(() => {});
		});
		afterEach(() => log.mockRestore());

		it.each([
			["an error", new Error(internal), [500, { message: "Internal server error" }]],
			[
				"an error inside a tRPC procedure",
				new TRPCError({ code: "INTERNAL_SERVER_ERROR", cause: new Error(internal) }),
				[500, { error: "Internal server error" }],
			],
			[
				"a controller error passed on as a bad request",
				new TRPCError({
					code: "BAD_REQUEST",
					message: internal,
					cause: new APIError(internal),
				}),
				[400, { error: "Internal server error" }],
			],
		])("logs the details of %s and does not return them", (_name, cause, expected) => {
			expect(respond(cause)).toEqual(expected);
			expect(log).toHaveBeenCalledWith(cause);
		});

		it("still tells that the controller does not have the network or member", () => {
			const message = "APIError: Network or Member Not Found";
			expect(respond(new APIError(message))).toEqual([500, { message }]);
		});
	});

	it("keeps messages written for the client", () => {
		const message = "You are not a member of this organization.";
		expect(respond(new TRPCError({ code: "FORBIDDEN", message }))).toEqual([
			403,
			{ error: message },
		]);
	});
});
