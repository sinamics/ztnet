import { serialize } from "cookie";
import { GetServerSidePropsContext } from "next";
import UAParser from "ua-parser-js";
import { prisma } from "~/server/db";

export const DEVICE_SALT_COOKIE_NAME = "next-auth.did-token";
export interface ParsedUA {
	deviceType: string;
	browser: string;
	browserVersion: string;
	os: string;
	osVersion: string;
}

export function parseUA(userAgent: string): ParsedUA {
	const ua = new UAParser(userAgent);

	return {
		deviceType: ua.getDevice().type || "desktop",
		browser: ua.getBrowser().name || "Unknown",
		browserVersion: ua.getBrowser().version || "Unknown",
		os: ua.getOS().name || "Unknown",
		osVersion: ua.getOS().version || "Unknown",
	};
}

/**
 * Deletes or invalidates the user device cookie.
 *
 * @param res - The server response object.
 * @param deviceId - The ID of the device to delete the cookie for.
 */
export const deleteDeviceCookie = (res: GetServerSidePropsContext["res"]) => {
	try {
		res.setHeader("Set-Cookie", [
			serialize(DEVICE_SALT_COOKIE_NAME, "", {
				httpOnly: true,
				secure: false,
				sameSite: "lax",
				maxAge: -1,
				expires: new Date(0),
				path: "/",
			}),
		]);
	} catch (error) {
		console.error("Error deleting device cookie:", error);
	}
};
