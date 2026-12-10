# Permissions

## People (`org.ts`): viewer < operator < manager < admin < owner
| Action | Minimum |
|---|---|
| Read | viewer |
| Turn kill switch on, revoke a permission | operator |
| Create employees, approve workflows, decide approvals (default) | manager |
| Grant permissions, add policies, install packages, turn kill switch off | admin |

Sensitive approvals require the role in `ROLE_FOR_SENSITIVE` (`governance.ts`); an approval decided by a lower role is
refused. Only human users decide approvals; employee actors are refused by `requireUser`.

## Employees (`governance.ts` → `evaluate`)
Order: kill switch → employee hands-off state (Paused, HumanControlled, …) → governance actions (`permission.change`,
`policy.change` always denied to employees) → deny policies → scope (apps, domains with `*.x` = subdomains only,
folders) → sensitive actions need approval → `require_approval` policies → supervised autonomy. `grantPermission`
can never grant governance permissions.
