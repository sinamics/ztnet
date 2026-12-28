import { useState } from "react";
import { useTranslations } from "next-intl";
import toast from "react-hot-toast";
import { DebouncedInput } from "~/components/elements/debouncedInput";
import EditableField from "~/components/elements/inputField";
import MenuSectionDividerWrapper from "~/components/shared/menuSectionDividerWrapper";
import {
	useTrpcApiErrorHandler,
	useTrpcApiSuccessHandler,
} from "~/hooks/useTrpcApiHandler";
import { useEventPaging } from "~/components/memberStatusLog/useEventPaging";
import { formatLogAction } from "~/utils/activityLog";
import { api } from "~/utils/api";
import { useModalStore } from "~/utils/store";

const PAGE_SIZE = 25;
// Keep in sync with ACTIVITY_LOG_RETENTION_LIMITS on the server, which enforces them.
const RETENTION = { min: 1, max: 3650 };
// select value for rows without an organization
const PERSONAL = "__personal__";
const ACTION_TYPES = ["NETWORK", "MEMBER", "ORGANIZATION"] as const;
type ActionType = (typeof ACTION_TYPES)[number];

/** Start of the day after a yyyy-mm-dd date, local time. */
const dayAfter = (date: string) => {
	const next = new Date(`${date}T00:00:00`);
	next.setDate(next.getDate() + 1);
	return next;
};

/** How long rows are kept. Empty keeps every row. */
const RetentionField = () => {
	const t = useTranslations("admin.activityLog.retention");
	const handleApiError = useTrpcApiErrorHandler();
	const handleApiSuccess = useTrpcApiSuccessHandler();
	const callModal = useModalStore((state) => state.callModal);
	const utils = api.useUtils();
	const { data: options, refetch } = api.admin.getAllOptions.useQuery();
	const { mutate: updateSettings } = api.admin.updateActivityLogSettings.useMutation({
		onSuccess: handleApiSuccess({
			actions: [refetch, () => utils.admin.getActivityLog.invalidate()],
		}),
		onError: handleApiError,
	});
	const days = options?.activityLogRetentionDays ?? null;

	return (
		<EditableField
			isLoading={false}
			label={t("label")}
			description={t("description", RETENTION)}
			size="sm"
			rootFormClassName="pt-2"
			placeholder={days ? t("value", { days }) : t("keepAll")}
			fields={[
				{
					name: "retentionDays",
					type: "number",
					placeholder: t("keepAll"),
					value: days ?? "",
				},
			]}
			submitHandler={async (values) => {
				const text = String(values.retentionDays ?? "").trim();
				const value = text === "" ? null : Number(text);
				if (
					value !== null &&
					(!/^\d+$/.test(text) || value < RETENTION.min || value > RETENTION.max)
				) {
					toast.error(t("invalid", RETENTION));
					return false;
				}
				// A shorter retention deletes entries for good, so it asks first.
				if (value !== null && (days === null || value < days)) {
					callModal({
						title: t("confirm.title"),
						description: t("confirm.description", { days: value }),
						yesAction: () => updateSettings({ retentionDays: value }),
					});
				} else {
					updateSettings({ retentionDays: value });
				}
				return true;
			}}
		/>
	);
};

const RetentionSetting = () => {
	const b = useTranslations("commonButtons");
	return (
		<MenuSectionDividerWrapper title={b("settings")} className="space-y-5">
			<RetentionField />
		</MenuSectionDividerWrapper>
	);
};

const NO_FILTERS = {
	scope: "",
	userId: "",
	actionType: "",
	from: "",
	to: "",
	search: "",
};

/** Every activity log row on the instance, for admins. */
const ActivityLogTable = () => {
	const t = useTranslations("admin.activityLog");
	const p = useTranslations("memberStatusLog.pagination");
	const mail = useTranslations("admin.mail.templates");
	const sidebar = useTranslations("sidebar");

	const [filters, setFilters] = useState(NO_FILTERS);
	const [resets, setResets] = useState(0);
	const paging = useEventPaging();
	const setFilter = (key: keyof typeof filters, value: string) => {
		if (filters[key] === value) return;
		setFilters((previous) => ({ ...previous, [key]: value }));
		paging.reset();
	};
	const resetFilters = () => {
		setFilters(NO_FILTERS);
		setResets((count) => count + 1);
		paging.reset();
	};
	const { scope, userId, actionType, from, to, search } = filters;

	const { data: organizations } = api.admin.getActivityLogOrganizations.useQuery();
	const { data: users } = api.admin.getUsers.useQuery({ isAdmin: false });
	const { data, isPending, isPlaceholderData } = api.admin.getActivityLog.useQuery(
		{
			organizationId: scope === PERSONAL ? null : scope || undefined,
			userId: userId || undefined,
			actionType: (actionType || undefined) as ActionType | undefined,
			// whole days in the browser's time zone, the end day included
			from: from ? new Date(`${from}T00:00:00`) : undefined,
			to: to ? dayAfter(to) : undefined,
			search: search || undefined,
			cursor: paging.cursor,
			pageSize: PAGE_SIZE,
		},
		{ placeholderData: (previous) => previous },
	);
	const logs = (data?.logs ?? []).map((log) => ({
		...log,
		action: formatLogAction(log.action),
	}));
	const filtered = Object.values(filters).some(Boolean);

	return (
		<div className="space-y-4 p-5 sm:p-3">
			<RetentionSetting />
			<MenuSectionDividerWrapper
				title={sidebar("activityLog")}
				className="space-y-5 pt-6"
			>
				<p className="text-sm text-gray-500">{t("description")}</p>
			</MenuSectionDividerWrapper>
			<div className="!mb-8 grid grid-cols-2 gap-3 rounded-lg border border-base-300 bg-base-200 p-4 lg:grid-cols-3 2xl:grid-cols-[9.5rem_9.5rem_minmax(0,1fr)_minmax(0,1fr)_auto_minmax(13.5rem,1fr)]">
				<label className="form-control">
					<span className="label-text text-xs text-gray-500">{t("filters.from")}</span>
					<input
						type="date"
						aria-label={t("filters.from")}
						className="input input-bordered input-sm w-full"
						value={from}
						max={to || undefined}
						onChange={(e) => setFilter("from", e.target.value)}
					/>
				</label>
				<label className="form-control">
					<span className="label-text text-xs text-gray-500">{t("filters.to")}</span>
					<input
						type="date"
						aria-label={t("filters.to")}
						className="input input-bordered input-sm w-full"
						value={to}
						min={from || undefined}
						onChange={(e) => setFilter("to", e.target.value)}
					/>
				</label>
				<label className="form-control col-span-2 sm:col-span-1">
					<span className="label-text text-xs text-gray-500">{t("filters.user")}</span>
					<select
						aria-label={t("filters.user")}
						className="select select-bordered select-sm w-full truncate"
						value={userId}
						onChange={(e) => setFilter("userId", e.target.value)}
					>
						<option value="">{t("filters.all")}</option>
						{users?.map((user) => (
							<option key={user.id} value={user.id}>
								{user.name} ({user.email})
							</option>
						))}
					</select>
				</label>
				<label className="form-control col-span-2 sm:col-span-1">
					<span className="label-text text-xs text-gray-500">
						{t("filters.organization")}
					</span>
					<select
						aria-label={t("filters.organization")}
						className="select select-bordered select-sm w-full truncate"
						value={scope}
						onChange={(e) => setFilter("scope", e.target.value)}
					>
						<option value="">{t("filters.all")}</option>
						<option value={PERSONAL}>{t("personal")}</option>
						{organizations?.map((org) => (
							<option key={org.id} value={org.id}>
								{org.orgName}
							</option>
						))}
					</select>
				</label>
				<label className="form-control col-span-2 lg:col-span-1">
					<span className="label-text text-xs text-gray-500">
						{t("filters.actionType")}
					</span>
					<select
						aria-label={t("filters.actionType")}
						className="select select-bordered select-sm w-full"
						value={actionType}
						onChange={(e) => setFilter("actionType", e.target.value)}
					>
						<option value="">{t("filters.all")}</option>
						{ACTION_TYPES.map((type) => (
							<option key={type} value={type}>
								{t(`actionTypes.${type}`)}
							</option>
						))}
					</select>
				</label>
				<div className="relative col-span-2 lg:col-span-1">
					<label className="form-control [&>input]:max-w-none">
						<span className="label-text text-xs text-gray-500">
							{t("filters.search")}
						</span>
						<DebouncedInput
							// a new key also drops text that is still waiting to be applied
							key={resets}
							aria-label={t("filters.search")}
							placeholder={t("filters.searchPlaceholder")}
							maxLength={100}
							value={search}
							onChange={(value) => setFilter("search", String(value).trim())}
						/>
					</label>
					{filtered ? (
						<button
							type="button"
							className="btn btn-ghost btn-xs absolute -top-2 right-0"
							onClick={resetFilters}
						>
							{mail("resetButton")}
						</button>
					) : null}
				</div>
			</div>
			{isPending ? (
				<div className="flex justify-center py-6">
					<span className="loading loading-dots loading-md" />
				</div>
			) : logs.length === 0 ? (
				<p className="py-6 text-center text-sm text-gray-500">
					{filtered ? t("emptyFiltered") : t("empty")}
				</p>
			) : (
				<div className="w-0 min-w-full overflow-x-auto rounded-lg border border-base-300">
					<table className="table table-sm">
						<thead>
							<tr>
								<th>{t("columns.time")}</th>
								<th>{t("columns.user")}</th>
								<th>{t("columns.organization")}</th>
								<th>{t("columns.action")}</th>
							</tr>
						</thead>
						<tbody className="whitespace-pre-line">
							{logs.map((log) => (
								<tr key={log.id} className="hover [&>td]:align-top">
									<td className="whitespace-nowrap">
										{new Date(log.createdAt).toLocaleString()}
									</td>
									<td>
										<span className="font-medium">{log.performedBy.name}</span>
										<span className="block text-xs text-gray-500">
											{log.performedBy.email}
										</span>
									</td>
									<td>{log.organization?.orgName ?? t("personal")}</td>
									<td className="min-w-72 [overflow-wrap:anywhere]">{log.action}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			<div className="flex items-center justify-between gap-4 text-xs text-base-content/70">
				<span>
					{logs.length > 0
						? p("range", {
								from: paging.page * PAGE_SIZE + 1,
								to: paging.page * PAGE_SIZE + logs.length,
								total: String(data?.total ?? 0),
							})
						: null}
				</span>
				{paging.page > 0 || data?.nextCursor ? (
					<div className="flex items-center gap-2">
						<button
							type="button"
							className="btn btn-primary btn-outline btn-xs"
							onClick={paging.previous}
							disabled={paging.page <= 0 || isPlaceholderData}
						>
							{p("previous")}
						</button>
						<span>
							{p("page", {
								page: paging.page + 1,
								// rows written while paging can make the count lag the page
								pages: Math.max(
									Math.ceil((data?.total ?? 0) / PAGE_SIZE),
									paging.page + 1,
								),
							})}
						</span>
						<button
							type="button"
							className="btn btn-primary btn-outline btn-xs"
							onClick={() => paging.next(data?.nextCursor)}
							disabled={!data?.nextCursor || isPlaceholderData}
						>
							{p("next")}
						</button>
					</div>
				) : null}
			</div>
		</div>
	);
};

export default ActivityLogTable;
