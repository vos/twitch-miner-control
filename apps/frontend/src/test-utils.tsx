import { MantineProvider, mergeThemeOverrides } from "@mantine/core";
import { render, type RenderResult, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { LiveStateProvider } from "./api/useLiveState.js";
import { theme } from "./theme.js";

/**
 * The app's theme, less one behaviour jsdom cannot support.
 *
 * Mantine hides a tooltip or popover whose target is scrolled out of view.
 * jsdom measures every element as 0x0, which reads as out of view, so either
 * would turn `display: none` a moment after opening and a findByRole would
 * pass or fail on whether it looked before that.
 */
const testTheme = mergeThemeOverrides(theme, {
  components: {
    Popover: { defaultProps: { hideDetached: false } },
    Tooltip: { defaultProps: { hideDetached: false } },
  },
});

/**
 * Renders inside the same provider configuration as main.tsx.
 *
 * A bare <MantineProvider> renders Mantine's default theme, so a test
 * using one asserts against a theme the app never ships. Keep this in
 * step with main.tsx.
 */
export function renderApp(ui: ReactNode): RenderResult {
  return render(
    <MantineProvider theme={testTheme} forceColorScheme="dark">
      {ui}
    </MantineProvider>,
  );
}

/**
 * renderApp inside the shared live stream, for anything that reads it.
 * The caller stubs `EventSource` and `fetch`: the provider opens the one
 * and asks for /api/streamers through the other.
 */
export function renderLive(ui: ReactNode): RenderResult {
  return renderApp(<LiveStateProvider>{ui}</LiveStateProvider>);
}

/** jsdom's own implementation, captured before any test overrides it. */
const nativeRect = Element.prototype.getBoundingClientRect;

/**
 * Gives the streamer rows a real vertical layout for the duration of a test.
 *
 * jsdom reports every `getBoundingClientRect` as 0x0. dnd-kit chooses a drop
 * target by comparing the dragged item's geometry against its neighbours', so
 * under jsdom every row looks like it sits at the same point and a drag
 * "succeeds" while reordering nothing -- a test asserting on the result would
 * pass against a component that does not work. Stacking the rows into a 50px
 * column is the smallest lie that makes the collision maths mean something.
 *
 * Returns nothing: the override is undone by the caller's `afterEach` via
 * `restoreRects`.
 */
export function stubRowRects(testId = "streamer-row"): void {
  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    const el = this as HTMLElement;
    const rect = (top: number, height: number): DOMRect => ({
      x: 0, y: top, width: 300, height, top, left: 0,
      right: 300, bottom: top + height, toJSON: () => ({}),
    }) as DOMRect;

    if (el.dataset?.testid !== testId) return rect(0, 400);
    const siblings = Array.from(el.parentElement?.children ?? []);
    return rect(siblings.indexOf(el) * 50, 50);
  };
}

/** Undoes {@link stubRowRects}. Call from `afterEach`. */
export function restoreRects(): void {
  Element.prototype.getBoundingClientRect = nativeRect;
}

/**
 * Drives one pointer drag from `handle` by `dy` pixels.
 *
 * dnd-kit's PointerSensor only begins a drag once the pointer has travelled
 * past its activation distance, so the move is sent in two steps: one to get
 * over the threshold and one to land on the target row.
 *
 * Pair with {@link stubRowRects}: without real geometry dnd-kit has nothing
 * to compare the dragged row against and the drag reorders nothing.
 *
 * Resolves once clicks work again: after a drop dnd-kit swallows every click
 * on the document for 50ms, so the drop is not also taken as a click.
 */
export async function dragBy(handle: HTMLElement, dy: number): Promise<void> {
  const user = userEvent.setup();
  await user.pointer([
    { keys: "[MouseLeft>]", target: handle, coords: { x: 10, y: 10 } },
    { target: handle, coords: { x: 10, y: 10 + Math.sign(dy) * 20 } },
    { target: handle, coords: { x: 10, y: 10 + dy } },
    { keys: "[/MouseLeft]", target: handle, coords: { x: 10, y: 10 + dy } },
  ]);
  await clicksLand();
}

/** Waits until a click gets past the document's capture listeners. */
async function clicksLand(): Promise<void> {
  const probe = document.createElement("span");
  let landed = false;
  probe.addEventListener("click", () => { landed = true; });
  document.body.append(probe);
  try {
    await waitFor(() => {
      // Does not bubble, so no click-outside handler sees it.
      probe.dispatchEvent(new MouseEvent("click"));
      if (!landed) throw new Error("clicks are still blocked after the drag");
    });
  } finally {
    probe.remove();
  }
}
