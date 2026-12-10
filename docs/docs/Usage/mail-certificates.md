---
id: mail_certificates
title: Mail server certificates
slug: /usage/mail-certificates/
description: Verify a mail server that uses a self signed certificate or a private CA.
sidebar_position: 10
---

# Mail server certificates

ZTNET can verify a mail server that uses a self signed certificate or a certificate from your own CA, so you do not have to turn verification off.

1. Open **Admin**, then **Mail Settings**.
2. Under **Security**, tick **Verify SSL Certificate**.
3. Paste the certificate in PEM format, or load it from a file.
4. Save, then send a test email.

Which certificate to add:

- **Private CA**: add the CA certificate, not only the server certificate. Include intermediate CA certificates if your server does not send them.
- **Self signed server certificate**: add the server certificate itself.

Never paste a private key. ZTNET rejects it.

The certificate is used for mail only, next to the public CAs, so changing to a public mail provider keeps working.

Verification still requires that:

- the **SMTP Host** you entered is listed in the server certificate (Subject Alternative Name), also when it is an IP address
- the certificates have not expired

A host name can also match the Common Name of a certificate without Subject Alternative Names. An IP address must always be listed as a Subject Alternative Name.

ZTNET warns when the saved SMTP host is not named in a server certificate. A certificate made with plain `openssl req -x509` is marked as a CA, so it looks the same as a private CA. If it is self signed, its Key Usage does not include Certificate Sign, and its Common Name looks like a host name, such as `mail.example.com` or `mailserver`, ZTNET shows a warning that only applies if it is the server's own certificate. You can ignore it for a CA. A CA made with a CA tool normally declares Certificate Sign and gets no warning.
