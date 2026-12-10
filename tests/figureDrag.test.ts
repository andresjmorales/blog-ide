// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { guardFigureTextFields } from "@/lib/editor/figureDrag";

function setup() {
  document.body.innerHTML = `
    <div class="ProseMirror" draggable="true">
      <div id="view" draggable="true">
        <figure id="figure">
          <img id="img" />
          <label class="blogide-figure-alt"><input id="alt" /></label>
          <div class="blogide-figcaption"><div id="caption" contenteditable="true">x</div></div>
        </figure>
      </div>
      <p id="outside">text</p>
    </div>`;
  const figure = document.getElementById("figure")!;
  const cleanup = guardFigureTextFields(figure);
  const view = document.getElementById("view")!;
  const root = document.querySelector(".ProseMirror")!;
  const press = (id: string) =>
    document
      .getElementById(id)!
      .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  return { cleanup, view, root, press };
}

describe("guardFigureTextFields", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("turns dragging off while the caption or alt field is pressed", () => {
    const { view, root, press, cleanup } = setup();
    press("caption");
    expect(view.getAttribute("draggable")).toBe("false");
    // Never touches the editor root.
    expect(root.getAttribute("draggable")).toBe("true");
    press("alt");
    expect(view.getAttribute("draggable")).toBe("false");
    cleanup();
  });

  it("restores dragging on the next press elsewhere, the image included", () => {
    const { view, press, cleanup } = setup();
    press("caption");
    press("img");
    expect(view.getAttribute("draggable")).toBe("true");
    press("alt");
    press("outside");
    expect(view.getAttribute("draggable")).toBe("true");
    cleanup();
  });

  it("leaves dragging alone for presses on the image", () => {
    const { view, press, cleanup } = setup();
    press("img");
    expect(view.getAttribute("draggable")).toBe("true");
    cleanup();
  });

  it("restores dragging on unmount", () => {
    const { view, press, cleanup } = setup();
    press("caption");
    cleanup();
    expect(view.getAttribute("draggable")).toBe("true");
  });
});
