/** A ZeroTier member (node) id: 10 hexadecimal characters. */
export const ZT_MEMBER_ID_PATTERN = /^[0-9a-fA-F]{10}$/;

export const ZT_MEMBER_ID_INVALID_MESSAGE =
	"Invalid ZeroTier member id provided. It should be a 10-digit hexadecimal number.";

export const isValidZeroTierMemberId = (id: string): boolean =>
	ZT_MEMBER_ID_PATTERN.test(id);
