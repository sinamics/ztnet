---
id: transfer_networks
title: Transfer Network Ownership
slug: /usage/transfer-networks/
description: Move personal networks from one user to another, or keep them when a user is deleted.
sidebar_position: 11
---

# Transfer Network Ownership

An instance admin can move personal networks from one user to another. Members, names, notes and routes stay as they are, and connected devices are not affected. The new owner can read the notes on the network and its members.

## Transfer networks

1. Go to **Admin** -> **Users** and click **Options** on the current owner.
2. Under **Networks**, select the networks to move.
3. Select the new owner and click **Transfer networks**.

The previous owner and their API tokens lose access right away. The new owner needs an active account, and the limit on networks in their user group applies.

Networks that belong to an organization are not listed, since they have no personal owner.

## Delete a user that owns networks

When you delete a user that owns networks, ZTNET asks what should happen to them:

- **Transfer to another user** moves every network to the user you select.
- **Delete permanently** removes the networks from the controller and disconnects their members. This cannot be undone.

## Replace the initial admin account

1. Sign in with the new account once, for example through OAuth, and give it the **ADMIN** role.
2. Sign in as the new admin and open **Options** on the old account.
3. Change its role to **USER**, then delete it and transfer its networks to the new account.
