// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToastHandle, ToastOptions } from "../../workbench/toast-store";
import { ProjectPicker } from "./ProjectPicker";
import { ContextMenuLayer } from "./ui/ContextMenu";

const projects = Array.from({ length: 10_000 }, (_, index) => ({
  path: `/projects/${index}`,
  name: `Project ${index}`,
  lastOpenedAt: 10_000 - index,
}));

afterEach(() => {
  // The page's menu is a module-level singleton: close one a test left open.
  screen.queryByRole("button", { name: "Close menu" })?.click();
  cleanup();
});

describe("ProjectPicker large catalogs", () => {
  it("isolates right-to-left labels from paths, keyboard navigation and row layout", () => {
    const project = { name: "مشروع 12", path: "/projects/12", lastOpenedAt: 12 };
    const onSelect = vi.fn();
    render(<ProjectPicker open projects={[project]} onBrowse={() => {}} onClose={() => {}} onRemove={() => {}} onSelect={onSelect} />);
    const field = screen.getByRole("textbox", { name: "Search projects" });
    expect(field.getAttribute("dir")).toBe("auto");
    fireEvent.change(field, { target: { value: "مشروع" } });
    expect(screen.getByText(project.name).getAttribute("dir")).toBe("auto");
    expect(screen.getByRole("option").getAttribute("dir")).toBeNull();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(project);
  });

  it("virtualizes 10,000 projects and preserves keyboard selection", () => {
    const onSelect = vi.fn();
    render(<ProjectPicker open projects={projects} onBrowse={() => {}} onClose={() => {}} onRemove={() => {}} onSelect={onSelect} />);
    expect(screen.getAllByRole("option").length).toBeLessThan(50);
    const input = screen.getByRole("textbox", { name: "Search projects" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(projects[1]);
    fireEvent.change(input, { target: { value: "Project 9999" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenLastCalledWith(projects[9999]);
  });

  it("removes the selected project through the context menu or Shift+Delete", async () => {
    const onRemove = vi.fn();
    render(<><ProjectPicker open projects={projects.slice(0, 2)} onBrowse={() => {}} onClose={() => {}} onRemove={onRemove} onSelect={() => {}} /><ContextMenuLayer /></>);

    fireEvent.contextMenu(screen.getByRole("option", { name: /Project 0/u }), { clientX: 120, clientY: 80 });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Remove from Tau/u }));
    await waitFor(() => expect(onRemove).toHaveBeenCalledWith(projects[0]));

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search projects" }), { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "Delete", shiftKey: true });
    expect(onRemove).toHaveBeenLastCalledWith(projects[1]);
  });

  it("leaves Shift+Delete to a search field with text in it, where it cuts", () => {
    const onRemove = vi.fn();
    render(<ProjectPicker open projects={projects.slice(0, 2)} onBrowse={() => {}} onClose={() => {}} onRemove={onRemove} onSelect={() => {}} />);
    const input = screen.getByRole("textbox", { name: "Search projects" });
    fireEvent.change(input, { target: { value: "Project" } });
    fireEvent.keyDown(input, { key: "Delete", shiftKey: true });
    expect(onRemove).not.toHaveBeenCalled();
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });

  it("hides a removed project and removes it only when its toast goes without Undo", async () => {
    const onRemove = vi.fn();
    const shown: ToastOptions[] = [];
    const toast = (options: ToastOptions): ToastHandle => {
      shown.push(options);
      return { id: options.id ?? "", update: () => {}, dismiss: () => {} };
    };
    render(<ProjectPicker open projects={projects.slice(0, 2)} toast={toast} onBrowse={() => {}} onClose={() => {}} onRemove={onRemove} onSelect={() => {}} />);
    fireEvent.keyDown(window, { key: "Delete", shiftKey: true });

    await waitFor(() => expect(screen.queryByRole("option", { name: /Project 0/u })).toBeNull());
    expect(shown[0]).toMatchObject({ title: "Removed Project 0 from Tau" });
    shown[0]!.actions![0]!.run();
    act(() => shown[0]!.onClose!());
    expect(onRemove).not.toHaveBeenCalled();
    await screen.findByRole("option", { name: /Project 0/u });

    fireEvent.keyDown(window, { key: "Delete", shiftKey: true });
    act(() => shown[1]!.onClose!());
    expect(onRemove).toHaveBeenCalledWith(projects[0]);
  });

  it("shows a long path in full when the row cuts it", () => {
    const path = "/srv/a/very/long/path/to/project";
    render(<ProjectPicker open projects={[{ path, name: "deep", lastOpenedAt: 1 }]} onBrowse={() => {}} onClose={() => {}} onRemove={() => {}} onSelect={() => {}} />);
    const shown = screen.getByText(path);
    expect(shown.dataset.tooltip).toBe(path);
    expect(shown.dataset.tooltipWhen).toBe("truncated");
  });

  it("offers / last, however recently the host started in it", () => {
    const onSelect = vi.fn();
    const withRoot = [{ path: "/", name: "/", lastOpenedAt: 99 }, ...projects.slice(0, 2)];
    render(<ProjectPicker open projects={withRoot} onBrowse={() => {}} onClose={() => {}} onRemove={() => {}} onSelect={onSelect} />);
    expect(screen.getAllByRole("option").map((option) => option.textContent?.includes("Project") ?? false)).toEqual([true, true, false]);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search projects" }), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(projects[0]);
  });

  it("renders project icon image when available, falling back to initial", () => {
    const iconProjects = [
      { path: "/projects/with-icon", name: "IconProject", lastOpenedAt: 2, icon: "data:image/svg+xml;base64,abc" },
      { path: "/projects/no-icon", name: "TextProject", lastOpenedAt: 1 },
    ];
    const { container } = render(<ProjectPicker open projects={iconProjects} onBrowse={() => {}} onClose={() => {}} onRemove={() => {}} onSelect={() => {}} />);

    const img = container.querySelector(".project-picker-results img");
    expect(img).toBeTruthy();
    expect(img?.getAttribute("src")).toBe("data:image/svg+xml;base64,abc");
    expect(screen.getByText("T")).toBeTruthy();
  });

  it("leads with the project in context, checked and selected, then the most recently used (K98)", async () => {
    const onSelect = vi.fn();
    const three = [
      { path: "/a", name: "alpha", lastOpenedAt: 1 },
      { path: "/b", name: "beta", lastOpenedAt: 2 },
      { path: "/c", name: "gamma", lastOpenedAt: 3, workspaceId: "ws-c" },
    ];
    const threads = [{ id: "t", path: "/t.jsonl", title: "t", modifiedAt: 50, projectPath: "/a", projectName: "alpha", messageCount: 1 }];
    render(<ProjectPicker open projects={three} threads={threads} preselect="/b" machine="Mac mini" onBrowse={() => {}} onClose={() => {}} onRemove={() => {}} onSelect={onSelect} />);
    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.querySelector("strong")?.textContent)).toEqual(["beta", "alpha", "gamma"]);
    expect(options[0]!.getAttribute("aria-selected")).toBe("true");
    expect(options[0]!.querySelector("[aria-label=current]")).toBeTruthy();
    expect(options[0]!.textContent).toContain("Mac mini · /b");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Search projects" })));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search projects" }), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(three[1]);
  });

  it("reaches Add project with the keyboard, and offers it when nothing matches", () => {
    const onBrowse = vi.fn();
    render(<ProjectPicker open projects={projects.slice(0, 2)} onBrowse={onBrowse} onClose={() => {}} onRemove={() => {}} onSelect={() => {}} />);
    const input = screen.getByRole("textbox", { name: "Search projects" });
    for (let step = 0; step < 5; step += 1) fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("button", { name: "Add project…" }).className).toContain("selected");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onBrowse).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: "nothing like it" } });
    expect(screen.getByText("No matching projects")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onBrowse).toHaveBeenCalledTimes(2);
  });

  it("offers No project without a catalog and supports keyboard selection", () => {
    const start = vi.fn();
    const browse = vi.fn();
    render(<ProjectPicker open projects={[]} onNoProject={start} onBrowse={browse} onClose={() => {}} onRemove={() => {}} onSelect={() => {}} />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search projects" }), { key: "Enter" });
    expect(start).toHaveBeenCalledOnce();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search projects" }), { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search projects" }), { key: "Enter" });
    expect(browse).toHaveBeenCalledOnce();
  });

  it("closes on Escape without choosing", () => {
    const onClose = vi.fn();
    const onSelect = vi.fn();
    render(<ProjectPicker open projects={projects.slice(0, 2)} onBrowse={() => {}} onClose={onClose} onRemove={() => {}} onSelect={onSelect} />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search projects" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("is a page on touch, whose search opens on request", async () => {
    const onSelect = vi.fn();
    render(<ProjectPicker open sheet projects={projects.slice(0, 2)} preselect="/projects/1" onBrowse={() => {}} onClose={() => {}} onRemove={() => {}} onSelect={onSelect} />);
    const sheet = await screen.findByRole("dialog", { name: "Choose project" });
    expect(sheet.className).toContain("touch-sheet");
    expect(document.activeElement).not.toBe(screen.queryByRole("textbox", { name: "Search projects" }));
    fireEvent.click(screen.getByRole("button", { name: "Search projects" }));
    expect(screen.getByRole("textbox", { name: "Search projects" })).toBeTruthy();
    fireEvent.click(screen.getAllByRole("option")[0]!);
    expect(onSelect).toHaveBeenCalledWith(projects[1]);
  });
});
