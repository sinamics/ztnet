import { createTranslator } from "next-intl";
import en from "~/locales/en/common.json";
import { supportedLocales } from "~/locales/lang";
import lv from "~/locales/lv/common.json";

const flatten = (node: object, path = ""): [string, string][] =>
	Object.entries(node).flatMap(([key, value]) =>
		typeof value === "string"
			? [[`${path}${key}`, value] as [string, string]]
			: flatten(value, `${path}${key}.`),
	);

const tags = (text: string) => (text.match(/<\/?\w+>/g) ?? []).sort();

describe("Latvian locale", () => {
	const source = flatten(en);
	const translated = new Map(flatten(lv));

	it("has the same keys as English", () => {
		expect([...translated.keys()].sort()).toEqual(source.map(([key]) => key).sort());
	});

	it("keeps the rich text tags of every message", () => {
		for (const [key, text] of source) {
			expect([key, tags(translated.get(key) ?? "")]).toEqual([key, tags(text)]);
		}
	});

	it.each([
		[1, "1 diena"],
		[10, "10 dienu"],
		[11, "11 dienu"],
		[21, "21 diena"],
		[30, "30 dienu"],
		[365, "365 dienas"],
	])("inflects the unit after %i", (days, expected) => {
		const t = createTranslator({ locale: "lv", messages: lv });
		expect(t("admin.activityLog.retention.value", { days })).toBe(expected);
	});

	it.each([
		["private", "Jūsu tīkls tagad ir privāts"],
		["public", "Jūsu tīkls tagad ir publisks. Lūdzu, izmantojiet to piesardzīgi!"],
	])("translates the %p access type passed by the code", (authType, expected) => {
		const t = createTranslator({ locale: "lv", messages: lv });
		expect(t("networkById.privatePublicSwitch.accessControllMessage", { authType })).toBe(
			expected,
		);
	});
});

describe("private and public network message", () => {
	it.each(supportedLocales)("is translated as a whole in %s", (locale) => {
		const { networkById } = jest.requireActual(`~/locales/${locale}/common.json`);
		const t = createTranslator({ locale: "en", messages: { networkById } });
		const text = (authType: string) =>
			t("networkById.privatePublicSwitch.accessControllMessage", { authType });

		expect(text("private")).not.toBe(text("public"));
		if (locale !== "en") {
			expect(text("private")).not.toContain("private");
			expect(text("public")).not.toContain("caution");
		}
	});
});
