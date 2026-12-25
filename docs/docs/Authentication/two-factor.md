---
id: two_factor
title: Require two factor authentication
slug: /authentication/two-factor/
description: Require every user to set up two factor authentication.
sidebar_position: 2
---

# Require two factor authentication

Users can turn on two factor authentication (2FA) under **User Settings**, **Account**. An admin can make it mandatory:

1. Open **Admin**, then **Users**.
2. Under **Authentication**, tick **Require two factor authentication**.

Users who have not set up 2FA, admins included, are sent to a setup page and cannot use anything else in ZTNET until they are done. This applies to users who are already signed in as well.

- **OAuth**: users who only sign in through an OAuth provider have no ZTNET password and are not affected. Require the second factor at the provider instead. Users who also have a ZTNET password must set up 2FA.
- **REST API**: existing API tokens keep working.

The **2FA** column in **Admin**, **Users** shows who has it enabled.

## A user lost their authenticator

Users can recover access with one of their recovery codes. This needs a working mail server.

An admin can also open **Admin**, **Users**, **Options** and choose **Reset 2FA**. The user can then sign in with only their password, and has to set up 2FA again if it is required. Confirm who is asking before you reset it.

If the only admin is locked out, reset 2FA in the database:

```sql
UPDATE "User"
SET "twoFactorEnabled" = false, "twoFactorSecret" = NULL, "twoFactorRecoveryCodes" = '{}'
WHERE email = 'admin@example.com';
```
