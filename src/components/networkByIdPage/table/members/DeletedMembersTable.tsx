import { useMemo, useState, useEffect } from "react";
import TimeAgo from "react-timeago";
import { type RouterOutputs, api } from "~/utils/api";
import { networkByIdInput } from "~/utils/networkQueryInput";
import { useRouter } from "next/router";
import { useModalStore } from "~/utils/store";
import { useTranslations } from "next-intl";
import { useTrpcApiErrorHandler } from "~/hooks/useTrpcApiHandler";
import {
	useReactTable,
	getCoreRowModel,
	getSortedRowModel,
	flexRender,
	createColumnHelper,
	type SortingState,
	type ColumnDef,
} from "@tanstack/react-table";

type DeletedMember = RouterOutputs["network"]["getNetworkById"]["zombieMembers"][number];

interface IProps {
	nwid: string;
	organizationId?: string;
	// Show permanently deleted members instead of stashed ones.
	permanentlyDeleted?: boolean;
}

export const DeletedNetworkMembersTable = ({
	nwid,
	organizationId,
	permanentlyDeleted,
}: IProps) => {
	const { query } = useRouter();
	const t = useTranslations("networkById");
	const [sorting, setSorting] = useState<SortingState>([{ id: "id", desc: true }]);
	const callModal = useModalStore((state) => state.callModal);
	const utils = api.useUtils();

	const { data: networkById, refetch: refetchNetworkById } =
		api.network.getNetworkById.useQuery(networkByIdInput(nwid), {
			enabled: !!query.id,
		});

	const invalidate = async () => {
		await utils.network.getNetworkById.invalidate(networkByIdInput(nwid));
		await utils.network.getNetworkMembers.invalidate();
		void refetchNetworkById();
	};

	const { mutate: updateUser } = api.networkMember.UpdateDatabaseOnly.useMutation({
		onSuccess: invalidate,
	});
	const { mutate: deleteMember } = api.networkMember.delete.useMutation({
		onSuccess: invalidate,
	});
	const { mutate: bulkDeleteStashed } = api.networkMember.bulkDeleteStashed.useMutation({
		onSuccess: invalidate,
	});
	const handleApiError = useTrpcApiErrorHandler();
	const { mutate: removeMember } = api.networkMember.removePermanentlyDeleted.useMutation(
		{
			onSuccess: invalidate,
			onError: handleApiError,
		},
	);
	const canRemove = !!networkById?.canRemovePermanentlyDeleted;
	const canManage = networkById?.canManageNetwork ?? true;

	const columnHelper = createColumnHelper<DeletedMember>();
	// biome-ignore lint/correctness/useExhaustiveDependencies: columns only change with the permissions
	const columns = useMemo<ColumnDef<DeletedMember>[]>(
		() => [
			columnHelper.accessor("authorized", {
				header: () => <span>Authorized</span>,
				id: "authorized",
				cell: () => <span>No</span>,
			}),
			columnHelper.accessor("name", {
				header: () => <span>Member name</span>,
				id: "name",
				cell: (info) => info.getValue(),
			}),
			columnHelper.accessor("id", {
				header: () => <span>ID</span>,
				id: "id",
				cell: (info) => info.getValue(),
			}),
			columnHelper.accessor("creationTime", {
				header: () => <span>Created</span>,
				id: "creationTime",
				cell: (info) => {
					const creationDate = new Date(info.getValue());
					return <TimeAgo date={creationDate} title={creationDate.toString()} />;
				},
			}),
			columnHelper.display({
				header: () => <span>Conn Status</span>,
				id: "conStatus",
				cell: () => <span>{permanentlyDeleted ? "deleted" : "stashed"}</span>,
			}),
			columnHelper.display({
				header: () => <span>Action</span>,
				id: "action",
				cell: ({
					row: {
						original: { nwid, id },
					},
				}) =>
					permanentlyDeleted ? (
						<span className="space-x-5">
							<button
								onClick={() =>
									updateUser({
										nwid,
										id,
										organizationId,
										updateParams: { deleted: false },
									})
								}
								disabled={!canManage}
								className="btn btn-primary btn-xs"
							>
								Re-Activate
							</button>
							{canRemove ? (
								<button
									onClick={() =>
										callModal({
											title: (
												<p>{t("deletedNetworkMembersTable.remove.modalTitle", { id })}</p>
											),
											description: (
												<p>{t("deletedNetworkMembersTable.remove.modalDescription")}</p>
											),
											yesAction: () => removeMember({ nwid, id }),
										})
									}
									className="bg-red-800 btn btn-xs hover:bg-red-500"
								>
									{t("deletedNetworkMembersTable.buttons.remove")}
								</button>
							) : null}
						</span>
					) : (
						<span className="space-x-5">
							<button
								onClick={() =>
									updateUser({
										nwid,
										id,
										organizationId,
										updateParams: { deleted: false },
									})
								}
								disabled={!canManage}
								className="btn btn-primary btn-xs"
							>
								Re-Activate
							</button>
							<button
								onClick={() =>
									callModal({
										title: <p>Force delete {id}?</p>,
										description: (
											<p>
												By performing this action, the member will be hidden and will not
												reappear as a new join request. You can re-activate it later from
												the permanently deleted members list.
											</p>
										),
										yesAction: () => {
											void deleteMember(
												{ organizationId, nwid, id },
												{ onSuccess: () => void refetchNetworkById() },
											);
										},
									})
								}
								disabled={!canManage}
								className="bg-red-800 btn btn-xs hover:bg-red-500"
							>
								Force Delete
							</button>
						</span>
					),
			}),
		],
		[canRemove, canManage],
	);

	const [data, setData] = useState<DeletedMember[]>([]);
	useEffect(() => {
		const members = permanentlyDeleted
			? networkById?.permanentlyDeletedMembers
			: networkById?.zombieMembers;
		setData(members || []);
	}, [
		permanentlyDeleted,
		networkById?.zombieMembers,
		networkById?.permanentlyDeletedMembers,
	]);

	const table = useReactTable<DeletedMember>({
		data,
		columns,
		onSortingChange: setSorting,
		getCoreRowModel: getCoreRowModel(),
		getSortedRowModel: getSortedRowModel(),
		state: { sorting },
	});

	return (
		<div className="pt-2">
			{!permanentlyDeleted && data && data.length > 0 && (
				<div className="mb-4 flex justify-end">
					<button
						onClick={() =>
							callModal({
								title: <p>{t("deletedNetworkMembersTable.bulkDelete.modalTitle")}</p>,
								description: (
									<>
										<p>
											{t("deletedNetworkMembersTable.bulkDelete.modalDescription", {
												count: data.length,
											})}
										</p>
										<p className="mt-2 text-warning">
											<strong>
												{t("deletedNetworkMembersTable.bulkDelete.modalWarning")}
											</strong>
										</p>
									</>
								),
								yesAction: () => {
									bulkDeleteStashed({ nwid, organizationId });
								},
							})
						}
						disabled={!canManage}
						className="btn btn-error btn-sm"
					>
						{t("deletedNetworkMembersTable.buttons.deleteAll", { count: data.length })}
					</button>
				</div>
			)}
			<div className="overflow-x-auto">
				<table className="w-full table-auto border border-gray-500">
					<thead className="bg-base-100">
						{table.getHeaderGroups().map((headerGroup) => (
							<tr key={headerGroup.id}>
								{headerGroup.headers.map((header) => (
									<th
										key={header.id}
										colSpan={header.colSpan}
										className="py-3 pl-4 text-left"
									>
										{header.isPlaceholder ? null : (
											<div
												className={
													header.column.getCanSort() ? "cursor-pointer select-none" : ""
												}
												onClick={header.column.getToggleSortingHandler()}
											>
												{flexRender(header.column.columnDef.header, header.getContext())}
												{{ asc: " 🔼", desc: " 🔽" }[
													header.column.getIsSorted() as string
												] ?? null}
											</div>
										)}
									</th>
								))}
							</tr>
						))}
					</thead>
					<tbody className="divide-y divide-gray-200 border">
						{table.getRowModel().rows.map((row) => (
							<tr
								key={row.id}
								className={`items-center ${
									!row.original.authorized ? "border-dotted bg-error bg-opacity-20" : ""
								}`}
							>
								{row.getVisibleCells().map((cell) => (
									<td key={cell.id} className="py-1 pl-4">
										{flexRender(cell.column.columnDef.cell, cell.getContext())}
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
};
