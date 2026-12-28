import { useTranslations } from "next-intl";
import React, { useState } from "react";
import {
	useTrpcApiErrorHandler,
	useTrpcApiSuccessHandler,
} from "~/hooks/useTrpcApiHandler";
import { api } from "~/utils/api";
import { useModalStore } from "~/utils/store";

const DeleteOrganizationModal = ({ org }) => {
	const b = useTranslations("commonButtons");
	const m = useTranslations("commonToast");
	const t = useTranslations("admin.organization.addOrganization.deleteOrganizationModal");

	const handleApiError = useTrpcApiErrorHandler();
	const handleApiSuccess = useTrpcApiSuccessHandler();

	const [input, setInput] = useState({ orgNameDelete: "" });

	const closeModal = useModalStore((state) => state.closeModal);

	const utils = api.useUtils();

	const { mutate: deleteOrg } = api.org.deleteOrg.useMutation({
		onError: handleApiError,
		onSuccess: handleApiSuccess({
			actions: [() => void utils.admin.invalidate(), closeModal],
			toastMessage: m("organizationDeleted"),
		}),
	});

	const inputHandler = (e: React.ChangeEvent<HTMLInputElement>) => {
		setInput({
			...input,
			[e.target.name]: e.target.value,
		});
	};

	return (
		<div>
			<p className="mb-4">{t("description")}</p>
			<p className="mb-4 text-sm text-red-600">{t("description2")}</p>
			<p className="text-sm">{t("confirmation")}</p>
			<input
				type="text"
				name="orgNameDelete"
				onChange={inputHandler}
				placeholder={t("inputFields.organizationName.placeholder")}
				className="input input-bordered border-warning input-sm w-full max-w-xs my-2"
			/>
			<div>
				<button
					onClick={() =>
						deleteOrg({
							organizationId: org.id,
						})
					}
					disabled={input.orgNameDelete !== org.orgName}
					className="btn btn-sm btn-error"
				>
					{b("deleteOrganization")}
				</button>
			</div>
		</div>
	);
};

export default DeleteOrganizationModal;
