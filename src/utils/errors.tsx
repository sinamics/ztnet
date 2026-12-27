import { TRPCError } from "@trpc/server";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import { NextApiResponse } from "next";
import toast from "react-hot-toast";
import { ZodError } from "zod";
import { APIError } from "~/server/helpers/errorHandler";
import { ErrorData } from "~/types/errorHandling";

interface FieldErrors {
	[field: string]: string[];
}

function handleZodError(error: ZodError, res: NextApiResponse) {
	const fieldErrors = error.issues.reduce<FieldErrors>((acc, issue) => {
		const path = issue.path.join(".");
		if (!acc[path]) {
			acc[path] = [];
		}
		acc[path].push(issue.message);
		return acc;
	}, {});

	return res.status(400).json({
		error: {
			message: "Validation error",
			fieldErrors,
		},
	});
}

// biome-ignore lint/suspicious/noExplicitAny: <explanation>
export const handleErrors = (error: any) => {
	if ((error.data as ErrorData)?.zodError) {
		const fieldErrors = (error.data as ErrorData)?.zodError.fieldErrors;
		for (const field in fieldErrors) {
			// eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/restrict-template-expressions, @typescript-eslint/no-unsafe-call
			toast.error(`${fieldErrors[field].join(", ")}`);
		}
	} else if (error.message) {
		toast.error(error.message);
	} else {
		toast.error("An unknown error occurred");
	}
};

/** What decryptAndVerifyToken throws when it refuses an API key. */
const REFUSED_KEY_MESSAGES = [
	"API key missing",
	"Invalid token",
	"Invalid Authorization Type",
	"Token expired",
	"Unauthorized",
	"Invalid or expired token",
];

/**
 * The text a REST client may see. Unexpected errors carry controller and database
 * addresses or Prisma details, so those go to the server log only.
 */
export const publicErrorMessage = (error: Error) => {
	const isWrittenForClient =
		error instanceof TRPCError &&
		error.code !== "INTERNAL_SERVER_ERROR" &&
		!(error.cause instanceof APIError);
	// The controller answered 404. Clients need this to recognise a missing member.
	const isNotFound = error.message.endsWith("Network or Member Not Found");
	if (isWrittenForClient || isNotFound) return error.message;

	console.error(error);
	return "Internal server error";
};

export const handleApiErrors = (cause, res: NextApiResponse) => {
	// check if cause is an zod error
	if (cause instanceof ZodError) {
		return handleZodError(cause, res);
	}

	if (cause instanceof TRPCError) {
		const httpCode = getHTTPStatusCodeFromError(cause);
		const message = publicErrorMessage(cause);
		try {
			const parsedErrors = JSON.parse(message);
			return res.status(httpCode).json({ cause: parsedErrors });
		} catch (_error) {
			return res.status(httpCode).json({ error: message });
		}
	}

	if (cause instanceof Error && REFUSED_KEY_MESSAGES.includes(cause.message)) {
		return res.status(401).json({ error: cause.message });
	}

	if (cause instanceof Error) {
		return res.status(500).json({ message: publicErrorMessage(cause) });
	}
	return res.status(500).json({ message: "Internal server error" });
};
