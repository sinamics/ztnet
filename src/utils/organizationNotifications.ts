import { sendMailWithTemplate } from "~/utils/mail";
import { MailTemplateKey } from "~/utils/enums";
import { prisma } from "~/server/db";

interface OrganizationAdminNotificationData {
	organizationId: string;
	eventType:
		| "NODE_ADDED"
		| "NODE_DELETED"
		| "NODE_PERMANENTLY_DELETED"
		| "USER_ADDED"
		| "USER_REMOVED"
		| "PERMISSION_CHANGED"
		| "NETWORK_CREATED"
		| "NETWORK_DELETED";
	eventData: {
		actorEmail?: string;
		actorName?: string;
		targetName?: string;
		targetEmail?: string;
		targetId?: string;
		networkName?: string;
		networkId?: string;
		nodeName?: string;
		nodeId?: string;
		oldRole?: string;
		newRole?: string;
		additionalInfo?: string;
	};
}

type EventData = OrganizationAdminNotificationData["eventData"];

// The actor goes into notificationMessage, the variable every stored notification
// template already renders, so templates customized by an admin need no change.
function formatActor({ actorName, actorEmail }: EventData): string {
	if (actorName && actorEmail && actorName !== actorEmail) {
		return `${actorName} (${actorEmail})`;
	}
	return actorName || actorEmail || "";
}

// The caller passes the network id as the name when the network has no name.
function formatNetwork({ networkName, networkId }: EventData): string {
	return networkName && networkName !== networkId
		? `"${networkName}" (${networkId})`
		: `${networkId}`;
}

export async function sendOrganizationAdminNotification(
	data: OrganizationAdminNotificationData,
) {
	try {
		// No organization → nothing to notify (e.g. a personal network). This is a
		// normal case, so return quietly rather than logging on every event.
		if (!data.organizationId) {
			return;
		}

		// Get organization settings to check if notifications are enabled
		const orgSettings = await prisma.organizationSettings.findFirst({
			where: {
				organizationId: data.organizationId,
			},
		});

		// Check if email notifications are enabled and the specific event type is enabled
		if (!orgSettings?.emailNotificationsEnabled) {
			return;
		}

		let isEventEnabled = false;
		let notificationMessage = "";
		const { eventData } = data;
		const actor = formatActor(eventData);
		const byActor = actor ? ` by ${actor}` : "";
		const network = formatNetwork(eventData);

		switch (data.eventType) {
			case "NODE_ADDED":
				isEventEnabled = orgSettings.nodeAddedNotification ?? false;
				// Without an actor the node joined the network on its own.
				notificationMessage = actor
					? `A new node "${eventData.nodeName}" (${eventData.nodeId}) has been added to network ${network}${byActor} in your organization.`
					: `A new node "${eventData.nodeName}" (${eventData.nodeId}) has joined network ${network} in your organization.`;
				break;
			case "NODE_DELETED":
				isEventEnabled = orgSettings.nodeDeletedNotification ?? false;
				notificationMessage = `Node "${eventData.nodeName}" (${eventData.nodeId}) has been stashed from network ${network}${byActor} in your organization.`;
				break;
			case "NODE_PERMANENTLY_DELETED":
				isEventEnabled = orgSettings.nodePermanentlyDeletedNotification ?? false;
				notificationMessage = `Node "${eventData.nodeName}" (${eventData.nodeId}) has been permanently deleted from network ${network}${byActor} in your organization.`;
				break;
			case "USER_ADDED":
				isEventEnabled = orgSettings.userAddedNotification ?? false;
				notificationMessage = `User "${eventData.targetName}" (${eventData.targetEmail}) has been added to your organization${byActor}.`;
				break;
			case "USER_REMOVED":
				isEventEnabled = orgSettings.userRemovedNotification ?? false;
				notificationMessage = `User "${eventData.targetName}" (${eventData.targetEmail}) has been removed from your organization${byActor}.`;
				break;
			case "PERMISSION_CHANGED":
				isEventEnabled = orgSettings.permissionChangedNotification ?? false;
				notificationMessage = `User "${eventData.targetName}" (${eventData.targetEmail}) role has been changed from "${eventData.oldRole}" to "${eventData.newRole}"${byActor}.`;
				break;
			case "NETWORK_CREATED":
				isEventEnabled = orgSettings.networkCreatedNotification ?? false;
				notificationMessage = `A new network ${network} has been created in your organization${byActor}.`;
				break;
			case "NETWORK_DELETED":
				isEventEnabled = orgSettings.networkDeletedNotification ?? false;
				notificationMessage = `Network ${network} has been deleted from your organization${byActor}.`;
				break;
			default:
				return;
		}

		if (!isEventEnabled) {
			return;
		}

		// Get all admin users for the organization
		const orgAdmins = await prisma.userOrganizationRole.findMany({
			where: {
				organizationId: data.organizationId,
				role: "ADMIN",
			},
			include: {
				user: {
					select: {
						email: true,
						name: true,
					},
				},
			},
		});

		// Get organization details
		const organization = await prisma.organization.findFirst({
			where: {
				id: data.organizationId,
			},
			select: {
				orgName: true,
			},
		});

		// Send email to each admin
		for (const admin of orgAdmins) {
			await sendMailWithTemplate(MailTemplateKey.Notification, {
				to: admin.user.email,
				templateData: {
					toName: admin.user.name || admin.user.email,
					notificationMessage: notificationMessage,
					organizationName: organization?.orgName || "Unknown Organization",
				},
			});
		}

		// console.log(`Organization admin notification sent for ${data.eventType} in organization ${data.organizationId}`);
	} catch (error) {
		console.error("Failed to send organization admin notification:", error);
	}
}
