import { Bot, BriefcaseBusiness, Calculator, ConciergeBell, Sparkles, type LucideIcon } from "lucide-react";
import type { RoleTemplate } from "../../shared/workforce/templates";

export const ROLE_ICONS: Record<RoleTemplate["icon"], LucideIcon> = { assistant: Sparkles, reception: ConciergeBell, ledger: Calculator, sales: BriefcaseBusiness, blank: Bot };
