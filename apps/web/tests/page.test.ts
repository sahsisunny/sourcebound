import { describe, expect, it } from "vitest";
import { getApiBaseUrl } from "../src/lib/config";

describe("getApiBaseUrl", () => {
  it("falls back to the default local API URL when unset", () => {
    expect(getApiBaseUrl({})).toBe("http://localhost:4000");
  });

  it("trims whitespace and trailing slashes from NEXT_PUBLIC_API_URL", () => {
    expect(
      getApiBaseUrl({ NEXT_PUBLIC_API_URL: " https://api.example.com/ " }),
    ).toBe("https://api.example.com");
  });
});
