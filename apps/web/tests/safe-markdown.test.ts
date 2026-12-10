import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SafeMarkdown } from "../src/components/SafeMarkdown";

function renderMarkdown(content: string): string {
  return renderToStaticMarkup(createElement(SafeMarkdown, { content }));
}

describe("SafeMarkdown", () => {
  it("neutralises raw HTML such as script tags as escaped text", () => {
    const html = renderMarkdown("<script>alert(1)</script>");

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("blocks Markdown images and never emits img tags", () => {
    const html = renderMarkdown("![track](https://evil.example/track.png)");

    expect(html).not.toContain("<img");
    expect(html).toContain("[Image blocked: track]");
  });

  it("renders Markdown tables and bold text cleanly", () => {
    const markdown = [
      "Here is the **quarterly** summary:",
      "",
      "| Metric | Value |",
      "| --- | --- |",
      "| Revenue | **$1.2M** |",
    ].join("\n");

    const html = renderMarkdown(markdown);

    expect(html).toContain("<strong");
    expect(html).toContain("quarterly</strong>");
    expect(html).toContain("<table");
    expect(html).toContain("<thead");
    expect(html).toContain("<tbody");
    expect(html).toContain("Metric</th>");
    expect(html).toContain("Revenue</td>");
    expect(html).toContain("$1.2M</strong>");
  });

  it("allows https links with rel=noopener noreferrer and blocks javascript links", () => {
    const safeHtml = renderMarkdown("[Docs](https://example.com/docs)");
    expect(safeHtml).toContain('href="https://example.com/docs"');
    expect(safeHtml).toContain('rel="noopener noreferrer"');

    const unsafeHtml = renderMarkdown("[Click](javascript:alert(1))");
    expect(unsafeHtml).not.toContain("<a");
    expect(unsafeHtml).not.toContain("javascript:");
    expect(unsafeHtml).toContain("Click");
  });
});
