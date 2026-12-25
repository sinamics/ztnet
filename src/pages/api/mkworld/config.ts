import { NextApiRequest, NextApiResponse } from "next";
import fs from "fs";
import path from "path";
import archiver from "archiver";
import formidable from "formidable";
import { promises as fsPromises } from "fs";
import { prisma } from "~/server/db";
import unzipper from "unzipper";
import { PassThrough } from "stream";
import { execSync } from "child_process";
import { updateLocalConf } from "~/utils/planet";
import { ZT_FOLDER } from "~/utils/ztApi";
import { WorldConfig } from "~/types/worldConfig";
import { auth } from "~/lib/auth";
import { fromNodeHeaders } from "better-auth/node";
import { isTwoFactorSetupRequired } from "~/server/api/services/twoFactorPolicyService";

export const config = {
	api: {
		bodyParser: false,
	},
};

export default async (req: NextApiRequest, res: NextApiResponse) => {
	const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
	if (!session) {
		res.status(401).json({ message: "Authorization Error" });
		return;
	}

	// The world signing keys and the planet file are admin only, same as the
	// admin.getPlanet / admin.resetWorld procedures.
	if (session.user?.role !== "ADMIN") {
		res.status(403).json({ message: "Forbidden" });
		return;
	}
	if (await isTwoFactorSetupRequired(session.user.id)) {
		res.status(403).json({ message: "Two factor authentication setup is required" });
		return;
	}

	if (req.method === "GET") {
		try {
			const folderPath = path.resolve(`${ZT_FOLDER}/zt-mkworld`);

			// Check if the directory exists
			if (!fs.existsSync(folderPath) || !fs.statSync(folderPath).isDirectory()) {
				return res.status(404).send("Folder not found.");
			}

			// Create a zip archive using the `archiver` library
			const archive = archiver("zip", {
				zlib: { level: 9 },
			});

			// Catch warnings (e.g. stat failures and other non-blocking errors)
			archive.on("warning", (err) => {
				if (err.code === "ENOENT") {
					console.warn(err);
				} else {
					throw err;
				}
			});

			// Catch any other error
			archive.on("error", (err) => {
				throw err;
			});

			// Set the headers
			res.setHeader("Content-Disposition", "attachment; filename=zt-mkworld.zip");
			res.setHeader("Content-Type", "application/zip");

			// Stream the archive data to the response object
			archive.pipe(res);

			// Append all files from the directory to the zip
			archive.directory(folderPath, false);
			archive.finalize();
		} catch (error) {
			console.error(error);
			res.status(500).send("Internal Server Error.");
		}
	}

	if (req.method === "POST") {
		return new Promise<void>((resolve, reject) => {
			const mkworldDir = `${ZT_FOLDER}/zt-mkworld`;
			const ztmkworldBinPath = "/usr/local/bin/ztmkworld";
			const planetPath = `${ZT_FOLDER}/planet`;
			const backupDir = `${ZT_FOLDER}/planet_backup`;

			const uploadDir = "/tmp";
			const form = formidable({
				uploadDir,
				keepExtensions: true,
			});

			form.parse(req, async (err, _fields, files) => {
				if (err) {
					console.error("Error parsing the form:", err);
					res.status(500).json({ error: "Error parsing the form." });
					return resolve();
				}

				const uploadedFilePath = files?.file[0]?.filepath;
				if (!uploadedFilePath) {
					res.status(400).json({ error: "No file uploaded." });
					return resolve();
				}

				// formidable stores the upload inside uploadDir; ensure the resolved
				// path stays within it before reading, so a manipulated filepath can't
				// be used to read arbitrary files on disk.
				const resolvedUploadPath = path.resolve(uploadedFilePath);
				if (!resolvedUploadPath.startsWith(path.resolve(uploadDir) + path.sep)) {
					res.status(400).json({ error: "Invalid upload path." });
					return resolve();
				}

				try {
					const requiredFiles = ["mkworld.config.json"];
					const optionalFiles = ["current.c25519", "previous.c25519", "planet.custom"];
					const foundFiles = [];

					// Check the archive listing before extracting, so an incomplete
					// zip can't overwrite the keys or planet file on disk.
					const directory = await unzipper.Open.file(resolvedUploadPath);
					const archiveFiles = directory.files.map((file) => file.path);
					const missingFiles = requiredFiles.filter(
						(file) => !archiveFiles.includes(file),
					);
					if (missingFiles.length > 0) {
						console.error("Missing required files in the zip:", missingFiles);
						res.status(400).json({
							error: "Missing required files in the zip.",
							files: missingFiles,
						});
						return resolve();
					}

					await fsPromises.mkdir(mkworldDir, { recursive: true });

					fs.createReadStream(resolvedUploadPath)
						.pipe(unzipper.Parse())
						.on("entry", (entry) => {
							const fileName = entry.path;
							let jsonContent = "";

							if (requiredFiles.includes(fileName) || optionalFiles.includes(fileName)) {
								foundFiles.push(fileName);
								if (fileName === "mkworld.config.json") {
									const pass = new PassThrough();

									entry
										.pipe(pass)
										.on("data", (chunk) => {
											jsonContent += chunk;
										})
										.on("end", async () => {
											try {
												/*
												 *
												 * parse json content from the uploaded file
												 *
												 */
												const parsedContent = JSON.parse(jsonContent);

												/*
												 *
												 * Mock the mkworld.config.json file and write it to the file system
												 *
												 */
												const config: WorldConfig = {
													rootNodes: parsedContent?.rootNodes.map((node) => ({
														comments: node.comments || "ztnet.network",
														identity: node.identity,
														endpoints: node.endpoints,
													})),
													signing: ["previous.c25519", "current.c25519"],
													output: "planet.custom",
													plID: parsedContent?.plID || 0,
													plBirth: parsedContent?.plBirth || 0,
													plRecommend: parsedContent?.plRecommend,
												};

												/*
												 *
												 * Update DB with the new planet config
												 *
												 */
												await prisma.planet.upsert({
													where: {
														id: 1,
													},
													update: {
														globalOptions: {
															connect: {
																id: 1,
															},
														},
														// Data for updating an existing Planet
														plBirth: parsedContent?.plBirth || 0,
														plID: parsedContent?.plID || 0,
														rootNodes: {
															deleteMany: {},
															create: config.rootNodes,
														},
													},
													create: {
														globalOptions: {
															connect: {
																id: 1,
															},
														},
														// Data for creating a new Planet
														plBirth: config.plBirth || 0,
														plID: config.plID || 0,
														rootNodes: {
															create: config.rootNodes,
														},
													},
												});

												/*
												 *
												 * Update local.conf file with the new port number
												 *
												 */

												// Extract the port number from the endpoint string
												const portNumbers = parsedContent?.rootNodes[0].endpoints[0]
													.split(",")
													.map((endpoint) =>
														parseInt(endpoint.split("/").pop() || "", 10),
													);

												try {
													await updateLocalConf(portNumbers);
												} catch (_error) {
													res.status(400).json({
														error: "Error parsing mkworld.config.json",
													});
												}

												prisma.$disconnect();
											} catch (e) {
												console.error("Error parsing mkworld.config.json:", e);
												res.status(400).json({
													error: "Error parsing mkworld.config.json",
												});
											}
										});

									pass.pipe(
										fs.createWriteStream(path.join(mkworldDir, path.basename(fileName))),
									);
								} else {
									// Extract other files to the target directory
									entry.pipe(
										fs.createWriteStream(path.join(mkworldDir, path.basename(fileName))),
									);
								}
							} else {
								entry.autodrain();
							}
						})
						.on("close", async () => {
							if (requiredFiles.every((file) => foundFiles.includes(file))) {
								try {
									// Backup existing planet file if it exists
									if (fs.existsSync(planetPath)) {
										// we only backup the orginal planet file once
										if (!fs.existsSync(backupDir)) {
											fs.mkdirSync(backupDir);

											const timestamp = new Date()
												.toISOString()
												.replace(/[^a-zA-Z0-9]/g, "_");
											fs.copyFileSync(planetPath, `${backupDir}/planet.bak.${timestamp}`);
										}
									}
									execSync(
										`cd ${mkworldDir} && ${ztmkworldBinPath} -c ${mkworldDir}/mkworld.config.json`,
									);

									// Copy generated planet file
									fs.copyFileSync(`${mkworldDir}/planet.custom`, planetPath);
								} catch (e) {
									console.error("Error running ztmkworld:", e);
									res.status(400).json({
										error: "Error running ztmkworld",
									});
									return resolve();
								}

								res.status(200).json({
									message: "File uploaded and extracted successfully.",
								});
								resolve();
							} else {
								const missingFiles = requiredFiles.filter(
									(file) => !foundFiles.includes(file),
								);
								console.error("Missing required files in the zip:", missingFiles);
								res.status(400).json({
									error: "Missing required files in the zip.",
									files: missingFiles,
								});
								resolve();
							}
						});
				} catch (error) {
					console.error("Error processing the uploaded file:", error);
					res.status(500).json({ error: "Internal Server Error." });
					reject();
				}
			});
		});
	}
	// res.status(500).json({ error: "Bad Request" });
};
