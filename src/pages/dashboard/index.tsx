import { useTranslations } from "next-intl";
import Head from "next/head";
import { type ReactElement } from "react";
import { LayoutAuthenticated } from "~/components/layouts/layout";
import type { NextPageWithLayout } from "../_app";
import { getServerSideProps } from "~/server/getServerSideProps";
import useOrganizationWebsocket from "~/hooks/useOrganizationWebsocket";
import { api } from "~/utils/api";

type OrganizationId = {
	id: string;
};
interface IProps {
	orgIds: OrganizationId[];
}

const Dashboard: NextPageWithLayout = ({ orgIds }: IProps) => {
	const t = useTranslations();
	const { data: globalOptions } = api.settings.getAllOptions.useQuery();
	const title = `${globalOptions?.siteName} - ${t("sidebar.dashboard")}`;

	useOrganizationWebsocket(orgIds);

	return (
		<div className="animate-fadeIn py-5">
			<Head>
				<title>{title}</title>
				<meta property="og:title" content={title} key={title} />
				<meta name="robots" content="noindex, nofollow" />
			</Head>
			<main className="my-10">
				<div className="mx-auto max-w-6xl space-y-10 bg-cover bg-center bg-no-repeat">
					{/* <div className="absolute inset-0 z-0">test </div> */}
					<div className="col-start-2 mx-0 flex justify-center text-2xl md:text-5xl">
						{t("dashboard.welcome", { siteName: globalOptions?.siteName ?? "" })}
					</div>
					{/* grid with cards  */}
					<div className="mx-10 grid gap-5 md:grid-cols-[repeat(3,1fr)]">
						<div className="card bg-primary shadow-xl">
							<div className="card-body">
								<h2 className="card-title">{t("commonTable.header.members")}</h2>
								<p>{t("dashboard.members")}</p>
							</div>
						</div>
						<div className="card bg-primary shadow-xl">
							<div className="card-body">
								<h2 className="card-title">{t("dashboard.everywhereTitle")}</h2>
								<p>{t("dashboard.everywhere")}</p>
							</div>
						</div>
						<div className="card bg-primary shadow-xl">
							<div className="card-body">
								<h2 className="card-title">{t("dashboard.possibilitiesTitle")}</h2>
								<p>{t("dashboard.possibilities")}</p>
							</div>
						</div>
					</div>
				</div>
			</main>
		</div>
	);
};

Dashboard.getLayout = function getLayout(page: ReactElement) {
	return <LayoutAuthenticated>{page}</LayoutAuthenticated>;
};

export { getServerSideProps };

export default Dashboard;
