import { ReactElement } from "react";
import EditableField from "~/components/elements/inputField";
import { LayoutAdminAuthenticated } from "~/components/layouts/layout";
import { api } from "~/utils/api";
import { useTranslations } from "next-intl";
import {
	useTrpcApiErrorHandler,
	useTrpcApiSuccessHandler,
} from "~/hooks/useTrpcApiHandler";
import MenuSectionDividerWrapper from "~/components/shared/menuSectionDividerWrapper";
import MemberStatusLogSettings, {
	InstanceMemberStatusLog,
} from "~/components/adminPage/settings/memberStatusLogSettings";

const Settings = () => {
	const t = useTranslations("admin");
	const handleApiError = useTrpcApiErrorHandler();
	const handleApiSuccess = useTrpcApiSuccessHandler();

	const {
		data: options,
		isPending: loadingOptions,
		refetch: refetchOptions,
	} = api.admin.getAllOptions.useQuery();
	const { refetch: refetcUserhOptions } = api.settings.getAllOptions.useQuery();
	const { refetch: refetchMe } = api.auth.me.useQuery();
	const { mutate: setGlobalOptions } = api.admin.updateGlobalOptions.useMutation({
		onSuccess: handleApiSuccess({
			// refetchMe: the admin may have to set up two factor authentication as well
			actions: [refetchMe, refetchOptions, refetcUserhOptions],
		}),
		onError: handleApiError,
	});

	if (loadingOptions) {
		return (
			<div className="flex flex-col items-center justify-center">
				<h1 className="text-center text-2xl font-semibold">
					<progress className="progress progress-primary w-56"></progress>
				</h1>
			</div>
		);
	}

	return (
		<>
			<main className="flex w-full flex-col justify-center space-y-10 bg-base-100 p-5 sm:p-3 xl:w-6/12">
				<MenuSectionDividerWrapper
					title={t("settings.application.title")}
					className="space-y-5"
				>
					<div className="text-sm text-gray-400">
						<p>{t("settings.application.description")}</p>
					</div>
					<div className="space-y-5">
						<EditableField
							isLoading={false}
							label="Sitename"
							size="sm"
							placeholder={options?.siteName || "ZTNET"}
							fields={[
								{
									name: "siteName",
									description: "Max 30 Char",
									type: "text",
									value: options?.siteName,
								},
							]}
							submitHandler={(params) =>
								new Promise((resolve) => {
									setGlobalOptions(params);
									resolve(true);
								})
							}
						/>
						<div className="flex items-center justify-between">
							<label>
								<p className="font-medium">
									{t("settings.application.enablePersonalNetworks")}
								</p>
								<p className="text-sm text-gray-500">
									{t("settings.application.enablePersonalNetworksDescription")}
								</p>
							</label>
							<input
								type="checkbox"
								checked={options?.enablePersonalNetworks}
								className="checkbox-primary checkbox checkbox-sm"
								onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
									setGlobalOptions({ enablePersonalNetworks: e.target.checked });
								}}
							/>
						</div>
						<div className="flex items-center justify-between">
							<label htmlFor="requireTwoFactor">
								<p className="font-medium">
									{t("settings.application.requireTwoFactor")}
								</p>
								<p className="text-sm text-gray-500">
									{t("settings.application.requireTwoFactorDescription")}
								</p>
							</label>
							<input
								id="requireTwoFactor"
								type="checkbox"
								checked={options?.requireTwoFactor}
								className="checkbox-primary checkbox checkbox-sm"
								onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
									setGlobalOptions({ requireTwoFactor: e.target.checked });
								}}
							/>
						</div>
					</div>
				</MenuSectionDividerWrapper>
				<MenuSectionDividerWrapper
					title={t("settings.publicPages.sectionTitle")}
					className="space-y-5"
				>
					<div className="text-sm text-gray-400">
						<p>{t("settings.publicPages.description")}</p>
					</div>
					<div className="space-y-5">
						<EditableField
							isLoading={false}
							label="Title"
							size="sm"
							placeholder={options?.welcomeMessageTitle || "ZTNET"}
							fields={[
								{
									name: "welcomeMessageTitle",
									description: "Max 50 Char",
									type: "text",
									placeholder: "Write a cool title ....",
									value: options?.welcomeMessageTitle,
								},
							]}
							submitHandler={(params) =>
								new Promise((resolve) => {
									setGlobalOptions(params);
									resolve(true);
								})
							}
						/>
						<EditableField
							isLoading={false}
							label="Content"
							size="sm"
							placeholder={
								options?.welcomeMessageBody ||
								"ZeroTier VPN is your key to boundless connectivity and ultimate privacy.Experience a secure and borderless digital world, free from limitations. Empower yourself with unmatched performance, while safeguarding your data."
							}
							fields={[
								{
									name: "welcomeMessageBody",
									description: "Max 350 Char",
									placeholder: "Write something ....",
									elementType: "textarea",
									value: options?.welcomeMessageBody,
								},
							]}
							submitHandler={(params) =>
								new Promise((resolve) => {
									setGlobalOptions(params);
									resolve(true);
								})
							}
						/>
					</div>
				</MenuSectionDividerWrapper>
				<MemberStatusLogSettings />
			</main>
			{/* wider than the settings column, the log is a table */}
			<div className="w-full bg-base-100 p-5 pt-10 sm:p-3 sm:pt-10 xl:w-10/12">
				<InstanceMemberStatusLog />
			</div>
		</>
	);
};

Settings.getLayout = function getLayout(page: ReactElement) {
	return <LayoutAdminAuthenticated>{page}</LayoutAdminAuthenticated>;
};

export default Settings;
