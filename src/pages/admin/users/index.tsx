import { useTranslations } from "next-intl";
import { type ReactElement } from "react";
import { Accounts } from "~/components/adminPage/users/table/accounts";
import UserInvitation from "~/components/adminPage/users/userInvitation";
import { LayoutAdminAuthenticated } from "~/components/layouts/layout";
import UserGroups from "~/components/adminPage/users/userGroups";
import { api } from "~/utils/api";
import {
	useTrpcApiErrorHandler,
	useTrpcApiSuccessHandler,
} from "~/hooks/useTrpcApiHandler";
import MenuSectionDividerWrapper from "~/components/shared/menuSectionDividerWrapper";

const Users = () => {
	const t = useTranslations("admin");
	const handleApiError = useTrpcApiErrorHandler();
	const handleApiSuccess = useTrpcApiSuccessHandler();

	const {
		data: options,
		refetch: refetchOptions,
		isPending: loadingOptions,
	} = api.admin.getAllOptions.useQuery();

	const { data: adminSettings, isPending: loadingAdminSettings } =
		api.settings.getAdminOptions.useQuery();

	const { refetch: refetchMe } = api.auth.me.useQuery();
	const { mutate: setGlobalOptions } = api.admin.updateGlobalOptions.useMutation({
		onSuccess: handleApiSuccess({
			// refetchMe: the admin may have to set up two factor authentication as well
			actions: [refetchMe, refetchOptions],
		}),
		onError: handleApiError,
	});

	if (loadingOptions || loadingAdminSettings) {
		return (
			<div className="flex flex-col items-center justify-center">
				<h1 className="text-center text-2xl font-semibold">
					<progress className="progress progress-primary w-56"></progress>
				</h1>
			</div>
		);
	}

	return (
		<main className="grid grid-cols-1 lg:grid-cols-2 w-full bg-base-100 p-5 sm:p-3 space-y-10">
			<MenuSectionDividerWrapper
				title={t("users.authentication.header")}
				className="col-span-2 xl:w-6/12"
			>
				<div className="">
					{adminSettings?.oauthExclusiveLogin && (
						<div className="alert alert-info mb-4">
							<svg
								xmlns="http://www.w3.org/2000/svg"
								fill="none"
								viewBox="0 0 24 24"
								className="stroke-current shrink-0 w-6 h-6"
							>
								<path
									strokeLinecap="round"
									strokeLinejoin="round"
									strokeWidth="2"
									d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
								></path>
							</svg>
							<span>
								<strong>{t("users.authentication.oauthExclusiveLoginEnabled")}</strong>{" "}
								{t("users.authentication.oauthExclusiveLoginDescription")}
								{adminSettings?.oauthAllowNewUsers ? (
									<> {t("users.authentication.oauthAllowNewUsers")}</>
								) : (
									<> {t("users.authentication.oauthExistingUsersOnly")}</>
								)}
							</span>
						</div>
					)}
					<div className="flex items-center justify-between">
						<label>
							<p className="font-medium">
								{t("users.authentication.enableUserRegistration")}
							</p>
							<p className="text-sm text-gray-500">
								{t("users.authentication.enableUserRegistrationDescription")}
							</p>
						</label>
						<input
							type="checkbox"
							checked={options?.enableRegistration}
							className="checkbox-primary checkbox checkbox-sm"
							onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
								setGlobalOptions({ enableRegistration: e.target.checked });
							}}
						/>
					</div>
					<UserInvitation />
					<div className="flex items-center justify-between gap-4 pt-5">
						<label htmlFor="requireTwoFactor">
							<p className="font-medium">{t("users.authentication.requireTwoFactor")}</p>
							<p className="text-sm text-gray-500">
								{t("users.authentication.requireTwoFactorDescription")}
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
				title={t("users.groups.sectionTitle")}
				className="col-span-2 xl:w-6/12"
			>
				<div className="space-y-5 ">
					<div className="w-full">
						<UserGroups />
					</div>
				</div>
			</MenuSectionDividerWrapper>

			<MenuSectionDividerWrapper
				title={t("users.users.sectionTitle")}
				className="col-span-2"
			>
				<div className="w-12/12">
					<Accounts />
				</div>
			</MenuSectionDividerWrapper>
		</main>
	);
};
Users.getLayout = function getLayout(page: ReactElement) {
	return <LayoutAdminAuthenticated>{page}</LayoutAdminAuthenticated>;
};

export default Users;
