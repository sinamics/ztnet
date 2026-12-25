import type { GetServerSideProps, GetServerSidePropsContext } from "next";
import { useRouter } from "next/router";
import { useTranslations } from "next-intl";
import type { ReactElement } from "react";
import TOTPSetup from "~/components/auth/totpSetup";
import { LayoutPublic } from "~/components/layouts/layout";
import { signOut } from "~/lib/authClient";
import { getServerAuthSession } from "~/lib/authSession";

const TwoFactorRequired = () => {
	const router = useRouter();
	const t = useTranslations();

	return (
		<div className="card w-full max-w-xl bg-base-100 shadow-xl">
			<div className="card-body space-y-4">
				<div className="text-center">
					<h2 className="card-title mb-2 justify-center text-2xl">
						{t("authPages.twoFactorRequired.title")}
					</h2>
					<p className="text-base-content/70">
						{t("authPages.twoFactorRequired.description")}
					</p>
				</div>

				<TOTPSetup onCompleted={() => void router.push("/network")} />

				<div className="text-center">
					<button
						type="button"
						className="btn btn-ghost btn-sm"
						onClick={() =>
							void signOut({
								fetchOptions: {
									onSuccess: () => {
										window.location.href = "/auth/login";
									},
								},
							})
						}
					>
						{t("sidebar.logout")}
					</button>
				</div>
			</div>
		</div>
	);
};

TwoFactorRequired.getLayout = function getLayout(page: ReactElement) {
	return <LayoutPublic>{page}</LayoutPublic>;
};

// Not wrapped in withAuth: that is what sends users here.
export const getServerSideProps: GetServerSideProps = async (
	context: GetServerSidePropsContext,
) => {
	const session = await getServerAuthSession({ req: context.req, res: context.res });
	if (!session?.user) {
		return { redirect: { destination: "/auth/login", permanent: false } };
	}
	if (!session.twoFactorSetupRequired) {
		return { redirect: { destination: "/network", permanent: false } };
	}

	return {
		props: {
			messages: (await import(`~/locales/${context.locale}/common.json`)).default,
		},
	};
};

export default TwoFactorRequired;
