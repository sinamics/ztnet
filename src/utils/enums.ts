// Extracted mail enums as it caused issues if imported directly from mail.ts
export enum MailTemplateKey {
	InviteUser = "inviteUserTemplate",
	InviteOrganization = "inviteOrganizationTemplate",
	ForgotPassword = "forgotPasswordTemplate",
	VerifyEmail = "verifyEmailTemplate",
	Notification = "notificationTemplate",
	NewDeviceNotification = "newDeviceNotificationTemplate",
	DeviceIpChangeNotification = "deviceIpChangeNotificationTemplate",
}
