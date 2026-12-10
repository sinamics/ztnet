import { useTranslations } from "next-intl";
import type { SmtpCaCertificateInfo } from "~/utils/smtpCa";

interface Props {
	certificates: SmtpCaCertificateInfo[];
	// The saved host the certificates were checked against
	smtpHost: string;
	value: string;
	removed: boolean;
	onChange: (value: string) => void;
	onRemove: () => void;
}

const SmtpCaCertificate = ({
	certificates,
	smtpHost,
	value,
	removed,
	onChange,
	onRemove,
}: Props) => {
	const t = useTranslations("admin");

	return (
		<div className="space-y-3">
			<div>
				<p className="font-medium">{t("mail.caCertificate")}</p>
				<p className="text-sm text-gray-500">{t("mail.caCertificateDescription")}</p>
			</div>

			{!removed &&
				certificates.map((certificate) => (
					<div
						key={certificate.fingerprint256}
						className="rounded-lg border border-base-300 bg-base-200 p-3 text-sm"
					>
						<dl className="space-y-1 break-all">
							{[
								[t("mail.caCertificateSubject"), certificate.subject],
								[t("mail.caCertificateIssuer"), certificate.issuer],
								[
									t("mail.caCertificateExpires"),
									new Date(certificate.validTo).toLocaleDateString(),
								],
								[t("mail.caCertificateFingerprint"), certificate.fingerprint256],
							].map(([label, text]) => (
								<div key={label}>
									<dt className="inline font-medium">{label}: </dt>
									<dd className="inline">{text}</dd>
								</div>
							))}
						</dl>
						{certificate.expired && (
							<p className="text-error">{t("mail.caCertificateExpired")}</p>
						)}
						{certificate.needsIssuer && (
							<p className="text-warning">{t("mail.caCertificateNeedsIssuer")}</p>
						)}
						{certificate.hostMismatch === "certain" && (
							<p className="text-warning">
								{t("mail.caCertificateHostMismatch", { host: smtpHost })}
							</p>
						)}
						{certificate.hostMismatch === "possible" && (
							<p className="text-warning">
								{t("mail.caCertificateHostMismatchPossible", { host: smtpHost })}
							</p>
						)}
					</div>
				))}

			{certificates.length > 0 &&
				(removed ? (
					<p className="text-sm text-warning">{t("mail.caCertificateRemoved")}</p>
				) : (
					<button
						type="button"
						className="btn btn-outline btn-error btn-sm"
						onClick={onRemove}
					>
						{t("mail.caCertificateRemove")}
					</button>
				))}

			<textarea
				aria-label={t("mail.caCertificate")}
				className="textarea textarea-bordered w-full font-mono text-xs"
				rows={5}
				placeholder="-----BEGIN CERTIFICATE-----"
				value={value}
				onChange={(e) => onChange(e.target.value)}
				spellCheck={false}
			/>
			<label className="form-control w-full sm:w-1/2">
				<span className="label-text mb-1">{t("mail.caCertificateFile")}</span>
				<input
					type="file"
					accept=".pem,.crt,.cer"
					className="file-input file-input-bordered file-input-sm w-full"
					onChange={async (e) => {
						const input = e.target;
						const file = input.files?.[0];
						if (!file) return;
						onChange(await file.text());
						// Allow picking the same file again
						input.value = "";
					}}
				/>
			</label>
		</div>
	);
};

export default SmtpCaCertificate;
