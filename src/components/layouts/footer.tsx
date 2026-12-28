import { useTranslations } from "next-intl";
import React from "react";
import { globalSiteVersion } from "~/utils/global";

const Footer = () => {
	const c = useTranslations("common");
	return (
		<footer className="hidden px-4 py-6 lg:block">
			<div className="grid grid-cols-3">
				<div></div>
				<p className="text-center text-sm text-gray-600">
					© Kodea Solutions {new Date().getFullYear()}. {c("allRightsReserved")}
				</p>
				{globalSiteVersion ? (
					<p className="text-right text-sm text-gray-600">{globalSiteVersion}</p>
				) : (
					<div></div>
				)}
			</div>
		</footer>
	);
};

export default Footer;
