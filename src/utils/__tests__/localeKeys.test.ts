import fs from "node:fs";
import path from "node:path";

const localesDir = path.join(process.cwd(), "src/locales");
const languages = fs
	.readdirSync(localesDir, { withFileTypes: true })
	.filter((entry) => entry.isDirectory())
	.map((entry) => entry.name);

const keys = (node: object, prefix = ""): string[] =>
	Object.entries(node).flatMap(([key, value]) =>
		typeof value === "object" ? keys(value, `${prefix}${key}.`) : `${prefix}${key}`,
	);
const load = (language: string) =>
	keys(
		JSON.parse(fs.readFileSync(path.join(localesDir, language, "common.json"), "utf8")),
	).sort();

test.each(languages)("%s has the same translation keys as en", (language) => {
	expect(load(language)).toEqual(load("en"));
});
