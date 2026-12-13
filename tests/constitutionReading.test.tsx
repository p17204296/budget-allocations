import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import FundRulesMarkdown from "../src/components/FundRulesMarkdown";

beforeEach(() => vi.stubGlobal("React", React));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("renders headings, lists and spending tables while keeping legacy line breaks", () => {
  render(<FundRulesMarkdown text={[
    "A plain text line.\nAnother line.",
    "# How much the fund can pay",
    "- **Maximum** per emergency",
    "| Available cash | Limit |\n| --- | ---: |\n| £10,000 and above | £2,000 |",
  ].join("\n\n")} />);

  expect(screen.getByText(/A plain text line/).textContent).toBe("A plain text line.\nAnother line.");
  expect(screen.getByRole("heading", { name: "How much the fund can pay" })).toBeDefined();
  expect(screen.getByRole("listitem").querySelector("strong")?.textContent).toBe("Maximum");
  expect(screen.getByRole("columnheader", { name: "Available cash" })).toBeDefined();
  expect(screen.getByRole("cell", { name: "£2,000" })).toBeDefined();
});

it("renders links without activating raw HTML, unsafe URLs or remote images", () => {
  const { container } = render(<FundRulesMarkdown text={[
    "[More information](https://example.test/rules)",
    "[Unsafe link](javascript:void(0))",
    "![Illustration](https://example.test/image.png)",
    "<iframe src=\"https://example.test/embedded\"></iframe>",
  ].join("\n\n")} />);

  expect(screen.getByRole("link", { name: "More information" }).getAttribute("href")).toBe("https://example.test/rules");
  expect(screen.queryByRole("link", { name: "Unsafe link" })).toBeNull();
  expect(screen.getByText("Illustration")).toBeDefined();
  expect(container.querySelector("img, iframe")).toBeNull();
});
