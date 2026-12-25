import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import { ZT_MEMBER_ID_INVALID_MESSAGE, ZT_MEMBER_ID_PATTERN } from "~/utils/zerotierId";

const memberIdSchema = z
	.string()
	.regex(ZT_MEMBER_ID_PATTERN, ZT_MEMBER_ID_INVALID_MESSAGE);

// Schema for POST request body
export const PostBodySchema = z
	.object({
		name: z.string().optional(),
		description: z.string().optional(),
		authorized: z.boolean().optional(),
		activeBridge: z.boolean().optional(),
		capabilities: z.array(z.number()).optional(),
		ipAssignments: z.array(z.string()).optional(),
		noAutoAssignIps: z.boolean().optional(),
		ssoExempt: z.boolean().optional(),
		tags: z.array(z.tuple([z.number(), z.number()])).optional(),
		// Restore a stashed (deleted) member with `deleted: false`. A boolean is
		// parsed here, but `deleted: true` is rejected by the handler with a 400
		// (use the DELETE method to stash a member).
		deleted: z.boolean().optional(),
	})
	.strict();

// Schema for the context passed to the handler
export const HandlerContextSchema = z.object({
	networkId: z.string(),
	orgId: z.string(),
	memberId: memberIdSchema,
	userId: z.string(),
	body: z.record(z.string(), z.custom<PrismaClient>()).optional().default({}),
	ctx: z.object({
		prisma: z.custom<PrismaClient>(),
		session: z.object({
			user: z.object({
				id: z.string(),
			}),
		}),
	}),
});

// Schema for the context passed to the GET and DELETE handlers. They take no body, and
// Next.js passes an empty string when the request has no JSON Content-Type.
export const NoBodyHandlerContextSchema = HandlerContextSchema.omit({ body: true });
