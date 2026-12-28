import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { genericOAuth } from "better-auth/plugins";
import { createAuthMiddleware, APIError } from "better-auth/api";
import { compare, hash } from "bcryptjs";
import { authenticator } from "otplib";
import { prisma } from "~/server/db";
import { runExclusive } from "~/utils/runExclusive";
import {
	decrypt,
	generateInstanceSecret,
	TOTP_MFA_TOKEN_SECRET,
} from "~/utils/encryption";
import { parseUA, DEVICE_SALT_COOKIE_NAME } from "~/utils/devices";
import { isAccountUsable } from "~/utils/accountStatus";
import { normalizeEmail } from "~/utils/email";
import { CLIENT_ADDRESS_HEADER } from "~/utils/clientAddress";
import { sendMailWithTemplate } from "~/utils/mail";
import { MailTemplateKey } from "~/utils/enums";
import { parse } from "cookie";
import { randomBytes } from "crypto";

const MAX_FAILED_ATTEMPTS = 5;
const COOLDOWN_PERIOD = 1 * 60 * 1000; // 1 minute

// We expose the generic OAuth provider as id "oauth" — the same id ztnet has
// always shipped, and the one referenced in `signIn.social({ provider: "oauth" })`.
// Since better-auth 1.7 the genericOAuth plugin registers its providers as
// first-class social providers and mounts no routes of its own: the flow runs
// through core's `/sign-in/social` and `/callback/:id`, so the callback lives at
// the documented `${NEXTAUTH_URL}/api/auth/callback/oauth` path and existing IdP
// registrations keep working. PKCE / mapProfileToUser / discoveryUrl all apply.
export const OAUTH_PROVIDER_ID = "oauth";

/**
 * Canonical OAuth callback URL.
 *
 * IMPORTANT — must match the URL documented at
 * https://ztnet.network/authentication/oauth and registered with the IdP.
 *
 * Pinned explicitly so the redirect URI never depends on how better-auth derives
 * it (older releases defaulted the generic plugin to `/oauth2/callback/oauth`).
 * `c.redirectURI` is what core's `createAuthorizationURL` and
 * `validateAuthorizationCode` pick first, so it is used for both the authorize-URL
 * `redirect_uri` parameter and the token-exchange request body.
 */
export function oauthCallbackURL(): string | undefined {
	const base = process.env.NEXTAUTH_URL;
	if (!base) return undefined;
	return `${base.replace(/\/$/, "")}/api/auth/callback/${OAUTH_PROVIDER_ID}`;
}

export function isOAuthExclusiveLogin(): boolean {
	return process.env.OAUTH_EXCLUSIVE_LOGIN?.toLowerCase() === "true";
}

export function isOAuthAllowNewUsers(): boolean {
	// Default true (matches pre-migration behavior in publicRouter/settingsRouter).
	return process.env.OAUTH_ALLOW_NEW_USERS?.toLowerCase() !== "false";
}

/**
 * Maps an OAuth provider's profile object into ztnet's user shape. The fallback
 * chain matters because the documented providers expose different field names:
 * - GitHub uses `login` for username, `email` may be null on private profiles
 * - Discord/Authentik use `username`
 * - Keycloak/Azure AD use `name`
 * - Profile pictures live under `picture` (OIDC), `avatar_url` (GitHub), or
 *   `image_url` (some providers).
 *
 * Exported for unit testing.
 */
export function mapOAuthProfileToUser(profile: Record<string, unknown>): {
	name: string;
	email: string | undefined;
	image: string | undefined;
} {
	// Normalized so an IdP returning a mixed-case address can't create a row that
	// credential sign-in (which lowercases before lookup) would never find. A
	// whitespace-only value becomes "", treated as no email at all.
	const normalized =
		typeof profile.email === "string" ? normalizeEmail(profile.email) : undefined;
	const email = normalized || undefined;
	const pickStr = (key: string): string | undefined =>
		typeof profile[key] === "string" ? (profile[key] as string) : undefined;
	return {
		name:
			pickStr("name") ||
			pickStr("login") ||
			pickStr("username") ||
			email?.split("@")[0] ||
			"OAuth User",
		email,
		image: pickStr("picture") || pickStr("avatar_url") || pickStr("image_url"),
	};
}

/**
 * Splits OAUTH_SCOPE into the array that better-auth's genericOAuth expects.
 * Defaults to the OIDC trio. Trims whitespace and drops empty tokens so that
 * `OAUTH_SCOPE="  openid  profile email "` doesn't yield empty strings.
 *
 * Exported for unit testing.
 */
export function parseOAuthScopes(): string[] {
	const raw = process.env.OAUTH_SCOPE || "openid profile email";
	return raw.split(/\s+/).filter(Boolean);
}

/**
 * Follows the provider's own answer about the address when a new login is linked.
 * Providers that send no such claim, and logins already linked, are not affected.
 */
export function validateOAuthLink({
	source,
}: {
	source: { action: string; oauth?: { profile?: Record<string, unknown> } };
}): { error: string } | undefined {
	if (source.action !== "link-account") return;
	// `verified` is Discord's name for the claim.
	const profile = source.oauth?.profile;
	const refused = [profile?.email_verified, profile?.verified].some(
		(claim) => claim === false || claim === "false",
	);
	if (refused) return { error: "account_not_linked" };
}

function buildGenericOAuthPlugin() {
	if (!process.env.OAUTH_ID || !process.env.OAUTH_SECRET) {
		return [];
	}

	return [
		genericOAuth({
			config: [
				{
					providerId: OAUTH_PROVIDER_ID,
					clientId: process.env.OAUTH_ID,
					clientSecret: process.env.OAUTH_SECRET,
					discoveryUrl: process.env.OAUTH_WELLKNOWN || undefined,
					authorizationUrl: process.env.OAUTH_AUTHORIZATION_URL || undefined,
					tokenUrl: process.env.OAUTH_ACCESS_TOKEN_URL || undefined,
					userInfoUrl: process.env.OAUTH_USER_INFO || undefined,
					scopes: parseOAuthScopes(),
					// PKCE was enforced under next-auth (`checks: ["state","pkce"]`).
					// Kept explicit so the contract does not depend on better-auth's
					// default (off before 1.7, on since).
					pkce: true,
					// Pin the redirect URI to the URL ztnet has always documented at
					// https://ztnet.network/authentication/oauth. See `oauthCallbackURL`.
					redirectURI: oauthCallbackURL(),
					mapProfileToUser: (profile) =>
						mapOAuthProfileToUser(profile as Record<string, unknown>),
				},
			],
		}),
	];
}

/**
 * Better Auth mounts its whole built in route set under /api/auth, including
 * routes ztnet never calls: sign-up, verify-email, update-user, change-email,
 * delete-user and more. Some of them skip ztnet's own registration and account
 * rules, and some trust a token signed only with NEXTAUTH_SECRET, so an install
 * running a known secret could be signed into as any user. Only the routes the
 * ztnet UI and OAuth flow use are reachable over HTTP. Server side `auth.api`
 * calls carry no request and are not affected.
 *
 * Exported for unit testing.
 */
export const ALLOWED_AUTH_HTTP_PATHS: ReadonlySet<string> = new Set([
	"/sign-in/email",
	"/sign-in/social",
	"/callback/:id",
	"/get-session",
	"/sign-out",
	// Error page and health check Better Auth may redirect to or expose.
	// Note: better-auth 1.7 dropped the generic plugin's own `/sign-in/oauth2` and
	// `/oauth2/callback/:providerId` routes; only `/callback/oauth` exists now.
	"/error",
	"/ok",
]);

/**
 * The credential sign-in pre-flight: cooldown + failed-attempt tracking +
 * credential-Account backfill + TOTP. Extracted as a plain async function so
 * it can be unit-tested directly; the production wiring is the `beforeHook`
 * createAuthMiddleware below.
 *
 * Exported for unit testing.
 */
// biome-ignore lint/suspicious/noExplicitAny: better-auth's MiddlewareContext is internal
export async function runBeforeAuthHook(ctx: any): Promise<void> {
	// Refuse every Better Auth HTTP route ztnet does not use. See ALLOWED_AUTH_HTTP_PATHS.
	if (ctx.request && !ALLOWED_AUTH_HTTP_PATHS.has(ctx.path)) {
		throw new APIError("NOT_FOUND");
	}

	// Defense-in-depth: if OAUTH_EXCLUSIVE_LOGIN is on, refuse credential endpoints
	// even if the UI fails to hide them.
	if (
		isOAuthExclusiveLogin() &&
		(ctx.path === "/sign-in/email" || ctx.path === "/sign-up/email")
	) {
		throw new APIError("FORBIDDEN", {
			message: "Email/password authentication is disabled. Please use OAuth.",
		});
	}

	if (ctx.path !== "/sign-in/email") return;

	// Unvalidated body: better-auth runs its own zod check inside the endpoint,
	// which is after this hook, so a non-string must not become a 500 here.
	const rawEmail = (ctx.body as Record<string, unknown>)?.email;
	if (typeof rawEmail !== "string") return;

	// Lowercased to match better-auth's own lookup further down the chain
	// (`internalAdapter.findUserByEmail` lowercases). Querying the raw input would
	// resolve a different user than the one better-auth authenticates.
	const email = normalizeEmail(rawEmail);
	if (!email) return;

	// One at a time per account, so attempts sent together cannot all read the
	// failure counter before any of them has been counted.
	await runExclusive(`sign-in:${email}`, () => checkCredentialSignIn(ctx, email));
}

// biome-ignore lint/suspicious/noExplicitAny: better-auth's MiddlewareContext is internal
async function checkCredentialSignIn(ctx: any, email: string): Promise<void> {
	const user = await prisma.user.findFirst({
		where: { email },
	});

	if (!user) return; // let better-auth handle "user not found"

	// 1. Cooldown check (custom, not provided by better-auth)
	if (user.lastFailedLoginAttempt && user.failedLoginAttempts >= MAX_FAILED_ATTEMPTS) {
		const timeSinceLastFailed = Date.now() - user.lastFailedLoginAttempt.getTime();
		if (timeSinceLastFailed < COOLDOWN_PERIOD) {
			throw new APIError("TOO_MANY_REQUESTS", {
				message: "Too many failed attempts. Please try again later.",
			});
		}
	}

	// 2. Track failed-password attempts (better-auth checks the password but doesn't
	// persist failure counters). We compare against User.hash here purely to detect
	// the failure so we can increment the counter; better-auth re-verifies against
	// Account.password and is the authoritative check.
	const password = (ctx.body as Record<string, unknown>)?.password as string;
	if (password && user.hash) {
		const isValid = await compare(password, user.hash);
		if (!isValid) {
			await prisma.user.update({
				where: { id: user.id },
				data: {
					failedLoginAttempts: { increment: 1 },
					lastFailedLoginAttempt: new Date(),
				},
			});
			// Don't throw — let better-auth produce its standard "invalid credentials"
			// error so the response shape is identical to a missing-account error.
			return;
		}
	}

	// 3. Ensure credential Account record exists (one-time backfill for users
	// migrated from next-auth before the Prisma migration ran). The migration
	// SQL also does this; this is a safety net for race conditions.
	const existingAccount = await prisma.account.findFirst({
		where: { userId: user.id, providerId: "credential" },
	});
	if (!existingAccount && user.hash) {
		await prisma.account.create({
			data: {
				userId: user.id,
				accountId: user.id,
				providerId: "credential",
				password: user.hash,
			},
		});
	}

	// 4. TOTP 2FA check
	if (user.twoFactorEnabled) {
		const totpCode = ctx.headers?.get("x-totp-code");

		if (!totpCode) {
			throw new APIError("FORBIDDEN", { message: "second-factor-required" });
		}

		if (!user.twoFactorSecret) {
			console.error(
				`Two factor is enabled for user ${user.email} but they have no secret`,
			);
			throw new APIError("INTERNAL_SERVER_ERROR", {
				message: "Internal server error",
			});
		}

		if (!process.env.NEXTAUTH_SECRET) {
			console.error("Missing encryption key; cannot proceed with two factor login.");
			throw new APIError("INTERNAL_SERVER_ERROR", {
				message: "Internal server error",
			});
		}

		const secret = decrypt<string>(
			user.twoFactorSecret,
			generateInstanceSecret(TOTP_MFA_TOKEN_SECRET),
		);

		if (secret.length !== 32) {
			console.error(
				`Two factor secret decryption failed. Expected key with length 32 but got ${secret.length}`,
			);
			throw new APIError("INTERNAL_SERVER_ERROR", {
				message: "Internal server error",
			});
		}

		const isValidToken = authenticator.check(totpCode, secret);
		if (!isValidToken) {
			await prisma.user.update({
				where: { id: user.id },
				data: {
					failedLoginAttempts: { increment: 1 },
					lastFailedLoginAttempt: new Date(),
				},
			});
			throw new APIError("UNAUTHORIZED", { message: "incorrect-two-factor-code" });
		}
	}
}

const beforeHook = createAuthMiddleware(async (ctx) => {
	await runBeforeAuthHook(ctx);
});

function getIpFromHeaders(headers: Headers | null | undefined): string {
	if (!headers) return "Unknown";
	const forwardedFor = headers.get("x-forwarded-for");
	const ip = forwardedFor ? forwardedFor.split(",")[0].trim() : "Unknown";
	return ip.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/)?.[1] || ip;
}

// Runs for every newly-created session (email sign-in AND OAuth callback). This is
// where we enforce the active/expiry rules and persist device + login bookkeeping.
// Exported for unit testing — the production wiring is via `databaseHooks.session.create.before`.
export async function onSessionCreated(
	userId: string,
	// biome-ignore lint/suspicious/noExplicitAny: better-auth's GenericEndpointContext
	ctx: any | null,
): Promise<void> {
	const user = await prisma.user.findUnique({
		where: { id: userId },
		include: { userGroup: true },
	});
	if (!user) {
		throw new APIError("UNAUTHORIZED", { message: "user-not-found" });
	}

	// Active/expiry enforcement (covers credential AND OAuth sign-ins).
	if (!isAccountUsable(user)) {
		throw new APIError("FORBIDDEN", {
			code: "account-expired",
			message: "account-expired",
		});
	}

	// Reset failed login attempts + update lastLogin
	await prisma.user.update({
		where: { id: userId },
		data: {
			failedLoginAttempts: 0,
			lastFailedLoginAttempt: null,
			lastLogin: new Date(),
			firstTime: false,
		},
	});

	// Device tracking
	const headers: Headers | null = ctx?.headers ?? null;
	const userAgent = headers?.get("x-user-agent") || headers?.get("user-agent") || "";
	if (!userAgent) return;

	const cookieHeader = headers?.get("cookie") || "";
	const cookies = parse(cookieHeader);
	let deviceId = cookies[DEVICE_SALT_COOKIE_NAME];
	let isNewCookie = false;

	if (!deviceId) {
		deviceId = randomBytes(16).toString("hex");
		isNewCookie = true;
	}

	const ipAddress = getIpFromHeaders(headers);
	const deviceInfo = {
		...parseUA(userAgent),
		userAgent,
		deviceId,
		ipAddress,
		userId,
		lastActive: new Date(),
	};

	const existingDevice = await prisma.userDevice.findUnique({
		where: { deviceId },
		select: { ipAddress: true },
	});

	await prisma.userDevice.upsert({
		where: { deviceId },
		update: {
			lastActive: new Date(),
			ipAddress,
			isActive: true,
		},
		create: deviceInfo,
	});

	// Persist the device cookie via better-auth's cookie helper. Setting it AFTER
	// the upsert ensures a row exists before the cookie is observed by /api/auth/me.
	if (isNewCookie && typeof ctx?.setCookie === "function") {
		ctx.setCookie(DEVICE_SALT_COOKIE_NAME, deviceId, {
			httpOnly: true,
			sameSite: "lax",
			path: "/",
			maxAge: 60 * 60 * 24 * 365, // 1 year
		});
	}

	// New-device / IP-change email notification (only after the user's first login;
	// `firstTime=true` is reset above before this query, so re-read).
	const refreshed = await prisma.user.findUnique({
		where: { id: userId },
		select: { email: true, id: true },
	});

	try {
		if (refreshed && !user.firstTime) {
			const templateKey = !existingDevice
				? MailTemplateKey.NewDeviceNotification
				: existingDevice.ipAddress !== ipAddress
					? MailTemplateKey.DeviceIpChangeNotification
					: null;

			if (templateKey) {
				await sendMailWithTemplate(templateKey, {
					to: refreshed.email,
					userId: refreshed.id,
					templateData: {
						toEmail: refreshed.email,
						accessTime: new Date().toISOString(),
						ipAddress,
						browserInfo: userAgent,
						accountPageUrl: `${process.env.NEXTAUTH_URL}/user-settings/?tab=account`,
					},
				});
			}
		}
	} catch (_e) {
		console.error(
			"Failed to send email notification for new device, check your mail settings.",
		);
	}
}

// The `code` on the FORBIDDEN errors below matters for OAuth: better-auth's
// callback route only redirects to the login page (with `?error=<code>`) when
// the thrown APIError carries a code; without it the browser gets a raw JSON 403.
// The codes are the ErrorCode values the login page already renders.
// User-creation hook. Enforces OAUTH_ALLOW_NEW_USERS / global registration toggle
// when the create is triggered by the OAuth callback flow, and stamps the standard
// ztnet defaults onto the new row (role, group, firstTime, etc.).
// Exported for unit testing.
export async function onUserCreateBefore(
	user: Record<string, unknown>,
	// biome-ignore lint/suspicious/noExplicitAny: better-auth's GenericEndpointContext
	ctx: any | null,
): Promise<{ data: Record<string, unknown> }> {
	// Better Auth hands hooks the route template (`/callback/:id`), but accept the
	// concrete URL too. `/sign-in/social` is included because that endpoint can
	// create the user directly when an IdP id_token is posted to it.
	const path: string | undefined = ctx?.path;
	const isOAuthFlow =
		typeof path === "string" &&
		(path.startsWith("/callback/") || path === "/sign-in/social");

	if (isOAuthFlow) {
		// Honour OAUTH_ALLOW_NEW_USERS — block OAuth account creation when off.
		if (!isOAuthAllowNewUsers()) {
			throw new APIError("FORBIDDEN", {
				code: "registration_disabled",
				message: "registration_disabled",
			});
		}

		// Outside of exclusive-OAuth mode, also respect the global registration toggle.
		if (!isOAuthExclusiveLogin()) {
			const settings = await prisma.globalOptions.findFirst({
				where: { id: 1 },
				select: { enableRegistration: true },
			});
			if (!settings?.enableRegistration) {
				throw new APIError("FORBIDDEN", {
					code: "registration_disabled",
					message: "registration_disabled",
				});
			}
		}
	}

	const userCount = await prisma.user.count();
	const defaultUserGroup = await prisma.userGroup.findFirst({
		where: { isDefault: true },
	});

	return {
		data: {
			...user,
			role: userCount === 0 ? "ADMIN" : "USER",
			lastLogin: new Date(),
			firstTime: true,
			isActive: true,
			userGroupId: defaultUserGroup?.id ?? undefined,
		},
	};
}

// Keep Better Auth-created users consistent with users created through
// ztnet's regular registration flow, which creates UserOptions eagerly.
export async function onUserCreateAfter(user: Record<string, unknown>): Promise<void> {
	if (typeof user.id !== "string" || !user.id) {
		throw new Error("Cannot create UserOptions: user ID is missing");
	}

	await prisma.userOptions.upsert({
		where: { userId: user.id },
		update: {},
		create: { userId: user.id },
	});
}

export const auth = betterAuth({
	database: prismaAdapter(prisma, {
		provider: "postgresql",
	}),

	// Backward compat: use existing NEXTAUTH_SECRET and NEXTAUTH_URL env vars
	secret: process.env.NEXTAUTH_SECRET,
	baseURL: process.env.NEXTAUTH_URL,

	advanced: {
		// By default Better Auth takes the address from X-Forwarded-For as sent.
		// The auth route works it out like the other rate limits do instead.
		ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
	},

	session: {
		expiresIn:
			Number.parseInt(process.env.NEXTAUTH_SESSION_MAX_AGE, 10) || 30 * 24 * 60 * 60,
		cookieCache: {
			// Disabled: better-auth's cookie cache returns the cached user object
			// (including `isActive`, `requestChangePassword`, `role`) without hitting
			// the DB until `maxAge` elapses. For ztnet we explicitly need an admin
			// disabling a user (or a cron job expiring an account) to take effect on
			// the user's NEXT request, not minutes later. The DB hit per request is
			// cheap and worth the consistency.
			enabled: false,
		},
	},

	emailAndPassword: {
		enabled: true,
		password: {
			hash: async (password: string) => {
				return hash(password, 10);
			},
			verify: async ({ hash: storedHash, password }) => {
				return compare(password, storedHash);
			},
		},
	},

	user: {
		validateUserInfo: validateOAuthLink,
		// None of these are user editable. Without `input: false` Better Auth accepts
		// them from request bodies on its sign-up and update-user routes, which let
		// any signed in user set their own role. ztnet writes them through Prisma
		// and the databaseHooks below, which are not affected by this flag.
		additionalFields: {
			lastLogin: { type: "date", required: false, input: false },
			lastseen: { type: "date", required: false, input: false },
			online: { type: "boolean", required: false, defaultValue: false, input: false },
			role: { type: "string", defaultValue: "USER", required: false, input: false },
			// `returned: false` keeps these out of every response that carries the
			// user: sign in, get-session and the session handed to pages as props.
			hash: { type: "string", required: false, input: false, returned: false },
			tempPassword: { type: "string", required: false, input: false, returned: false },
			firstTime: { type: "boolean", required: false, defaultValue: true, input: false },
			twoFactorEnabled: {
				type: "boolean",
				required: false,
				defaultValue: false,
				input: false,
			},
			twoFactorSecret: {
				type: "string",
				required: false,
				input: false,
				returned: false,
			},
			failedLoginAttempts: {
				type: "number",
				required: false,
				defaultValue: 0,
				input: false,
			},
			requestChangePassword: {
				type: "boolean",
				required: false,
				defaultValue: false,
				input: false,
			},
			userGroupId: { type: "number", required: false, input: false },
			expiresAt: { type: "date", required: false, input: false },
			isActive: { type: "boolean", required: false, defaultValue: true, input: false },
		},
	},

	account: {
		accountLinking: {
			enabled:
				(process.env.OAUTH_ALLOW_DANGEROUS_EMAIL_LINKING ?? "true").toLowerCase() !==
				"false",
			trustedProviders: [OAUTH_PROVIDER_ID],
		},
	},

	plugins: [...buildGenericOAuthPlugin()],

	hooks: {
		before: beforeHook,
	},

	databaseHooks: {
		user: {
			create: {
				before: onUserCreateBefore,
				after: onUserCreateAfter,
			},
		},
		session: {
			create: {
				before: async (session, ctx) => {
					// Fires for every newly-created session (credential + OAuth).
					// Throws abort the session creation so the user is never logged in
					// when their account is disabled or expired.
					await onSessionCreated(session.userId as string, ctx);
				},
			},
		},
	},
});

export type Auth = typeof auth;
