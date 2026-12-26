---
id: organization_roles
title: Organization Roles
slug: /usage/organization-roles/
description: What each organization role can do, including the AUTHORIZE_ONLY role for people who only add devices.
sidebar_position: 9
---

# Organization Roles

Every member of an organization has a role in it. An organization admin picks the role when inviting someone, and can change it later by selecting the member on the organization page.

| Role | What it can do |
| --- | --- |
| **READ_ONLY** | View the organization, its networks and their members. |
| **AUTHORIZE_ONLY** | Everything READ_ONLY can, plus authorize, deauthorize and rename the devices of a network. |
| **USER** | Everything above, plus create, change and delete networks and manage their members. |
| **ADMIN** | Everything above, plus manage the organization, its users and its settings. |

The owner of an organization always keeps the ADMIN role in it.

Routes, DNS, IP assignment and flow rules need USER by default. An organization admin can raise that under the organization's **Network** settings.

## AUTHORIZE_ONLY

Use this role for people who add new devices but should not be able to change the network itself. On the network page they can use the **Auth** checkbox and edit the device name. All other controls are disabled, and the server refuses them too, also through the REST API.

The role only works on devices that are in the member list. It cannot add a device by its ID before the device has joined, and it cannot restore a stashed or deleted device.

If the organization has a [limit on authorized members](/usage/organization-quotas/), it applies to this role as well.

## Deleting an organization

Instance administrators see every organization and its owner under **Admin** -> **Organization**. Being listed there gives no access to the inside of an organization.

Only the owner can delete an organization, and must be an instance administrator to do so. The owner can let the other instance administrators delete it too, with **Let other instance admins delete this organization** on the organization's **Settings** tab. It is off by default. When it is on, any instance administrator can permanently delete the organization with all its networks, also without being a member.

If the owner's account has been deleted, any instance administrator can delete the organization, whatever the setting says. An owner who only lost the instance administrator role is still the owner, so the setting still applies.

The instance activity log records who deleted an organization.

## Downgrading ZTNET

Versions of ZTNET without AUTHORIZE_ONLY cannot read it, and the organization pages show an error while a member or an invitation still has the role. Before going back to an older version, give those members another role and delete pending invitations that use it.
