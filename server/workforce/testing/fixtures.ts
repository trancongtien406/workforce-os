import { createLog, type Actor, type Clock, type Ctx } from "../core.ts";
import { openWorkforceDb } from "../db.ts";
import { createEmployee } from "../employees.ts";
import { addUser, createOrganization, type UserRole } from "../org.ts";
import type { CreateEmployeeInput } from "../../../shared/workforce/types.ts";

export class FakeClock implements Clock {
  t = 1_800_000_000_000;
  now(): number { return this.t; }
  advance(ms: number): void { this.t += ms; }
}

export function testCtx(): Ctx & { clock: FakeClock } {
  return { db: openWorkforceDb(":memory:"), clock: new FakeClock(), log: createLog() };
}

export function seedOrg(ctx: Ctx, name = "Khách sạn Mẫu") {
  const { org, owner } = createOrganization(ctx, name, { name: "Chủ" });
  const ownerActor: Actor = { kind: "user", id: owner.id };
  const user = (role: UserRole): Actor => ({ kind: "user", id: addUser(ctx, org.id, ownerActor, { name: role, role }).id });
  const employee = (input: Partial<CreateEmployeeInput> = {}) => createEmployee(ctx, org.id, ownerActor, { name: "Lan", roleTemplate: "receptionist", ...input });
  return { org, owner, ownerActor, user, employee };
}
