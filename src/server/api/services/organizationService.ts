/**
 * Whether any instance admin may delete an organization, without owning it or
 * being a member: the owner allows it, or the owner's account no longer exists
 * and nobody else could remove it. An owner who exists but is no longer an
 * instance admin still counts as the owner.
 */
export const anyAdminMayDeleteOrganization = ({
	ownerExists,
	allowAdminDelete,
}: { ownerExists: boolean; allowAdminDelete: boolean | undefined }) =>
	allowAdminDelete === true || !ownerExists;
