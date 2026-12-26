import { useTranslations } from "next-intl";
import React from "react";
import DeleteOrganizationModal from "~/components/organization/deleteOrganizationModal";
// import { OrganizationUserTable } from "~/components/organization/userTable";
import { api } from "~/utils/api";
import { useModalStore } from "~/utils/store";

const ListOrganizations = () => {
	const t = useTranslations();
	const b = useTranslations("commonButtons");
	const { data: organizations } = api.admin.getOrganizations.useQuery();
	const callModal = useModalStore((state) => state.callModal);

	return (
		<div className="space-y-10">
			{organizations?.map((org) => (
				<div
					key={org.id}
					className="border border-primary/20 p-4 my-4 rounded bg-base-200 shadow-lg"
				>
					<div className="break-words">
						<p>
							<strong>{t("admin.organization.listOrganization.organizationName")}</strong>{" "}
							{org.orgName}
						</p>
						<p>
							<strong>{t("admin.organization.listOrganization.owner")}</strong>{" "}
							{org.owner
								? `${org.owner.name} (${org.owner.email})`
								: t("admin.organization.listOrganization.ownerDeleted")}
						</p>
						<p>
							<strong>{t("admin.organization.listOrganization.numberOfMembers")}</strong>{" "}
							{org.memberCount}
						</p>
						<p>
							<strong>{t("admin.organization.listOrganization.description")}</strong>{" "}
							{org.description}
						</p>
					</div>
					{org.canDelete ? (
						<div className="flex justify-end">
							<button
								onClick={() =>
									callModal({
										title: (
											<p className="break-words">
												<span>{b("deleteOrganization")} </span>
												<span className="text-primary">{org.orgName}</span>
											</p>
										),
										content: <DeleteOrganizationModal org={org} />,
									})
								}
								className="btn btn-sm btn-error btn-outline"
							>
								{b("deleteOrganization")}
							</button>
						</div>
					) : null}
					{/* {openOrgId === org.id ? (
						<OrganizationUserTable organizationId={org.id} />
					) : null} */}
				</div>
			))}
		</div>
	);
};

export default ListOrganizations;
