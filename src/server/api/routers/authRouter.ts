import { z } from "zod";
import bcrypt from "bcryptjs";
import {
	createTRPCRouter,
	protectedProcedure,
	twoFactorSetupProcedure,
	passwordChangeProcedure,
	publicProcedure,
	//   protectedProcedure,
} from "~/server/api/trpc";
import { TRPCError } from "@trpc/server";
import { throwError } from "~/server/helpers/errorHandler";
import jwt from "jsonwebtoken";
import { sendMailWithTemplate } from "~/utils/mail";
import * as ztController from "~/utils/ztApi";
import {
	API_TOKEN_SECRET,
	VERIFY_EMAIL_SECRET,
	encrypt,
	generateInstanceSecret,
} from "~/utils/encryption";
import { Invitation, User, UserDevice, UserOptions } from "@prisma/client";
import { validateOrganizationToken } from "../services/organizationAuthService";
import rateLimit from "~/utils/rateLimit";
import { ErrorCode, getErrorMessage } from "~/utils/errorCode";
import { MailTemplateKey } from "~/utils/enums";
import { emailSchema, mediumPassword, passwordSchema } from "./_schema";
import { upsertCredentialAccount } from "~/server/api/services/credentialAccountService";
import { LEGACY_CONTROLLER_FIELDS } from "~/server/api/services/controllerOptionsService";
import { normalizeCentralApiUrl, resolveCentralApiTarget } from "~/utils/centralApiUrl";
import { USER_SECRET_FIELDS, type UserSecretField } from "~/server/api/userFields";
import {
	consumePasswordResetToken,
	createPasswordResetToken,
	resolvePasswordResetToken,
	revokePasswordResetTokens,
} from "~/server/api/services/passwordResetService";
import { DEVICE_SALT_COOKIE_NAME } from "~/utils/devices";
import { normalizeEmail } from "~/utils/email";
import { endUserSessions } from "~/server/api/services/sessionService";
import {
	checkAccountPassword,
	takePasswordAttempt,
} from "~/server/api/services/accountPasswordService";

// Rate limit configuration from environment variables
// RATE_LIMIT_WINDOW: Time window in minutes (default: 10 minutes)
// RATE_LIMIT_MAX_REQUESTS: Max requests for general operations (default: 60)
// RATE_LIMIT_MAX_REQUESTS_SHORT: Max requests for sensitive operations (default: 5)
const RATE_LIMIT_WINDOW_MS =
	(Number.parseInt(process.env.RATE_LIMIT_WINDOW || "10", 10) || 10) * 60 * 1000;
const GENERAL_REQUEST_LIMIT =
	Number.parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || "60", 10) || 60;
const SHORT_REQUEST_LIMIT =
	Number.parseInt(process.env.RATE_LIMIT_MAX_REQUESTS_SHORT || "10", 10) || 10;

const limiter = rateLimit({
	interval: RATE_LIMIT_WINDOW_MS,
});

// Rate limit tokens - each endpoint should have its own token to prevent
// different operations from consuming each other's rate limits
const RATE_LIMIT_TOKENS = {
	REGISTER_USER: "REGISTER_USER",
	VALIDATE_RESET_TOKEN: "VALIDATE_RESET_TOKEN",
	PASSWORD_RESET_LINK: "PASSWORD_RESET_LINK",
	CHANGE_PASSWORD: "CHANGE_PASSWORD",
	SEND_EMAIL_VERIFICATION: "SEND_EMAIL_VERIFICATION",
	EMAIL_VERIFICATION_LINK: "EMAIL_VERIFICATION_LINK",
} as const;

export const authRouter = createTRPCRouter({
	register: publicProcedure
		.input(
			z.object({
				email: emailSchema(),
				password: passwordSchema("password does not meet the requirements!"),
				name: z.string().min(3, "Name must contain at least 3 character(s)").max(40),
				expiresAt: z.string().optional(),
				ztnetInvitationCode: z.string().optional(),
				ztnetOrganizationToken: z.string().optional(),
				token: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// add rate limit
			try {
				await limiter.check(
					ctx.req,
					ctx.res,
					GENERAL_REQUEST_LIMIT,
					RATE_LIMIT_TOKENS.REGISTER_USER,
				);
			} catch {
				throw new TRPCError({
					code: "TOO_MANY_REQUESTS",
					message: "Rate limit exceeded",
				});
			}

			const {
				email,
				password,
				name,
				ztnetInvitationCode,
				ztnetOrganizationToken,
				token,
				expiresAt,
			} = input;
			const settings = await ctx.prisma.globalOptions.findFirst({
				where: {
					id: 1,
				},
			});

			// Validate the organization token if it exists
			const decryptedOrgToken = await validateOrganizationToken(
				ztnetOrganizationToken,
				email,
			);
			const invitationToken = ztnetInvitationCode?.trim() || token?.trim();

			// ztnet user invitation
			let invitation: Invitation | null = null;

			// ztnet user invitation
			const hasValidCode =
				invitationToken &&
				(await (async () => {
					if (!ztnetInvitationCode.trim()) {
						throw new TRPCError({
							code: "BAD_REQUEST",
							message: "No invitation code provided",
						});
					}
					invitation = await ctx.prisma.invitation.findUnique({
						where: { token: token.trim(), secret: ztnetInvitationCode.trim() },
					});

					if (
						!invitation ||
						invitation.used ||
						invitation.timesUsed >= invitation.timesCanUse
					) {
						throw new TRPCError({
							code: "BAD_REQUEST",
							message: invitation
								? "Code has already been used"
								: "Invitation has expired or is invalid",
						});
					}

					// Validate the token using jwt
					try {
						jwt.verify(token.trim(), process.env.NEXTAUTH_SECRET);
					} catch (_e) {
						throw new TRPCError({
							code: "BAD_REQUEST",
							message: "Invitation has expired or is invalid",
						});
					}

					return true;
				})());

			// check if enableRegistration is true
			if (!settings.enableRegistration && !hasValidCode && !decryptedOrgToken) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Registration is disabled! Please contact the administrator.",
				});
			}

			// Email validation
			if (!email) return new Error("Email required!");
			if (!z.string().nonempty().parse(email)) return new Error("Email not supported!");

			// Fecth from database
			// const user = await client.query(`SELECT * FROM users WHERE email = $1 FETCH FIRST ROW ONLY`, [email]);
			const registerUser = await ctx.prisma.user.findFirst({
				where: {
					email,
				},
			});

			// validate
			if (registerUser) {
				// eslint-disable-next-line no-throw-literal
				// throw new AuthenticationError(`email "${email}" already taken`);
				throw new TRPCError({
					code: "NOT_FOUND",
					message: `email "${email}" already taken`,
					// optional: pass the original error to retain stack trace
					// cause: theError,
				});
			}

			// hash password
			if (password) {
				if (!mediumPassword.test(password))
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Password does not meet the requirements!",
						// optional: pass the original error to retain stack trace
						// cause: theError,
					});
			}

			const hash = bcrypt.hashSync(password, 10);

			// TODO send validation link to user by mail
			// sendMailValidationLink(i);

			// Check the total number of users in the database
			const userCount = await ctx.prisma.user.count();

			// Fetch the default user group if any.
			const defaultUserGroup = await ctx.prisma.userGroup.findFirst({
				where: {
					isDefault: true,
				},
			});

			// create new user
			const createUser = (db: Pick<typeof ctx.prisma, "user">) =>
				db.user.create({
					data: {
						name,
						email,
						expiresAt,
						lastLogin: new Date().toISOString(),
						role: userCount === 0 ? "ADMIN" : "USER",
						hash,

						// Conditionally assign user to a group
						...(invitation?.groupId
							? {
									userGroup: {
										connect: {
											id: parseInt(invitation.groupId, 10),
										},
									},
								}
							: defaultUserGroup
								? {
										userGroup: {
											connect: {
												id: defaultUserGroup.id,
											},
										},
									}
								: {}),
						// add user to organizationRoles if the token is valid
						organizationRoles: decryptedOrgToken
							? {
									create: {
										organizationId: decryptedOrgToken.organizationId,
										role: decryptedOrgToken.invitation.role,
									},
								}
							: undefined,
						// add the user to the organization if the token is valid
						memberOfOrgs: decryptedOrgToken
							? {
									connect: {
										id: decryptedOrgToken.organizationId,
									},
								}
							: undefined,
						options: {
							create: {},
						},
					},
					select: {
						id: true,
						name: true,
						email: true,
						expiresAt: true,
						role: true,
						memberOfOrgs: {
							select: {
								id: true,
								orgName: true,
							},
						},
					},
				});

			type Transaction = Parameters<Parameters<typeof ctx.prisma.$transaction>[0]>[0];

			// Counts one use. The limit is part of the update itself, so requests
			// sent together cannot use the invitation more often than allowed.
			const useInvitation = async (tx: Transaction) => {
				const { id, timesCanUse } = invitation;
				const claimed = await tx.invitation.updateMany({
					where: { id, used: false, timesUsed: { lt: timesCanUse } },
					data: { timesUsed: { increment: 1 } },
				});
				if (claimed.count !== 1) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Code has already been used",
					});
				}
				await tx.invitation.updateMany({
					where: { id, timesUsed: { gte: timesCanUse } },
					data: { used: true },
				});
			};

			const consumeOrganizationInvitation = async (tx: Transaction) => {
				const consumed = await tx.invitation.deleteMany({
					where: { id: decryptedOrgToken.invitation.id },
				});
				if (consumed.count !== 1) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Invalid token data!",
					});
				}
				// any other pending invitation of this user to the organization
				// is void now as well
				await tx.invitation.deleteMany({
					where: {
						email: {
							equals: decryptedOrgToken.invitation.email ?? email,
							mode: "insensitive",
						},
						organizations: {
							some: { organizationId: decryptedOrgToken.organizationId },
						},
					},
				});
			};

			// An invitation is consumed in the same transaction that creates the
			// account. If it was used up or revoked in the meantime nothing is
			// written, and a registration that fails does not use it up.
			const newUser =
				invitation || decryptedOrgToken
					? await ctx.prisma.$transaction(async (tx) => {
							if (invitation) await useInvitation(tx);
							if (decryptedOrgToken) await consumeOrganizationInvitation(tx);
							return createUser(tx);
						})
					: await createUser(ctx.prisma);

			// Mirror the password into the better-auth credential Account row so the
			// user can immediately sign in via `authClient.signIn.email`.
			await upsertCredentialAccount(newUser.id, hash, ctx.prisma);

			// Send admin notification
			const globalOptions = await ctx.prisma.globalOptions.findFirst({
				where: {
					id: 1,
				},
			});

			if (globalOptions?.userRegistrationNotification) {
				// A failed admin-notification email (e.g. misconfigured SMTP or a
				// secret mismatch) must never break the user's registration. Isolate
				// each recipient so one failure doesn't skip the other admins.
				try {
					const adminUsers = await ctx.prisma.user.findMany({
						where: {
							role: "ADMIN",
						},
					});

					for (const adminUser of adminUsers) {
						try {
							await sendMailWithTemplate(MailTemplateKey.Notification, {
								to: adminUser.email,
								userId: adminUser.id,
								templateData: {
									toName: adminUser.name,
									notificationMessage: `A new user with the name ${name} and email ${email} has just registered!`,
								},
							});
						} catch (e) {
							console.error(
								`Failed to send registration notification to admin ${adminUser.email}:`,
								e,
							);
						}
					}
				} catch (e) {
					console.error("Failed to load admins for registration notification:", e);
				}
			}
			// add log if hasValidOrganizationToken is true
			if (decryptedOrgToken) {
				// Log the action
				await ctx.prisma.activityLog.create({
					data: {
						action: `User ${newUser.name} has registered with email ${newUser.email} and has been added to the organization ${decryptedOrgToken.organizationId} with the role ${decryptedOrgToken?.invitation.role}!`,
						performedById: decryptedOrgToken?.invitation?.invitedById,
						organizationId: decryptedOrgToken?.organizationId,
					},
				});
			}
			return {
				user: newUser,
			};
		}),
	me: twoFactorSetupProcedure.query(async ({ ctx }) => {
		// add type that extend the user type with urlFromEnv
		const user = (await ctx.prisma.user.findFirst({
			where: {
				id: ctx.session.user.id,
			},
			omit: USER_SECRET_FIELDS,
			include: {
				options: { omit: LEGACY_CONTROLLER_FIELDS },
				memberOfOrgs: true,
				UserDevice: true,
			},
		})) as Omit<User, UserSecretField> & {
			options?: Omit<UserOptions, keyof typeof LEGACY_CONTROLLER_FIELDS>;
			memberOfOrgs?: {
				id: string;
				ownerId: string;
				orgName: string;
				description: string | null;
				isActive: boolean;
			}[];
			UserDevice?: UserDevice[];
			currentDeviceId?: string;
			twoFactorSetupRequired?: boolean;
		};
		// OAuth users created before UserOptions was added to the Better Auth
		// creation hook may not have an options row. Backfill it on first access.
		if (!user.options) {
			user.options = await ctx.prisma.userOptions.upsert({
				where: { userId: user.id },
				update: {},
				create: { userId: user.id },
				omit: LEGACY_CONTROLLER_FIELDS,
			});
		}

		// Read current device ID from cookie for device identification.
		// Cookie name is preserved across the next-auth → better-auth migration on
		// purpose (see DEVICE_SALT_COOKIE_NAME); this lookup uses the constant so
		// the path through the codebase stays consistent.
		const cookieHeader = ctx.req?.headers?.cookie || "";
		const deviceCookie = cookieHeader
			.split(";")
			.find((c) => c.trim().startsWith(`${DEVICE_SALT_COOKIE_NAME}=`));
		user.currentDeviceId = deviceCookie?.split("=")?.[1]?.trim() || undefined;

		user.twoFactorSetupRequired = ctx.session.twoFactorSetupRequired;

		return user;
	}),
	update: passwordChangeProcedure
		.input(
			z.object({
				email: emailSchema().optional(),
				password: z.string().optional(),
				newPassword: passwordSchema("New Password does not meet the requirements!")
					// passwordSchema is already optional; guard the trim so an omitted
					// field (e.g. updating only the name) doesn't call .trim() on undefined.
					.transform((val) => val?.trim())
					.optional(),
				repeatNewPassword: passwordSchema(
					"Repeat NewPassword does not meet the requirements!",
				)
					.transform((val) => val?.trim())
					.optional(),
				name: z.string().nonempty().max(40).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// Until a required password change is done, nothing else can be updated.
			if (ctx.session.user.requestChangePassword && !input.newPassword) {
				throw new TRPCError({
					code: "FORBIDDEN",
					message: getErrorMessage(ErrorCode.PasswordChangeRequired),
				});
			}

			const user = await ctx.prisma.user.findFirst({
				where: {
					id: ctx.session.user.id,
				},
				include: {
					accounts: true,
				},
			});

			// validate
			if (!user) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "User not found!",
				});
			}

			// User authenticates exclusively via OAuth when they have no local
			// password hash. We check `user.hash` directly — the previous form
			// (`user.accounts && !user.hash`) was always-truthy on the LHS because
			// `accounts` is an array, so the OAuth path was never gated on whether
			// the user actually had any OAuth account rows.
			const isOAuthUser = !user.hash;
			const changesEmail =
				!!input.email && normalizeEmail(input.email) !== normalizeEmail(user.email);

			const tooManyAttempts = () =>
				new TRPCError({
					code: "TOO_MANY_REQUESTS",
					message: getErrorMessage(ErrorCode.TooManyRequests),
				});

			const verifyCurrentPassword = async () => {
				const result = await checkAccountPassword(user, input.password, ctx.res);
				if (result === "too-many-attempts") throw tooManyAttempts();
				if (result === "incorrect") {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Old password is incorrect!",
					});
				}
			};

			// The email form sends the current password along with the address.
			const changesPassword =
				input.newPassword || input.repeatNewPassword || (input.password && !input.email);
			if (changesPassword) {
				// For setting new password, all fields are required
				if (
					!input.newPassword ||
					!input.repeatNewPassword ||
					(!input.password && !isOAuthUser)
				) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Please fill all required fields!",
					});
				}

				if (!mediumPassword.test(input.newPassword))
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Password does not meet the requirements!",
						// optional: pass the original error to retain stack trace
						// cause: theError,
					});

				// check if old password is correct
				if (!isOAuthUser) await verifyCurrentPassword();

				// make sure both new passwords are the same
				if (input.newPassword !== input.repeatNewPassword) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Passwords do not match!",
						// optional: pass the original error to retain stack trace
						// cause: theError,
					});
				}

				// Setting a first password uses the same budget as changing one.
				if (isOAuthUser && !(await takePasswordAttempt(user.id, ctx.res))) {
					throw tooManyAttempts();
				}
			} else if (changesEmail && !isOAuthUser) {
				if (!input.password) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Enter your current password to change the email address.",
					});
				}
				await verifyCurrentPassword();
			}

			const newHash = input.newPassword ? bcrypt.hashSync(input.newPassword, 10) : null;

			// update user with new values
			await ctx.prisma.user.update({
				where: {
					id: user.id,
					email: user.email,
				},
				data: {
					email: input.email || user.email,
					// Belongs to the address, so it stays only while the address does.
					emailVerified:
						user.emailVerified &&
						(!input.email || normalizeEmail(input.email) === normalizeEmail(user.email)),
					name: input.name || user.name,
					hash: newHash ?? user.hash,
					// Clear the requestChangePassword flag when user changes password
					requestChangePassword: input.newPassword ? false : user.requestChangePassword,
				},
			});

			// Keep the better-auth credential Account row in sync. better-auth
			// authenticates against `Account.password` (not `User.hash`); without this
			// the user's next sign-in would silently fail with "invalid credentials".
			if (newHash) {
				await upsertCredentialAccount(user.id, newHash);

				// Sign out the other sessions, this one goes on.
				await endUserSessions(ctx, user.id, ctx.session.sessionId);
			}
		}),
	validateResetPasswordToken: publicProcedure
		.input(
			z.object({
				token: z.string({ error: "Token is required!" }),
			}),
		)
		.query(async ({ ctx, input }) => {
			const { token } = input;
			if (!token) return { error: ErrorCode.InvalidToken };
			try {
				// add rate limit
				try {
					await limiter.check(
						ctx.req,
						ctx.res,
						GENERAL_REQUEST_LIMIT,
						RATE_LIMIT_TOKENS.VALIDATE_RESET_TOKEN,
					);
				} catch {
					throw new TRPCError({
						code: "TOO_MANY_REQUESTS",
						message: "Rate limit exceeded",
					});
				}

				// Read only: the token is consumed by changePasswordFromJwt.
				const resolved = await resolvePasswordResetToken(ctx.prisma, token);
				if (!resolved) return { error: ErrorCode.InvalidToken };

				return { email: resolved.user.email };
			} catch (_error) {
				return { error: ErrorCode.InvalidToken };
			}
		}),
	passwordResetLink: publicProcedure
		.input(
			z.object({
				email: emailSchema(undefined, "Email is required!"),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { email } = input;
			try {
				await limiter.check(
					ctx.req,
					ctx.res,
					SHORT_REQUEST_LIMIT,
					RATE_LIMIT_TOKENS.PASSWORD_RESET_LINK,
				);
			} catch {
				throw new TRPCError({
					code: "TOO_MANY_REQUESTS",
					message: "Rate limit exceeded, please try again later",
				});
			}
			if (!email) throwError("Email is required!");

			const user = await ctx.prisma.user.findFirst({
				where: {
					email,
				},
			});

			if (!user) return "Mail sent if email exist!";

			// Database backed and single use, see passwordResetService.
			const resetToken = await createPasswordResetToken(ctx.prisma, user);

			const resetLink = `${process.env.NEXTAUTH_URL}/auth/forgotPassword/reset?token=${resetToken}`;
			// Send email
			try {
				await sendMailWithTemplate(MailTemplateKey.ForgotPassword, {
					to: email,
					userId: user.id,
					templateData: {
						toEmail: email,
						forgotLink: resetLink,
						// Add any other fields that might be used in the template
					},
				});
			} catch (error) {
				console.error("Failed to send password reset email:", error);
				throw new TRPCError({
					code: "INTERNAL_SERVER_ERROR",
					message: "Failed to send reset email. Please try again later.",
				});
			}

			return { message: "If the email exists, a reset link has been sent." };
		}),

	// The name is kept for the frontend; the token is no longer a JWT.
	changePasswordFromJwt: publicProcedure
		.input(
			z.object({
				token: z.string({ error: "Token is required!" }),
				password: passwordSchema("password does not meet the requirements!"),
				newPassword: passwordSchema("password does not meet the requirements!"),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { token, password, newPassword } = input;
			try {
				await limiter.check(
					ctx.req,
					ctx.res,
					SHORT_REQUEST_LIMIT,
					RATE_LIMIT_TOKENS.CHANGE_PASSWORD,
				);
			} catch {
				throw new TRPCError({
					code: "TOO_MANY_REQUESTS",
					message: "Rate limit exceeded, please try again later",
				});
			}

			if (!token) throwError("token is required!");

			if (password !== newPassword) throwError("Passwords does not match!");

			try {
				const user = await consumePasswordResetToken(ctx.prisma, token);
				if (!user) {
					throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid reset token" });
				}

				const newHash = bcrypt.hashSync(password, 10);

				const updated = await ctx.prisma.user.update({
					where: {
						id: user.id,
					},
					data: {
						hash: newHash,
						// Forced-reset implies the user just remembered/picked a fresh password —
						// clear the must-change-on-next-login flag if it was set.
						requestChangePassword: false,
					},
					omit: USER_SECRET_FIELDS,
				});

				// Mirror into the better-auth credential Account so /sign-in/email succeeds.
				await upsertCredentialAccount(user.id, newHash);

				// Sign out everywhere, the user logs in again with the new password.
				await endUserSessions(ctx, user.id);

				// Any other link still sitting in the user's inbox must stop working too.
				await revokePasswordResetTokens(ctx.prisma, user.id);

				return updated;
			} catch (error) {
				console.error(error);
				throwError("token is not valid, please try again!");
			}
		}),
	sendVerificationEmail: protectedProcedure.mutation(async ({ ctx }) => {
		// add cooldown to prevent spam
		try {
			await limiter.check(
				ctx.req,
				ctx.res,
				SHORT_REQUEST_LIMIT,
				RATE_LIMIT_TOKENS.SEND_EMAIL_VERIFICATION,
			);
		} catch {
			throw new TRPCError({
				code: "TOO_MANY_REQUESTS",
				message: "Rate limit exceeded",
			});
		}
		const user = await ctx.prisma.user.findFirst({
			where: {
				id: ctx.session.user.id,
			},
		});

		if (!user) return { message: "Internal Error" };
		if (user.emailVerified) return { message: "Email is already verified!" };

		const secret = generateInstanceSecret(VERIFY_EMAIL_SECRET);
		const validationToken = jwt.sign(
			{
				id: user.id,
				email: user.email,
			},
			secret,
			{
				expiresIn: "15m",
			},
		);

		const verifyLink = `${process.env.NEXTAUTH_URL}/auth/verifyEmail?token=${validationToken}`;
		// Send email
		try {
			await sendMailWithTemplate(MailTemplateKey.VerifyEmail, {
				to: user.email,
				userId: user.id,
				templateData: {
					toName: user.name,
					verifyLink: verifyLink,
				},
			});
		} catch (error) {
			console.error("Failed to send verification email:", error);
			throw new TRPCError({
				code: "INTERNAL_SERVER_ERROR",
				message: error.message,
			});
		}

		return { message: "Verification link has been sent." };
	}),
	validateEmailVerificationToken: publicProcedure
		.input(
			z.object({
				token: z.string({ error: "Token is required!" }),
			}),
		)
		.query(async ({ ctx, input }) => {
			// add rate limit
			try {
				await limiter.check(
					ctx.req,
					ctx.res,
					SHORT_REQUEST_LIMIT,
					RATE_LIMIT_TOKENS.EMAIL_VERIFICATION_LINK,
				);
			} catch {
				throw new TRPCError({
					code: "TOO_MANY_REQUESTS",
					message: "Rate limit exceeded",
				});
			}

			const { token } = input;
			if (!token) return { error: ErrorCode.InvalidToken };
			try {
				const secret = generateInstanceSecret(VERIFY_EMAIL_SECRET);
				const decoded = jwt.verify(token, secret) as { id: string; email: string };

				const user = await ctx.prisma.user.findFirst({
					where: {
						id: decoded.id,
					},
				});

				// The email in the token is a binding check; see validateResetToken.
				if (
					!user ||
					user.emailVerified ||
					normalizeEmail(user.email) !== normalizeEmail(decoded.email)
				)
					return { error: ErrorCode.InvalidToken };

				// set emailVerified to true
				await ctx.prisma.user.update({
					where: {
						id: user.id,
						email: user.email,
					},
					data: {
						emailVerified: true,
					},
				});
				return { message: "Email verified successfully!" };
			} catch (_error) {
				return { error: ErrorCode.InvalidToken };
			}
		}),
	/**
	 * Update the specified NetworkMemberNotation instance.
	 *
	 * This protectedProcedure takes an input of object type with properties: notationId, nodeid,
	 * useAsTableBackground, and showMarkerInTable. It updates the fields showMarkerInTable and
	 * useAsTableBackground in the NetworkMemberNotation model for the specified notationId and nodeid.
	 *
	 * @input An object with properties:
	 * - notationId: a number representing the unique ID of the notation
	 * - nodeid: a number representing the ID of the node to which the notation is linked
	 * - useAsTableBackground: an optional boolean that determines whether the notation is used as a background in the table
	 * - showMarkerInTable: an optional boolean that determines whether to show a marker in the table for the notation
	 * @returns A Promise that resolves with the updated NetworkMemberNotation instance.
	 */
	updateUserOptions: protectedProcedure
		.input(
			z.object({
				useNotationColorAsBg: z.boolean().optional(),
				showNotationMarkerInTableRow: z.boolean().optional(),
				deAuthorizeWarning: z.boolean().optional(),
				addMemberIdAsName: z.boolean().optional(),
				renameNodeGlobally: z.boolean().optional(),
				newDeviceNotification: z.boolean().optional(),
				deviceIpChangeNotification: z.boolean().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			return await ctx.prisma.user.update({
				where: { id: ctx.session.user.id },
				data: {
					options: {
						upsert: {
							create: input,
							update: input,
						},
					},
				},
				omit: USER_SECRET_FIELDS,
			});
		}),
	setZtApi: protectedProcedure
		.input(
			z.object({
				ztCentralApiKey: z.string().optional(),
				ztCentralApiUrl: z.string().max(2048).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// The server calls this URL and returns the response to the user, so
			// it has to be a public https endpoint. An empty value resets it to
			// the default. The same check runs again on every request.
			let ztCentralApiUrl: string | null | undefined;
			if (input.ztCentralApiUrl !== undefined) {
				try {
					ztCentralApiUrl = normalizeCentralApiUrl(input.ztCentralApiUrl);
					if (ztCentralApiUrl) await resolveCentralApiTarget(ztCentralApiUrl);
				} catch (error) {
					throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
				}
			}

			// we use upsert in case the user has no options yet
			const updated = await ctx.prisma.user.update({
				where: {
					id: ctx.session.user.id,
				},
				data: {
					options: {
						upsert: {
							create: {
								ztCentralApiKey: input.ztCentralApiKey,
								ztCentralApiUrl,
							},
							update: {
								ztCentralApiKey: input.ztCentralApiKey,
								ztCentralApiUrl,
							},
						},
					},
				},
				omit: USER_SECRET_FIELDS,
				include: {
					options: { omit: LEGACY_CONTROLLER_FIELDS },
				},
			});

			// Central credentials are cached per user for a minute. Without this the
			// check below, and the user's next requests, would still use the old ones.
			ztController.clearCentralCredentialsCache(ctx.session.user.id);

			if (updated.options?.ztCentralApiKey) {
				try {
					await ztController.ping_api({ ctx });
					return { status: "success" };
				} catch (error) {
					throw new TRPCError({
						// eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment
						message: error.message,
						code: "FORBIDDEN",
					});
				}
			}

			return updated;
		}),
	getApiToken: protectedProcedure.query(async ({ ctx }) => {
		const tokens = await ctx.prisma.aPIToken.findMany({
			where: {
				userId: ctx.session.user.id,
			},
			orderBy: {
				createdAt: "asc",
			},
		});

		// if expiresAt is < now, set isActive to false. use for of loop to avoid async issues
		for (const token of tokens) {
			if (token.expiresAt) {
				await ctx.prisma.aPIToken.update({
					where: {
						id: token.id,
					},
					data: {
						isActive: token.expiresAt > new Date(),
					},
				});
			}
		}
		return tokens;
	}),
	addApiToken: protectedProcedure
		.input(
			z.object({
				name: z.string().min(3).max(50),
				daysToExpire: z.string(),
				apiAuthorizationType: z.array(z.enum(["PERSONAL", "ORGANIZATION"])),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			try {
				// generate daysToExpire date. If "never" is selected or an empty string, the token will never expire.
				const daysToExpire = parseInt(input.daysToExpire);
				let expiresAt: Date | null = new Date();
				if (!Number.isNaN(daysToExpire) && daysToExpire > 0) {
					expiresAt.setDate(expiresAt.getDate() + daysToExpire);
				} else {
					expiresAt = null; // Token never expires
				}

				// token factory
				const tokenContent = JSON.stringify({
					userId: ctx.session.user.id,
					apiAuthorizationType: input.apiAuthorizationType,
				});

				// hash token
				const tokenHash = encrypt(tokenContent, generateInstanceSecret(API_TOKEN_SECRET));

				// store token in database with tokenHash
				const token = await ctx.prisma.aPIToken.create({
					data: {
						token: tokenHash,
						name: input.name,
						apiAuthorizationType: input.apiAuthorizationType,
						userId: ctx.session.user.id,
						expiresAt,
					},
				});

				// Add the database token ID to the token hash for reference
				const tokenId = token.id.toString(); // Just in case the token id is not a string ( old db structure )
				const tokenWithIdContent = JSON.stringify({
					...JSON.parse(tokenContent),
					tokenId,
				});

				// hash token with token id
				const tokenWithIdHash = encrypt(
					tokenWithIdContent,
					generateInstanceSecret(API_TOKEN_SECRET),
				);

				// Update the token in the database with the new hash that includes the tokenId
				const updatedToken = await ctx.prisma.aPIToken.update({
					where: { id: token.id },
					data: { token: tokenWithIdHash },
				});

				return updatedToken;
			} catch (error) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: error.message,
				});
			}
		}),

	deleteApiToken: protectedProcedure
		.input(
			z.object({
				id: z.union([z.string(), z.number()]),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			return await ctx.prisma.aPIToken.delete({
				where: {
					id: input.id.toString(),
					userId: ctx.session.user.id,
				},
			});
		}),
	deleteUserDevice: protectedProcedure
		.input(
			z.object({
				deviceId: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// Verify the device belongs to the current user before deleting
			const device = await ctx.prisma.userDevice.findUnique({
				where: {
					deviceId: input.deviceId,
				},
				select: { userId: true },
			});

			if (!device || device.userId !== ctx.session.user.id) {
				throw new Error("Device not found or you do not have permission to delete it.");
			}

			await ctx.prisma.userDevice.delete({
				where: {
					deviceId: input.deviceId,
				},
			});

			return input.deviceId;
		}),
});
