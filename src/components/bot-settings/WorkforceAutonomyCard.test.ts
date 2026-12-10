import { describe, expect, it } from "vitest";
import { autonomyBody } from "./WorkforceAutonomyCard";

describe("WorkforceOS auto mode card", () => {
  it("sends the chosen actions on the one site, normalized; off clears the allowlist", () => {
    expect(autonomyBody(true, ["post_comment"], " https://www.Facebook.com/abc ", 3)).toEqual({ mode: "auto", allow: [{ action: "post_comment", app: "facebook.com" }], maxPerHour: 3 });
    expect(autonomyBody(true, ["reply_review"], "", 2)).toEqual({ mode: "auto", allow: [{ action: "reply_review" }], maxPerHour: 2 });
    expect(autonomyBody(false, ["post_comment"], "facebook.com", 3)).toEqual({ mode: "approval", allow: [], maxPerHour: 3 });
  });
});
