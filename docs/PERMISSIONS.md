# Permissions

## People (`org.ts`): viewer < operator < manager < admin < owner
| Action | Minimum |
|---|---|
| Read | viewer |
| Create and move tasks, change employee state, turn kill switch on, revoke a permission | operator |
| Create employees, approve workflows, decide approvals (default) | manager |
| Grant permissions, add policies, install packages, turn kill switch off | admin |

Sensitive approvals require the role in `ROLE_FOR_SENSITIVE` (`governance.ts`); an approval decided by a lower role is
refused. Only human users decide approvals; employee actors are refused by `requireUser`.

## Employees (`governance.ts` → `evaluate`)
Order: kill switch → employee hands-off state (Paused, HumanControlled, …) → governance actions (`permission.change`,
`policy.change` always denied to employees) → deny policies → scope (apps, domains with `*.x` = subdomains only,
folders) → sensitive actions need approval → `require_approval` policies → supervised autonomy. `grantPermission`
can never grant governance permissions.

## App sessions → WorkforceOS users (`identity.ts`)
The local person (loopback) is the owner. A signed-in session is identified as `session:<email or id>`. On first use
it gets a user whose role is `admin` if the app gave the session the admin scope, otherwise `viewer`. An admin sets
roles with `POST /api/workforce/members {identity, name, role}`. Nobody can give a role above their own, change their
own role, or change the owner. `GET /api/workforce/me` returns the caller's user and role.
