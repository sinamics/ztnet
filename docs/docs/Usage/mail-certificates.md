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
