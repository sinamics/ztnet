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
	const { mutate: setGlobalOptions } = api.admin.updateGlobalOptions.useMutation({
		onSuccess: handleApiSuccess({ actions: [refetchOptions, refetcUserhOptions] }),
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
							label={t("settings.application.siteName")}
							size="sm"
							placeholder={options?.siteName || "ZTNET"}
							fields={[
								{
									name: "siteName",
									description: t("settings.maxCharacters", { count: 30 }),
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
							label={t("settings.publicPages.titleLabel")}
							size="sm"
							placeholder={options?.welcomeMessageTitle || "ZTNET"}
							fields={[
								{
									name: "welcomeMessageTitle",
									description: t("settings.maxCharacters", { count: 50 }),
									type: "text",
									placeholder: t("settings.publicPages.titlePlaceholder"),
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
							label={t("settings.publicPages.contentLabel")}
							size="sm"
							placeholder={
								options?.welcomeMessageBody ||
								"ZeroTier VPN is your key to boundless connectivity and ultimate privacy.Experience a secure and borderless digital world, free from limitations. Empower yourself with unmatched performance, while safeguarding your data."
							}
							fields={[
								{
									name: "welcomeMessageBody",
									description: t("settings.maxCharacters", { count: 350 }),
									placeholder: t("settings.publicPages.contentPlaceholder"),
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
