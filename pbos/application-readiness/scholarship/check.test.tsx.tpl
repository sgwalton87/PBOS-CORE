import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import ScholarshipsPage from "@/app/scholarships/page";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("keeps a scholar’s answers private, separate and reversible across searches", async () => {
  const opportunities = ["North", "South", "West"].map((title, index) => ({
    id: String(index), title, opportunity_type: "scholarship", organization_name: "Sample sponsor",
    description: "Sample listing", tags: ["Arts"], requirements: ["Essay"],
    eligibility: index === 2 ? [] : ["Grade 12", "Grade 12", "Resident"],
  }));
  const request = vi.fn(async () => Response.json({ opportunities }));
  vi.stubGlobal("fetch", request);
  render(<ScholarshipsPage />);
  const north = () => within(screen.getByRole("region", { name: "Eligibility for North" }));
  await screen.findByRole("region", { name: "Eligibility for North" });
  expect(north().getAllByRole("combobox")).toHaveLength(2);
  expect(screen.getByText(/No criteria listed/)).toBeTruthy();
  fireEvent.change(north().getByLabelText("Grade 12"), { target: { value: "no" } });
  expect(north().getByText(/1 possible gap/)).toBeTruthy();
  expect(within(screen.getByRole("region", {name:"Eligibility for South"})).getByText(/2 to check/)).toBeTruthy();
  const search = screen.getByLabelText("Search scholarships");
  fireEvent.change(search, { target: { value: "South" } });
  expect(screen.queryByRole("region", {name:"Eligibility for North"})).toBeNull();
  fireEvent.change(search, { target: { value: "arts" } });
  expect(north().getByText(/does not establish eligibility/)).toBeTruthy();
  expect(north().getByText(/1 possible gap/)).toBeTruthy();
  for (const input of north().getAllByRole("combobox")) fireEvent.change(input, {target:{value:"yes"}});
  expect(north().getByText(/You marked every criterion met/)).toBeTruthy();
  fireEvent.click(north().getByRole("button", {name:"Reset answers"}));
  expect(north().getByText(/2 to check/)).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole("link", {name:/Start Application Workspace/})).toHaveLength(3);
});
