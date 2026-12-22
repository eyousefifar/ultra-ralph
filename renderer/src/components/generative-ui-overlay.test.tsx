import { afterEach, describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { PreloadApi } from "@shared/preload-api";
import { generativeUiStore } from "@/stores/generative-ui-store";
import { GenerativeUiOverlay } from "./generative-ui-overlay";

type Response = {
  reqId: number;
  result?: unknown;
  error?: { code: string; message: string };
};

function installUi(): {
  send: (request: unknown) => void;
  responses: Response[];
} {
  let listener: ((request: unknown) => void) | null = null;
  const responses: Response[] = [];
  window.ultra = {
    ui: {
      onRequest: (cb: (request: unknown) => void) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
      respond: (response: Response) => {
        responses.push(response);
      },
    },
  } as unknown as PreloadApi;
  return { send: (request) => listener?.(request), responses };
}

afterEach(() => {
  generativeUiStore.detach();
  generativeUiStore.reset();
  window.ultra = undefined;
});

describe("GenerativeUiOverlay", () => {
  it("renders an ask_user form and returns typed answers", async () => {
    const { send, responses } = installUi();
    render(<GenerativeUiOverlay />);
    act(() => {
      send({
        kind: "renderer-ui-request",
        reqId: 1,
        op: "ask_user",
        args: {
          title: "Tell us about the site",
          description: "A couple of details before we design.",
          fields: [
            { id: "brand", label: "Brand name", kind: "text", required: true },
            { id: "pages", label: "Pages", kind: "number", required: true },
          ],
        },
      });
    });
    expect(screen.getByRole("dialog", { name: "Tell us about the site" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Brand name/), {
      target: { value: "Acme" },
    });
    fireEvent.change(screen.getByLabelText(/Pages/), {
      target: { value: "4" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send answers" }));
    expect(responses).toEqual([{ reqId: 1, result: { values: { brand: "Acme", pages: 4 } } }]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders a declarative surface, emits actions, and closes on request", () => {
    const { send, responses } = installUi();
    render(<GenerativeUiOverlay />);
    act(() => {
      send({
        kind: "renderer-ui-request",
        reqId: 2,
        op: "render_ui",
        args: {
          spec: {
            version: 1,
            title: "Choose a direction",
            root: "approve",
            elements: {
              approve: {
                type: "Button",
                props: { label: "Approve", action: "approve" },
              },
            },
          },
        },
      });
    });
    expect(screen.getByRole("complementary", { name: "Choose a direction" })).toBeInTheDocument();
    expect(responses[0]).toEqual({
      reqId: 2,
      result: { surfaceId: "ui-1", revision: 1 },
    });

    act(() => {
      send({
        kind: "renderer-ui-request",
        reqId: 3,
        op: "wait_ui",
        args: { surfaceId: "ui-1", timeoutMs: 5000 },
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(responses[1]).toMatchObject({
      reqId: 3,
      result: { type: "action", action: "approve" },
    });

    fireEvent.click(screen.getByTestId("ui-surface-close"));
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });
});
