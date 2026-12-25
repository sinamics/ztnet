import { beforeEach, describe, expect, test } from "@jest/globals";
import type { PrismaClient } from "@prisma/client";
import { type DeepMockProxy, mockDeep } from "jest-mock-extended";
import type { Session } from "~/lib/authTypes";
import { NOTES_MAX_LENGTH } from "~/utils/notes";
import { appRouter } from "../../root";

const NWID = "1234567890abcdef";
const ORG = "org1";
const ME = "me";
const OTHER = "someone-else";
const TEXT = "call the site manager first";

describe("notes of networks, organizations and users", () => {
	let prisma: DeepMockProxy<PrismaClient>;

	const notesAs = (role: "USER" | "ADMIN" = "USER") =>
		appRouter.createCaller({
			session: {
				expires: new Date().toISOString(),
				user: { id: ME, role },
			} as Session,
			prisma,
			wss: null,
			res: null,
			req: null,
		}).notes;

	const withOrgRole = (role: "READ_ONLY" | "USER" | "ADMIN" | null) =>
		prisma.userOrganizationRole.findFirst.mockResolvedValue(
			(role ? { role } : null) as never,
		);

	const withNetwork = (network: {
		authorId: string | null;
		organizationId: string | null;
	}) => prisma.network.findUnique.mockResolvedValue(network as never);

	const loggedActions = () => JSON.stringify(prisma.activityLog.create.mock.calls);

	beforeEach(() => {
		prisma = mockDeep<PrismaClient>() as unknown as DeepMockProxy<PrismaClient>;
		prisma.activityLog.create.mockResolvedValue({} as never);
	});

	describe("networks", () => {
		test("the owner of a personal network can read and save, text is not logged", async () => {
			withNetwork({ authorId: ME, organizationId: null });
			prisma.networkNote.findUnique.mockResolvedValue({ notes: TEXT } as never);

			expect(await notesAs().getNetworkNotes({ nwid: NWID })).toEqual({
				notes: TEXT,
				canView: true,
				canEdit: true,
			});
			expect(
				await notesAs().updateNetworkNotes({ nwid: NWID, notes: `  ${TEXT}\n` }),
			).toEqual({ hasNotes: true });
			expect(prisma.networkNote.upsert).toHaveBeenCalledWith({
				where: { nwid: NWID },
				create: { nwid: NWID, notes: TEXT, updatedById: ME },
				update: { notes: TEXT, updatedById: ME },
			});
			expect(loggedActions()).toContain(NWID);
			expect(loggedActions()).not.toContain(TEXT);
		});

		test("blank notes delete the row", async () => {
			withNetwork({ authorId: ME, organizationId: null });

			expect(await notesAs().updateNetworkNotes({ nwid: NWID, notes: " \n " })).toEqual({
				hasNotes: false,
			});
			expect(prisma.networkNote.upsert).not.toHaveBeenCalled();
			expect(prisma.networkNote.deleteMany).toHaveBeenCalledWith({
				where: { nwid: NWID },
			});
		});

		// An instance admin has no access to other people's personal networks either.
		test.each(["USER", "ADMIN"] as const)(
			"a panel %s who does not own the network is rejected without a trace",
			async (role) => {
				withNetwork({ authorId: OTHER, organizationId: null });

				await expect(notesAs(role).getNetworkNotes({ nwid: NWID })).rejects.toThrow();
				await expect(
					notesAs(role).updateNetworkNotes({ nwid: NWID, notes: TEXT }),
				).rejects.toThrow();
				expect(prisma.networkNote.findUnique).not.toHaveBeenCalled();
				expect(prisma.networkNote.upsert).not.toHaveBeenCalled();
				expect(prisma.activityLog.create).not.toHaveBeenCalled();
			},
		);

		test("organization READ_ONLY never gets the text and cannot save", async () => {
			withNetwork({ authorId: null, organizationId: ORG });
			withOrgRole("READ_ONLY");

			expect(await notesAs().getNetworkNotes({ nwid: NWID })).toEqual({
				notes: "",
				canView: false,
				canEdit: false,
			});
			expect(prisma.networkNote.findUnique).not.toHaveBeenCalled();
			await expect(
				notesAs().updateNetworkNotes({ nwid: NWID, notes: TEXT }),
			).rejects.toThrow();
			expect(prisma.networkNote.upsert).not.toHaveBeenCalled();
			expect(prisma.activityLog.create).not.toHaveBeenCalled();
		});

		test("organization USER can save, logged in the organization", async () => {
			withNetwork({ authorId: null, organizationId: ORG });
			withOrgRole("USER");

			await notesAs().updateNetworkNotes({ nwid: NWID, notes: TEXT });
			expect(prisma.networkNote.upsert).toHaveBeenCalled();
			expect(prisma.activityLog.create).toHaveBeenCalledWith({
				data: expect.objectContaining({ organizationId: ORG }),
			});
		});

		test("notes longer than the limit are rejected", async () => {
			withNetwork({ authorId: ME, organizationId: null });
			await expect(
				notesAs().updateNetworkNotes({
					nwid: NWID,
					notes: "x".repeat(NOTES_MAX_LENGTH + 1),
				}),
			).rejects.toThrow();
			expect(prisma.networkNote.upsert).not.toHaveBeenCalled();
		});
	});

	describe("organizations", () => {
		const get = () => notesAs().getOrganizationNotes({ organizationId: ORG });
		const save = (notes: string) =>
			notesAs().updateOrganizationNotes({ organizationId: ORG, notes });

		test("ADMIN can read, save and clear, text is not logged", async () => {
			withOrgRole("ADMIN");
			prisma.organizationNote.findUnique.mockResolvedValue({ notes: TEXT } as never);

			expect(await get()).toEqual({ notes: TEXT, canView: true, canEdit: true });
			expect(await save(TEXT)).toEqual({ hasNotes: true });
			expect(prisma.organizationNote.upsert).toHaveBeenCalled();
			expect(await save("")).toEqual({ hasNotes: false });
			expect(prisma.organizationNote.deleteMany).toHaveBeenCalledWith({
				where: { organizationId: ORG },
			});
			expect(loggedActions()).not.toContain(TEXT);
		});

		test("USER can read but not save", async () => {
			withOrgRole("USER");
			prisma.organizationNote.findUnique.mockResolvedValue({ notes: TEXT } as never);

			expect(await get()).toEqual({ notes: TEXT, canView: true, canEdit: false });
			await expect(save("x")).rejects.toThrow();
			expect(prisma.organizationNote.upsert).not.toHaveBeenCalled();
			expect(prisma.activityLog.create).not.toHaveBeenCalled();
		});

		test("READ_ONLY never gets the text", async () => {
			withOrgRole("READ_ONLY");

			expect(await get()).toEqual({ notes: "", canView: false, canEdit: false });
			expect(prisma.organizationNote.findUnique).not.toHaveBeenCalled();
		});

		test("someone outside the organization is rejected", async () => {
			withOrgRole(null);

			await expect(get()).rejects.toThrow();
			await expect(save("x")).rejects.toThrow();
			expect(prisma.organizationNote.findUnique).not.toHaveBeenCalled();
			expect(prisma.organizationNote.upsert).not.toHaveBeenCalled();
		});
	});

	describe("users", () => {
		test("an instance admin can read, save and clear, text is not logged", async () => {
			prisma.user.findUnique.mockResolvedValue({ id: OTHER } as never);
			prisma.userNote.findUnique.mockResolvedValue({ notes: TEXT } as never);
			const notes = notesAs("ADMIN");

			expect(await notes.getUserNotes({ userId: OTHER })).toMatchObject({ notes: TEXT });
			expect(await notes.updateUserNotes({ userId: OTHER, notes: TEXT })).toEqual({
				hasNotes: true,
			});
			expect(prisma.userNote.upsert).toHaveBeenCalled();
			expect(await notes.updateUserNotes({ userId: OTHER, notes: "" })).toEqual({
				hasNotes: false,
			});
			expect(prisma.userNote.deleteMany).toHaveBeenCalledWith({
				where: { userId: OTHER },
			});
			expect(loggedActions()).not.toContain(TEXT);
		});

		test("the indicator list holds ids only and leaves out the caller", async () => {
			prisma.userNote.findMany.mockResolvedValue([{ userId: OTHER }] as never);

			expect(await notesAs("ADMIN").getNotedUserIds()).toEqual([OTHER]);
			expect(prisma.userNote.findMany).toHaveBeenCalledWith({
				where: { userId: { not: ME } },
				select: { userId: true },
			});
		});

		test("an admin cannot reach the notes about their own account", async () => {
			const notes = notesAs("ADMIN");

			await expect(notes.getUserNotes({ userId: ME })).rejects.toThrow();
			await expect(notes.updateUserNotes({ userId: ME, notes: "x" })).rejects.toThrow();
			expect(prisma.userNote.findUnique).not.toHaveBeenCalled();
			expect(prisma.userNote.upsert).not.toHaveBeenCalled();
		});

		test("users who are not instance admin are rejected", async () => {
			const notes = notesAs("USER");

			await expect(notes.getNotedUserIds()).rejects.toThrow();
			await expect(notes.getUserNotes({ userId: OTHER })).rejects.toThrow();
			await expect(
				notes.updateUserNotes({ userId: OTHER, notes: "x" }),
			).rejects.toThrow();
			expect(prisma.userNote.findMany).not.toHaveBeenCalled();
			expect(prisma.userNote.findUnique).not.toHaveBeenCalled();
			expect(prisma.userNote.upsert).not.toHaveBeenCalled();
		});

		test("an unknown user is reported and nothing is written", async () => {
			prisma.user.findUnique.mockResolvedValue(null);

			await expect(
				notesAs("ADMIN").updateUserNotes({ userId: "gone", notes: "x" }),
			).rejects.toThrow("User not found!");
			expect(prisma.userNote.upsert).not.toHaveBeenCalled();
			expect(prisma.activityLog.create).not.toHaveBeenCalled();
		});
	});
});
