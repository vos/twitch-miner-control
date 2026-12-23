import { Popover, Tooltip } from "@mantine/core";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { PriorityList } from "./components/PriorityList.js";
import { dragBy, renderApp, restoreRects, stubRowRects } from "./test-utils.js";

afterEach(restoreRects);

test("a click straight after dragBy reaches its target", async () => {
  const onClick = vi.fn();
  stubRowRects("priority-row");
  renderApp(
    <>
      <PriorityList value={["STREAK", "DROPS"]} onChange={() => {}} />
      <button onClick={onClick}>Save</button>
    </>,
  );
  const save = screen.getByText("Save");
  await dragBy(screen.getByRole("button", { name: "Reorder Watch streaks" }), 60);
  save.click();
  expect(onClick).toHaveBeenCalledOnce();
});

test("an open tooltip is still visible once it has been positioned", async () => {
  renderApp(<Tooltip label="why"><button>Badge</button></Tooltip>);
  await userEvent.hover(screen.getByText("Badge"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(screen.getByRole("tooltip")).toHaveTextContent("why");
});

test("an open popover is still visible once it has been positioned", async () => {
  renderApp(
    <Popover>
      <Popover.Target><button>Badge</button></Popover.Target>
      <Popover.Dropdown><a href="/why">why</a></Popover.Dropdown>
    </Popover>,
  );
  await userEvent.click(screen.getByText("Badge"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(screen.getByRole("link")).toHaveTextContent("why");
});
