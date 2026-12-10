import { describe, expect, it } from "vitest";
import { workforceBody, workforceFormFor } from "./WorkforceSection";

describe("New bot's WorkforceOS fields", () => {
  it("pre-fill from the role template and send what the server's employee schema takes", () => {
    const form = workforceFormFor("receptionist");
    expect(form.autonomy).toBe("approval_for_sensitive");
    expect(form.requireApprovalFor).toContain("refund");
    const body = workforceBody({ ...form, domains: "pms.hotel.vn\n zalo.me ", folders: "/Users/le-tan/bao-cao", skills: "communication, reception" });
    expect(body).toEqual({
      roleTemplate: "receptionist", skills: ["communication", "reception"],
      scope: { allowedApps: ["browser", "pms", "messaging"], allowedDomains: ["pms.hotel.vn", "zalo.me"], allowedFolders: ["/Users/le-tan/bao-cao"] },
      autonomy: "approval_for_sensitive", approvalPolicy: { requireApprovalFor: form.requireApprovalFor },
    });
    expect(workforceFormFor("blank").skills).toBe("");
  });
});
