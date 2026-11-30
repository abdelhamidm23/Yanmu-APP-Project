import { describe, expect, it } from "vitest";
import { isPushServiceUrl } from "@/lib/push-endpoint";

describe("push subscription address", () => {
  it("accepts the phone makers' push services", () => {
    expect(isPushServiceUrl("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isPushServiceUrl("https://web.push.apple.com/QGx")).toBe(true);
    expect(isPushServiceUrl("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
    expect(isPushServiceUrl("https://wns2-par02p.notify.windows.com/w/?token=x")).toBe(true);
  });
  it("refuses anything else, including look-alikes and the server's own network", () => {
    expect(isPushServiceUrl("https://169.254.169.254/latest")).toBe(false);
    expect(isPushServiceUrl("https://localhost:3000/api")).toBe(false);
    expect(isPushServiceUrl("https://fcm.googleapis.com.evil.example/x")).toBe(false);
    expect(isPushServiceUrl("http://fcm.googleapis.com/x")).toBe(false);
    expect(isPushServiceUrl("https://fcm.googleapis.com:8443/x")).toBe(false);
    expect(isPushServiceUrl("not a url")).toBe(false);
  });
});
